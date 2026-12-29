import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { acceptanceEvidence, acceptanceStore, type Acceptance } from "./acceptance-store.ts";
import { registerSession, registration, sessionKey } from "./agent-limits.ts";
import type { Execution, Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { executionItem, saveRun } from "./execution-scope.ts";
import { recordFossAccess } from "./foss-access.ts";
import { historyFixture } from "./pr-history-fixture.ts";
import { publicationStore } from "./publication-store.ts";
import { pullRevision } from "./publication-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";
import { reportStore } from "./supervised-report-store.ts";
import { transitionHistory } from "./transition-history.ts";

test("#283 bind the current review roster, withdrawals and observed merge to the exact registered PR", async t => {
  const f = historyFixture(t);
  await f.poll();
  const joined = () => transitionHistory(f.cfg,f.history("owner")!,f.source().read()!)!;
  const open = joined();
  assert.ok(open.current && open.approved);
  assert.deepEqual(open.acceptance,[]);
  assert.equal(open.observedMerge,undefined);
  const batch = f.source().read()!, h = f.history("owner")!;
  assert.ok(open.reviewRefs.includes(h.reviews.decisions[0].reference));
  assert.equal(transitionHistory(f.cfg,h,{ ...batch,requirements:fingerprint("other controls") }),undefined);
  for (const patch of [{ scope:fingerprint("old scope") },{ nodeId:"other" },{ login:"builder" },{ eligible:false }]) {
    const wrong = structuredClone(h);
    Object.assign(wrong.reviews.decisions[0],patch);
    assert.equal(transitionHistory(f.cfg,wrong,batch)?.approved,false);
  }
  f.reviews.dismiss(f.reviews.reviews[0]);
  await f.poll();
  const dismissed = joined();
  assert.ok(dismissed.current && !dismissed.approved);
  assert.notDeepEqual(dismissed.reviewRefs,open.reviewRefs);
  f.reviews.reviews.push(f.reviews.review(2,"APPROVED"));
  await f.land();
  const merged = joined();
  assert.ok(merged.approved);
  assert.equal(merged.observedMerge,f.history()!.confirmed!.original);
  f.ci.responses.delete(f.reviews.reviewsPath + "1");
  await f.poll();
  const unavailable = joined();
  assert.ok(!unavailable.current && !unavailable.approved);
  assert.equal(unavailable.observedMerge,undefined);
  f.watch.history!.readers = ["auditor"];
  f.write();
  assert.equal(transitionHistory(f.cfg,h,batch),undefined);
});

test("#283 the oldest required approval expires even when the provider still returns it", async t => {
  const f = historyFixture(t);
  const other = { login:"second",nodeId:"REVIEWER-2" };
  f.watch.history!.reviewers.push(other);
  f.write();
  f.reviews.reviews.push(f.reviews.review(2,"APPROVED",other));
  const read = async () => {
    await f.poll();
    return transitionHistory(f.cfg,f.history("owner")!,f.source().read()!)!;
  };
  const initial = await read(), first = Date.parse(f.reviews.reviews[0].submitted_at);
  assert.ok(initial.approved);
  assert.equal(initial.approvalAt,first);
  assert.equal(initial.approvalExpiresAt,first + f.settings.ttlMs);
  t.mock.method(Date,"now",() => first + f.settings.ttlMs);
  const expired = await read();
  assert.ok(expired.current && !expired.approved);
  assert.equal(expired.approvalExpiresAt,initial.approvalExpiresAt);
  f.reviews.reviews.push(f.reviews.review(3,"APPROVED"));
  const renewed = await read();
  assert.ok(renewed.approved);
  assert.equal(renewed.approvalAt,Date.parse(f.reviews.reviews[1].submitted_at));
});

// Register both protected sessions and use the actual private acceptance
// store, pickup queue, reports and original evidence witness.
test("#283 only the last independent acceptance can contribute its unexpired originals", async t => {
  const f = historyFixture(t);
  const { cfg,watch } = f, { origin,execution:build } = watch;
  const p = publicationStore(cfg,build).read()!.value, { repo,number:issue } = origin.issue;
  const revision = origin.generation, grantRevision = fingerprint("repository access"), at = Date.now();
  for (const project of origin.projects) recordFossAccess(cfg,"author",{
    repo,project,grantRevision,result:"passed",generation:revision,bindingRevision:revision,reference:project,
  });
  const jobs = queue(cfg);
  function enqueue(execution:Execution, reference:string, stage?:"built" | "accepted") {
    const id = fingerprint(execution), session = sessionKey(execution.session);
    jobs.jobs.push({ execution,origin,decision:id,started:at,requested:at,previous:jobs.jobs.at(-1)?.execution.attempt,
      confirmed:{ at,reference,outcome:"passed" } });
    if (!stage) return;
    registerSession(cfg,{ session:execution.session,repo,issue,owner:watch.actor });
    saveRun(cfg,{ id,session,mode:"initial",at,repo:fingerprint(repo),item:executionItem(repo,issue),
      project:fingerprint(origin.project),principal:origin.actor,checkpoint:id,plan:id,correlation:id,attempt:id,
      authority:{ actor:origin.actor,service:id,projects:origin.projects.map(fingerprint) },
      registration:fingerprint(registration(cfg,session)),limits:[],
      steps:[{ route:"model",operation:"model",effect:id,request:id,basis:id }] });
    assert.ok(reportStore(cfg,execution).append(0,{ sequence:1,binding:id,stage,progress:false,
      recipient:p.recipient,pull:fingerprint(pullRevision(p.pull!)),state:"published",effects:[] },at));
  }
  enqueue({ phase:"check",session:randomUUID(),attempt:"check-1" },p.checked);
  enqueue(build,p.reference!,"built");
  const execution:Execution = { phase:"accept",session:randomUUID(),attempt:"accept-1" };
  const scenario = fingerprint("private example"), worker = fingerprint("worker"), expiresAt = at + 60000;
  const observation:Observation = {
    format:"factory-engineering-observation/v1",
    change:{ origin,candidate:f.change.candidate,pr:pullRevision(p.pull!) },
    check:{ control:"acceptance-S-1",kind:"acceptance",producer:p.assessor,execution,attempt:execution.attempt,
      run:fingerprint([execution,p.reference,scenario]),source:fingerprint([p.checked,worker,scenario]),revision:p.head },
    startedAt:at,observedAt:at,expiresAt,result:"success",raw:"matched",original:fingerprint("private reply"),
  };
  const record:Acceptance = { origin:fingerprint(origin),execution,worker,assessor:p.assessor,builder:p.target.identity,
    publication:p.reference!,checked:p.checked,build,limit:1,returns:0,startedAt:at,grantRevision,count:1,examples:[] };
  const store = acceptanceStore(cfg,execution);
  assert.ok(store.append(0,record,at));
  record.stage = "accepted";
  record.examples.push({ criterion:"example",scenario,observation });
  assert.ok(store.append(1,record,at));
  assert.equal(importEngineeringEvidence(acceptanceEvidence(cfg,watch.actor,record)),"recorded");
  enqueue(execution,fingerprint(record),"accepted");
  assert.ok(jobs.save());
  await f.poll();
  const h = f.history("owner")!, batch = f.source().read()!;
  assert.equal(h.attempts.at(-1)?.result,"accepted");
  const read = () => transitionHistory(cfg,h,batch)!;
  assert.deepEqual(read().acceptance,[observation]);
  assert.equal(read().expiresAt,expiresAt);
  const last = h.attempts.at(-1)!;
  last.references[0] = fingerprint("a different result");
  assert.deepEqual(read().acceptance,[]);
  last.references[0] = fingerprint(observation);
  t.mock.method(Date,"now",() => expiresAt);
  assert.deepEqual(read().acceptance,[]);
  t.mock.restoreAll();
  const later = queue(cfg);
  later.jobs.push({ ...later.jobs.at(-1)!,confirmed:undefined });
  assert.ok(later.save());
  assert.deepEqual(read().acceptance,[]);
});
