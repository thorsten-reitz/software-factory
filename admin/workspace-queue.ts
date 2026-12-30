// Per-request projection. No queue snapshots, actor lists or eligibility decisions
// survive the request. Only repository-level inputs are read, never item details.
import type { Config } from "../runner/config.ts";
import { registeredPr } from "./workspace-evidence.ts";
import { readPrEvidence, type PrEvidence, type PrLocator } from "../runner/pr-evidence.ts";
import type { PrSource } from "../runner/pr-source.ts";
import type { ReviewHost } from "../runner/review-findings.ts";
import { reviewSummary, scopedReviewContext } from "../runner/review-summary.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import type { ReviewProvider, ReviewListing } from "../runner/action-reviews.ts";
import { reviewRow } from "./workspace-review.ts";
import { redact } from "../runner/jobfiles.ts";
import { reachable, type Destinations } from "./workspace-actions.ts";
import type { Clarification } from "./workspace-clarification.ts";
import type { Context, LinkBuilder } from "./workspace-links.ts";
import { ATTENTION, PROGRESS } from "./board.ts";
import type { workspacePrincipal } from "./workspace-access.ts";
import { workFacts, type WorkFacts, type WorkFact } from "./workspace-work-facts.ts";
import type { contributionSources } from "./workspace-contribution-sources.ts";
import type { HandoverProvider } from "./workspace-handover.ts";
import type { sessionMetadata } from "../runner/sessions.ts";
import type { AssessmentProvider } from "./workspace-assessment.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Repository = Member["repositories"][number];
type Draft = {
  id: string; login: string; repo: string; issue?: number; title: string; updatedAt: string | null; editable: boolean;
};
export type QueueSources = {
  local?: import("../runner/local-inbox.ts").LocalReader;
  usage?: typeof import("../runner/workbench-bridge.ts").readUsage;
  installed?: import("./workspace-installed.ts").Installed;
  features?: import("./workspace-feature-scope.ts").FeatureServices;
  // Registered, read-only engineering evidence. Never infer a supervised
  // handover from a branch name, label or GitHub's aggregate CI colour.
  prEvidence?(repo: string, number: number): PrSource | undefined;
  reviewReports?(repo: string, number: number): ReviewHost | undefined;
  scenarios?(repo:string, pr:number): import("../runner/review-scenario.ts").ScenarioHost | undefined;
  measurements?(repo:string, pr:number): import("../runner/review-measurements.ts").MeasurementHost | undefined;
  specialists?(repo:string, pr:number): import("../runner/review-assessments.ts").SpecialistHost | undefined;
  scenarioPreview?(repo:string, pr:number): import("../runner/review-preview.ts").PreviewHost | undefined;
  // Capability metadata only. No credentials, receivers or agent controls.
  assistance?: import("../runner/workbench-routing.ts").AssistantCatalogue;
  // Read-only #228 plan for a notebook. The runner alone can dispatch a conversation.
  notebook?: (actor: string, project: string, revision: string) =>
    import("../runner/workbench-source-policy.ts").SourceHost | undefined;
  conversation?: import("../runner/workbench-conversation.ts").ConversationCatalogue;
  // A read-only projection of a registered plan. Never a dispatch interface.
  workbench?: import("../runner/workbench-execution.ts").WorkbenchCatalogue;
  continuation?: import("../runner/workbench-continuation.ts").ContinuationCatalogue;
  // Read-only summaries. The host verifies the current actor, exact item
  // and experiment permissions again on every listing or inspection.
  experiments?: (item: import("./workspace-document-store.ts").DocumentIdentity & { login: string; sourceRevision: string }) =>
    { id: string; label: string; summary: string; locator?: string }[];
  assessments?: AssessmentProvider;
  observeSessionRead?: Parameters<typeof sessionMetadata>[1];
  // A read-only host adapter. Live submission belongs to the work item.
  handovers?: HandoverProvider;
  contributions?: (cfg: Config, repo: string, numbers?: number[]) => ReturnType<typeof contributionSources>;
  read?: WorkFacts;
  reviews?: ReviewProvider;
  destinations?: Destinations;
  clarification?: (cfg: Config, repo: string, number: number) => Promise<Clarification | null>;
  historical?: (cfg: Config, repo: string, type: "issue" | "pr", number: number) => Promise<WorkFact | null>;
  // A future provider supplies only recent, resumable records in these repositories.
  drafts?: (login: string, repos: string[]) => Promise<Draft[]>;
};

const priority = {
  incident: 0, critical: 0, question: 1, approval: 1, failed: 2, rejected: 2, paused: 2, review: 3, update: 4,
  dependency: 5, ci: 5, queued: 5, hold: 5, running: 6, draft: 7,
};
type Reason = keyof typeof priority;
type Actor = "you" | "team" | "reviewer" | "factory" | "ci" | "other" | "operator" | "unknown";
type Group = "decisions" | "waiting" | "delegated" | "drafts";
type Assignment = "mine" | "others" | "team" | "unassigned" | "unknown";
export type WorkItem = {
  specialist?:boolean;
  baseRevision?: string;
  evidence?: PrEvidence;
  contexts: Context[]; sourceRevision: string | null; approval?: ReviewListing["kind"];
  key: string; projects: string[]; repo: string; type: "issue" | "pr" | "draft"; number: number | null;
  title: string; group: Group; reason: Reason; stage: string | null; actor: Actor;
  assignment: Assignment; assignmentSource: "assignees" | "reviewRequests" | "unknown";
  since: string | null; delegatedByMe: boolean; actions: ("answer" | "github" | "continue")[];
  url: string; blocker?: { repo: string; number: number };
};

// A historical bookmark is a locator only. Repeat the same scoped read
// as for a live PR, including the separate retained-record grant.
export function scopedPrEvidence(cfg: Config, sources: QueueSources, login: string, target: PrLocator,onDue?:()=>void) {
  const source = sources.prEvidence ? sources.prEvidence(target.repo,target.pr) : registeredPr(cfg,target.repo,target.pr);
  if (!source || source.load().dataDir !== cfg.dataDir) return;
  const evidence = readPrEvidence(source,login,target);
  if (!evidence || evidence.route === "legacy" || !sources.reviewReports) return evidence;
  let impacts: PrEvidence["impacts"];
  let due = false;
  try {
    const host = sources.reviewReports(target.repo,target.pr);
    const context = host && scopedReviewContext(source,host,login,target,evidence);
    if (context) {
      impacts = reviewSummary(context.view);
      if (onDue && impacts && !evidence.restricted) {
        const reviews = sources.specialists?.(target.repo,target.pr)?.read(login,context.scope);
        due = !!reviews && reviews.digest === fingerprint(context.view) &&
          (reviews.renewal || reviews.overview.some(r => r.topics.some(t => t.due)));
      }
    }
  } catch { /* An unavailable optional report cannot change the original checks. */ }
  // The optional reader can race a push or loss of the original PR grant.
  const latest = readPrEvidence(source,login,target);
  if (!latest || !impacts || latest.base !== impacts.base || latest.head !== impacts.head ||
      latest.project !== evidence.project || latest.issue !== evidence.issue || latest.route !== evidence.route) return latest;
  if (due && fingerprint(latest) === fingerprint(evidence)) onDue?.();
  return { ...latest, impacts };
}

export async function collectWork(cfg: Config, member: Member, sources: QueueSources, selected?: Repository) {
  // Inspecting one action needs only the already-authorised repository.
  const repos = selected ? [selected.repo] : member.repositories.map(r => r.repo);
  const read = sources.read ?? workFacts();
  const facts = new Map<string, WorkFact[]>();
  let incomplete = false;
  for (let i = 0; i < repos.length; i += 4) {
    await Promise.all(repos.slice(i, i + 4).map(async repo => {
      try {
        const rows = await read(cfg, repo);
        if (rows.some(row => row.incomplete)) incomplete = true;
        facts.set(repo, rows);
      } catch {
        // A failed repository contributes no stale rows or error text.
        incomplete = true;
      }
    }));
  }
  if (repos.length && !facts.size && (!sources.reviews || selected)) throw new Error("Queue unavailable");
  let drafts: Draft[] = [];
  if (sources.drafts) {
    try { drafts = await sources.drafts(member.login, repos); }
    catch { incomplete = true; }
  }
  const draftTarget = reachable(sources.destinations ?? {}, "draft", "draft");
  const evidence = (login: string, target: PrLocator,onDue?:()=>void) => scopedPrEvidence(cfg,sources,login,target,onDue);
  return { facts, incomplete: incomplete || !!read.incomplete, drafts, draftsAvailable: !!sources.drafts, draftTarget,
    ...((sources.prEvidence || cfg.checkEvidence) && { evidence }),
    reviews: sources.reviews };
}

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const time = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? value : null;
const issueKey = (repo: string, n: number) => repo + "/issue/" + n;

function assignmentFor(fact: WorkFact, login: string): Assignment {
  if (!fact.assignment) return "unknown";
  if (fact.assignment.some(name => same(name, login))) return "mine";
  if (fact.incomplete) return "unknown";
  if (fact.team) return "team";
  return fact.assignment.length ? "others" : "unassigned";
}

export function safeTitle(title: string, fallback: string) {
  // A title can itself cite a dependency or an actor outside this workspace.
  // Omit those references from the browser and its search index.
  if (/(?:^|[^\w])@[a-z\d-]+|github\.com\/|[\w-]+\/[\w.-]+#\d+/i.test(title)) return fallback;
  return redact(title).replace(/\s+/g, " ").trim().slice(0, 200) || fallback;
}

type Signal = Pick<WorkItem, "group" | "reason" | "actor" | "since">;

// A request describes responsibility, never authority. External actions open
// GitHub, where the existing permissions for that operation still apply.
function classify(f: WorkFact, assignment: Assignment, contributor: boolean, trusted: boolean): Signal | null {
  const since = time(f.since);
  const waiting = (reason: Reason, actor: Actor, start = time(f.waitingSince)): Signal =>
    ({ group: "waiting", reason, actor, since: start });
  const decision = (reason: Reason, eligible: boolean, actor: Actor): Signal => ({
    group: eligible ? "decisions" : "waiting", reason, since,
    actor: eligible && assignment === "mine" ? "you" : actor,
  });
  if (f.hold) return waiting("hold", "operator");
  if (f.type === "issue") {
    if (f.stage === "question") return decision("question", trusted, "team");
    if (f.stage === "failed" || f.stage === "rejected" || f.stage === "paused") {
      if (f.automatic) return waiting("paused", "factory");
      return decision(f.critical ? "critical" : f.stage, trusted, "team");
    }
    if (f.incident && !f.handed) return decision("incident", contributor, "team");
  } else {
    if (f.requested && !f.draft) return decision("review", contributor, "reviewer");
    if (!f.factoryIssue && !f.factoryMaintenance && !f.dependency && !f.requested && !f.run) return null;
  }
  if (f.blockers || f.stage === "waiting") return waiting("dependency", "other");
  if (f.ci) return waiting("ci", "ci");
  if (f.run) return { group: "delegated", reason: "running", actor: "factory", since: time(f.run.startedAt) };
  if (f.type === "pr") {
    if (f.draft) return waiting("review", "other");
    return decision(f.dependency ? "update" : "review", contributor, "reviewer");
  }
  if (f.stage === "review") return waiting("review", "unknown", since);
  if (f.stage && PROGRESS.includes(f.stage)) return waiting("queued", "factory");
  return null;
}

const rank = { decisions: 0, waiting: 1, delegated: 2, drafts: 3 };
function compare(a: WorkItem, b: WorkItem) {
  return rank[a.group] - rank[b.group] ||
    (a.group === "decisions" ? priority[a.reason] - priority[b.reason] : 0) ||
    (a.since && b.since ? (Date.parse(a.since) - Date.parse(b.since)) * (a.group === "drafts" ? -1 : 1)
      : Number(!a.since) - Number(!b.since)) ||
    a.key.localeCompare(b.key);
}

export function projectWork(member: Member, canAnswer: (repo: Repository) => boolean,
                            inputs: Awaited<ReturnType<typeof collectWork>>, linksFor: LinkBuilder, detail = false,
                            project?: string) {
  const { login, revision } = member;
  const permitted = new Map(member.repositories.map(r => [r.repo, r]));
  const rows = new Map<string, WorkItem>();
  let incomplete = inputs.incomplete;
  for (const [repo, scope] of permitted) {
    if (!detail && inputs.reviews) {
      try {
        for (const review of inputs.reviews.list(login, repo)) {
          if (review.status !== "pending") continue;
          const item = reviewRow(member, scope, review, linksFor);
          if (item) rows.set(item.key, item);
        }
      } catch { incomplete = true; }
    }
    const facts = inputs.facts.get(repo) ?? [];
    const issues = new Map(facts.filter(f => f.type === "issue").map(f => [f.number, f]));
    // A review label can persist while a factory branch is being updated.
    // Keep that job (or a hold) instead of offering a premature PR review.
    const reviews = new Set<number>();
    const specialists = new Set<number>();
    const evidence = new Map<number, PrEvidence>();
    for (const pr of facts) {
      if (!pr.factoryIssue || pr.type !== "pr") continue;
      const issue = issues.get(pr.factoryIssue);
      if (pr.sourceId && pr.sourceRevision && !pr.terminal && inputs.evidence) {
        try {
          const view = inputs.evidence(login, { repo, revision, project, issue: pr.factoryIssue, issueId: issue?.sourceId,
            pr: pr.number, sourceId: pr.sourceId, head: pr.sourceRevision },detail ? undefined : () => specialists.add(pr.number));
          if (view && scope.projects.includes(view.project)) evidence.set(pr.number, view);
        } catch { incomplete = true; }
      }
      if (issue?.hold) continue;
      const view = evidence.get(pr.number);
      if (view && view.route !== "legacy") {
        if (!pr.draft && !pr.run && !issue?.run && !issue?.blockers &&
            (!issue || issue.stage === "review" || issue.stage === "accepting")) reviews.add(pr.factoryIssue);
        continue;
      }
      if (pr.requested && !pr.draft && scope.answer ||
          issue?.stage === "review" && !issue.run && !issue.blockers && !issue.ci) reviews.add(pr.factoryIssue);
    }
    const trusted = canAnswer(scope);
    for (const f of facts) {
      // Like the operator board, represent a factory review by its PR once.
      // An in-progress factory branch by itself is not a new review request.
      // Details retain both objects so a bookmark still names the issue
      // when the list starts representing its review by the PR.
      if (!detail && f.type === "issue" && (f.stage === "review" || f.stage === "accepting" &&
          [...evidence.values()].some(e => e.issue === f.number && e.route !== "legacy")) && reviews.has(f.number)) continue;
      const pending = f.factoryIssue && issues.has(f.factoryIssue) && !reviews.has(f.factoryIssue);
      if (pending && !detail) continue;
      const assignment = assignmentFor(f, login);
      const view = f.type === "pr" ? evidence.get(f.number) : undefined;
      const waiting = view && view.route !== "legacy" && !view.review;
      let signal = classify(view?.review ? { ...f, ci: false } : f, assignment, scope.answer, trusted);
      if (pending || waiting) signal = waiting && view.next === "ci"
        ? { group: "waiting", reason: "ci", actor: "ci", since: null }
        : { group: "waiting", reason: "review", actor: "unknown", since: null };
      if (!signal) continue;
      if (f.factoryIssue && !f.requested && signal.reason === "review" && !f.draft) {
        const issue = issues.get(f.factoryIssue);
        if (issue) signal.since = time(issue.since);
      }
      const key = repo + "/" + f.type + "/" + f.number;
      const specialist = view && scope.answer && specialists.has(f.number) && !pending && !f.draft &&
        !f.hold && !f.run && (!f.baseRevision || f.baseRevision === view.base);
      if (specialist) signal = { group:"decisions",reason:"review",actor:"you",since:signal.since };
      const prior = rows.get(key);
      if (prior && rank[prior.group] <= rank[signal.group]) continue;
      const fallback = repo + "#" + f.number;
      const blockers = f.blockers?.filter(b => permitted.has(b.repo));
      const hidden = f.blockers && (!f.blockers.length || blockers?.length !== f.blockers.length);
      const blocker = signal.reason === "dependency" ? blockers?.[0] : undefined;
      const stage = f.stage && (ATTENTION.includes(f.stage) || PROGRESS.includes(f.stage)) ? f.stage : null;
      const projects = view ? [view.project] : scope.projects;
      rows.set(key, {
        key, projects, repo, type: f.type, number: f.number, stage, ...(view && { evidence: view }),
        ...(specialist && { specialist:true }),
        contexts: linksFor(projects, repo, f.type, f.number, f.sourceId), sourceRevision: f.sourceRevision ?? null,
        ...(f.type === "pr" && f.baseRevision && { baseRevision:f.baseRevision }),
        title: hidden ? fallback : safeTitle(f.title, fallback), ...signal, assignment,
        assignmentSource: assignment === "unknown" ? "unknown" : f.type === "pr" ? "reviewRequests" : "assignees",
        delegatedByMe: signal.group === "delegated" && same(f.run?.by, login),
        actions: signal.group !== "decisions" ? [] : signal.reason === "question" ? ["answer", "github"] : ["github"],
        url: "https://github.com/" + repo + (f.type === "pr" ? "/pull/" : "/issues/") + f.number,
        ...(blocker ? { blocker: { repo: blocker.repo, number: blocker.number } } : {}),
      });
    }
  }

  for (const d of inputs.drafts) {
    const scope = permitted.get(d.repo);
    if (!scope?.answer || !d.editable || !same(d.login, login) || !/^[\w-]+$/.test(d.id)) continue;
    const key = d.issue ? issueKey(d.repo, d.issue) : d.repo + "/draft/" + d.id;
    if (rows.has(key)) continue;
    rows.set(key, {
      key, projects: scope.projects, repo: d.repo, type: "draft", number: d.issue ?? null,
      contexts: linksFor(scope.projects, d.repo, "draft", d.issue ?? null, JSON.stringify([login.toLowerCase(), d.id])), sourceRevision: time(d.updatedAt),
      title: safeTitle(d.title, d.id), group: "drafts", reason: "draft", stage: null, actor: "you",
      assignment: "unknown", assignmentSource: "unknown", since: time(d.updatedAt), delegatedByMe: false,
      actions: inputs.draftTarget && time(d.updatedAt) ? ["continue"] : [],
      url: inputs.draftTarget && time(d.updatedAt) ? "/workspace/drafts/" + d.id : "",
    });
  }
  return {
    login, revision, projects: member.memberships.map(({ id, name }) => ({ id, name })),
    items: [...rows.values()].sort(compare), incomplete, draftsAvailable: inputs.draftsAvailable,
  };
}

// Historical records never enter the actionable list or reuse a previous role.
export function historicalItem(scope: Repository, fact: WorkFact, linksFor: LinkBuilder) {
  const { type, number, sourceId, terminal, sourceRevision } = fact;
  const { repo, projects } = scope;
  const fallback = repo + "#" + number;
  return {
    key: repo + "/" + type + "/" + number, projects, repo, type, number,
    title: fact.blockers ? fallback : safeTitle(fact.title, fallback),
    stage: fact.stage === "done" ? "done" : null,
    group: "history", reason: terminal ?? "open", actor: "none", since: time(fact.since),
    assignment: "unknown", assignmentSource: "unknown", delegatedByMe: false,
    actions: ["github"], url: "https://github.com/" + repo + (type === "pr" ? "/pull/" : "/issues/") + number,
    contexts: linksFor(projects, repo, type, number, sourceId), sourceRevision: sourceRevision ?? null,
    ...(type === "pr" && fact.baseRevision && { baseRevision:fact.baseRevision }),
  };
}
