// Host-only. The package is a separately reviewed projection of the #137
// brief. Never project the plan itself, a transcript, a source record or
// the reviewer's evidence. A Workbench grant cannot populate this reader.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { specificationPin } from "../admin/workspace-handover.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { checkPath, excludedPath } from "./archive-files.ts";
import { permittedChange } from "./candidate-verification.ts";
import { deploymentEligibility, withSourceScopes, type DeploymentTarget } from "./deployment-eligibility.ts";
import { validDeploymentTarget } from "./deployment-facts.ts";
import { fossEngineeringInputs } from "./engineering-eligibility.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { validLocalReturn } from "./local-return.ts";
import { selection, type PickupHost } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import type { Evidence } from "./security-evidence.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { resolveProvenance, type SourceRef } from "./security-provenance.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { credentialFree } from "./workbench-credential-check.ts";

export type LocalBrief = {
  format: "factory-local-brief/v1"; repo: string; issue: number; base: string; branch: string; spec: string;
  objective: string; context: string[]; acceptance: string[]; decisions: string[]; verification: string[];
  exclusions: string[]; edits: string[];
};
export type LocalRoute = {
  device: string; runtime: "claude-code"; provider: "anthropic"; model: string; deployment: string;
  account: "personal-subscription"; destinations: string[];
};
export type LocalReview = {
  actor: string; brief: LocalBrief; route: LocalRoute; deviceApproved: boolean; serviceApproved: boolean;
  // Opaque revisions for the reviewed device/CLI/deployment configuration
  // and personal account choice. Neither is derived from sign-in material.
  registration: string; accountRevision: string; expires: number; source: SourceRef; evidence: Evidence[];
};
export type LocalBriefHost = { pickup: PickupHost; review(actor: string): LocalReview | undefined };
type Result = {
  ok: true; origin: EngineeringOrigin; brief: LocalBrief; route: LocalRoute;
  digest: string; confirmation: string; policy: string; expires: number;
} | { ok: false; reason: "access" | "stale" | "source" | "device" | "service" | "policy" | "unavailable" };

const exact = (value: object, fields: string[]) => !!value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));

// Defence in depth after owner review. Check raw strings before quoting,
// including instructions, aliases and paths, then check the composed bytes.
function clean(s: string) {
  return typeof s === "string" && s.isWellFormed() && !!s.trim() && Buffer.byteLength(s) <= 4096 &&
    !/[\p{Cc}\p{Cf}]/u.test(s) &&
    !/(?:secret|credential|password|token|private|hidden|transcript|cookie|api[-_ ]?key|login[-_ ]?state|\.claude)/i.test(s) &&
    credentialFree(Buffer.from(s));
}
const list = (v: string[], empty = false) => Array.isArray(v) && v.length <= 128 &&
  (empty || v.length > 0) && Object.keys(v).length === v.length && [...v].every(clean);

function validBrief(b: LocalBrief, origin: EngineeringOrigin, defaultBranch: string) {
  if (!exact(b, ["format", "repo", "issue", "base", "branch", "spec", "objective", "context", "acceptance",
      "decisions", "verification", "exclusions", "edits"]) || b.format !== "factory-local-brief/v1" ||
      b.repo !== origin.issue.repo || b.issue !== origin.issue.number || b.base !== origin.specification.commit ||
      b.spec !== origin.specification.path || b.branch === defaultBranch ||
      ![b.repo, b.branch, b.spec, b.objective].every(clean) ||
      !validLocalReturn({ ref: "branch:" + b.branch, commit: b.base }) ||
      ![b.context, b.acceptance, b.verification, b.exclusions, b.edits].every(v => list(v)) ||
      !list(b.decisions, true) || new Set(b.edits).size !== b.edits.length ||
      b.verification.some(command => /[;&|$<>\x60]/.test(command))) return false;
  for (const path of b.edits) {
    checkPath(path);
    if (excludedPath(path) || /(^|\/)\./.test(path) || !permittedChange({ [path]: "" }, b.edits)) return false;
  }
  const bytes = Buffer.from(canonicalJSON(b));
  return bytes.length <= 64 * 1024 && credentialFree(bytes);
}

// Access review binds every recipient to the complete route.
export function localInputs(review: Omit<LocalReview, "evidence">, handover: string, destination: string) {
  const { actor, brief, route, registration, accountRevision, source, expires } = review;
  return {
    operation: "engineering", destination, audience: destination === route.device ? "local-contributor" : "anthropic",
    provider: route.provider, model: route.model, sourceRevision: brief.base, payloadDigest: fingerprint(brief),
    resource: brief.repo, grantRevision: fingerprint(["local-access/v1", handover, actor, route, destination,
      registration, accountRevision, source, expires]),
  };
}

export function localTarget(review: LocalReview): DeploymentTarget {
  const { route, registration, accountRevision } = review;
  return {
    operation: "engineering", registration, runtime: route.runtime,
    provider: route.provider, model: route.model, deploymentId: route.deployment, account: route.account,
    accountRevision, destination: route.destinations[0], audience: "anthropic",
    tools: [route.device, ...route.destinations.slice(1)],
  };
}

export function localBrief(host: LocalBriefHost, actor: string): Result {
  try {
    const { pickup } = host, { handover } = pickup;
    const plan = handover.resolve();
    if (!plan) return { ok: false, reason: "stale" };
    // Re-open the confirmed reservation as its original principal. Check
    // the actual recipient separately, including the shared project scope.
    const item = selection({ ...pickup, handover: { ...handover, resolve: () => plan } });
    if (!item || item.reason) return { ok: false, reason: item?.reason === "policy" ? "policy" : "stale" };
    const { cfg, origin, decision } = item;
    const { project, projects, generation, specification, issue: { repo, number } } = origin;
    if (specificationPin(plan.ref) !== specification.pin || plan.head !== specification.commit)
      return { ok: false, reason: "stale" };
    const member = workspacePrincipal(cfg, actor);
    const { map, revision } = activeWorkspace(cfg);
    if (member?.revision !== revision || actor !== actor.toLowerCase() || pickup.visible(actor) !== true ||
        !member.repositories.some(r => r.repo === repo && r.answer && r.projects.includes(project)))
      return { ok: false, reason: "access" };
    const review = structuredClone(host.review(actor));
    if (!review || review.actor !== actor) return { ok: false, reason: "access" };
    const { brief, route, registration, accountRevision, source, evidence } = review;
    const now = Date.now();
    if (!Number.isSafeInteger(review.expires) || review.expires <= now) return { ok: false, reason: "stale" };
    if (review.deviceApproved !== true || !clean(route.device)) return { ok: false, reason: "device" };
    if (review.serviceApproved !== true || !exact(route, ["device", "runtime", "provider", "model", "deployment",
        "account", "destinations"]) || route.runtime !== "claude-code" || route.account !== "personal-subscription" ||
        route.provider !== "anthropic" || !clean(route.model) || !route.model.startsWith("claude-") ||
        !clean(route.deployment) || !list(route.destinations) || !validDeploymentTarget(localTarget(review)))
      return { ok: false, reason: "service" };

    if (!validBrief(brief, origin, plan.defaultBranch) || source.fingerprint !== fingerprint(brief))
      return { ok: false, reason: "source" };
    const reader = handover.sources.provenance({ login: actor, repo, project, projects, generation });
    const lineage = resolveProvenance({ ...reader, scope: { repo, issue: specification.work, projects }, refs: [source] });
    const { handling, refs } = lineage;
    if (lineage.status !== "allow" || !fossEngineeringInputs(handling) || reader.lookup(source)?.kind !== "export" ||
        ![plan.ref.source, plan.outgoing].every(pin => refs.some(r => r.recordDigest === pin.recordDigest)) ||
        lineage.view.sources.some(s => !["source", "excerpt", "summary", "copy", "export"].includes(s.kind)))
      return { ok: false, reason: "source" };

    const scope = issueScope(map, revision, repo, number);
    const scopes = [...withSourceScopes(scope, refs),
      { ...scope, workItem: policyWorkItem(repo, "specification", specification.work) }];
    const placement = deploymentEligibility(cfg, scopes, localTarget(review), now, handling.deploymentRules);
    // Direct sign-in cannot enforce a mandatory placement, even when a
    // similarly named supervised receiver has approved facts.
    if (!placement.allowed || placement.revision) return { ok: false, reason: "policy" };

    const lookup = localPolicy(cfg, { now: () => now });
    const policies = [];
    let expires = Math.min(decision.validUntil, review.expires);
    for (const destination of [route.device, ...route.destinations]) {
      const device = destination === route.device;
      const inputs = localInputs(review, origin.handover, destination);
      if (!handling.destinations.includes(destination) || !handling.audiences.includes(inputs.audience))
        return { ok: false, reason: device ? "device" : "service" };
      for (const action of ["send", "review-access"] as const) {
        const data = { ...lookup(scope, action), author: actor, inputs, evidence };
        const result = resolvePolicy(scope, action, data, cfg.securityProfiles, false,
          { usesModel: !device, usesTool: false });
        if (!result.ready || result.mode !== "foss" || result.checks.some(c => c.kind !== "manual-review"))
          return { ok: false, reason: "policy" };
        policies.push(result.policyRevision);
        for (const check of result.checks) for (const record of check.records)
          expires = Math.min(expires, record.expiresAt ?? Infinity);
      }
    }
    if (expires <= Date.now()) return { ok: false, reason: "stale" };
    const digest = fingerprint(brief), policy = fingerprint([origin.policy, policies, revision]);
    const confirmation = fingerprint(["local-brief/v1", origin, decision, actor, digest, policy, route,
      registration, accountRevision, handling, refs, evidence, expires]);
    return { ok: true, origin, brief, route, digest, confirmation, policy, expires };
  } catch { return { ok: false, reason: "unavailable" }; }
}
