import { eligible, type Plan, type ReviewRule } from "./action-reviews.ts";
import type { ActionFacts, ActionHost } from "./security-actions.ts";
import type { PolicyScope, resolvePolicy } from "./security-policy.ts";
import { fingerprint } from "./security-action-events.ts";
import { validHandling, type resolveProvenance } from "./security-provenance.ts";
import { digest } from "./security-manifest.ts";
import { GITHUB_LOGIN } from "./issues.ts";

type Inputs = {
  host: ActionHost; key: string; facts: ActionFacts; rule: ReviewRule;
  scope: PolicyScope; sources: ReturnType<typeof resolveProvenance>; policies: ReturnType<typeof resolvePolicy>[];
  review: Set<string>; redactionBinding?: string; deadline: number; now: number;
  policy: unknown; evidence: string; control: unknown; sourceGrants: string[];
};

const valid = (s: string) => typeof s === "string" && !!s.trim() && s.length <= 256;
const block = (reason: string) => ({ reason });

// Signed disclosure requirements remain byte-specific. Only the configured
// owner-review procedure may be discharged here. Access certification,
// machine checks, missing inputs and prohibitions have no approval path.
export function prepareReview(input: Inputs): { reason: string } | { plan: Plan } {
  const { host, key, facts, rule, scope, sources, policies, review, redactionBinding, now } = input;
  const { record: r, target, root, phase, inventory, limits, workflow, argumentRoot } = facts;
  const expiresAt = Math.min(rule.expiresAt, input.deadline);
  if (!Number.isSafeInteger(rule.expiresAt) || expiresAt <= now) return block("expired");
  if (!valid(rule.revision) || !Array.isArray(rule.exclusions) || !rule.exclusions.every(valid) ||
      rule.require !== undefined && !["exact", "session", "redaction"].includes(rule.require) ||
      rule.preparer !== undefined && !GITHUB_LOGIN.test(rule.preparer) ||
      rule.resubmission !== undefined && !valid(rule.resubmission) ||
      target && (!target.visibility || !valid(target.visibility))) return block("unavailable");
  const projects = new Set<string>();
  let maxAge = Infinity;
  for (const p of policies) {
    const max = p.constraints.maxApprovalMinutes;
    if (max !== undefined) maxAge = Math.min(maxAge, max * 60000);
    for (const check of p.checks) {
      if (check.verified) continue;
      if (check.kind !== "manual-review" || check.action !== "send" || check.reviewerRole !== "owner" ||
          !rule.disclosures?.some(m => m.id === check.measure.id && m.revision === check.measure.revision))
        return block("verification");
      for (const id of check.unverified) projects.add(id);
      const age = check.validity.maxAgeMinutes;
      if (age !== undefined) maxAge = Math.min(maxAge, age * 60000);
    }
  }
  if (review.has("publication") || rule.require) for (const p of scope.projects) projects.add(p.id);
  if (!projects.size || !sources.refs.length || maxAge <= 0) return block("verification");
  const all = [...projects].sort();
  const kind = review.size ? "exact" : rule.require!;
  const row = host.lineage(r).lookup(root);
  if (!row) return block("source-unavailable");
  if (kind === "redaction") {
    if (!redactionBinding || r.operation !== "edit-offline" || !r.initiator.user || !rule.preparer ||
        row.kind !== "redaction" || !row.inputs.length || !rule.redaction ||
        !validHandling(rule.redaction) || !rule.redaction.categories.length) return block("verification");
  } else if (rule.redaction || rule.require === "redaction") return block("verification");

  // Session consent covers exactly one operation and one audience. It can
  // vary a generated prompt, never its pinned contributors or tool arguments.
  let refs = sources.refs;
  if (kind === "session") {
    if (!r.initiator.user || !["model", "tool-read"].includes(r.operation) ||
        r.operation === "model" && (row.kind !== "prompt" || !row.inputs.length))
      return block("unsupported");
    if (r.operation === "model") refs = refs.filter(ref => ref.id !== root.id || ref.revision !== root.revision);
  }
  const { payload, args, request, correlation, attempt, ...actors } = r;
  const binding = {
    format: "factory-review/v1", kind, actors, all, target, phase, inventory, limits, workflow,
    policy: input.policy, sourceGrants: input.sourceGrants, rule, expiresAt, maxAge: Number.isFinite(maxAge) ? maxAge : undefined,
    control: input.control, deployment: host.load().agentExecution?.deployment, installation: host.load().agentExecution?.target,
    argumentRoot, args: args && digest(args), refs, handling: sources.handling, view: sources.view, redactionBinding,
    ...(kind === "session" ? { template: { id: row.id, authority: row.authority, handling: row.handling,
      kind: row.kind, artifact: row.artifact, inputs: row.inputs } } :
      { root, payload: digest(payload), evidence: input.evidence }),
  };
  const plan: Plan = {
    key, kind, scope: fingerprint(binding), projects: all, record: r, rule, refs, visibility: target?.visibility,
    handling: sources.handling, expiresAt, maxAge, redactionBinding,
  };
  // An impossible quorum must never produce a futile task.
  for (const id of all) {
    const owners = scope.projects.find(p => p.id === id)?.owners;
    if (!owners?.some(reader => eligible(host, plan, id, reader))) return block("authority");
  }
  return { plan };
}
