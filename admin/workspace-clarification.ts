// Read only the selected, open issue. The caller checks the source identity,
// revision and project grants again before serving the result.
import { REPO_NAME, type Config } from "../runner/config.ts";
import { readRunnerState } from "../runner/control.ts";
import { isFactoryComment, isIntakeComment, MARK, speakerOf, trustedByRunner } from "../runner/issues.ts";
import { redact } from "../runner/jobfiles.ts";
import { sourceTime } from "../runner/jobs.ts";
import { commentText } from "../runner/report.ts";
import { ghWithConfig } from "../runner/shell.ts";

type RequestPage = (args: string[], cfg: Config) => Promise<string>;
export type Clarification = { sourceId: string; sourceRevision: string; comment: string; text: string };

const query = `query WorkspaceClarification($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    issue(number: $number) {
      id number state updatedAt
      labels(first: 100) { totalCount nodes { name } }
      timelineItems(itemTypes: [LABELED_EVENT, ISSUE_COMMENT], last: 50, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes {
          __typename
          ... on LabeledEvent { createdAt label { name } }
          ... on IssueComment { createdAt updatedAt author { login } body url isMinimized }
        }
      }
    }
  }
}`;

// factory-report publishes the question before the option list and reply
// instructions. Do not forward a run summary, options, receipt or raw Markdown.
function questionText(body: string) {
  if (!/^<!-- software-factory:question(?::(?:check|build|accept))? -->\r?\n/.test(body) ||
      body.indexOf(MARK, MARK.length) !== -1) return null;
  const parts = commentText(body).split(/\r?\n\s*\r?\n/);
  let question: string;
  if (/^### ❓ (?:Question|Rückfrage)$/.test(parts[0])) {
    // factory-report writes heading, summary, question, [options], footer.
    // Require the entire shape. A summary can itself end in a question mark.
    const plain = parts.length === 4 && /^_(?:Just reply |Antworte einfach ).+_$/.test(parts[3]);
    const options = parts.length === 5 && /^- \*\*A\*\* .+\r?\n- \*\*B\*\* /.test(parts[3]) &&
      /^_(?:Answer with |Antworte mit ).+_$/.test(parts[4]);
    if (!plain && !options) return null;
    question = parts[2];
  } else if (parts.length === 3 && /^### ❓ (?:Dependency missing|Abhängigkeit fehlt)$/.test(parts[0])) {
    // The runner itself asks about broken dependencies, without factory-report.
    const prompt = parts[2].match(/^_(?:Reply here|Antworte hier): (.+\?) (?:The factory then checks again|Die Factory prüft danach erneut)\._$/);
    if (!prompt) return null;
    question = prompt[1];
  } else if (parts.length === 1 && !parts[0].startsWith("#") && parts[0].includes("?")) {
    question = parts[0];
  } else return null;
  const ask = question.replace(/\?\s+(?:Options?:|Optionen:|Recommendation:|Empfehlung:).*$/i, "?").trim();
  if (!ask || ask.length > 600 || /[\r\n<>@]|\/\/|github\.com|[\w.-]+\/[\w.-]+/i.test(ask) ||
      /(?:\*\*[A-D]\*\*|\b[A-D][):.] |recommend|empfehl|empfohlen|options?:|optionen:)/i.test(ask)) return null;
  return redact(ask);
}

export async function readClarification(cfg: Config, repo: string, number: number,
  request: RequestPage = (args, config) => ghWithConfig(config, args)): Promise<Clarification | null> {
  if (!REPO_NAME.test(repo) || !cfg.repos.includes(repo) || !Number.isSafeInteger(number) ||
      number <= 0 || number > 2147483647) return null;
  const [owner, name] = repo.split("/");
  const prefix = `https://github.com/${repo}/issues/${number}#issuecomment-`;
  const runner = readRunnerState(cfg).login ?? "";
  const cursors = new Set<string>();
  let before: string | undefined, issueId: string | undefined, revision: string | undefined;
  let question: Clarification | null = null;
  // Traverse backwards until the current label. A question from an earlier
  // cycle must never stand in for a missing comment after re-labelling.
  // Bound upstream work on very active issues. With no confirmed label,
  // show the unavailable state instead of trusting a partial timeline.
  for (let page = 0; page < 10; page++) {
    const result = JSON.parse(await request(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`,
      "-F", `number=${number}`, "-f", `query=${query}`, ...(before ? ["-f", `before=${before}`] : [])], cfg));
    if (result?.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))
      throw new Error("Clarification unavailable");
    const data = result?.data?.repository, issue = data?.issue;
    if (typeof data?.nameWithOwner !== "string" || data.nameWithOwner.toLowerCase() !== repo.toLowerCase() ||
        issue?.number !== number || typeof issue.id !== "string" || !issue.id || /\s/.test(issue.id) || issue.state !== "OPEN") return null;
    const updated = sourceTime(issue.updatedAt);
    if (!updated || (before && (issueId !== issue.id || revision !== updated))) return null;
    issueId = issue.id;
    revision = updated;
    const labels = issue.labels?.nodes;
    if (!Array.isArray(labels) || labels.length !== issue.labels.totalCount ||
        !labels.every(l => typeof l?.name === "string") || !labels.some(l => l.name === cfg.label) ||
        !labels.some(l => l.name === "factory:question") || labels.some(l => l.name.startsWith("factory:") && l.name !== "factory:question")) return null;
    const timeline = issue.timelineItems;
    if (!Array.isArray(timeline?.nodes) || typeof timeline.pageInfo?.hasPreviousPage !== "boolean") return null;
    for (const entry of timeline.nodes.reverse()) {
      if (!sourceTime(entry?.createdAt)) return null;
      if (entry.__typename === "LabeledEvent") {
        const label = entry.label?.name;
        if (typeof label !== "string") return null;
        if (label.startsWith("factory:")) return label === "factory:question" ? question : null;
        continue;
      }
      if (entry.__typename !== "IssueComment") return null;
      if (question) continue;
      if (typeof entry.body !== "string" || typeof entry.author?.login !== "string" || !sourceTime(entry.updatedAt)) return null;
      if (isFactoryComment(entry, cfg, repo, runner)) {
        if (isIntakeComment(entry)) continue;
        const text = questionText(entry.body);
        if (!text || entry.isMinimized !== false || typeof entry.url !== "string" ||
            !entry.url.toLowerCase().startsWith(prefix.toLowerCase()) || !/^[1-9]\d*$/.test(entry.url.slice(prefix.length))) return null;
        question = { sourceId: issue.id, sourceRevision: updated, comment: entry.url, text };
      } else if (!entry.body.includes(MARK) && trustedByRunner(cfg, speakerOf(entry, cfg, repo, runner), repo, runner)) {
        // This includes an authorised reply posted through the operator board.
        return null;
      }
    }
    if (!timeline.pageInfo.hasPreviousPage) return null;
    before = timeline.pageInfo.startCursor;
    if (!before || typeof before !== "string" || cursors.has(before)) throw new Error("Clarification unavailable");
    cursors.add(before);
  }
  return null;
}
