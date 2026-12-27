// Controls share the same protected item timeline as dispatched actions.
// An observation can outlive its action receipt. In that case use only the
// operational binding, never reconstruct deleted inputs from live source data.
import { activeWorkspace } from "../admin/workspace-store.ts";
import { appendReceipt, hasReceipt, inspectHistory, type Receipt } from "./action-history.ts";
import type { Resolution, ReviewRow } from "./action-review-store.ts";
import type { Config } from "./config.ts";
import type { EffectClaim, EffectProof } from "./execution-effects.ts";
import type { Hold, Run } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";

export function linkedProjects(cfg: Config, repo: string, project: string) {
  const linked = activeWorkspace(cfg).map.projects
    .filter(p => p.repositories.some(r => r.toLowerCase() === repo.toLowerCase())).map(p => p.id);
  return [...new Set([project, ...linked])].map(fingerprint).sort();
}

function previous(cfg: Config, item: string, at: number) {
  const history = inspectHistory(cfg, item, at);
  if (history.status === "damaged" || history.status === "unavailable") throw Error("Protected history unavailable");
  return history.rows;
}

// Copy only the already verified references that describe this action.
// No payload, source locator, account, or reviewer-supplied text enters a receipt.
function binding(r: Receipt) {
  const { item, projects, operation, actor, service, correlation, attempt, request, policy, scope, descriptor,
    target, audience, rule, parent, session, grant, source, payload, approval, mandate, run } = r;
  return { item, projects, operation, actor, service, correlation, attempt, request, policy, scope, descriptor,
    target, audience, rule, parent, session, grant, source, payload, approval, mandate, run };
}

const decisionKey = (id: string) => fingerprint(["review-decision/v1", id]);
const expiryKey = (id: string) => fingerprint(["review-expiry/v1", id]);
export function decisionExpired(cfg: Config, row: ReviewRow) {
  return hasReceipt(cfg, expiryKey(row.request.id));
}
export function decisionCurrent(cfg: Config, row: ReviewRow) {
  const key = decisionKey(row.request.id);
  if (!row.result) return !hasReceipt(cfg, key);
  return row.result.status === "stale" || hasReceipt(cfg, key, fingerprint(row));
}

export function reviewReceipt(cfg: Config, row: ReviewRow, at: number, result?: Resolution) {
  const kind = result?.status ?? "expired";
  if (kind === "stale") return false;
  const { request, submission } = row;
  const id = request.id;
  if (kind === "expired" && decisionExpired(cfg, row)) return false;
  const prior = previous(cfg, request.item, at).find(e => e.approval === request.scope &&
    (e.kind === "review" || (kind === "expired" && e.kind === "approved")));
  // An expiry is a separate fact. Approval and refusal compete for the
  // same exclusive decision even when an older review folder is restored.
  const once = kind === "expired" ? expiryKey(id) : decisionKey(id);
  const reviewer = submission && fingerprint(submission.actor.toLowerCase());
  const evidence = fingerprint([id, request.expiresAt, submission, kind]);
  if (!prior && kind !== "expired") throw Error("Unverified review request");
  return appendReceipt(cfg, {
    ...(prior ? binding(prior) : {
      operation: "control", item: request.item, projects: [],
      actor: fingerprint("review-expiry"), service: fingerprint("review-desk"), scope: request.scope,
      correlation: id, request: id, attempt: id, policy: request.scope, descriptor: request.scope,
      approval: request.scope,
    }),
    kind, at: kind === "expired" ? request.expiresAt : at, reason: kind, reviewer, evidence,
  }, once, result && fingerprint({ ...row, result }));
}

const restrictionKey = (review: string) => fingerprint(["limit/v1", review]);
export function restrictionRecorded(cfg: Config, review: string) {
  return hasReceipt(cfg, restrictionKey(review));
}
export function limitReceipt(cfg: Config, item: string, descriptor: string, review: string, owner: string, at: number) {
  const prior = previous(cfg, item, at).find(e => e.kind === "dispatch" && e.descriptor === descriptor);
  if (!prior) throw Error("Unverified restriction");
  appendReceipt(cfg, { ...binding(prior), at, kind: "restricted", reason: "session-limit",
    reviewer: fingerprint(owner.toLowerCase()), evidence: review }, restrictionKey(review));
}

function control(run: Run) {
  return {
    operation: "control", item: run.item, projects: run.authority?.projects ?? [],
    actor: run.authority?.actor ?? run.principal, service: run.authority?.service ?? fingerprint("execution-runner"),
    mandate: run.authority?.mandate, parent: run.previous, session: run.session, correlation: run.correlation,
    request: run.id, run: run.id, attempt: run.attempt, policy: fingerprint(run.steps.map(s => s.basis)),
    scope: run.registration, descriptor: run.plan,
  };
}

const runKey = (run: Run, kind: "cancelled" | "blocked") =>
  fingerprint(["execution/v1", kind === "cancelled" ? run.session : run.id, kind]);

export function witnessedHold(cfg: Config, run: Run) {
  return hasReceipt(cfg, runKey(run, "cancelled")) || hasReceipt(cfg, runKey(run, "blocked"));
}

export function runReceipt(cfg: Config, run: Run, reason: Hold | "cancelled", at: number, reviewer?: string) {
  const kind = reason === "cancelled" ? "cancelled" : "blocked";
  const once = runKey(run, kind);
  if (!hasReceipt(cfg, once)) appendReceipt(cfg, { ...control(run), at, kind, reason, reviewer,
    evidence: fingerprint([run.id, kind, reason, reviewer, at]) }, once);
}

// The ledger calls this only after validating a terminal destination proof
// against the outstanding attempt. The independent fence must accept that
// same proof before the local cache can reopen an absent step.
export function observationReceipt(cfg: Config, run: Run, step: Run["steps"][number], claim: EffectClaim,
                                   proof: EffectProof, at: number) {
  const prior = previous(cfg, run.item, at).find(e => e.kind === "dispatch" &&
    e.effect === claim.effect && e.request === claim.request && e.attempt === claim.attempt);
  const once = fingerprint(["observation/v1", claim]), result = fingerprint(proof);
  const created = appendReceipt(cfg, {
    ...(prior ? binding(prior) : control(run)),
    operation: step.operation, kind: "reconciled", reason: proof.result, at, result, evidence: proof.evidence,
    effect: claim.effect, attempt: claim.attempt, request: claim.request,
  }, once, result);
  if (created) return;
  // Even after retention only the identical, independently witnessed proof
  // can repair a crash between publication and the local ledger update.
  if (!hasReceipt(cfg, once, result)) throw Error("Unverified observation");
}
