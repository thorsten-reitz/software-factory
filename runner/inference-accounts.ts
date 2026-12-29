// Private host policy. A billing decision never grants a source, tool, model
// or deployment permission. Only the trusted host supplies the observed scope.
import { isAbsolute } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { repositoryProjects } from "../admin/workspace-map.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { resolveMandate, validExecution, type AgentJob } from "./agent-mandates.ts";
import { regular } from "./archive-files.ts";
import { currentConfig, REPO_NAME, type Config } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { deploymentId as id } from "./model-deployment-contract.ts";
import { fingerprint } from "./security-action-storage.ts";
import { credentialFree } from "./workbench-credential-check.ts";
import { assistanceStatus } from "./workbench-routing.ts";
import { validSessionLimits, type SessionTask } from "./workbench-session-plan.ts";

export type AccountTarget = {
  deploymentId: string; registration: string; deployment: "staging" | "production"; target: string;
  provider: string; model: string; destination: string; audience: string;
};
export type InferenceAccount = AccountTarget & {
  id: string; label: string; owner: { kind: "personal" | "project" | "organisation"; id: string };
  version: string; repo: string; projects: string[]; members: string[]; mandates: string[];
  validFrom: number; expiresAt: number; revoked: boolean; exhausted: boolean;
};
export type AccountPolicy = { version: 1; personalKeysAllowed: string[]; accounts: InferenceAccount[] };
export type AccountScope = AccountTarget & {
  binding: string; repo: string; project: string; issue: number; itemRevision: string;
  limits: SessionTask["limits"]; expiresAt: number; actor: string; job?: AgentJob;
};
export type AccountSubmission = { revision: string; session: string; request: string; consent: boolean };
const targetKeys = ["deploymentId", "registration", "deployment", "target", "provider", "model",
  "destination", "audience"] as const;
const exact = (v: object, keys: string[]) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const login = (v: string) => typeof v === "string" && GITHUB_LOGIN.test(v) && v === v.toLowerCase();
const project = (v: string) => typeof v === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(v);
const digest = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const time = (v: number) => Number.isSafeInteger(v) && v > 0 && v <= 8640000000000000;
const list = (v: string[], valid: (s: string) => boolean) => Array.isArray(v) && v.length <= 512 &&
  [...v].every(valid) && new Set(v).size === v.length;

function valid(a: InferenceAccount) {
  return exact(a, [...targetKeys, "id", "label", "owner", "version", "repo", "projects", "members",
    "mandates", "validFrom", "expiresAt", "revoked", "exhausted"]) &&
    [a.id, a.deploymentId, a.model, a.target, a.audience].every(id) && digest(a.registration) &&
    (a.deployment === "staging" || a.deployment === "production") &&
    (a.provider === "anthropic" && a.destination === "anthropic-messages" ||
      a.provider === "ionos" && a.model === "mistral-small-24b" && a.destination === "ionos-chat" &&
      a.owner?.kind !== "personal" && a.mandates?.length === 0) &&
    typeof a.label === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,79}$/u.test(a.label) &&
    digest(a.version) && typeof a.repo === "string" && REPO_NAME.test(a.repo) &&
    list(a.projects, project) && a.projects.length > 0 && list(a.members, login) && list(a.mandates, digest) &&
    time(a.validFrom) && time(a.expiresAt) && a.validFrom < a.expiresAt &&
    typeof a.revoked === "boolean" && typeof a.exhausted === "boolean" && exact(a.owner, ["kind", "id"]) &&
    (a.owner.kind === "personal" ? login(a.owner.id) && a.members.length === 1 && a.members[0] === a.owner.id &&
      !a.mandates.length : (a.owner.kind === "project" || a.owner.kind === "organisation") && id(a.owner.id));
}

function validPolicy(p: AccountPolicy) {
  return exact(p, ["version", "personalKeysAllowed", "accounts"]) && p.version === 1 &&
    list(p.personalKeysAllowed, project) && Array.isArray(p.accounts) && p.accounts.length <= 512 &&
    [...p.accounts].every(valid) && new Set(p.accounts.map(a => a.id)).size === p.accounts.length &&
    credentialFree(Buffer.from(JSON.stringify(p)));
}

export function readAccounts(file: string): AccountPolicy {
  try {
    if (isAbsolute(file)) {
      const p = JSON.parse(regular(file, 512 * 1024, true).data.toString("utf8"));
      if (validPolicy(p)) return p;
    }
  } catch { /* Never echo a filename, parser excerpt or policy value. */ }
  throw Error("Inference accounts unavailable");
}

// Rebuild the offer on every call. Any change to the reviewed grant, actual
// receiver, workspace, limits, issue revision or initiator changes the pin.
export function accountOffer(snapshot: Config, policy: AccountPolicy, scope: AccountScope, accountId: string, now: number) {
  try {
    const cfg = currentConfig(snapshot), env = cfg.agentExecution;
    // The IONOS pilot uses a bound shared service credential. It does not
    // require or enable the optional personal Anthropic vault service.
    const ionos = scope.provider === "ionos";
    if ((!ionos && cfg.admin?.inferenceCredentials !== true) || cfg.admin?.workspace?.enabled !== true ||
        !validPolicy(policy) || !time(now) || !time(scope.expiresAt) || now >= scope.expiresAt ||
        !exact(scope, [...targetKeys, "binding", "repo", "project", "issue", "itemRevision", "limits",
          "expiresAt", "actor", ...(scope.job ? ["job"] : [])]) ||
        !Number.isSafeInteger(scope.issue) || scope.issue < 1 || !digest(scope.itemRevision) ||
        !validSessionLimits(scope.limits)) return;
    const account = policy.accounts.find(a => a.id === accountId);
    if (!account || account.revoked || account.exhausted || account.validFrom > now || now >= account.expiresAt ||
        account.repo !== scope.repo || !cfg.repos.includes(scope.repo) || targetKeys.some(k => account[k] !== scope[k])) return;
    const { map, revision } = activeWorkspace(cfg);
    const projects = repositoryProjects(map, scope.repo);
    if (ionos && (scope.job || (account.owner.kind === "organisation" ?
      account.owner.id !== map.organisation.id : !projects.includes(account.owner.id)))) return;
    if (revision !== scope.binding || !projects.includes(scope.project) ||
        account.projects.length !== projects.length || !projects.every(p => account.projects.includes(p))) return;

    let expiresAt = Math.min(scope.expiresAt, account.expiresAt);
    let delegation: string | null = null;
    const { actor, job } = scope;
    if (job) {
      if (account.owner.kind === "personal" || !env || !validExecution(env) || env.deployment !== scope.deployment ||
          env.target !== scope.target || actor !== job.service || job.repo !== scope.repo ||
          job.deployment !== env.deployment || job.target !== env.target ||
          !exact(job, ["service", "job", "trigger", "repo", "projects", "deployment", "target", "session"])) return;
      const mandate = resolveMandate(env.mandates, job, now);
      if (!mandate || projects.length !== job.projects.length || !projects.every(p => job.projects.includes(p)) ||
          !mandate.operations.includes("model") || !mandate.models.includes(scope.provider + "/" + scope.model) ||
          !mandate.destinations.includes(scope.destination) || !mandate.audiences.includes(scope.audience)) return;
      delegation = fingerprint(mandate);
      if (!account.mandates.includes(delegation)) return;
      expiresAt = Math.min(expiresAt, mandate.expiresAt);
    } else {
      if (!login(actor) || !account.members.includes(actor)) return;
      const member = workspacePrincipal(cfg, actor);
      if (member?.revision !== revision || !member.repositories.some(r => r.repo === scope.repo && r.answer)) return;
      const { deployment, target, provider, model, destination, audience, registration } = account;
      const status = assistanceStatus(cfg, () => ({ version: 1, deployment, target, provider, model,
        revision: registration, routes: { model: { destination, audience } } }), { member, project: scope.project });
      if (status.mode !== "live") return;
      if (account.owner.kind === "personal" && (actor !== account.owner.id ||
          !projects.every(p => policy.personalKeysAllowed.includes(p)))) return;
    }
    return { account: structuredClone(account), expiresAt,
      revision: fingerprint(["inference-account/v1", account, scope, delegation, expiresAt]) };
  } catch { return; }
}

// Only after accepting the exact Workbench change. This pin detects replay
// against a different request or session. It is not a proof of identity.
export function accountSubmission(offerRevision: string, session: string, request: string, consent: boolean): AccountSubmission {
  const revision = fingerprint(["inference-approval/v1", offerRevision, session, request, consent]);
  return { revision, session, request, consent };
}

// The caller pins this reference alongside the approved submission and
// compares it on every dispatch. Never look up a substitute by owner or label.
export function resolveAccount(cfg: Config, policy: AccountPolicy, scope: AccountScope, accountId: string,
    submission: AccountSubmission, now: number) {
  const offer = accountOffer(cfg, policy, scope, accountId, now);
  if (!offer || !exact(submission, ["revision", "session", "request", "consent"]) ||
      !id(submission.session) || !digest(submission.request) ||
      submission.consent !== (offer.account.owner.kind === "personal") ||
      (scope.job && scope.job.session !== submission.session)) return;
  const { session, request, consent } = submission;
  if (submission.revision !== accountSubmission(offer.revision, session, request, consent).revision) return;
  const { id: account, owner, version } = offer.account;
  return { id: account, owner, version, expiresAt: offer.expiresAt,
    reference: fingerprint(["inference-submission/v1", submission]) };
}
