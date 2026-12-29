import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewFixture, roadImport } from "./review-findings-fixture.ts";
import { reviewSummary } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";

test("#214 only visible current predictions distinguish unexpected impacts from unknown plans",t => {
  const { shared } = reviewFixture(t);
  const summary = () => reviewSummary(shared.read()!);
  assert.equal(summary(),undefined);
  const road = roadImport();
  assert.equal(shared.publish("build",{ findings:[road,{ ...road,key:"dependency",
    perspectives:["architecture-engineering-operations"] }] }).save(),"recorded");
  assert.deepEqual(summary()!.findings.map(r => [r.expectation,r.verification]),
    [["unknown","untested"],["unknown","untested"]]);
  assert.equal(shared.publish("plan",{ phase:"clarification",producer:"planner",attempt:"clarify-1",
    findings:[{ ...road,result:"not-checked" }] }).save(),"recorded");
  const view = shared.read()!;
  assert.deepEqual(reviewSummary(view)!.findings.map(r => r.expectation),["anticipated","unanticipated"]);
  assert.doesNotMatch(JSON.stringify(summary()),/road-import|PRIVATE|planner|clarify|builder|warning|AC-2/);
  shared.blocked.add("plan");
  assert.deepEqual(summary()!.findings.map(r => r.expectation),["unknown","unknown"]);
  view.head = "4".repeat(40);
  assert.equal(reviewSummary(view),undefined);
});

test("#214 a claim needs independent examples for matching criteria on the same revision",t => {
  const { f,shared } = reviewFixture(t);
  f.local();
  const original = f.originals.get("acceptance");
  assert.ok(original && typeof original !== "string");
  const { check } = original;
  const ref = { reference:fingerprint(original),control:check.control,revision:check.revision };
  shared.host.engineering = f.source;
  assert.equal(shared.publish("build").save(),"recorded");
  assert.equal(shared.publish("acceptance",{ phase:"acceptance",producer:check.producer,
    attempt:check.execution.attempt,findings:[{ ...roadImport(),evidence:[ref] }] }).save(),"recorded");
  const view = shared.read()!;
  const state = () => reviewSummary(view)!.findings[0].verification;
  const [build,accept] = view.findings[0].accounts;
  const [proof] = accept.evidence;
  assert.equal(state(),"verified");
  for (const [source,override] of [["wrong-producer",{ producer:"other" }],["wrong-attempt",{ attempt:"other" }]] as const) {
    assert.equal(shared.publish(source,{ phase:"acceptance",producer:check.producer,
      attempt:check.execution.attempt,...override,findings:[{ ...roadImport(),evidence:[ref] }] }).save(),"recorded");
    assert.equal(shared.read()!.findings[0].accounts.length,2);
  }
  f.hidden.add(ref.reference);
  assert.equal(reviewSummary(shared.read()!)!.findings[0].verification,"untested");
  // Vary a single dimension of the authorised projection for each case.
  for (const edit of [{ attempt:build.attempt },{ producer:build.producer.toUpperCase() },
    { criteria:["AC-9"] },{ evidence:[] },{ phase:"build" }]) {
    view.findings[0].accounts[1] = { ...accept,...edit } as typeof accept;
    assert.equal(state(),"untested");
  }
  view.findings[0].accounts[1] = accept;
  for (const edit of [{ state:"stale" },{ result:"missing" },{ revision:"0".repeat(40) },
    { kind:"check" },{ kind:"test" },{ synthetic:!view.synthetic }]) {
    accept.evidence = [{ ...proof,...edit } as typeof proof];
    assert.equal(state(),"untested");
  }
  accept.evidence = [proof];
  build.criteria.push("AC-3");
  assert.equal(state(),"untested");
  accept.evidence.push({ ...proof,control:"counterexample",result:"failure" });
  assert.equal(state(),"contradicted");
  accept.evidence[1].control = proof.control;
  assert.equal(state(),"conflicting");
  accept.evidence = [proof];
  build.criteria.pop();
  build.reported = "failed";
  assert.equal(state(),"contradicted");
  view.findings[0].accounts.push({ ...build,reported:"passed" });
  assert.equal(state(),"conflicting");
});
