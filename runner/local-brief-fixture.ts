// Two independent, synthetic local recipients of one confirmed OFF issue.
import type { TestContext } from "node:test";
import { localInputs, type LocalBrief, type LocalBriefHost, type LocalReview } from "./local-brief.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, sourceRef } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";
import { pickupFixture } from "./supervised-pickup-fixture.ts";

export async function localBriefFixture(t: TestContext, head?: string, prepare?: (brief: LocalBrief) => void) {
  const actors = ["owner", "contributor"], services = ["anthropic-api", "anthropic-telemetry"];
  const destinations = [...actors.map(a => a + "-device"), ...services];
  const audiences = ["local-contributor", "anthropic"];
  const objective = "Report disconnected road components.";
  const f = await pickupFixture(t, head, undefined, objective, undefined, f => {
    // Classify and approve all ancestors before #242 pins their identities.
    const { plan, operator, host } = f;
    const { ref } = plan;
    const sources = host.sources.provenance({ login: host.actor, project: ref.project, generation: ref.generation,
      repo: ref.repo, projects: f.registration.projects.map(p => p.id) });
    const spec = sources.lookup(ref.source)!, original = sources.lookup(plan.outgoing)!;
    for (const row of [spec, f.example, original]) {
      row.handling.categories = ["public"];
      row.handling.destinations.push(...destinations);
      row.handling.audiences.push(...audiences);
    }
    ref.source = sourceRef(spec);
    original.inputs = [ref.source, sourceRef(f.example)];
    plan.outgoing = sourceRef(original);
    if (confirmSupervision(operator, previewSupervision(operator, ref.repo, "enabled")?.confirmation) !== "confirmed")
      throw Error("Fixture activation refused");
    return undefined;
  });
  const { repo, number } = f.issue, projects = f.registration.projects.map(p => p.id);
  const brief: LocalBrief = {
    format: "factory-local-brief/v1", repo, issue: number, base: f.plan.head, branch: "road-review",
    spec: f.plan.ref.path, objective, context: ["Two disjoint road loops."], decisions: [],
    acceptance: ["Report two connected components for the example."], verification: ["node --test tests/roads.test.cjs"],
    exclusions: ["Do not publish, deploy or modify files outside the listed edit scope."], edits: ["src/roads.cjs"],
  };
  prepare?.(brief);
  const exported = derivativeRecord({
    id: "local-brief", revision: brief.base, authority: "local-review", kind: "export",
    scope: { repo, issue: f.plan.ref.work, projects }, inputs: [f.plan.outgoing], content: canonicalJSON(brief),
    handling: { categories: ["public"], obligations: [], destinations, audiences },
  });
  const original = f.host.sources.provenance;
  f.host.sources.provenance = scope => {
    const lineage = original(scope);
    return { ...lineage, lookup: ref => ref.id === exported.id ? exported : lineage.lookup(ref) };
  };
  const reviews = new Map<string, LocalReview>();
  for (const actor of actors) {
    const review: LocalReview = {
      actor, brief: structuredClone(brief), source: sourceRef(exported), expires: f.now() + 3600000,
      deviceApproved: true, serviceApproved: true, registration: fingerprint(["example-device-and-cli", actor]),
      accountRevision: fingerprint(["example-account", actor]),
      route: { device: actor + "-device", runtime: "claude-code", provider: "anthropic",
        model: "claude-sonnet-synthetic", deployment: "claude-direct", account: "personal-subscription",
        destinations: [...services] },
      evidence: [],
    };
    for (const destination of [review.route.device, ...services]) {
      const inputs = localInputs(review, f.planPickup.decision.handover, destination);
      for (const project of projects) for (const [id, source] of [
        ["FOSS-DISCLOSURE", "disclosure-review"], ["FOSS-ACCESS", "access-review"],
      ]) review.evidence.push({
        project, repo, measure: { id, revision: 1 }, projectRevision: "FOSS:1", bindingRevision: f.revision,
        workItem: policyWorkItem(repo, "issue", number), inputs, source, at: f.now(), expiresAt: review.expires,
        kind: "manual-review", result: "passed", reviewer: "author",
      });
    }
    reviews.set(actor, review);
  }
  const briefHost: LocalBriefHost = { pickup: f.pickup, review: actor => reviews.get(actor) };
  return { ...f, briefHost, reviews };
}
