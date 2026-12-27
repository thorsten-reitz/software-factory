// Synthetic OFF producer for disposable demos and the #138 contract tests.
// Capture each fact once. A later read must never retarget an old record to
// a new requirement, another plan or a reopened assessment.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fingerprint } from "../runner/security-action-storage.ts";
import { assessmentBinding, type AssessmentBatch, type AssessmentProvider, type Subject } from "./workspace-assessment.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import type { deliveryStore, Detail } from "./workspace-delivery-store.ts";

export function assessmentFixture(store: ReturnType<typeof deliveryStore>, revision: string, owner = "demo-owner") {
  function plan(kind: Detail["kind"], name: string, target: string, criteria: [string, boolean][]) {
    return store.save(owner, revision, {
      requestId: randomUUID(), base: 0, owner, reopen: false, name, kind, target,
      criteria: criteria.map(([text, human]) => ({ id: randomUUID(), text, human })),
    }, () => {}).delivery;
  }
  const release = plan("release", "Road service release", "v2.1.0", [
    ["Publish the validation service with both quality checks passing.", false],
    ["Deploy the published image to staging.", false],
  ]);
  const goal = plan("outcome", "Publishing outcome", "A reviewer can publish and check a road network.", [
    ["The validation service is available.", false],
    ["A reviewer confirms the publishing exercise.", true],
  ]);
  const training = plan("outcome", "Reviewer training", "All reviewers attended the workshop.", [
    ["The attendance register is complete.", false],
  ]);
  return { release, goal, training };
}

export function recordingAssessments(dataDir: string, project: string, generation: string,
                                     release: Detail, goal: Detail, training: Detail, sources: ContributionSource[]) {
  const r = sources.find(i => i.type === "issue" && i.number === 7 && sources.some(s => s.repo === i.repo && s.number === 4));
  const s = sources.find(i => i.type === "issue" && i.number === 7 && i.repo !== r?.repo);
  if (!r || !s) throw new Error("Expected synthetic R#4, R#7 and S#7");
  const { repo, repoId, sourceId, number, type } = r;
  const target = release.target, revision = "a".repeat(40), artifact = fingerprint(["OFF", target, revision]);
  const validation = { repo, repoId, target, revision, artifact };
  const publication: Subject = {
    kind: "release", name: "Validation service", delivery: release.id, ...validation,
  };
  const observedAt = Date.now(), expiresAt = observedAt + 86_400_000;
  const batches = new Map<string, AssessmentBatch>();
  function seed(plan: Detail) {
    const batch: AssessmentBatch = {
      format: "delivery-evidence/v1", synthetic: true, binding: assessmentBinding(project, generation, plan),
      requirements: [], facts: [], rules: plan.criteria.map(({ id, human }) => ({
        criterion: id, policy: fingerprint(["off-policy", plan.id, id]), expiresAt, allowed: true, human,
        independent: true, initiator: "off-initiator", service: "off-service", preparer: "off-preparer",
      })),
    };
    batches.set(plan.id, batch);
    return (id: string, index: number, subject: Subject, result: AssessmentBatch["facts"][number]["result"]) => {
      const record = fingerprint(["off-record", id, subject]);
      batch.requirements.push({ id, criterion: plan.criteria[index].id, subject: structuredClone(subject) });
      batch.facts.push({
        requirement: id, subject: structuredClone(subject), record, evidence: fingerprint([record, observedAt, result]),
        observedAt, expiresAt, result, integrity: "verified", current: true,
      });
    };
  }

  const service = seed(release);
  service("progress", 0, { kind: "progress", name: "Road changes", repo, repoId,
    item: { repo, repoId, sourceId, number, type } }, "merged");
  service("publish", 0, publication, "published");
  service("validation", 0, { kind: "gate", name: "Schema validation", ...validation }, "passed");
  service("topology", 0, { kind: "gate", name: "Topology check", repo: s.repo, repoId: s.repoId,
    target, revision: "b".repeat(40), artifact }, "passed");
  service("staging", 1, { kind: "deployment", name: "Staging rollout", environment: "staging", ...validation }, "deployed");

  const outcome = seed(goal);
  outcome("publish", 0, publication, "published");
  outcome("publishing", 1, { kind: "outcome", name: "Publishing exercise", repo: s.repo, repoId: s.repoId }, "passed");
  seed(training)("training", 0, { kind: "outcome", name: "Workshop attendance" }, "passed");

  // A partial producer response must not redefine which checks are mandatory.
  const inventory = new Map([...batches].map(([id, batch]) => [id, fingerprint(batch.requirements)]));
  const reads: string[] = [];
  const controls = { unavailable: false, after: () => {}, access: (() => "decide") as AssessmentProvider["access"] };
  const provider: AssessmentProvider = {
    synthetic: true, dataDir,
    inventory: scope => inventory.get(scope.plan.id),
    async read(scope) {
      reads.push(scope.plan.id);
      if (controls.unavailable) throw new Error("OFF_PRIVATE_PRODUCER");
      const batch = structuredClone(batches.get(scope.plan.id));
      controls.after();
      return batch;
    },
    current: (scope, batch) => isDeepStrictEqual(batches.get(scope.plan.id), batch),
    original(scope, original, fact) {
      const batch = batches.get(original.id);
      if (!batch || batch.binding !== assessmentBinding(project, generation, original)) return false;
      const required = batch.requirements.find(r => r.id === fact.requirement);
      const records = batch.facts.filter(f => f.requirement === fact.requirement);
      return !!required && controls.access({ ...scope, plan: original }, batch, required.criterion, scope.login) !== "deny" &&
        records.length === 1 && isDeepStrictEqual(records[0], fact);
    },
    retained(scope, digest) {
      const batch = batches.get(scope.plan.id);
      return !!batch && batch.binding === assessmentBinding(scope.project, scope.generation, scope.plan) &&
        fingerprint(batch) === digest &&
        scope.plan.criteria.every(c => provider.access(scope, batch, c.id, scope.login) !== "deny");
    },
    access: (...args) => controls.access(...args),
  };
  return { provider, batches, inventory, reads, controls };
}
