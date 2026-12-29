import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { say, type Control } from "./change-requirements-rules.ts";
import { operations, type Operation } from "./engineering-contract.ts";
import { evidenceItem, importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringDecision, engineeringInput } from "./engineering-gates.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { performTransition, transitionService, transitionSubject } from "./transition-boundary.ts";
import { transitionHost, type TransitionPlan } from "./transition-policy.ts";

function fixture(t:TestContext) {
  const f = prFixture(t);
  const { context,first:{ host,rerun },originals } = f;
  f.cfg.agentExecution.deployment = context.change.origin.installation.deployment = "test";
  f.local();
  const check = (result:"success" | "skipped") => {
    const ci = rerun("ci",result);
    assert.equal(importEngineeringEvidence(host),"recorded");
    return ci;
  };
  check("skipped");
  const control = (name:string,classification:Control["classification"]): Control => ({
    control:fingerprint(name),classification,operation:"release",source:name,revision:"1",
    requirement:say("Roads","Straßen"),reason:say("Integrity","Integrität"),
    next:say("Check","Prüfen"),role:say("Engineering","Entwicklung"),
  });
  const plan: TransitionPlan = {
    inventory:{ complete:true,ref:fingerprint("assessed"),policy:fingerprint("active"),
      controls:[control("matrix","required"),control("examples","optional"),control("identity","excluded")] },
    bindings:[{ control:fingerprint("matrix"),checks:["ci"] }],coverage:{},expiresAt:Date.now()+600000,
  };
  const resolve = () => transitionHost(host,() => plan);
  // Exercise the negative case on the same authority and target for
  // each operation. No positive path may be used to prove prevention.
  function deny(op:Operation, missing = "publication") {
    const previous = originals.get(missing)!;
    originals.set(missing,"unavailable");
    const req = { id:fingerprint(["negative",op]), subject:transitionSubject(context,op) };
    assert.equal(performTransition(resolve,op,req,{ observe:() => undefined,apply:() => assert.fail() }),"held");
    const rejected = inspectHistory(f.cfg,evidenceItem(context.change)).rows.find(r =>
      r.service === transitionService && r.request === fingerprint([transitionService,req.id]))!;
    assert.equal(rejected.kind,"blocked");
    assert.equal(rejected.reason,"verification");
    originals.set(missing,previous);
    plan.coverage[op] = { mode:"enforced",proof:fingerprint(rejected) };
  }
  const report = (op:Operation) => resolve().report(op)!;
  const read = (op:Operation) => engineeringDecision(resolve(),op)!;
  return { ...f,resolve,read,check,plan,deny,report };
}

test("#283 a review can start with a skipped release check. All five decisions bind the current inventory", t => {
  const { read,check,deny,report,plan,context,resolve } = fixture(t);
  for (const op of operations) deny(op,op === "publish" ? "tests" : "publication");
  assert.equal(read("review").outcome,"allow");
  assert.equal(read("publish").outcome,"allow");
  for (const op of ["tested","merge","release"] as const) {
    const { decision,holds } = report(op);
    assert.equal(decision.outcome,"hold");
    assert.deepEqual(decision.reasons,["skipped"]);
    assert.deepEqual(holds,[{ control:"ci",reason:"skipped",role:"ci",action:"supply-proof",observedAt:holds[0].observedAt }]);
    assert.ok(holds[0].observedAt);
  }
  const held = read("release");
  const requirements = report("release").expected;
  assert.deepEqual(requirements.map(r => r.classification),["required","optional","excluded"]);
  assert.ok(requirements.every(r => r.role.en && r.next.de && r.reason.en));
  assert.deepEqual(requirements[0].checks,["ci"]);
  Object.assign(plan.inventory.controls[0],{ classification:"reqiured" });
  assert.ok(read("release").reasons.includes("requirements-unavailable"));
  plan.inventory.controls[0].classification = "required";
  check("success");
  const decisions = operations.map(read);
  assert.equal(new Set(decisions.map(d => d.scope)).size,5);
  for (const d of decisions) {
    assert.equal(d.format,"factory-engineering-decision/v1");
    assert.equal(d.policy,context.policy);
    assert.equal(d.outcome,"allow");
    assert.equal(d.coverage,"enforced");
    assert.ok(d.expiresAt > Date.now() && d.expiresAt <= plan.expiresAt);
    assert.notEqual(d.evidence,held.evidence);
  }
  const q = engineeringInput(resolve(),"release")!;
  const spoofed = structuredClone(q);
  spoofed.facts[0].reference = fingerprint("invented");
  assert.equal(resolve().decide(spoofed),undefined);
  plan.inventory.policy = fingerprint("replacement");
  assert.notEqual(read("release").scope,q.scope);
  assert.equal(resolve().decide(q),undefined);
  plan.bindings[0].checks.push("job-not-registered");
  assert.ok(read("release").reasons.includes("missing-control"));
  plan.inventory.complete = false;
  assert.ok(read("review").reasons.includes("requirements-unavailable"));
});

test("#283 enforcement is specific to operation and target. Missing environment coverage holds readiness", t => {
  const { deny,plan,read,report,context,check } = fixture(t);
  check("success");
  plan.coverage.merge = { mode:"observation-only" };
  const observed = report("merge");
  assert.equal(observed.points.find(p => p.boundary === "merge")!.mode,"observation-only");
  assert.equal(observed.decision.outcome,"hold");
  plan.coverage.release = { mode:"enforced",proof:fingerprint("claim") };
  assert.equal(read("release").coverage,"observation-only");
  deny("release");
  assert.equal(read("release").outcome,"allow");
  plan.coverage.merge = plan.coverage.release;
  assert.equal(read("merge").outcome,"hold");
  plan.requires = { release:["deploy"] };
  const unavailable = report("release");
  assert.equal(unavailable.decision.outcome,"hold");
  assert.deepEqual(unavailable.points.find(p => p.boundary === "deploy"),
    { boundary:"deploy",mode:"unavailable",required:true });
  delete plan.requires;
  const prior = context.change.artefact;
  context.change.artefact = "sha256:" + fingerprint("other revision");
  assert.equal(read("release").coverage,"observation-only");
  context.change.artefact = prior;
  context.effect = fingerprint("other destination");
  assert.equal(read("release").outcome,"hold");
});

test("#283 loss, withdrawal, changed revision, hidden evidence and expiry keep the last permitted observation only", t => {
  const { originals,check,read,report,deny,context,hidden } = fixture(t);
  const ci = check("success");
  deny("release");
  assert.equal(read("release").outcome,"allow");
  originals.set("ci","unavailable");
  assert.equal(report("release").holds.find(h => h.control === "ci")?.observedAt,ci.observedAt);
  assert.ok(read("release").reasons.includes("unknown"));
  originals.set("ci",ci);
  hidden.add(fingerprint(ci));
  assert.ok(read("release").reasons.includes("unverified"));
  assert.equal(report("release").holds.find(h => h.control === "ci")?.observedAt,undefined);
  hidden.clear();
  const approval = originals.get("approval")!;
  originals.set("approval","withdrawn");
  assert.ok(read("release").reasons.includes("stale"));
  originals.set("approval",approval);
  const head = context.change.pr!.head;
  const replacement = "e".repeat(40);
  context.change.pr!.head = context.change.candidate!.commit = replacement;
  assert.equal(read("release"),undefined,"mixed head and expected checks cannot form a valid subject");
  for (const c of context.checks) if (c.revision === head) c.revision = replacement;
  assert.equal(read("release").outcome,"hold");
  context.change.pr!.head = context.change.candidate!.commit = head;
  for (const c of context.checks) if (c.revision === replacement) c.revision = head;
  t.mock.method(Date,"now",() => ci.expiresAt);
  assert.equal(read("release").outcome,"hold");
});

test("#283 neither Legacy nor a recording is supervised proof, even when its checks pass", t => {
  for (const route of ["legacy","recording"] as const) {
    const { read,context,check,local } = fixture(t);
    context.change.origin.route = route;
    local();
    check("success");
    assert.ok(read("review").reasons.includes("unsupervised"));
  }
});
