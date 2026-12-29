// One request-scoped source for My Work. Only the projection may cross the
// browser boundary. In particular, reviewer and delegate logins stay here.
import { actionResults, type ActionResult } from "../runner/actions.ts";
import { REPO_NAME, type Config, type Container } from "../runner/config.ts";
import { readRunnerState } from "../runner/control.ts";
import { INDEX_BRANCH } from "../runner/feature-index.ts";
import { GITHUB_LOGIN, getState, LEGACY, stageOf } from "../runner/issues.ts";
import { issueRevision, REVISION_FIELDS } from "../runner/issue-revision.ts";
import { redact } from "../runner/jobfiles.ts";
import { listContainers, shaOf, sourceTime } from "../runner/jobs.ts";
import { isBumpBranch } from "../runner/pipelines.ts";
import { ghWithConfig } from "../runner/shell.ts";
import { listTriageContainers, readTriageState, type TriageContainer } from "../runner/triage.ts";
import { checksOf, INCIDENT_LABELS, isDepBot } from "./board.ts";
import { indexByIssue } from "./overview.ts";
import { eventsAll, needsOf } from "./timeline.ts";

export type WorkFact = {
  type: "issue" | "pr"; number: number; title: string; stage?: string; since: string | null;
  sourceId?: string; sourceRevision?: string; baseRevision?: string; terminal?: "closed" | "merged" | "completed";
  assignment: string[] | null; team?: boolean; requested?: boolean; incomplete?: boolean;
  incident?: boolean; handed?: boolean; critical?: boolean; hold?: boolean; automatic?: boolean;
  run?: { startedAt: string | null; by?: string };
  blockers?: { repo: string; number: number }[]; waitingSince?: string | null; ci?: boolean;
  factoryIssue?: number; factoryMaintenance?: boolean; dependency?: boolean; draft?: boolean;
};
export type WorkFacts = ((cfg: Config, repo: string) => Promise<WorkFact[]>) & { incomplete?: boolean };

const issueFields = `
  id number title ${REVISION_FIELDS}
  labels(first: 100) { totalCount nodes { name } }
  assignees(first: 100) { totalCount nodes { login } }
  timelineItems(itemTypes: [LABELED_EVENT], last: 20) {
    nodes { ... on LabeledEvent { createdAt label { name } actor { __typename login } } }
  }
  issueDependenciesSummary { blockedBy }
  blockedBy(first: 20) { nodes { state number repository { nameWithOwner } } }
`;
const prFields = `
  id number title createdAt isDraft isCrossRepository headRefName headRefOid baseRefOid author { login }
  reviewRequests(first: 100) { totalCount nodes {
    requestedReviewer { __typename ... on User { id login } ... on Team { id } }
  } }
  timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) {
    nodes { ... on ReviewRequestedEvent {
      createdAt requestedReviewer { ... on User { id } ... on Team { id } }
    } }
  }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
`;

// Read independent connections in one query. On subsequent pages, skip
// exhausted connections. Variables hold all repository-specific values.
const sources = ["factory", "incident", "deploy", "prs"] as const;
type Source = typeof sources[number];
function overviewQuery(done: Set<Source>) {
  const page = (key: Source, filter: string) => `
    ${key}: ${key === "prs" ? "pullRequests" : "issues"}(states: OPEN, ${filter}
      first: 100, after: $${key}, orderBy: {field: CREATED_AT, direction: ASC})
      @skip(if: ${done.has(key)}) {
        totalCount pageInfo { endCursor hasNextPage }
        nodes { ${key === "prs" ? prFields : issueFields} }
      }`;
  return `query WorkspaceWork($owner: String!, $name: String!, $label: String!,
      $factory: String, $incident: String, $deploy: String, $prs: String) {
    repository(owner: $owner, name: $name) {
      nameWithOwner
      ${page("factory", "labels: [$label],")}
      ${page("incident", 'labels: ["incident"],')}
      ${page("deploy", 'labels: ["deploy-failed"],')}
      ${page("prs", "")}
    }
  }`;
}

function check(value: unknown): asserts value {
  if (!value) throw new Error("Workspace overview unavailable");
}
// Use GitHub's opaque node ID. A live job or a reused issue number alone
// cannot establish the identity behind a bookmark.
const sourceId = (id: unknown) => typeof id === "string" && id && !/\s/.test(id) ? id : undefined;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const login = (s: unknown): s is string => typeof s === "string" && GITHUB_LOGIN.test(s);
const title = (node: any) => typeof node.title === "string" ? redact(node.title).replace(/\s+/g, " ").trim().slice(0, 200) : "";
const complete = (connection: any) => Array.isArray(connection?.nodes) && connection.nodes.length === connection.totalCount;
type RequestPage = (args: string[], cfg: Config) => Promise<string>;

// A single snapshot has no scoped dependency graph. Apply the same identity,
// revision and title checks to a bookmark and a batch of contribution targets.
export function workSnapshot(node: any): WorkFact | null {
  const type = node?.__typename === "Issue" ? "issue" : node?.__typename === "PullRequest" ? "pr" : null;
  if (!type || !positive(node.number) || node.number > 2147483647 || !sourceId(node.id)) return null;
  const fact: WorkFact = { type, number: node.number, title: title(node), sourceId: node.id,
    sourceRevision: type === "issue" ? issueRevision(node) : shaOf(node.headRefOid) ?? undefined,
    ...(type === "pr" && shaOf(node.baseRefOid) && { baseRevision:shaOf(node.baseRefOid)! }),
    assignment: null, since: sourceTime(node.closedAt) };
  if (type === "issue" && node.issueDependenciesSummary?.totalBlockedBy !== 0) fact.title = "";
  if (node.state === "CLOSED") return { ...fact, terminal: "closed" };
  if (type === "pr" && node.state === "MERGED") return { ...fact, terminal: "merged", since: sourceTime(node.mergedAt) };
  return node.state === "OPEN" ? fact : null;
}

// Return null if GitHub cannot establish the complete set of labels.
export function factoryCompletion(cfg: Config, labels: any): boolean | null {
  if (!complete(labels)) return null;
  const names = labels.nodes.map((label: any) => label?.name);
  if (!names.every((name: unknown) => typeof name === "string")) return null;
  return names.includes(cfg.label) && names.includes("factory:done") &&
    names.filter((name: string) => name.startsWith("factory:")).length === 1;
}

// One selected GitHub target after scope resolution. The caller also compares
// the returned node ID with the bookmark and rechecks the current grants.
export async function historicalFact(cfg: Config, repo: string, type: "issue" | "pr", number: number,
  request: RequestPage = (args, config) => ghWithConfig(config, args)): Promise<WorkFact | null> {
  if (!REPO_NAME.test(repo) || !cfg.repos.includes(repo) || !positive(number) || number > 2147483647 ||
      (type !== "issue" && type !== "pr")) return null;
  const [owner, name] = repo.split("/");
  const kind = type === "issue" ? "Issue" : "PullRequest";
  const fields = type === "issue" ? `
    updatedAt ${REVISION_FIELDS} labels(first: 100) { totalCount nodes { name } }
    issueDependenciesSummary { totalBlockedBy }
    timelineItems(itemTypes: [LABELED_EVENT], last: 20) {
      nodes { ... on LabeledEvent { createdAt label { name } } }
    }` : "headRefOid baseRefOid mergedAt";
  const query = `query HistoricalWork($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      nameWithOwner
      issueOrPullRequest(number: $number) {
        __typename
        ... on ${kind} { id number title state closedAt ${fields} }
      }
    }
  }`;
  let result;
  try {
    result = JSON.parse(await request(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`,
      "-F", `number=${number}`, "-f", `query=${query}`], cfg));
  } catch (error) {
    // gh may surface a deleted target as a nonzero exit instead of JSON.
    if (/Could not resolve to (?:a Repository|an Issue|a PullRequest)\b/i.test(String(error))) return null;
    throw error;
  }
  if (result?.errors !== undefined) {
    check(Array.isArray(result.errors));
    if (result.errors.length && result.errors.every((e: any) => e?.type === "NOT_FOUND")) return null;
    check(!result.errors.length);
  }
  const data = result?.data?.repository;
  if (data === null) return null;
  check(typeof data?.nameWithOwner === "string" && Object.hasOwn(data, "issueOrPullRequest"));
  const node = data.issueOrPullRequest;
  if (data.nameWithOwner.toLowerCase() !== repo.toLowerCase() || node?.__typename !== kind || node.number !== number) return null;
  const fact = workSnapshot(node);
  if (!fact || fact.terminal) return fact;
  if (type !== "issue" || !factoryCompletion(cfg, node.labels)) return null;
  const done = node.timelineItems?.nodes?.findLast((e: any) => e?.label?.name === "factory:done");
  return { ...fact, terminal: "completed", stage: "done", since: sourceTime(done?.createdAt) ?? sourceTime(node.updatedAt) };
}

async function overview(cfg: Config, repo: string, request: RequestPage) {
  const [owner, name] = repo.split("/");
  const done = new Set<Source>();
  const pages = new Map(sources.map(key => [key, { cursors: new Set<string>(), seen: new Set<number>(), total: -1 }]));
  const issues = new Map<number, any>(), prs: any[] = [];
  const cursors = new Map<Source, string>();
  while (done.size < sources.length) {
    const result = JSON.parse(await request(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`,
      "-f", `label=${cfg.label}`, "-f", `query=${overviewQuery(done)}`,
      ...Array.from(cursors).flatMap(([key, cursor]) => ["-f", `${key}=${cursor}`])], cfg));
    const data = result?.data?.repository;
    check(result?.errors === undefined || (Array.isArray(result.errors) && !result.errors.length));
    check(data?.nameWithOwner?.toLowerCase() === repo.toLowerCase());
    for (const [key, page] of pages) {
      if (done.has(key)) continue;
      const connection = data[key];
      check(Array.isArray(connection?.nodes) && Number.isSafeInteger(connection.totalCount));
      if (page.total === -1) page.total = connection.totalCount;
      check(connection.totalCount === page.total && typeof connection.pageInfo?.hasNextPage === "boolean");
      for (const node of connection.nodes) {
        check(positive(node?.number) && !page.seen.has(node.number));
        page.seen.add(node.number);
        if (key === "prs") prs.push(node);
        else {
          check(complete(node.labels) && node.labels.nodes.every((l: any) => typeof l?.name === "string"));
          const expected = key === "factory" ? cfg.label : key === "incident" ? "incident" : "deploy-failed";
          check(node.labels.nodes.some((l: any) => l.name === expected));
          // A handed-over incident can appear in multiple connections.
          const existing = issues.get(node.number);
          if (existing) check(sourceId(existing.id) === sourceId(node.id));
          else issues.set(node.number, node);
        }
      }
      const { endCursor, hasNextPage } = connection.pageInfo;
      if (hasNextPage) {
        check(connection.nodes.length && page.seen.size < page.total && typeof endCursor === "string" &&
          endCursor && !page.cursors.has(endCursor));
        page.cursors.add(endCursor);
        cursors.set(key, endCursor);
      } else {
        check(page.seen.size === page.total);
        done.add(key);
        cursors.delete(key);
      }
    }
  }
  return { issues, prs };
}

// Only affirmative intake evidence counts. A later re-handover supersedes
// older board results. Never infer a delegator from author or assignment.
function delegatedBy(repo: string, n: number, start: string | null, intake: any, actions: ActionResult[], runner?: string) {
  if (!start) return;
  const at = sourceTime(intake?.createdAt);
  if (intake && (!at || at > start)) return;
  const url = `https://github.com/${repo}/issues/${n}`.toLowerCase();
  const matching = actions.filter(a => {
    const end = sourceTime(a.endedAt);
    return a.status === "done" && (a.action === "handover" || a.action === "incident")
      && typeof a.url === "string" && a.url.toLowerCase() === url && login(a.login) && end && end <= start && (!at || end >= at);
  });
  if (matching.length === 1) return matching[0].login;
  const actor = intake?.actor;
  if (!matching.length && actor?.__typename === "User" && login(actor.login) &&
      actor.login.toLowerCase() !== runner?.toLowerCase()) return actor.login;
}

type Job = Pick<Container, "repo" | "issue" | "running" | "startedAt">;
type Triage = Pick<TriageContainer, "repo" | "prs" | "running" | "startedAt">;

function issueFact(cfg: Config, repo: string, node: any, job: Job | undefined,
  history: ReturnType<typeof indexByIssue>, actions: ActionResult[], runner?: string): WorkFact {
  const { number, assignees } = node;
  const labels: { name: string }[] = node.labels.nodes;
  const names = labels.map(l => l.name);
  const handed = names.includes(cfg.label), incident = names.some(l => INCIDENT_LABELS.includes(l));
  check(!handed || names.filter(l => l.startsWith("factory:")).length <= 1);
  const raw = handed ? stageOf({ labels }) : undefined;
  const stage = raw && Object.hasOwn(LEGACY, raw) ? LEGACY[raw] : raw ?? (handed ? "new" : undefined);
  const lastLabel = (label: string) => node.timelineItems?.nodes?.findLast((event: any) => event?.label?.name === label);
  const intake = handed ? lastLabel(cfg.label) : undefined;
  const label = raw ? lastLabel("factory:" + raw) : intake ?? lastLabel("incident") ?? lastLabel("deploy-failed");
  const event = history.get(repo + "#" + number)?.events.at(-1);
  const current = event && event.to === stage ? event : undefined;
  const since = sourceTime(label?.createdAt) ?? sourceTime(current?.t);
  const known = Array.isArray(assignees?.nodes) ? assignees.nodes.filter((u: any) => login(u?.login)) : [];
  const completeAssignment = complete(assignees) && known.length === assignees.nodes.length;
  const assignment = completeAssignment || known.length ? known.map((u: any) => u.login) : null;
  const fact: WorkFact = { type: "issue", number, title: title(node), stage, since, assignment,
    sourceId: sourceId(node.id), sourceRevision: issueRevision(node) };
  if (!completeAssignment) fact.incomplete = true;
  if (incident) Object.assign(fact, { incident, handed });
  if (names.some(name => /^(?:(?:priority|severity):\s*)?critical$/i.test(name))) fact.critical = true;
  if (job) {
    const startedAt = sourceTime(job.startedAt);
    fact.run = { startedAt, by: delegatedBy(repo, number, startedAt, intake, actions, runner) };
  }

  const count = node.issueDependenciesSummary?.blockedBy;
  if (stage === "waiting" || positive(count)) {
    const blocked = new Map<string, { repo: string; number: number }>();
    for (const dep of node.blockedBy?.nodes ?? []) {
      const name = dep?.repository?.nameWithOwner;
      if (dep?.state === "OPEN" && typeof name === "string" && REPO_NAME.test(name) && positive(dep.number))
        blocked.set(name.toLowerCase() + "#" + dep.number, { repo: name, number: dep.number });
    }
    if (positive(count) && blocked.size < count) fact.title = "";
    // A prior wait can name different dependencies. Ignore it after a later label change.
    if (stage === "waiting" && current && sourceTime(current.t) && (!since || Date.parse(current.t) >= Date.parse(since) - 5000)) {
      for (const n of needsOf([current], repo, number)) blocked.set(repo.toLowerCase() + "#" + n, { repo, number: n });
    }
    fact.blockers = [...blocked.values()];
    fact.waitingSince = stage === "waiting" ? since : null;
  }
  if (handed) {
    const state = getState(cfg, repo, number);
    if (state.restoreHold) fact.hold = true;
    else if (!job && !fact.blockers && state.ready?.at) fact.waitingSince = sourceTime(state.ready.at);
    const resume = state.resume;
    if (stage === "paused" && resume && !resume.restored && !state.recoveryBlocked && sourceTime(resume.at)
        && !["model_unavailable", "uncertain_write", "credentials"].includes(resume.cause ?? "")) {
      fact.automatic = true;
      fact.waitingSince = since;
    }
    if (!job && !fact.blockers && (stage === "working" || stage === "accepting") && state.ci?.sha && !state.ci.result) {
      fact.ci = true;
      fact.waitingSince = sourceTime(state.ci.since);
    }
  }
  return fact;
}

function pullFact(cfg: Config, repo: string, node: any, triage: Triage | undefined): WorkFact | undefined {
  const { number, reviewRequests: reviews } = node;
  const reviewers = Array.isArray(reviews?.nodes) ? reviews.nodes.map((r: any) => r?.requestedReviewer) : [];
  const team = (r: any) => r?.__typename === "Team" || r?.__typename === "EnterpriseTeam";
  const users = reviewers.filter((r: any) => r?.__typename === "User" && login(r.login));
  const completeAssignment = complete(reviews) && users.length + reviewers.filter(team).length === reviewers.length;
  const assignment = completeAssignment || users.length ? users.map((u: any) => u.login) : null;
  const requested = positive(reviews?.totalCount) || reviewers.length > 0;
  const branch = node.isCrossRepository === false && /^factory\/([1-9]\d*)$/.exec(node.headRefName);
  const factoryIssue = branch && positive(Number(branch[1])) ? Number(branch[1]) : undefined;
  const factoryMaintenance = node.isCrossRepository === false && (node.headRefName === INDEX_BRANCH || isBumpBranch(node.headRefName));
  const dependency = !factoryIssue && !factoryMaintenance && isDepBot(node.author?.login);
  if (!requested && !dependency && !factoryIssue && !factoryMaintenance) return;
  // ReviewRequest itself has no timestamp. Use a matching request event or
  // show unknown rather than the PR creation date for a review wait.
  const times = reviewers.map((r: any) => r?.id && sourceTime(node.timelineItems?.nodes?.findLast(
    (e: any) => e?.requestedReviewer?.id === r.id)?.createdAt));
  const since = requested ? (completeAssignment && times.length && times.every(Boolean) ? times.sort()[0] : null) : sourceTime(node.createdAt);
  const fact: WorkFact = { type: "pr", number, title: title(node), assignment, team: reviewers.some(team), requested,
    sourceId: sourceId(node.id), sourceRevision: shaOf(node.headRefOid) ?? undefined,
    ...(shaOf(node.baseRefOid) && { baseRevision:shaOf(node.baseRefOid)! }),
    factoryIssue, factoryMaintenance, dependency, draft: node.isDraft === true, since };
  if (!completeAssignment) fact.incomplete = true;
  const state = checksOf(node).state;
  if (state === "pending") { fact.ci = true; fact.waitingSince = null; }
  if (dependency && triage) {
    const result = readTriageState(cfg, repo, number);
    if (result?.status === "running" && result.repo === repo && result.pr === number && result.sha && result.sha === node.headRefOid) {
      fact.run = { startedAt: sourceTime(triage.startedAt), by: login(result.login) ? result.login : undefined };
    }
  }
  return fact;
}

// Create one reader per overview. Share only the two live inventories and
// the event index across repositories within that request.
export function workFactsReader(request: RequestPage, containers: () => Promise<Job[]>, triages: () => Promise<Triage[]> = async () => []): WorkFacts {
  let jobs: Promise<Job[]> | undefined, triage: Promise<Triage[]> | undefined;
  let history: ReturnType<typeof indexByIssue> | undefined;
  const unavailable = () => { read.incomplete = true; return []; };
  const read: WorkFacts = async (cfg, repo) => {
    check(REPO_NAME.test(repo) && cfg.repos.includes(repo) && typeof cfg.label === "string" && cfg.label.trim());
    const [{ issues, prs }, allJobs, allTriages] = await Promise.all([
      overview(cfg, repo, request), jobs ??= containers().catch(unavailable), triage ??= triages().catch(unavailable),
    ]);
    history ??= indexByIssue(eventsAll(cfg), []);
    const active = new Map(allJobs.filter(job => job.repo === repo && job.running && positive(job.issue)).map(job => [job.issue, job]));
    const actions = active.size ? actionResults(cfg, repo) : [];
    const runner = active.size ? readRunnerState(cfg).login : undefined;
    const out: WorkFact[] = [];
    for (const node of issues.values()) {
      out.push(issueFact(cfg, repo, node, active.get(node.number), history, actions, runner));
    }
    // An issue can be closed or lose its intake label before its job exits.
    for (const [number, job] of active) if (!issues.has(number)) {
      const startedAt = sourceTime(job.startedAt);
      out.push({ type: "issue", number, assignment: null, title: "", since: startedAt,
        run: { startedAt, by: delegatedBy(repo, number, startedAt, null, actions, runner) } });
    }
    for (const node of prs) {
      const live = allTriages.find(t => t.running && t.repo === repo && t.prs.includes(node.number));
      const fact = pullFact(cfg, repo, node, live);
      if (fact) out.push(fact);
      else if (!complete(node.reviewRequests)) read.incomplete = true;
    }
    return out;
  };
  return read;
}

export const workFacts = () => workFactsReader((args, cfg) => ghWithConfig(cfg, args), listContainers, listTriageContainers);
