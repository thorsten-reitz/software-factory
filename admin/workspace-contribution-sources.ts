// Scope is checked by the caller before choosing a repository. Read the
// repository itself and each object's current parent in the same operation.
// A transfer or a reused repository name must not retarget a saved link.
import { REPO_NAME, type Config } from "../runner/config.ts";
import { REVISION_FIELDS } from "../runner/issue-revision.ts";
import { ghWithConfig } from "../runner/shell.ts";
import { sourceTime } from "../runner/jobs.ts";
import { safeTitle } from "./workspace-queue.ts";
import { factoryCompletion, workSnapshot, type WorkFact } from "./workspace-work-facts.ts";

export type ContributionSource = {
  repo: string; repoId: string; number: number; type: "issue" | "pr";
  sourceId: string; sourceRevision: string; title: string; terminal?: WorkFact["terminal"];
  // Earliest possible local session for the current issue in this repository.
  // Only requested when opening delivery session history.
  issueSince?: string;
};
type Request = (args: string[], cfg: Config) => Promise<string>;
const size = 25;
const common = "__typename id number title repository { id nameWithOwner }";
const issue = common + ` state ${REVISION_FIELDS} issueDependenciesSummary { totalBlockedBy }`;
// The two GitHub state enums need different response names in a union.
const pull = common + " pullState: state headRefOid";
const recent = (key: string, fields: string) => `
  ${key}(first: ${size}, states: [OPEN, CLOSED${key === "pullRequests" ? ", MERGED" : ""}], orderBy: {field: UPDATED_AT, direction: DESC}) {
    pageInfo { hasNextPage } nodes { ${fields} }
  }`;

const origin = `transfers: timelineItems(itemTypes: [TRANSFERRED_EVENT], last: 1) {
  pageCount nodes { ... on TransferredEvent { createdAt } }
}`;

// Old runner manifests contain owner/name and number, but no GitHub node
// IDs. Never carry history over an issue transfer or repository replacement.
function issueSince(repository: any, node: any) {
  const repo = sourceTime(repository.createdAt), created = sourceTime(node.createdAt);
  const events = node.transfers;
  if (!repo || !created || !Array.isArray(events?.nodes) ||
      events.nodes.length !== events.pageCount || events.pageCount > 1) return;
  const since = events.pageCount ? sourceTime(events.nodes[0]?.createdAt) : created;
  if (since && since >= created && since >= repo) return since;
}

function lookup(repo: string, numbers?: number[], history = false, document = false) {
  const [owner, name] = repo.split("/");
  const variables = numbers?.map((_, i) => `, $n${i}: Int!`).join("") ?? "";
  const fields = numbers ? numbers.map((_, i) => `
    item${i}: issueOrPullRequest(number: $n${i}) {
      __typename
      ... on Issue { ${issue} ${history ? origin : ""} ${document ? "labels(first: 100) { totalCount nodes { name } }" : ""} }
      ... on PullRequest { ${pull} }
    }`).join("") : recent("issues", issue) + recent("pullRequests", pull);
  const query = `query ContributionSources($owner: String!, $name: String!${variables}) {
    repository(owner: $owner, name: $name) { id nameWithOwner ${history ? "createdAt" : ""} ${fields} }
  }`;
  return ["api", "graphql", "-f", "owner=" + owner, "-f", "name=" + name,
    ...(numbers ?? []).flatMap((n, i) => ["-F", `n${i}=${n}`]), "-f", "query=" + query];
}

const validNumber = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const validId = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(s);

// Omitted numbers request one recent page for the picker. An explicit empty
// list costs nothing. Batch exact lookups sequentially within each repository.
export async function contributionSources(cfg: Config, repo: string, numbers?: number[],
    request: Request = (args, host) => ghWithConfig(host, args), history = false, document = false) {
  if (!REPO_NAME.test(repo) || !cfg.repos.includes(repo) || (numbers && !numbers.every(validNumber)))
    throw new Error("Invalid contribution target");
  const unique = numbers && [...new Set(numbers)];
  const sources: ContributionSource[] = [];
  let incomplete = false, repoId: string | undefined;
  const matches = (owner: any) => typeof owner?.nameWithOwner === "string" &&
    owner.nameWithOwner.toLowerCase() === repo.toLowerCase();
  function accept(node: any, number?: number, kind?: string, repository?: unknown) {
    const fact = workSnapshot(node?.__typename === "PullRequest" ? { ...node, state: node.pullState } : node);
    if (!fact?.sourceId || !validId(fact.sourceId) || !fact.sourceRevision ||
        (number && fact.number !== number) || (kind && node.__typename !== kind) ||
        !repoId || node.repository?.id !== repoId || !matches(node.repository)) {
      incomplete = true;
      return;
    }
    if (document && fact.type === "issue" && !fact.terminal) {
      const completed = factoryCompletion(cfg, node.labels);
      if (completed === null) { incomplete = true; return; }
      if (completed) fact.terminal = "completed";
    }
    sources.push({
      repo, repoId, number: fact.number, type: fact.type, sourceId: fact.sourceId,
      sourceRevision: fact.sourceRevision, title: safeTitle(fact.title, repo + "#" + fact.number),
      ...(history && fact.type === "issue" && { issueSince: issueSince(repository, node) }),
      ...(fact.terminal && { terminal: fact.terminal }),
    });
  }

  for (let i = 0; i < (unique?.length ?? 1); i += size) {
    let batch = unique?.slice(i, i + size);
    try {
      let raw: string;
      try {
        raw = await request(lookup(repo, batch, history, document), cfg);
      } catch (error) {
        // gh can discard partial GraphQL data on a nonzero exit. If it
        // names deleted numbers, retry the remaining subset once, together.
        if (!batch) throw error;
        const missing = new Set(Array.from(String(error).matchAll(
          /Could not resolve to an issue or pull ?request with the number of (\d+)\b/gi), m => Number(m[1])));
        const rest = batch.filter(n => !missing.has(n));
        if (rest.length === batch.length) throw error;
        if (!rest.length) continue;
        batch = rest;
        raw = await request(lookup(repo, batch, history, document), cfg);
      }
      const reply = JSON.parse(raw);
      const data = reply?.data?.repository;
      // A failed page can have no data at all. Keep verified siblings,
      // but discard them if GitHub reports a missing or different repo.
      if (data === undefined) { incomplete = true; continue; }
      if (!matches(data) || !validId(data.id) || (repoId && repoId !== data.id))
        return { sources: [] as ContributionSource[], incomplete: true };
      repoId = data.id;
      const failed = new Set<string>();
      for (const error of reply.errors ?? []) {
        if (error?.path?.[0] !== "repository" || typeof error.path[1] !== "string")
          throw new Error("Unscoped source error");
        failed.add(error.path[1]);
        if (error.type !== "NOT_FOUND") incomplete = true;
      }
      if (batch) {
        batch.forEach((n, index) => {
          const alias = "item" + index;
          if (!failed.has(alias) && data[alias] !== null) accept(data[alias], n, undefined, data);
        });
      } else {
        for (const [key, kind] of [["issues", "Issue"], ["pullRequests", "PullRequest"]]) {
          const page = data[key];
          if (failed.has(key) || !Array.isArray(page?.nodes) || page.nodes.length > size) {
            incomplete = true;
            continue;
          }
          if (page.pageInfo?.hasNextPage !== false) incomplete = true;
          for (const node of page.nodes) accept(node, undefined, kind);
        }
      }
    } catch {
      incomplete = true;
    }
  }
  return { sources, incomplete };
}
