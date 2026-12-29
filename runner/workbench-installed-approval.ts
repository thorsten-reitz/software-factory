// Host-only intake. A reviewed profile is not itself an approval. Bind one
// independent owner decision per linked project and exact deployment. Adding
// another deployment never rewrites an existing session's authority.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { appendReceipt, hasReceipt, inspectHistory } from "./action-history.ts";
import { registerSession } from "./agent-limits.ts";
import { blobOf } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import { recordFossAccess } from "./foss-access.ts";
import { fossReady, installedAssistanceRevision } from "./foss-assistance.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { validHandling } from "./security-provenance.ts";
import { issueScope } from "./security-work-item.ts";
import type { Subject } from "./workbench-conversation.ts";
import type { registeredSummary } from "./workbench-registration.ts";
import type { SessionTask } from "./workbench-session.ts";
import { validSessionLimits } from "./workbench-session-plan.ts";
import { sourceContent } from "./workbench-source-content.ts";
import type { SourcePin } from "./workbench-source-policy.ts";
import { validItem } from "./workbench-source-selection.ts";

type Target = ReturnType<typeof registeredSummary>;
export type InstalledProfile = {
  version: 1; rule: typeof installedAssistanceRevision; binding: string; members: string[];
  item: Omit<Subject["item"], "revision" | "type"> & { type: "issue" };
  grantRevision: string; allowQuestions: true; questionClass: "public" | "synthetic"; review: "routine" | "exact";
  resources: { pin: SourcePin; text: string }[]; registrations: Target[];
  limits: SessionTask["limits"]; expiresAt: number;
};
const service = fingerprint("installed-assistant-review/v1");
const sha = (n: string) => typeof n === "string" && /^[a-f0-9]{64}$/.test(n);
const exact = (v: object, keys: string[]) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export function requireApproval(ok: unknown): asserts ok {
  if (!ok) throw Error("Assistance approval unavailable");
}

export function sourceDocument(pin: SourcePin, text: string) {
  const bytes = Buffer.from(text);
  return pin.kind === "file" ? { kind: pin.kind, path: pin.path, mode: pin.mode, bytes } :
    { kind: pin.kind, number: pin.number, bytes };
}

function validate(profile: InstalledProfile) {
  const { item, resources, registrations, members } = profile;
  requireApproval(exact(profile, ["version", "rule", "binding", "item", "grantRevision", "members", "registrations",
    "review", "allowQuestions", "questionClass", "resources", "limits", "expiresAt"]) &&
    profile.version === 1 && profile.rule === installedAssistanceRevision && profile.allowQuestions === true &&
    ["public", "synthetic"].includes(profile.questionClass) && ["routine", "exact"].includes(profile.review) &&
    Array.isArray(members) && members.length > 0 && members.length <= 512 &&
    members.every(login => typeof login === "string" && GITHUB_LOGIN.test(login) && login === login.toLowerCase()) &&
    new Set(members).size === members.length && validSessionLimits(profile.limits) &&
    Number.isSafeInteger(profile.expiresAt) && profile.expiresAt <= 8640000000000000 &&
    sha(profile.grantRevision) && item.type === "issue" && !Object.hasOwn(item, "revision") &&
    validItem({ ...item, revision: fingerprint(item) }) && Array.isArray(resources) && resources.length &&
    resources.length <= 64 && new Set(resources.map(r => r.pin.id)).size === resources.length &&
    Array.isArray(registrations) && registrations.length && registrations.length <= 8 &&
    registrations.every(r => sha(r.catalogue.revision)) &&
    new Set(registrations.map(r => r.catalogue.revision)).size === registrations.length);
  const identities = new Set<string>();
  for (const resource of resources) {
    const { pin, text } = resource;
    const identity = fingerprint([pin.kind, pin.kind === "issue" ? pin.number : pin.path]);
    requireApproval(exact(resource, ["pin", "text"]) && !identities.has(identity) &&
      !pin.watch && pin.repo === item.repo && pin.repoId === item.repoId && pin.project === item.project &&
      pin.generation === item.generation && (pin.kind === "file" || pin.kind === "issue") &&
      validHandling(pin.handling) && pin.handling.categories.length && !pin.handling.obligations.length &&
      pin.handling.categories.every(c => c === "public" || c === "synthetic") &&
      Array.isArray(pin.uses) && ["read", "search", "cite", "model"].every(k => pin.uses.some(use => use === k)) &&
      typeof text === "string" && text.isWellFormed() && sourceContent(sourceDocument(pin, text)).digest === pin.digest &&
      (pin.kind !== "file" || pin.sourceId === blobOf(Buffer.from(text))));
    identities.add(identity);
  }
}

function policyFor(cfg: Config, profile: InstalledProfile, now: number) {
  const { revision, map } = activeWorkspace(cfg);
  const { item, binding } = profile;
  const generations = projectGenerations(cfg, revision);
  const scope = issueScope(map, revision, item.repo, item.number);
  requireApproval(revision === binding && generations.get(item.project) === item.generation &&
    scope.projects.some(p => p.id === item.project));
  const data = localPolicy(cfg, { now: () => now })(scope, "review-access");
  const policies = (["review-access", "send"] as const).map(action =>
    resolvePolicy(scope, action, data, cfg.securityProfiles));
  requireApproval(policies.every(fossReady));
  return { scope, generations, policy: policies.map(p => p.policyRevision) };
}

function ownerCanReview(cfg: Config, login: string, project: string, profile: InstalledProfile) {
  const owner = workspacePrincipal(cfg, login);
  return owner?.revision === profile.binding && owner.memberships.some(m => m.id === project && m.role === "owner") &&
    owner.repositories.some(g => g.repo === profile.item.repo && g.projects.includes(project) && g.answer);
}

export function profileReview(cfg: Config, reviewer: string, project: string, profile: InstalledProfile, now = Date.now()) {
  requireApproval(ownerCanReview(cfg, reviewer, project, profile));
  const context = policyFor(cfg, profile, now);
  const revision = fingerprint([profile, project, reviewer, context.policy]);
  return { ...context, revision };
}

const key = (profile: InstalledProfile, target: Target, policy: string[]) =>
  fingerprint([service, policy, { ...profile, registrations: [target] }]);
const revoked = (approval: string) => fingerprint(["revoke", approval]);
export const catalogueSession = (approval: string, actor: string) => fingerprint([service, approval, actor]);

// Called by the restricted sudo command after resolving the Unix account,
// never by a workspace request, the assistant's polling loop or a model.
export function decideInstalledProfile(snapshot: Config, reviewer: string, project: string, profile: InstalledProfile,
    choice: "pass-access" | "fail-access" | "adopt" | "revoke", now = Date.now(), confirmation?: string) {
  const cfg = currentConfig(snapshot);
  const { scope, generations, policy, revision } = profileReview(cfg, reviewer, project, profile, now);
  requireApproval(["pass-access", "fail-access", "adopt", "revoke"].includes(choice) &&
    (confirmation === undefined || confirmation === revision));
  const { item, binding, grantRevision } = profile;
  const { repo, number } = item;
  if (choice === "pass-access" || choice === "fail-access") {
    // A failed ACL review can still withdraw authority for a damaged profile.
    if (choice === "pass-access") validate(profile);
    return recordFossAccess(cfg, reviewer, { project, generation: generations.get(project)!, repo,
      bindingRevision: binding, grantRevision, reference: fingerprint([service, project, repo, binding, grantRevision, choice]),
      result: choice === "pass-access" ? "passed" : "failed" }, now);
  }
  const revoke = choice === "revoke";
  if (!revoke) {
    validate(profile);
    requireApproval(now < profile.expiresAt);
  }
  for (const target of profile.registrations) {
    const approval = key(profile, target, policy);
    const actor = fingerprint(reviewer.toLowerCase());
    const request = revoke ? revoked(approval) : fingerprint(["adopt", approval, project]);
    if (!revoke) {
      requireApproval(!hasReceipt(cfg, revoked(approval)));
      for (const owner of profile.members)
        registerSession(cfg, { session: catalogueSession(approval, owner), repo, issue: number, owner });
    }
    const descriptor = fingerprint([approval, project, choice, actor]);
    appendReceipt(cfg, {
      item: approval, projects: scope.projects.map(p => fingerprint(p.id)), scope: fingerprint(project),
      policy: fingerprint(profile.rule), at: now, kind: revoke ? "restricted" : "approved",
      reason: revoke ? "revoked" : "approved", operation: "control", actor, reviewer: actor, service,
      request, correlation: approval, attempt: request, evidence: fingerprint([binding, grantRevision]),
      target: fingerprint(target), descriptor,
    }, request, descriptor);
  }
}

export function installedApproval(cfg: Config, profile: InstalledProfile, target: Target, now: number) {
  validate(profile);
  requireApproval(now < profile.expiresAt && profile.registrations.some(r => fingerprint(r) === fingerprint(target)));
  const { scope, policy } = policyFor(cfg, profile, now);
  const approval = key(profile, target, policy);
  requireApproval(!hasReceipt(cfg, revoked(approval)));
  const history = inspectHistory(cfg, approval, now);
  const owners = scope.projects.map(project => {
    const request = fingerprint(["adopt", approval, project.id]);
    const decision = history.rows.find(r => r.request === request && r.service === service &&
      r.kind === "approved" && r.at <= now && r.policy === fingerprint(profile.rule));
    const reviewer = project.owners.find(login => fingerprint(login.toLowerCase()) === decision?.reviewer);
    requireApproval(reviewer && ownerCanReview(cfg, reviewer, project.id, profile));
    return { project: project.id, reviewer };
  });
  return { approval, owners };
}
