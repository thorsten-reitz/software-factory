// Publication is a separate host decision for every effect. Neither a
// builder verdict nor a previous publication receipt grants permission.
import { SECRET_SCAN_CHECK } from "./build-check.ts";
import { permittedChange } from "./candidate-verification.ts";
import { checkoutAuthority, type CheckoutHost } from "./checkout-scope.ts";
import type { Decision, EngineeringHost, GateInput, Observation } from "./engineering-contract.ts";
import { recordingReportApproval } from "./engineering-gates.ts";
import type { Lease } from "./pickup-scope.ts";
import type { PublicationEffect } from "./publication-effects.ts";
import { disclosureAuthority, type DisclosurePolicy } from "./report-authority.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";

export type PublicationPolicy = DisclosurePolicy<PublicationEffect> & {
  decide(effect: PublicationEffect, input: GateInput): Decision | undefined;
};
const destinations = { commit: "local-git", push: "github-branch", create: "github-pulls", update: "github-pulls" };

export function publicationAuthority(host: CheckoutHost, lease: Lease, policy: PublicationPolicy,
    effect: PublicationEffect, checks: Observation[]) {
  try {
    const { kind, issue, destination, tree, head, changes, audience } = effect;
    const { execution } = lease, payload = fingerprint(effect);
    if (execution.phase !== "build" || fingerprint(execution) !== fingerprint(effect.execution) ||
        !Object.hasOwn(destinations, kind) || destinations[kind] !== destination) return;
    const a = checkoutAuthority(host, lease);
    if (!a?.profile.build || fingerprint(a.origin.issue) !== fingerprint(issue) ||
        a.origin.specification.commit !== effect.base || host.pickup.handover.producer?.audience !== audience) return;
    const { cfg, actor, origin, profile } = a;
    const revision = kind === "commit" ? tree : head;
    const change = { origin, candidate: { tree, ...(kind !== "commit" && { commit: head }) } };
    if (kind === "commit" || kind === "push") {
      if (!effect.metadata || !changes || !permittedChange(changes, profile.edits)) return;
    } else if (changes || effect.metadata || !effect.title || !effect.body) return;
    const files = Object.entries(changes ?? {}).map(([path, text]) => ({
      path, digest: digest(text), commit: revision, original: profile.files.find(f => f.path === path)!.source,
    }));
    if (kind === "create" || kind === "update") {
      const { path, commit } = origin.specification;
      const original = profile.files.find(f => f.path === path)!.source;
      files.push({ path, commit, digest: original.fingerprint, original });
    }

    // #246 supplies the tree observations before committing and the
    // repeated checks against the local commit for every subsequent step.
    const expected = [SECRET_SCAN_CHECK, ...a.profile.build.checks.map(c => c.name)];
    if (expected.length < 2 || checks.length !== expected.length || !expected.every((name, i) => {
      const { check } = checks[i];
      return check.control === name && check.kind === (i ? "test" : "secret-scan") &&
        check.producer === "engineering-verifier" && check.revision === revision &&
        check.attempt === execution.attempt && fingerprint(check.execution) === fingerprint(execution) &&
        fingerprint(checks[i].change) === fingerprint(change);
    })) return;
    const gate: EngineeringHost = {
      load: () => cfg, actor, visible: () => false,
      current: () => ({ change, execution, actor: origin.actor, policy: origin.policy, effect: payload,
        builder: "engineering-worker", checks: checks.map(o => o.check) }),
      original: check => checks.find(o => o.check.control === check.control) ?? "missing",
      decide(input) {
        // No exclusions of mandatory local checks. The #243 gate verifies
        // each original receipt, expiry and scope independently.
        const decision = policy.decide(structuredClone(effect), input);
        if (decision?.rules.every(r => "required" in r && r.required)) return decision;
      },
    };
    const approval = recordingReportApproval(gate, change, execution, payload);
    if (approval) return disclosureAuthority(host, lease, a, policy, effect, approval, kind, revision, files);
  } catch { return; }
}
