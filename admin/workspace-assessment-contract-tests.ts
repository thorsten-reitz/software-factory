import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { appendReceipt, initializeHistory, inspectHistory } from "../runner/action-history.ts";
import type { Config } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { resolvePolicy } from "../runner/security-policy.ts";
import { assessmentFixture, recordingAssessments } from "./workspace-assessment-fixture.ts";
import {
  effectConfirmed, observation, ruleCurrent, validBatch, type AssessmentBatch, type AssessmentProvider, type AssessmentScope,
} from "./workspace-assessment.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";

function recording(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-assessment-contract-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const generation = randomUUID(), project = "roads", login = "demo-owner";
  const scope = { project, generation, revision: generation, login };
  const { release, goal, training } = assessmentFixture(deliveryStore(dataDir, project, generation), generation);
  const issue = (repo: string, number: number) => ({
    repo, number, type: "issue" as const, repoId: repo.slice(-1), sourceId: "I-" + number, title: "OFF",
    sourceRevision: new Date().toISOString(),
  });
  const { provider, batches } = recordingAssessments(dataDir, project, generation, release, goal, training,
    [issue("off/r", 4), issue("off/r", 7), issue("off/s", 7)]);
  return { scope: { ...scope, plan: release }, provider, inject: (batch: AssessmentBatch) => { batches.set(release.id, batch); } };
}

type Fixture = {
  scope: AssessmentScope; provider: AssessmentProvider; inject(batch: AssessmentBatch): void | Promise<void>;
};

// #138 can replay these cases by seeding the same OFF release (publish,
// topology, staging) and replacing the observations behind its adapter.
// Keep the original inventory and expectations independent of each injection.
export function registerAssessmentContract(name: string, setup: (t: TestContext) => Fixture | Promise<Fixture>) {
  test("#197 " + name + " verifies pinned subjects, independent facts and missing or contradictory observations", async t => {
    const { scope, provider, inject } = await setup(t);
    const baseline = await provider.read(scope);
    assert.ok(baseline && validBatch(scope, provider, baseline) && provider.current(scope, baseline));
    assert.equal(validBatch({ ...scope, plan: { ...scope.plan, assessment: scope.plan.assessment + 1 } }, provider, baseline), false);
    assert.equal(validBatch(scope, provider, { ...baseline, synthetic: !provider.synthetic }), false);
    assert.equal(validBatch(scope, provider, { ...baseline, requirements: baseline.requirements.filter(r => r.id !== "topology") }), false);

    async function check(id: string, expected: string, change = (_: AssessmentBatch["facts"][number], _b: AssessmentBatch) => {}) {
      const altered = structuredClone(baseline!);
      change(altered.facts.find(f => f.requirement === id)!, altered);
      await inject(altered);
      const batch = await provider.read(scope);
      assert.ok(batch && validBatch(scope, provider, batch) && provider.current(scope, batch));
      const required = batch.requirements.find(r => r.id === id)!;
      const rule = batch.rules.find(r => r.criterion === required.criterion)!;
      const now = Date.now(), checks = batch.requirements.filter(r => r.criterion === rule.criterion);
      assert.ok(ruleCurrent(rule, scope, batch, checks, now));
      assert.ok(!ruleCurrent({ ...rule, allowed: false }, scope, batch, checks, now));
      assert.ok(!ruleCurrent({ ...rule, expiresAt: now }, scope, batch, checks, now));
      assert.equal(observation(required, batch.facts, rule, now).state, expected, id);
    }
    for (const id of ["publish", "topology", "staging"]) await check(id, "confirmed");
    for (const field of ["target", "repo", "repoId", "artifact", "revision"] as const)
      await check("publish", "unknown", f => { f.subject[field] = "different"; });
    for (const result of ["draft", "merged", "pending"] as const)
      await check("publish", "unknown", f => { f.result = result; });
    await check("staging", "unknown", f => { f.subject.environment = "production"; });
    await check("topology", "unknown", (f, b) => { b.facts = b.facts.filter(row => row !== f); });
    await check("topology", "unknown", (f, b) => b.facts.push({ ...f, result: "failed" }));
    await check("topology", "unknown", f => { f.current = false; });
    await check("topology", "unknown", f => { f.expiresAt = Date.now(); });
    await check("topology", "failed", f => { f.result = "failed"; });
  });
}
registerAssessmentContract("OFF", recording);

test("#197 a real host release policy decision must be current, substantive and for the same action", async t => {
  const { scope, provider } = recording(t);
  const batch = (await provider.read(scope))!, release = batch.requirements.find(r => r.id === "publish")!;
  const { repo, revision, artifact } = release.subject;
  const now = Date.now(), inputs = { sourceRevision: revision!, artefactDigest: artifact!, destination: "OFF" };
  const binding = { at: now, project: scope.project, projectRevision: "FOSS:1", inputs, repo: repo!,
    bindingRevision: scope.revision, result: "passed" as const };
  const decide = (action: "release" | "verify-change", preview = false) => resolvePolicy({
    organisation: "off", repo: repo!, revision: scope.revision,
    projects: [{ id: scope.project, offerings: [], repositories: [repo!], owners: [scope.login] }],
  }, action, { now, author: "writer", inputs, evidence: [
    { ...binding, measure: { id: "FOSS-CHANGE", revision: 1 }, source: "required-ci", kind: "machine-check" },
    { ...binding, measure: { id: "FOSS-RELEASE", revision: 1 }, source: "release-review", kind: "manual-review", reviewer: scope.login },
  ] }, { mode: "foss" }, preview);
  const rule = batch.rules.find(r => r.criterion === release.criterion)!;
  const check = (...decisions: ReturnType<typeof resolvePolicy>[]) =>
    ruleCurrent({ ...rule, decisions }, scope, { ...batch, synthetic: false }, [release], now);
  const active = decide("release");
  assert.ok(check(active));
  assert.ok(!check() && !check(decide("release", true)) && !check(decide("verify-change")));
  assert.ok(!check({ ...active, bindingRevision: randomUUID() }));
  assert.ok(!check({ ...active, projects: [{ ...active.projects[0], id: "different" }] }));
});

test("#197 the #183 witness must confirm the approved effect and the exact original evidence", async t => {
  const { scope, provider } = recording(t);
  const batch = (await provider.read(scope))!, release = batch.requirements.find(r => r.id === "publish")!;
  const fact = batch.facts.find(f => f.requirement === release.id)!, rule = batch.rules.find(r => r.criterion === release.criterion)!;
  const cfg = { dataDir: join(provider.dataDir, "private"), actionHistoryDays: 1 } as Config;
  mkdirSync(cfg.dataDir, { mode: 0o700 });
  initializeHistory(cfg);
  const now = Date.now();
  const pin = { request: fingerprint("request"), item: fingerprint("item"), projects: [fingerprint("roads")],
    descriptor: fingerprint("effect"), approval: fingerprint("approved-parameters"),
    operation: "tool-write", scope: fingerprint("scope") };
  const input = { ...pin, at: now, policy: rule.policy, evidence: fact.evidence, operation: "tool-write",
    actor: fingerprint("reader"), service: fingerprint("service"), scope: fingerprint("scope"),
    correlation: fingerprint("correlation"), attempt: fingerprint("attempt") };
  const check = (at = now) => effectConfirmed({ ...release, effect: pin },
    { ...fact, history: inspectHistory(cfg, pin.item, at) }, rule, at);
  assert.equal(check(), false);
  appendReceipt(cfg, { ...input, kind: "approved", reason: "approved" });
  assert.equal(check(), false);
  appendReceipt(cfg, { ...input, kind: "observed", reason: "observed", result: fact.record });
  assert.ok(check());
  const history = inspectHistory(cfg, pin.item, now), observed = history.rows[1];
  for (const field of ["approval", "descriptor", "scope", "operation", "item", "request", "policy", "result", "evidence", "projects"]) {
    const wrong = field === "projects" ? [fingerprint("other")] : fingerprint("other");
    const altered = { ...history, rows: [{ ...observed, [field]: wrong }] };
    assert.equal(observation({ ...release, effect: pin }, [{ ...fact, history: altered }], rule, now).state, "unknown", field);
  }
  assert.equal(check(now + 86_400_000), false);
  const entries = join(cfg.dataDir, "action-events");
  writeFileSync(join(entries, readdirSync(entries)[0]), "{}");
  assert.equal(check(), false);
});
