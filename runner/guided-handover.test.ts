import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { guidedHandover, guidedOff, guidedOffScope, type GuidedOffHost } from "./guided-handover.ts";
import { checkReceivers } from "./guided-handover-recording.ts";
import { recordOffJourney } from "./off-journey.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { importPrCI } from "./pr-source.ts";
import { readRehearsal, rehearsalReceipt, type RehearsalFacts, type RehearsalSource } from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { supervisedImages } from "./supervised-compatibility.ts";

function observe<K extends "grants"|"browser"|"handover"|"restriction">(s:RehearsalSource,id:K,facts:RehearsalFacts[K]) {
  const {receipt,pin} = rehearsalReceipt(s,id,Date.now(),Date.now()+60000,"observed",facts);
  s.pins[id] = pin;
  Object.assign(s.observations,{[id]:receipt});
}

test("#288 the notebook decision and one #137 link survive a lost issue creation response", async () => {
  const s = rehearsalFixture();
  delete s.specification;
  delete s.handover;
  for (const id of ["browser","handover","restriction"] as const) {
    delete s.observations[id];
    delete s.pins[id];
  }
  const facts = await guidedHandover(s);
  assert.equal(facts.handover.issue,43);
  assert.equal(facts.handover.observed,1);
  assert.doesNotMatch(JSON.stringify(facts),/PRIVATE_|network|loops|off-demo/);
  s.specification = facts.browser.specification;
  s.handover = facts.handover.reservation;
  for (const id of ["browser","handover","restriction"] as const) observe(s,id,facts[id]);
  assert.equal(readRehearsal(s).milestones.B,"verified");
  assert.notEqual(readRehearsal(s).milestones.C,"verified");
  await assert.rejects(guidedHandover({...s,recording:false}));
  await assert.rejects(guidedHandover({...s,repo:"another/project"}));
  let access = true;
  await assert.rejects(guidedHandover(s,() => { const granted = access; access = false; return granted; }));
  s.grants[0].allowed = false;
  await assert.rejects(guidedHandover(s));
});

test("#288 an unavailable receiver, unaccounted send or leaked synthetic excerpt holds the exercise", () => {
  const clean = {model:["clean","clean"],issue:["clean"],pr:["clean"],report:["clean","clean","clean"],push:["clean"]};
  assert.equal(checkReceivers("PRIVATE_CUSTOMER",clean).refused,true);
  for (const key of Object.keys(clean) as (keyof typeof clean)[]) {
    for (const list of [undefined,[],[...clean[key],"another"],clean[key].map(()=>"Contains PRIVATE_Customer")])
      assert.throws(() => checkReceivers("PRIVATE_CUSTOMER",{...clean,[key]:list}));
  }
});

function off(t:TestContext) {
  const f = prFixture(t);
  f.ci.revision = f.pr.head;
  assert.equal(f.local(),"recorded");
  f.result("success");
  assert.equal(importPrCI(f.source),"recorded");
  const s = rehearsalFixture(), {origin,delivery} = f.context.change;
  s.recording = false;
  s.off = {project:origin.project,generation:origin.generation,delivery:delivery!.id,deliveryRevision:delivery!.revision};
  s.policy = origin.policy;
  s.specification = origin.specification.pin;
  s.handover = origin.handover;
  observe(s,"grants",s.observations.grants!.facts!);
  observe(s,"handover",{...s.observations.handover!.facts!,specification:s.specification,
    reservation:s.handover,receipt:origin.receipt});
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()),"sf-guided-off-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const journey = {source:f.source,inventory:() => s.images};
  const saved = recordOffJourney(dir,journey,s.actors.reviewer,{
    ...f.target(),factoryCommit:s.candidate,installation:s.target,images:supervisedImages(s.images)!,
    issue:origin.issue.number,issueId:origin.issue.sourceId,repoId:origin.issue.repoId,
    generation:origin.generation,project:origin.project,policy:s.policy,handover:s.handover,specification:s.specification,
  });
  assert.ok(saved.engineering === "observed" && "reference" in saved && saved.reference);
  const scope = guidedOffScope(s), expiresAt = Date.now()+60000;
  const decision = {scope,attachment:saved.reference,actor:s.actors.reviewer,at:Date.now(),expiresAt,
    facts:{...s.observations.domain!.facts!,decision:"accepted" as const}};
  const host:GuidedOffHost = {...journey,attachment:{dir,reference:saved.reference},
    grant:() => ({scope,expiresAt}),domain:() => decision};
  return {s,f,host,decision};
}

test("#288 live OFF needs separate authority, current sources, exact acceptance and independent domain review", t => {
  const {s,f,host,decision} = off(t);
  assert.equal(guidedOff(s),undefined);
  const facts = guidedOff(s,host);
  assert.equal(facts?.engineering.route,"supervised");
  assert.deepEqual(facts?.domain,decision.facts);
  assert.ok(facts && facts.expiresAt <= decision.expiresAt);
  assert.equal(guidedOff(s,{...host,grant:() => undefined}),undefined);
  assert.equal(guidedOff(s,{...host,grant:() => ({scope:"another",expiresAt:Date.now()+60000})}),undefined);
  assert.equal(guidedOff(s,{...host,domain:() => undefined}),undefined);
  assert.equal(guidedOff(s,{...host,domain:() => ({...decision,actor:s.actor})}),undefined);
  assert.equal(guidedOff(s,{...host,domain:() => ({...decision,expiresAt:Date.now()-1})}),undefined);
  const receipt = f.context.change.origin.receipt;
  f.context.change.origin.receipt = "a".repeat(64);
  assert.equal(guidedOff(s,host),undefined);
  f.context.change.origin.receipt = receipt;
  f.controls.access = false;
  assert.equal(guidedOff(s,host),undefined);
  f.controls.access = true;
  f.hidden.add(facts!.engineering.acceptance);
  assert.equal(guidedOff(s,host),undefined);
  f.hidden.clear();
  assert.equal(guidedOff(s,{...host,domain() { f.hidden.add(facts.engineering.acceptance); return decision; }}),undefined);
  f.hidden.clear();
  assert.equal(guidedOff(s,{...host,domain() { f.advance(); return decision; }}),undefined);
  assert.equal(guidedOff(s,host),undefined);
});
