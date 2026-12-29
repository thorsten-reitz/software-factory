import type { ArtefactDecision, RolloutInput } from "./artefact-contract.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";

export const hash = (v:unknown):v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export const digest = (v:unknown):v is string => typeof v === "string" && /^sha256:[a-f0-9]{64}$/.test(v);
export const identifier = (v:unknown):v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(v);
export const time = (at:number) => Number.isSafeInteger(at) && at > 0 && at <= Date.now();
export const login = (v:unknown):v is string => typeof v === "string" && GITHUB_LOGIN.test(v);

type Effect = Pick<RolloutInput,"operation"|"subject"|"digest"|"environment"|"target"|"actor"|"policy"|"previous">;
export function rolloutBinding(q:Effect) {
  return fingerprint(["artefact-effect/v1",q.operation,q.subject,q.digest,q.environment,
    q.target,q.actor,q.policy,q.previous ?? null]);
}

export function approved(q:Effect & Pick<RolloutInput,"approval"|"approvers">, at = Date.now()) {
  const a = q.approval;
  return !!a && hash(a.id) && a.approved === true && a.binding === rolloutBinding(q) &&
    time(a.at) && a.at <= at && Number.isSafeInteger(a.expiresAt) && a.expiresAt > at &&
    login(a.login) && login(q.actor) && a.login.toLowerCase() !== q.actor.toLowerCase() &&
    q.approvers.some(user => login(user) && user.toLowerCase() === a.login.toLowerCase());
}

// Authorization and observation are separate. An observer can report a
// deployment without being able to approve, run or prevent a rollout.
export function rolloutDecision(q:RolloutInput):ArtefactDecision {
  const issuedAt = Date.now(), scope = rolloutBinding(q), reasons:string[] = [];
  if (!["deploy","rollback"].includes(q.operation) || !["staging","production"].includes(q.environment) ||
      !identifier(q.target) || !hash(q.subject) || !digest(q.digest) || !hash(q.policy) ||
      !hash(q.evidence) || q.previous !== undefined && !hash(q.previous) ||
      q.operation === "rollback" && !q.previous) reasons.push("subject");
  if (q.eligible !== true || !Number.isSafeInteger(q.expiresAt) || q.expiresAt <= issuedAt) reasons.push("evidence");
  if (!approved(q)) reasons.push("approval");
  if (q.coverage !== "enforced") reasons.push("enforcement");
  const expiresAt = reasons.length ? issuedAt + 1000 :
    Math.min(issuedAt + 60000,q.expiresAt,q.approval!.expiresAt);
  return { format:"factory-artefact-decision/v1",operation:q.operation,subject:q.subject,scope,
    policy:q.policy,evidence:fingerprint([q.evidence,q.approval,q.approvers]),issuedAt,expiresAt,
    outcome:reasons.length ? "hold" : "allow",reasons,coverage:q.coverage };
}
