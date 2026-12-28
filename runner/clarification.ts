// Shared read-only GitHub evidence for the workspace and the runner.
import { createHash } from "node:crypto";
import { REPO_NAME, type Config, type Comment } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { boardComment, boardMarker, GITHUB_LOGIN, isFactoryComment, isIntakeComment, MARK, REQUEST_ID,
  speakerOf, trustedByRunner } from "./issues.ts";
import { issueRevision, REVISION_FIELDS } from "./issue-revision.ts";
import { redact } from "./jobfiles.ts";
import { sourceTime } from "./jobs.ts";
import { commentText, OPTION_LETTERS, questionOptions } from "./report.ts";
import { ghWithConfig } from "./shell.ts";

export type RequestPage = (args: string[], cfg: Config) => Promise<string>;
const requestPage: RequestPage = (args, cfg) => ghWithConfig(cfg, args);
export type Clarification = {
  sourceId: string; sourceRevision: string; comment: string; text: string;
  /** Moves with every comment and label. An answer belongs to exactly this state of the conversation. */
  updatedAt: string;
  details?: {
    options: string[]; recommend?: number; visibility: "PUBLIC" | "PRIVATE" | "INTERNAL";
    repoId: string; fingerprint: string;
  };
};

const questionQuery = `query WorkspaceClarification($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    id nameWithOwner visibility
    issue(number: $number) {
      id number state updatedAt ${REVISION_FIELDS}
      labels(first: 100) { totalCount nodes { name } }
      timelineItems(itemTypes: [LABELED_EVENT, ISSUE_COMMENT], last: 50, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes {
          __typename
          ... on LabeledEvent { id createdAt label { name } }
          ... on IssueComment { createdAt updatedAt author { login } body url isMinimized }
        }
      }
    }
  }
}`;

const answerQuery = `query WorkspaceAnswer($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    id nameWithOwner
    issue(number: $number) {
      id number updatedAt
      comments(last: 100, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { createdAt updatedAt author { login } body url }
      }
    }
  }
}`;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const validId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && !/\s/.test(v);
function commentUrl(repo: string, number: number, url: unknown): url is string {
  const prefix = `https://github.com/${repo}/issues/${number}#issuecomment-`;
  return typeof url === "string" && url.toLowerCase().startsWith(prefix.toLowerCase()) &&
    /^[1-9]\d*$/.test(url.slice(prefix.length));
}

// Read backwards, pinned to a single issue and revision. Incomplete evidence
// never proves the current question or the delivery of a reply.
async function* pages(cfg: Config, repo: string, number: number, query: string, request: RequestPage) {
  if (!REPO_NAME.test(repo) || !cfg.repos.includes(repo) || !Number.isSafeInteger(number) ||
      number <= 0 || number > 2147483647) return;
  const [owner, name] = repo.split("/");
  const cursors = new Set<string>();
  let before: string | undefined, identity: string | undefined;
  for (let page = 0; page < 10; page++) {
    let result;
    try {
      result = JSON.parse(await request(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`,
        "-F", `number=${number}`, "-f", `query=${query}`, ...(before ? ["-f", `before=${before}`] : [])], cfg));
    } catch { throw new Error("Clarification unavailable"); }
    if (result?.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))
      throw new Error("Clarification unavailable");
    const data = result?.data?.repository, issue = data?.issue;
    if (typeof data?.nameWithOwner !== "string" || data.nameWithOwner.toLowerCase() !== repo.toLowerCase() ||
        issue?.number !== number || !validId(issue.id)) return;
    const updated = sourceTime(issue.updatedAt);
    const current = JSON.stringify([data.id, data.visibility, issue.id, updated]);
    if (!updated || (before && identity !== current)) return;
    identity = current;
    const items = query === questionQuery ? issue.timelineItems : issue.comments;
    if (!Array.isArray(items?.nodes) || typeof items.pageInfo?.hasPreviousPage !== "boolean") return;
    yield { repoId: data.id, visibility: data.visibility, issue, updated, nodes: items.nodes.reverse() };
    if (!items.pageInfo.hasPreviousPage) return;
    before = items.pageInfo.startCursor;
    if (!before || typeof before !== "string" || cursors.has(before)) throw new Error("Clarification unavailable");
    cursors.add(before);
  }
}

// What the publisher adds below the text: the attempt, and for an App also the stamp of this one publication.
const ATTEMPT = /\r?\n<!-- factory-attempt:[A-Za-z0-9._-]{1,200} -->$/;
const STAMP = /\r?\n<!-- factory-publication:[0-9a-f-]{36} -->$/;
/** An App posts its stamped question first and sets the label afterwards. All others set the label first. */
const stamped = (body: string) => STAMP.test(body.trimEnd().replace(ATTEMPT, ""));

// Use only the question and its offered choices. Never return summaries,
// internal receipts or raw comment bodies to the workspace.
const unsafeLine = (s: string) => /[\r\n<>@]|\/\/|github\.com|[\w.-]+\/[\w.-]+/i.test(s);
function questionText(body: string) {
  if (!/^<!-- software-factory:question(?::(?:check|build|accept))? -->\r?\n/.test(body) ||
      body.indexOf(MARK, MARK.length) !== -1) return null;
  const parts = commentText(body).split(/\r?\n\s*\r?\n/);
  let question: string, list = "";
  if (/^### ❓ (?:Question|Rückfrage)$/.test(parts[0])) {
    // factory-report writes heading, summary, question, [options], footer.
    // Require the entire shape. A summary can itself end in a question mark.
    const plain = parts.length === 4 && /^_(?:Just reply |Antworte einfach ).+_$/.test(parts[3]);
    const options = parts.length === 5 && /^- \*\*A\*\* .+\r?\n- \*\*B\*\* /.test(parts[3]) &&
      /^_(?:Answer with |Antworte mit ).+_$/.test(parts[4]);
    if (!plain && !options) return null;
    if (options) list = parts[3].replace(/\r\n/g, "\n");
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
  if (!ask || ask.length > 600 || unsafeLine(ask) ||
      /(?:\*\*[A-D]\*\*|\b[A-D][):.] |recommend|empfehl|empfohlen|options?:|optionen:)/i.test(ask)) return null;
  const text = redact(ask);
  // A shortened or redacted question can still be shown read-only. The
  // publisher's own trailer is the only hidden content allowed after the marker.
  const unmarked = body.slice(body.indexOf("\n") + 1).trimEnd().replace(ATTEMPT, "").replace(STAMP, "");
  const complete = text === question.trim() && unmarked.trim() === commentText(body);
  return { text, complete, list, recommended: parts[0].endsWith("Rückfrage") ? "(empfohlen)" : "(recommended)" };
}

// A letter is interpreted by the runner using its latest run record. Require
// every line (including order and recommendation) to agree with GitHub.
function verifiedOptions(cfg: Config, repo: string, number: number, list: string, recommended: string): ReturnType<typeof questionOptions> {
  const local = questionOptions(cfg, repo, number);
  if (!local) return list ? null : { options: [] };
  if (!list || local.options.some(s => unsafeLine(s) || /\((?:recommended|empfohlen)\)/i.test(s))) return null;
  const expected = local.options.map((s, i) =>
    `- **${OPTION_LETTERS[i]}** ${s}${local.recommend === i + 1 ? " " + recommended : ""}`).join("\n");
  return expected === list ? local : null;
}

export async function readClarification(cfg: Config, repo: string, number: number,
  request: RequestPage = requestPage): Promise<Clarification | null> {
  const runner = readRunnerState(cfg).login ?? "";
  type Label = { id: string; createdAt: string };
  let question: (Comment & { url: string }) | undefined, label: Label | undefined;
  // A question from an earlier cycle must never stand in for a missing
  // comment after re-labelling. Only the current open issue is actionable.
  for await (const { issue, updated, nodes, repoId, visibility } of pages(cfg, repo, number, questionQuery, request)) {
    const labels = issue.labels?.nodes;
    if (issue.state !== "OPEN" || !Array.isArray(labels) || labels.length !== issue.labels.totalCount ||
        !labels.every(l => typeof l?.name === "string") || !labels.some(l => l.name === cfg.label) ||
        !labels.some(l => l.name === "factory:question") || labels.some(l => l.name.startsWith("factory:") && l.name !== "factory:question")) return null;
    for (const entry of nodes) {
      if (!sourceTime(entry?.createdAt)) return null;
      if (entry.__typename === "LabeledEvent") {
        const name = entry.label?.name;
        if (typeof name !== "string") return null;
        if (!name.startsWith("factory:")) continue;
        // Exactly one status label belongs to the question, on either side of it.
        if (name !== "factory:question" || label) return null;
        label = entry;
      } else {
        if (entry.__typename !== "IssueComment") return null;
        if (question) continue;
        if (typeof entry.body !== "string" || typeof entry.author?.login !== "string" || !sourceTime(entry.updatedAt)) return null;
        if (isFactoryComment(entry, cfg, repo, runner)) {
          if (isIntakeComment(entry)) continue;
          if (entry.isMinimized !== false || !commentUrl(repo, number, entry.url)) return null;
          // Only the stamp shows that this comment belongs to the label that followed it.
          if (label && !stamped(entry.body)) return null;
          question = entry;
        } else if (!entry.body.includes(MARK) && trustedByRunner(cfg, speakerOf(entry, cfg, repo, runner), repo, runner)) {
          // This includes an authorised reply posted through the operator board.
          return null;
        }
      }
      if (!question || !label) continue;
      const prompt = questionText(question.body), sourceRevision = issueRevision(issue);
      if (!prompt || !sourceRevision) return null;
      const result: Clarification = { sourceId: issue.id, sourceRevision, updatedAt: updated, comment: question.url, text: prompt.text };
      if (!prompt.complete || !validId(repoId) ||
          (visibility !== "PUBLIC" && visibility !== "PRIVATE" && visibility !== "INTERNAL")) return result;
      const choices = verifiedOptions(cfg, repo, number, prompt.list, prompt.recommended);
      if (choices) {
        const fingerprint = hash(JSON.stringify([label.id, label.createdAt, question.url, question.author?.login,
          question.createdAt, question.updatedAt, question.body, choices.options, choices.recommend]));
        result.details = { ...choices, repoId, visibility, fingerprint };
      }
      return result;
    }
  }
  return null;
}

// The issue can already have moved on or closed. Only the runner-authored
// comment for this exact actor, request, body and target proves delivery.
export async function findAnswer(cfg: Config, repo: string, number: number, repoId: string, sourceId: string,
  login: string, id: string, bodyHash: string, request: RequestPage = requestPage): Promise<string | null> {
  if (!validId(repoId) || !validId(sourceId) || !GITHUB_LOGIN.test(login) || !REQUEST_ID.test(id) ||
      !/^[a-f0-9]{64}$/.test(bodyHash)) return null;
  const runner = readRunnerState(cfg).login ?? "";
  const marker = boardMarker(login, id) + "\n";
  for await (const page of pages(cfg, repo, number, answerQuery, request)) {
    if (page.repoId !== repoId || page.issue.id !== sourceId) return null;
    for (const entry of page.nodes) {
      if (typeof entry?.body !== "string" || !entry.body.startsWith(marker) || typeof entry.author?.login !== "string" ||
          !sourceTime(entry.createdAt) || !sourceTime(entry.updatedAt) || !commentUrl(repo, number, entry.url)) continue;
      const attribution = boardComment(entry, cfg, repo, runner);
      if (attribution?.login === login && attribution.id === id && hash(entry.body) === bodyHash) return entry.url;
    }
  }
  return null;
}
