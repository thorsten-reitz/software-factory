import assert from "node:assert/strict";
import { test } from "node:test";
import { historyStatus } from "./action-history.ts";
import { installedCheckSource, pollOriginalChecks } from "./check-collector.ts";
import { installedFixture } from "./check-collector-fixture.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { historyFixture } from "./pr-history-fixture.ts";
import { importPrCI, prSnapshot, type PrSource } from "./pr-source.ts";
import { reviewEvidence, type ReviewEvidenceRef } from "./review-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";

function pointer(source:PrSource,control:string):ReviewEvidenceRef {
  const { host,context } = prSnapshot(source)!;
  const o = host.original(context.checks.find(c => c.control === control)!);
  assert.ok(typeof o !== "string");
  return { control,revision:o.check.revision,reference:fingerprint(o) };
}

test("#213 a finding points to the tested merge original, distinct from the PR head and the report", t => {
  const f = prFixture(t);
  f.local();
  f.result("failure");
  const target = f.target(), { base } = f.pr, ref = pointer(f.source,"ci");
  const open = (input = ref) => reviewEvidence(f.source,"auditor",target,base,input);
  assert.equal(open()?.state,"missing");
  assert.equal(importPrCI(f.source),"recorded");
  const before = historyStatus(f.cfg);
  const claim = open()!;
  assert.deepEqual([claim.state,claim.result,claim.control,claim.revision],["verified","failure","ci",f.pr.merge]);
  assert.notEqual(claim.revision,target.head);
  assert.deepEqual([claim.producer,claim.run,claim.attempt,claim.observedAt],
    [f.ci.producer,f.ci.run,f.ci.attempt,f.rows[0].completedAt]);
  assert.equal(claim.synthetic,false); // The fixture models a supervised staging installation.
  assert.equal(claim.route,"supervised");
  assert.equal(claim.url,f.rows[0].url);
  assert.doesNotMatch(JSON.stringify(claim),/PRIVATE_|session|raw|sourceId|reference|app-1/);
  assert.equal(open({ ...ref,revision:target.head }),undefined);
  assert.equal(open({ ...ref,control:"tests" }),undefined);
  assert.equal(open({ ...ref,reference:fingerprint("not witnessed") }),undefined);
  assert.equal(open({ ...ref,result:"success" } as ReviewEvidenceRef),undefined);
  assert.equal(reviewEvidence(f.source,"auditor",target,"f".repeat(40),ref),undefined);
  assert.equal(reviewEvidence(f.source,"auditor",{ ...target,repoId:"other" },base,ref),undefined);
  assert.equal(reviewEvidence(f.source,"auditor",{ ...target,sourceId:"replacement" },base,ref),undefined);
  assert.equal(reviewEvidence(f.source,"auditor",{ ...target,generation:"other" },base,ref),undefined);
  assert.equal(reviewEvidence(f.source,"partial",target,base,ref),undefined);
  assert.equal(reviewEvidence(f.source,"auditor",target,base,pointer(f.source,"tests"))?.state,"verified");
  assert.deepEqual(historyStatus(f.cfg),before);
});

test("#213 retry, interrupted reads, rerun, conflict and replacement head do not revive success", t => {
  const f = prFixture(t);
  f.local();
  f.result("success");
  importPrCI(f.source);
  const { base } = f.pr, target = f.target(), ref = pointer(f.source,"ci");
  const open = (input = ref) => reviewEvidence(f.source,"owner",target,base,input);
  const read = f.source.read;
  f.source.read = () => ({ ...read()!,rows:"unavailable" });
  assert.equal(open()?.state,"unavailable");
  assert.equal(open()?.result,undefined);
  assert.equal(open()?.url,undefined);
  f.source.read = read;
  assert.equal(open()?.result,"success");
  f.expected.id++;
  f.ci.attempt = "2";
  f.result("failure");
  assert.equal(importPrCI(f.source),"recorded");
  assert.equal(open()?.state,"stale");
  assert.equal(open()?.url,undefined);
  const second = pointer(f.source,"ci");
  assert.equal(open(second)?.result,"failure");
  f.rows.at(-1)!.conclusion = "success";
  assert.equal(importPrCI(f.source),"conflict");
  assert.equal(open(second)?.state,"conflict");
  assert.equal(open(second)?.result,undefined);
  assert.equal(f.advance(),"recorded");
  f.result("success");
  assert.equal(importPrCI(f.source),"recorded");
  assert.equal(open()?.state,"stale");
  assert.equal(open()?.result,undefined);
  assert.equal(reviewEvidence(f.source,"owner",f.target(),base,ref),undefined);
  f.hidden.add(ref.reference);
  assert.equal(open(),undefined);
});

test("#213 a changed tested merge on the same head retires only its original and link", t => {
  const f = prFixture(t);
  f.local();
  f.result("success");
  importPrCI(f.source);
  const {base} = f.pr, target = f.target(), ref = pointer(f.source,"ci");
  f.pr.merge = f.ci.revision = "9".repeat(40);
  f.ci.run = "791";
  f.expected.id++;
  f.result("failure");
  assert.equal(importPrCI(f.source),"recorded");
  const old = reviewEvidence(f.source,"auditor",target,base,ref);
  assert.equal(old?.state,"stale");
  assert.equal(old?.revision,ref.revision);
  assert.equal(old?.url,undefined);
  const current = reviewEvidence(f.source,"auditor",target,base,pointer(f.source,"ci"));
  assert.equal(current?.state,"verified");
  assert.equal(current?.result,"failure");
  assert.equal(current?.revision,f.pr.merge);
  f.source.history = () => undefined;
  assert.equal(reviewEvidence(f.source,"auditor",target,base,ref),undefined);
});

test("#213 control grants, original visibility and the current subject are checked through the last read", t => {
  const f = prFixture(t,"recording");
  f.local();
  f.result("success").url = "https://github.com/other/project/actions/runs/123";
  importPrCI(f.source);
  const ref = pointer(f.source,"ci"), target = f.target();
  const open = () => reviewEvidence(f.source,"owner",target,f.pr.base,ref);
  assert.equal(open()?.route,"recording");
  assert.equal(open()?.synthetic,true);
  assert.equal(open()?.url,undefined);
  f.controls.denied.add(ref.control);
  assert.equal(open(),undefined);
  f.controls.denied.clear();
  const granted = f.source.permitted;
  f.source.permitted = (...args) => {
    const allowed = granted(...args);
    if (args[3]) f.controls.access = false;
    return allowed;
  };
  assert.equal(open(),undefined);
  f.controls.access = true;
  f.source.permitted = granted;
  f.hidden.add(ref.reference);
  assert.equal(open(),undefined);
  f.hidden.clear();
  assert.equal(open()?.result,"success");
});

test("#213 installed collector resolves CI and earlier build proofs without a second import", async t => {
  const f = installedFixture(t);
  assert.equal(await pollOriginalChecks(f.cfg),"ready");
  const source = installedCheckSource(f.cfg,f.target.repoId,f.target.pr)!;
  const { context } = prSnapshot(source)!;
  const { base } = context.change.pr!;
  const before = historyStatus(f.cfg);
  for (const check of context.checks.filter(c => ["test","check"].includes(c.kind))) {
    const ref = pointer(source,check.control);
    const view = reviewEvidence(source,"auditor",f.target,base,ref);
    assert.equal(view?.result,"success");
    assert.equal(view?.revision,check.kind === "check" ? f.watch.merge : f.target.head);
    assert.equal(view?.synthetic,true);
    assert.doesNotMatch(JSON.stringify(view),/PRIVATE|original|sourceId|session|reference|receipt/);
  }
  assert.deepEqual(historyStatus(f.cfg),before);
});

test("#213 an installed watch needs a current history grant for CI outside its new scope", async t => {
  const f = historyFixture(t);
  assert.equal(await f.poll(),"ready");
  const before = f.source(), { context } = prSnapshot(before)!;
  const check = context.checks.find(c => c.kind === "check")!;
  const ref = pointer(before,check.control), { base } = context.change.pr!;
  // Change the registered steps. The old source no longer matches the
  // current watch even though the PR and the tested merge are unchanged.
  f.watch.jobs[0].steps = [f.watch.jobs[0].steps[0]];
  f.write();
  assert.equal(await f.poll(),"ready");
  const source = f.source();
  assert.equal(source.permitted("auditor",context.change,ref.control,{ check,reference:ref.reference }),false);
  const open = () => reviewEvidence(source,"auditor",f.target,base,ref);
  const retained = open();
  assert.equal(retained?.state,"stale");
  assert.equal(retained?.revision,ref.revision);
  assert.equal(retained?.result,undefined);
  assert.equal(retained?.url,undefined);
  const grant = source.history!("auditor")!;
  const restricted = (patch:Partial<PrSource>) => reviewEvidence({ ...source,history:() => grant,...patch },
    "auditor",f.target,base,ref);
  assert.equal(restricted({ visible:(_,id) => id !== ref.reference }),undefined);
  assert.equal(restricted({ permitted:(actor,subject,control,o) => control !== ref.control &&
    source.permitted(actor,subject,control,o) }),undefined);
  assert.equal(restricted({ history:() => ({ ...grant,revisions:grant.revisions.slice(1) }) }),undefined);
  // The final live watch read races removal of the separate history grant.
  let reads = 0;
  assert.equal(restricted({ read:() => { reads++; return source.read(); },
    history:() => reads === 1 ? grant : undefined }),undefined);
  assert.equal(reads,2);
  f.watch.history!.readers = ["owner"];
  f.write();
  assert.equal(open(),undefined);
  assert.equal(reviewEvidence(f.source(),"auditor",f.target,base,ref),undefined);
  assert.equal(reviewEvidence(f.source(),"owner",f.target,base,ref)?.state,"stale");
});
