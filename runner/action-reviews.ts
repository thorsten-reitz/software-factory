// Private host proposals. The browser can request one decision on a rebuilt
// projection. It never supplies a target, reviewer, policy, payload or grant.
import { decisionCurrent, decisionExpired, reviewReceipt } from "./action-lifecycle.ts";
import { digest } from "./security-manifest.ts";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { actionJournal, fingerprint } from "./security-action-events.ts";
import { reviewStore, type Resolution, type ReviewRequest, type ReviewRow } from "./action-review-store.ts";
import type { ActionHost, ActionRecord } from "./security-actions.ts";
import { policyWorkItem } from "./security-work-item.ts";
import type { Handling, SourceRef } from "./security-provenance.ts";

export type ReviewState = "pending" | "submitted" | "approved" | "refused" | "expired" |
  "stale" | "blocked" | "unknown" | "confirmed";
export type ReviewListing = Pick<ReviewRequest, "id" | "project" | "kind" | "at"> & {
  issue: number; status: ReviewState;
};
export type ReviewView = ReviewListing & {
  repo: string; expiresAt: number; evaluatedAt: number; principal: string; service: string;
  operation: string; provider?: string; model?: string; tool?: string;
  destination?: string; audience?: string; visibility?: string;
  exclusions: string[]; obligations: string[]; categories: string[];
  sources: { id: string; revision: string }[];
  payload?: string; payloadEncoding?: "base64"; digest?: string;
  parameters?: string; parametersEncoding?: "base64"; session?: string;
  preparer?: string; redaction?: Handling; audiences?: string[]; destinations?: string[];
  reviewers: string[]; projects: string[]; reference?: string;
};
export type ReviewProvider = {
  list: (reader: string, repo: string) => ReviewListing[];
  detail: (reader: string, repo: string, issue: number, id: string) => ReviewView | undefined;
  submit: (reader: string, repo: string, issue: number, id: string, reference: string,
           choice: "approve" | "refuse") => boolean;
};

// Only the trusted policy adapter can opt into a session scope or propose a
// separate redacted version. An ordinary request may require no human input.
export type ReviewRule = {
  revision: string; expiresAt: number; exclusions: string[];
  require?: ReviewRequest["kind"]; independent?: boolean; preparer?: string;
  // Explicitly supported owner disclosure checks. Other TOMs stay blocked.
  disclosures?: { id: string; revision: number }[];
  redaction?: Handling; resubmission?: string;
};
export type ReviewAuthority = {
  rule: (record: ActionRecord) => ReviewRule;
  inspect: (reader: string, record: ActionRecord) => boolean;
};

export type Plan = {
  scope: string; kind: ReviewRequest["kind"]; key: string;
  projects: string[]; record: ActionRecord; rule: ReviewRule;
  refs: SourceRef[]; handling: Handling; visibility?: string;
  expiresAt: number; maxAge: number; redactionBinding?: string;
};
export const itemId = (r: ActionRecord) => fingerprint(policyWorkItem(r.repo, "issue", r.issue));
const decisionId = (p: Plan, project: string) => fingerprint(["decision/v1", p.scope, project]);
const locator = (key: string) => fingerprint(["review-key/v1", key]);
const reference = (row: ReviewRow, reader: string) => fingerprint([row.request, reader.toLowerCase()]);

// Shared separation check. A delivery decision never supplies an action grant.
export function independentReviewer(reader: string, initiator: string, service: string, preparer?: string) {
  return ![initiator, service, preparer].some(name => name?.toLowerCase() === reader.toLowerCase());
}

export function eligible(host: ActionHost, plan: Plan, project: string, reader: string) {
  const r = plan.record, login = reader.toLowerCase();
  const member = workspacePrincipal(host.load(), reader);
  if (!member || member.revision !== r.binding ||
      !member.memberships.some(m => m.id === project && m.role === "owner") ||
      !member.repositories.some(m => m.repo === r.repo && m.projects.includes(project))) return false;
  if ((plan.kind === "redaction" || plan.rule.independent !== false) &&
      !independentReviewer(login, r.initiator.user, r.service, plan.rule.preparer)) return false;
  return host.review?.inspect(reader, r) === true && plan.refs.every(ref => host.visible(reader, ref) === true);
}

function matches(row: ReviewRow, p: Plan) {
  const r = row.request;
  return r.scope === p.scope && r.id === decisionId(p, r.project) && p.projects.includes(r.project) &&
    r.kind === p.kind && r.item === itemId(p.record) && r.expiresAt === Math.min(p.expiresAt, r.at + p.maxAge);
}

// Requests are only created by the host on dispatch, never by viewing My Work.
// Different locators for the same scope share the first immutable decision.
export function requestReview(host: ActionHost, p: Plan) {
  const store = reviewStore(host.load().dataDir), at = host.now();
  for (const project of p.projects) {
    const id = decisionId(p, project);
    const existing = store.read(id);
    if (existing) {
      if (!matches(existing, p)) throw Error("Invalid review binding");
      continue;
    }
    try {
      store.create({ id, scope: p.scope, item: itemId(p.record), locator: locator(p.key),
        project, kind: p.kind, at, expiresAt: Math.min(p.expiresAt, at + p.maxAge) });
    } catch (error) {
      // Another runner may have won with a different locator or timestamp.
      const winner = store.read(id);
      if (!winner || !matches(winner, p)) throw error;
    }
  }
}

function stateOf(host: ActionHost, p: Plan, row: ReviewRow, now: number): ReviewState {
  if (!matches(row, p) || now < row.request.at || !decisionCurrent(host.load(), row)) return "stale";
  if (row.result?.status === "refused") return "refused";
  if (now >= row.request.expiresAt || decisionExpired(host.load(), row)) return "expired";
  if (!row.submission) return "pending";
  if (row.submission.at > now || row.result && row.result.at > now ||
      row.submission.reference !== reference(row, row.submission.actor) ||
      !eligible(host, p, row.request.project, row.submission.actor)) return "stale";
  return row.result?.status ?? "submitted";
}

// Only the host dispatch and the desk worker publish expiry. Reading an
// item never creates an event or reactivates an expired decision.
function expire(host: ActionHost, row: ReviewRow, at: number) {
  if (at >= row.request.expiresAt && (!row.result || row.result.status === "approved"))
    reviewReceipt(host.load(), row, at);
}
export function expireReviews(host: ActionHost, key: string) {
  const handle = locator(key), at = host.now();
  for (const row of reviewStore(host.load().dataDir).list())
    if (row.request.locator === handle) expire(host, row, at);
}

// Called for every operation, including the last check *under* the existing
// effect claim. The final descriptor pins all contributing decisions.
export function reviewGrant(host: ActionHost, p: Plan) {
  const store = reviewStore(host.load().dataDir), now = host.now();
  const decisions: ReviewRow[] = [];
  let deadline = p.expiresAt;
  for (const project of p.projects) {
    const row = store.read(decisionId(p, project));
    if (!row) continue;
    const state = stateOf(host, p, row, now);
    if (state === "expired" || state === "refused" || state === "stale") return { reason: state, deadline };
    deadline = Math.min(deadline, row.request.expiresAt);
    if (state === "approved") decisions.push(row);
  }
  return { grant: decisions.length === p.projects.length ? fingerprint(decisions) : undefined, deadline };
}

function recordedState(host: ActionHost, p: Plan, row: ReviewRow): ReviewState {
  const state = stateOf(host, p, row, host.now());
  // A session approval and the outcomes of its many calls are independent.
  if (p.kind !== "exact" || !row.result || row.result.status !== "approved") return state;
  const cfg = host.load();
  const request = reviewStore(cfg.dataDir).claimed(p.scope);
  if (!request) return state;
  const events = actionJournal(cfg, host.now).resolved(row.request.item)
    .filter(e => e.request === request && e.approval === p.scope);
  const attempts = events.filter(e => e.type === "attempt");
  const outcomes = events.filter(e => e.type === "outcome");
  if (attempts.length !== 1 || outcomes.length !== 1) return "unknown";
  const [attempt] = attempts, [result] = outcomes;
  const same = events.filter(e => e.decision === attempt.decision);
  if (same.length !== 3 || !attempt.grant || result.decision !== attempt.decision ||
      !same.some(e => e.type === "decision" && e.status === "allow") ||
      !same.every(e => e.grant === attempt.grant && e.descriptor === attempt.descriptor)) return "unknown";
  return result.result === "stopped" ? "stale" :
    result.result === "observed" || result.result === "changed" ? "confirmed" : "unknown";
}

function content(bytes: Uint8Array) {
  const raw = Buffer.from(bytes);
  const value = raw.toString("utf8");
  // Do not silently replace invalid bytes, bidi controls or invisible text.
  if (!Buffer.from(value).equals(raw) || /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(value))
    return { text: raw.toString("base64"), encoding: "base64" as const };
  return { text: value };
}

function project(host: ActionHost, p: Plan, row: ReviewRow, reader: string): ReviewView | undefined {
  const { id, kind, project, at, expiresAt } = row.request;
  if (!eligible(host, p, project, reader)) return;
  const r = p.record;
  let status = recordedState(host, p, row);
  const overall = reviewGrant(host, p);
  if (overall.reason && !["confirmed", "unknown"].includes(status)) status = overall.reason;
  const store = reviewStore(host.load().dataDir);
  const reviewers = p.projects.flatMap(name => {
    const other = store.read(decisionId(p, name));
    return other && stateOf(host, p, other, host.now()) === "approved" ? [other.submission!.actor] : [];
  });
  const parameters = r.args && content(r.args);
  const bytes = kind === "session" ? undefined : content(r.payload);
  return {
    id, kind, project, at, expiresAt, status, evaluatedAt: host.now(), issue: r.issue, repo: r.repo,
    principal: r.initiator.user ?? r.initiator.job!, service: r.service, operation: r.operation,
    provider: r.provider, model: r.model, tool: r.tool, destination: r.destination,
    audience: r.audience, visibility: p.visibility, exclusions: p.rule.exclusions,
    preparer: p.rule.preparer, redaction: p.rule.redaction,
    ...(kind === "redaction" && { audiences: p.handling.audiences, destinations: p.handling.destinations }),
    obligations: p.handling.obligations, categories: p.handling.categories,
    sources: p.refs.map(({ id, revision }) => ({ id, revision })), reviewers, projects: p.projects,
    ...(bytes ? { payload: bytes.text, payloadEncoding: bytes.encoding, digest: digest(r.payload) } :
      { session: fingerprint(r.session).slice(0, 16) }),
    ...(parameters && { parameters: parameters.text, parametersEncoding: parameters.encoding }),
    ...(status === "pending" && { reference: reference(row, reader) }),
  };
}

type Snapshot = { plan?: Plan; summary: { status: string; reasons: string[] } };

// A host registers its own operation locators. Nothing on disk is sufficient
// to reconstruct a payload or choose a receiver. Never take a locator from a
// form, and never resolve an orphan using a different work item.
export function reviewDesk(host: ActionHost, keys: string[], rebuild: (key: string) => Snapshot) {
  const index = new Map(keys.map(key => [locator(key), key]));
  const store = () => reviewStore(host.load().dataDir);
  function resolve(row: ReviewRow) {
    const key = index.get(row.request.locator);
    if (!key) return;
    const snap = rebuild(key);
    return { key, ...snap, plan: snap.plan && matches(row, snap.plan) ? snap.plan : undefined };
  }
  function detail(reader: string, repo: string, issue: number, id: string): ReviewView | undefined {
    const row = store().read(id);
    if (!row || row.request.item !== fingerprint(policyWorkItem(repo, "issue", issue))) return;
    const snap = resolve(row);
    if (!snap) return;
    if (snap.plan) return project(host, snap.plan, row, reader);
    // A changed scope may be reported without displaying replacement bytes.
    const member = workspacePrincipal(host.load(), reader), r = host.lookup(snap.key).record;
    const { project: name, at, kind, expiresAt } = row.request;
    if (r.repo !== repo || r.issue !== issue || !member?.memberships.some(m => m.id === name && m.role === "owner") ||
        !member.repositories.some(g => g.repo === repo && g.projects.includes(name)) || !host.review?.inspect(reader, r)) return;
    const evaluatedAt = host.now();
    const status = evaluatedAt >= expiresAt ? "expired" : snap.summary.status === "deny" &&
      !snap.summary.reasons.some(code => ["source-changed", "changed", "audience"].includes(code)) ? "blocked" : "stale";
    return { id, repo, issue, project: name, kind, at, expiresAt, evaluatedAt, status,
      principal: "", service: "", operation: "", exclusions: [], obligations: [], categories: [],
      sources: [], reviewers: [], projects: [] };
  }
  const provider: ReviewProvider = {
    list(reader, repo) {
      const items: ReviewListing[] = [];
      for (const row of store().list()) {
        const { project, id, kind, at, locator: handle } = row.request;
        const key = index.get(handle);
        if (!key) continue;
        const r = host.lookup(key).record;
        if (r.repo !== repo || itemId(r) !== row.request.item) continue;
        const view = detail(reader, repo, r.issue, id);
        if (view) items.push({ id, project, issue: r.issue, kind, at, status: view.status });
      }
      return items;
    },
    detail,
    submit(reader, repo, issue, id, ref, choice) {
      if (choice !== "approve" && choice !== "refuse") return false;
      const view = detail(reader, repo, issue, id);
      if (!view?.reference || view.reference !== ref || view.status !== "pending") return false;
      return store().submit(id, { actor: reader, reference: ref, choice, at: host.now() });
    },
  };
  function process() {
    for (const row of store().list()) {
      if (!index.has(row.request.locator)) continue;
      const cfg = host.load(), s = row.submission;
      const snap = s && !row.result ? resolve(row) : undefined;
      const at = host.now();
      expire(host, row, at);
      if (!s || row.result) continue;
      const valid = snap?.plan && stateOf(host, snap.plan, row, at) === "submitted" &&
        snap.summary.status === "review";
      const result: Resolution = { at, submission: fingerprint(s),
        status: !valid ? "stale" : s.choice === "approve" ? "approved" : "refused" };
      // An interrupted or restored decision cannot turn a consumed
      // submission into a second approval. The independent record wins.
      if (valid && !reviewReceipt(cfg, row, at, result)) continue;
      reviewStore(cfg.dataDir).resolve(row.request.id, result);
    }
  }
  const submitted = () => store().list().some(row =>
    index.has(row.request.locator) && row.submission && !row.result);
  return { provider, process, submitted };
}
