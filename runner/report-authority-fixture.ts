// Offline #247 review service. Seed an original #243 phase observation
// before reporting. A recording cannot authorise a live transition.
import { registerSession } from "./agent-limits.ts";
import { checkoutAuthority, fileId, type CheckoutHost } from "./checkout-scope.ts";
import type { Change, EngineeringHost, Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import type { Lease } from "./pickup-scope.ts";
import type { ReportPolicy } from "./report-authority.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef, type Handling } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";

export function reportPolicyFixture(host: CheckoutHost, lease: Lease, pr?: Change["pr"]) {
  const a = checkoutAuthority(host, lease, false);
  if (!a) throw Error("Fixture checkout unavailable");
  const { cfg, origin, revision, actor, worker } = a;
  const { issue: { repo, number, repoId }, projects } = origin;
  const { execution } = lease, change = structuredClone({ origin, pr });
  // Rehearse the #245 host registration without invoking the job.
  registerSession(cfg, { session: execution.session, repo, issue: number, owner: actor });
  const at = Date.now(), expiresAt = at + 3600000;
  const sourceRevision = pr?.head ?? origin.specification.commit;
  const controls = { disclosure: true, source: true, allow: true, expired: false, audience: "public",
    restricted: false, evidence: true, enforced: true, stale: false, attachmentContent: "Public road example." };
  const check = { control: "phase", kind: "check" as const, producer: "phase-recorder", source: worker,
    execution, attempt: execution.attempt, run: fingerprint([execution, change]), revision: sourceRevision };
  const observation: Observation = { format: "factory-engineering-observation/v1", change, check,
    startedAt: at, observedAt: at, expiresAt, result: "success", raw: "PRIVATE_PHASE",
    original: fingerprint([check, change]) };
  const gate = (effect: string): EngineeringHost => ({
    load: () => cfg, actor, visible: () => false, original: () => controls.evidence ? observation : "withdrawn",
    current: () => ({ change, execution, actor: origin.actor, builder: "engineering-worker",
      policy: origin.policy, checks: [check], effect }),
    decide: ({ operation, scope, policy, evidence }) => ({
      format: "factory-engineering-decision/v1", issuedAt: at, expiresAt,
      operation, scope, policy, evidence, coverage: controls.enforced ? "enforced" : "observation-only",
      outcome: controls.allow ? "allow" : "hold", rules: [{ control: check.control, required: true }],
      reasons: controls.allow ? [] : ["evidence"], actions: controls.allow ? [] : ["verify"],
    }),
  });
  if (importEngineeringEvidence(gate(fingerprint(check))) !== "recorded") throw Error("Fixture proof unavailable");

  // One pre-approved synthetic envelope per stable key. Changes to a
  // previously seen body, file or recipient require another review.
  const pins = new Map<string, string>();
  const policy: ReportPolicy = {
    gate: effect => gate(fingerprint(effect)),
    current: source => ({ ...source, access: controls.source,
      ...(controls.restricted && { flags: { categories: ["internal"] } }) }),
    review(effect) {
      const { key, destination, attachment } = effect;
      const scope = { repo, issue: number, projects };
      const handling: Handling = { categories: ["synthetic"], obligations: [],
        audiences: [controls.audience], destinations: [destination] };
      const common = { scope, handling, authority: "off-recorder", revision: sourceRevision };
      const sources = [sourceRecord({ ...common, id: fingerprint(["body", key]), content: effect.body })];
      if (attachment) sources.push(sourceRecord({ ...common, id: fileId(repoId, attachment.path),
        revision: attachment.commit, content: controls.attachmentContent }));
      const root = derivativeRecord({ ...common, id: fingerprint(["report", key]), kind: "summary",
        inputs: sources.map(sourceRef), content: canonicalJSON(effect) });
      if (!pins.has(key)) pins.set(key, root.fingerprint);
      const payloadDigest = controls.stale ? fingerprint("older version") : pins.get(key)!;
      return { sources: [root, ...sources], disclosure: !controls.disclosure ? [] : projects.map(project => ({
        bindingRevision: revision, project, projectRevision: "FOSS:1", repo,
        workItem: policyWorkItem(repo, "issue", number), measure: { id: "FOSS-DISCLOSURE", revision: 1 },
        at, expiresAt: controls.expired ? at : expiresAt, reviewer: "author", source: "disclosure-review",
        kind: "manual-review", result: "passed",
        inputs: { operation: "report", sourceRevision, destination, audience: controls.audience, payloadDigest },
      })) };
    },
  };
  return { policy, controls };
}
