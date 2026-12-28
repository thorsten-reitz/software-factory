// The recorder only accepts reviewed host output. The event transport has
// no operation for supplying sources, reviewers, controls or destinations.
import { activeWorkspace } from "../admin/workspace-store.ts";
import { checkoutAuthority, fileId, type CheckoutHost } from "./checkout-scope.ts";
import type { EngineeringHost } from "./engineering-contract.ts";
import { recordingReportApproval } from "./engineering-gates.ts";
import { fossReady } from "./foss-assistance.ts";
import type { Lease } from "./pickup-scope.ts";
import type { ReportEffect } from "./report-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Evidence } from "./security-evidence.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { resolveProvenance, sourceRef, type CurrentSource, type ProvenanceRecord } from "./security-provenance.ts";
import { issueScope } from "./security-work-item.ts";

export type ReportPolicy = {
  gate(effect: ReportEffect): EngineeringHost | undefined;
  // The first source covers the complete envelope. All its contributors,
  // including the original bytes of a linked file, must be present.
  review(effect: ReportEffect): { sources: ProvenanceRecord[]; disclosure: Evidence[] } | undefined;
  current(source: ProvenanceRecord): CurrentSource | undefined;
};

const destinations = { comment: "github-issues", question: "github-issues", label: "github-issues",
  "pr-comment": "github-pulls", board: "github-board" } as const;

export function reportAuthority(host: CheckoutHost, lease: Lease, policy: ReportPolicy, effect: ReportEffect) {
  try {
    const { issue, pr, attachment, destination, audience } = effect;
    const { repo, number, repoId } = issue, payload = fingerprint(effect);
    if (!Object.hasOwn(destinations, effect.kind) || destination !== destinations[effect.kind] ||
        effect.kind === "pr-comment" && !pr || fingerprint(effect.execution) !== fingerprint(lease.execution)) return;
    const gate = policy.gate(structuredClone(effect));
    const a = checkoutAuthority(host, lease);
    if (!a || !gate || gate.actor !== a.actor || fingerprint(a.origin.issue) !== fingerprint(issue) ||
        host.pickup.handover.producer?.audience !== audience) return;
    const { cfg, origin, revision, profile: { grantRevision } } = a;
    const { projects, specification, actor } = origin;
    const approval = recordingReportApproval({ ...gate, load: () => cfg }, { origin, pr }, lease.execution, payload);
    if (!approval) return;
    const review = structuredClone(policy.review(structuredClone(effect)));
    if (!review || !review.sources.length || review.sources.length > 256) return;
    const { sources, disclosure } = review, [root] = sources;
    const sourceRevision = pr?.head ?? specification.commit;
    if (root.fingerprint !== payload || root.revision !== sourceRevision ||
        sources.some(s => s.artifact !== undefined || s.kind === "session")) return;
    const provenance = resolveProvenance({
      refs: [sourceRef(root)], scope: { repo, issue: number, projects }, audience, destination,
      lookup: ref => sources.find(s => s.id === ref.id && s.revision === ref.revision),
      current: row => policy.current(structuredClone(row)),
    });
    const { categories, obligations } = provenance.handling;
    if (provenance.status !== "allow" || provenance.refs.length !== sources.length || !categories.length ||
        categories.some(c => c !== "public" && c !== "synthetic") || obligations.length) return;
    if (attachment && !provenance.refs.some(ref => ref.id === fileId(repoId, attachment.path) &&
        ref.revision === attachment.commit && ref.fingerprint === attachment.digest)) return;

    // Refresh the running pickup, shared grants and handover after the
    // decision provider returned. Resolve both policies at the point of use.
    const live = checkoutAuthority(host, lease);
    if (!live || live.worker !== a.worker || live.revision !== revision || live.cfg.dataDir !== cfg.dataDir ||
        fingerprint(live.origin) !== fingerprint(origin) || live.actor !== a.actor ||
        host.pickup.handover.producer?.audience !== audience) return;
    const scope = issueScope(activeWorkspace(live.cfg).map, revision, repo, number);
    const inputs = { operation: "report", payloadDigest: payload, sourceRevision, destination, audience,
      resource: repo, grantRevision };
    const required = ["operation", "sourceRevision", "payloadDigest", "destination", "audience"];
    if (!disclosure.length || disclosure.some(r => r.measure.id !== "FOSS-DISCLOSURE" ||
        r.measure.revision !== 1 || required.some(k => !Object.hasOwn(r.inputs, k)) || Object.keys(r.inputs).some(k =>
          !Object.hasOwn(inputs, k) || r.inputs[k] !== inputs[k as keyof typeof inputs]))) return;
    const data = { ...localPolicy(live.cfg)(scope, "send"), author: a.actor, inputs,
      evidence: [...live.access, ...disclosure] };
    const decisions = (["send", "review-access"] as const).map(action =>
      resolvePolicy(scope, action, data, live.cfg.securityProfiles, false, { usesModel: false, usesTool: false }));
    const now = Date.now();
    if (decisions.some(d => !fossReady(d) || !d.ready ||
        d.checks.some(c => c.records.some(r => r.expiresAt !== undefined && r.expiresAt <= now))) ||
        now >= Math.min(live.until, approval.expiresAt)) return;
    return { payload, actor, policy: fingerprint(decisions.map(d => d.policyRevision)),
      evidence: fingerprint([data.evidence, approval.digest, provenance.refs, provenance.handling]),
      scope: fingerprint([origin, lease.execution, a.worker, revision, grantRevision, effect.identity, destination, audience]) };
  } catch { return; }
}
