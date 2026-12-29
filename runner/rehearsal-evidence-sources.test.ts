import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { recordOffJourney } from "./off-journey.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { importPrCI } from "./pr-source.ts";
import { readRehearsal, rehearsalReceipt, type RehearsalFacts, type RehearsalSource } from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { engineeringEvidence, recoveryEvidence } from "./rehearsal-evidence-sources.ts";
import { fingerprint } from "./security-action-storage.ts";
import { captureSupervisedBackup, restoreSupervisedBackup } from "./supervised-backup.ts";
import { supervisedImages } from "./supervised-compatibility.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";

function directory(t: TestContext) {
  const path = mkdtempSync(join(realpathSync.native(tmpdir()),"sf-observation-"));
  t.after(() => rmSync(path,{recursive:true,force:true}));
  return path;
}

function observed<K extends "engineering" | "recovery" | "grants" | "handover">(
    s: RehearsalSource, id: K, facts: RehearsalFacts[K]) {
  const { receipt,pin } = rehearsalReceipt(s,id,Date.now(),Date.now()+60000,"observed",facts);
  s.pins[id] = pin;
  Object.assign(s.observations,{[id]:receipt});
  return readRehearsal(s).steps.find(row => row.id === id)!;
}

test("#286 imports a #251 fenced recovery without exposing the archive or escrow data", t => {
  const { cfg } = handoverFixture(t);
  const root = directory(t), registry = join(root,"registry");
  mkdirSync(registry,{mode:0o700});
  writeFileSync(join(registry,"bindings.json"),'{"name":"PRIVATE_WORKER"}',{mode:0o600});
  const host = { load:() => cfg, registry, inspect:() => ({fenced:true,policy:fingerprint("policy"),
    grants:fingerprint("grant"),credentials:fingerprint("escrow")}) };
  const rsa = generateKeyPairSync("rsa",{modulusLength:3072}), ed = generateKeyPairSync("ed25519");
  const copy = captureSupervisedBackup(host,{
    recipient:Buffer.from(rsa.publicKey.export({format:"pem",type:"spki"})),
    signing:Buffer.from(ed.privateKey.export({format:"pem",type:"pkcs8"})),
  });
  const held = restoreSupervisedBackup(host,copy.archive,{
    verifier:Buffer.from(ed.publicKey.export({format:"pem",type:"spki"})),
    identity:Buffer.from(rsa.privateKey.export({format:"pem",type:"pkcs8"})),
  },copy.reference,join(root,"stage"));
  const custody = {drained:true,reconciled:true,witness:fingerprint("custody")};
  const facts = recoveryEvidence(copy,held,copy.reference,custody);
  assert.equal(observed(rehearsalFixture(),"recovery",facts).reason,"recording");
  assert.doesNotMatch(JSON.stringify(facts),/archive|PRIVATE_|escrow|key/);
  assert.throws(() => recoveryEvidence(copy,held,fingerprint("newer"),custody));
  assert.throws(() => recoveryEvidence(copy,{...held,sequence:held.sequence+1},copy.reference,custody));
});

for (const route of ["recording","supervised"] as const) {
  test("#286 replays an original #252 " + route + " engineering attachment on the exact PR head", t => {
    const f = prFixture(t,route);
    f.ci.revision = f.pr.head;
    assert.equal(f.local(),"recorded");
    f.result("success");
    assert.equal(importPrCI(f.source),"recorded");
    const s = rehearsalFixture(), { origin,delivery } = f.context.change;
    s.recording = route === "recording";
    s.off = {project:origin.project,generation:origin.generation,delivery:delivery!.id,deliveryRevision:delivery!.revision};
    s.policy = origin.policy;
    s.specification = origin.specification.pin;
    s.handover = origin.handover;
    observed(s,"grants",s.observations.grants!.facts!);
    observed(s,"handover",{...s.observations.handover!.facts!,specification:s.specification,
      reservation:s.handover,receipt:origin.receipt});
    const dir = directory(t);
    const saved = recordOffJourney(dir,{source:f.source,inventory:() => s.images},"owner",{
      ...f.target(), factoryCommit:s.candidate, installation:s.target, images:supervisedImages(s.images)!,
      issue:origin.issue.number, issueId:origin.issue.sourceId, repoId:origin.issue.repoId,
      generation:origin.generation, project:origin.project, policy:s.policy, handover:s.handover,
      specification:s.specification,
    });
    assert.equal(saved.milestone,"pending");
    assert.ok("reference" in saved && saved.reference);
    const facts = engineeringEvidence(dir,saved.reference,s);
    const step = observed(s,"engineering",facts);
    assert.equal(step.state,"verified");
    assert.ok(facts.originalCI.length && facts.acceptance);
    assert.deepEqual(step.details?.originals?.map(r => r.reference),
      [saved.reference,facts.acceptance,...facts.originalCI]);
    const view = observed(s,"domain",{...s.observations.domain!.facts!,head:f.pr.head});
    assert.equal(view.details?.url,route === "supervised" ? "https://github.com/" + f.pr.repo + "/pull/" + f.pr.number : undefined);
    assert.doesNotMatch(JSON.stringify(facts),/PRIVATE_|https|github|owner/);
    assert.notEqual(readRehearsal(s).milestones.C,"verified");
    assert.throws(() => engineeringEvidence(dir,fingerprint("wrong"),s));
    assert.throws(() => engineeringEvidence(dir,saved.reference,{...s,recording:!s.recording}));
    s.head = "e".repeat(40);
    assert.throws(() => engineeringEvidence(dir,saved.reference,s));
    assert.equal(readRehearsal(s).steps.find(r => r.id === "engineering")?.state,"stale");
  });
}
