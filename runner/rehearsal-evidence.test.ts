import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readRehearsal, redactedRehearsal, rehearsalBinding, rehearsalReceipt, type RehearsalSource, type StepId,
} from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";

function step(s: RehearsalSource, id: StepId, at = Date.now()) {
  return readRehearsal(s,at).steps.find(row => row.id === id)!;
}
function replace(source: RehearsalSource, id: StepId,
    outcome: "observed" | "uncertain" | "denied" | "failed" | "pending" = "observed") {
  const { at,expiresAt,facts } = source.observations[id]!;
  const { receipt,pin } = rehearsalReceipt(source,id,at,expiresAt,outcome,facts);
  source.pins[id] = pin;
  Object.assign(source.observations,{[id]:receipt});
}

test("#286 a candidate can be selected before any issue, specification or PR exists", () => {
  const s = rehearsalFixture();
  const binding = rehearsalBinding(s);
  s.observations = {};
  s.pins = {};
  delete s.head;
  delete s.pr;
  delete s.legacyHead;
  delete s.specification;
  delete s.handover;
  assert.equal(rehearsalBinding(s),binding);
  assert.ok(readRehearsal(s).steps.every(row => row.state === "pending" && !row.details));
});

test("#286 deterministic replay distinguishes a recording from live A and supervised C", () => {
  const s = rehearsalFixture();
  const record = readRehearsal(s);
  assert.deepEqual(readRehearsal(JSON.parse(JSON.stringify(s))),record);
  assert.deepEqual(record.milestones,{ A:"pending", B:"verified", C:"pending" });
  assert.deepEqual(record.steps.filter(row => row.state !== "verified").map(row => row.id),["domain"]);
  assert.equal(step(s,"domain").actor,"author");
  assert.equal(step(s,"domain").details?.url,undefined);
  assert.deepEqual(step(s,"ci").details?.originals,
    [{kind:"ci",reference:s.observations.ci!.facts!.runs[0].reference}]);
  assert.deepEqual(step(s,"recovery").details?.originals?.map(r => r.kind),["archive","witness"]);
  assert.deepEqual(step(s,"engineering").details?.originals?.map(r => r.kind),["engineering","acceptance","ci"]);
  s.observations.domain!.facts!.decision = "accepted";
  replace(s,"domain");
  assert.equal(step(s,"domain").reason,"recording");
  assert.equal(readRehearsal(s).milestones.C,"pending");
  s.recording = false;
  assert.ok(readRehearsal(s).steps.every(v => v.state === "stale"));
  for (const {id} of record.steps) replace(s,id);
  assert.equal(step(s,"assistant").state,"unknown");
  assert.equal(step(s,"engineering").state,"pending");
  assert.equal(step(s,"domain").details,undefined);
});

test("#286 changed identities, image drift, role changes and expiry invalidate the appropriate proofs", () => {
  const s = rehearsalFixture(), bind = rehearsalBinding(s);
  assert.notEqual(rehearsalBinding({...s,candidate:"e".repeat(40)}),bind);
  assert.notEqual(rehearsalBinding({...s,target:"another"}),bind);
  assert.notEqual(rehearsalBinding({...s,deliveryRevision:2}),bind);
  assert.notEqual(rehearsalBinding({...s,run:rehearsalFixture().run}),bind);
  const images = structuredClone(s.images);
  images.installed.job.digest = images.installed.runner.digest;
  assert.equal(rehearsalBinding({...s,images}),bind);
  assert.equal(step({...s,images},"upgrade").reason,"inventory");
  assert.equal(step({...s,images},"engineering").state,"stale");
  images.installed = structuredClone(images.reviewed);
  images.installed.admin.protocol = "2";
  assert.equal(step({...s,images},"upgrade").reason,"inventory");
  const before = readRehearsal(s);
  s.head = "c".repeat(40);
  assert.equal(step(s,"engineering").state,"stale");
  assert.equal(step(s,"domain").details,undefined);
  assert.equal(step(s,"assistant").state,"verified");
  const moved = readRehearsal(s);
  assert.notEqual(moved.revision,before.revision);
  s.actors.consultant = "other";
  assert.equal(step(s,"assistant").state,"stale");
  assert.notEqual(readRehearsal(s).revision,moved.revision);
  s.grants[0].allowed = false;
  assert.equal(readRehearsal(s).grants[0].allowed,false);
  assert.equal(step(s,"assistant").state,"denied");
  assert.equal(step(s,"assistant").details,undefined);
  assert.equal(step(s,"ci").state,"verified");
  s.grants[0].allowed = true;
  s.grants[0].revision = fingerprint("reissued");
  assert.equal(step(s,"grants").state,"stale");
  assert.equal(step(s,"grants",s.grants[0].expiresAt).reason,"expired");
  s.grants.shift();
  assert.equal(step(s,"grants").reason,"missing");
  s.grants.push(s.grants[0]);
  assert.throws(() => readRehearsal(s));
});

test("#286 loss, tampering, incomplete evidence, failed checks and uncertain effects stay separate", () => {
  const s = rehearsalFixture();
  delete s.observations.assistant;
  assert.equal(step(s,"assistant").reason,"missing");
  assert.equal(step(s,"legacy").state,"unknown");
  delete s.pins.assistant;
  assert.equal(step(s,"assistant").state,"pending");
  s.observations.ci!.facts!.runs.push(s.observations.ci!.facts!.runs[0]);
  assert.equal(step(s,"ci").state,"unknown");
  replace(s,"ci");
  assert.equal(step(s,"ci").state,"pending");
  s.observations.ci!.facts!.runs[0].result = "failure";
  replace(s,"ci");
  assert.equal(step(s,"ci").state,"failed");
  s.observations.ci!.facts!.runs[0].result = "unknown";
  replace(s,"ci");
  assert.equal(step(s,"ci").state,"unknown");
  s.observations.restriction!.facts!.receivers.model = true;
  replace(s,"restriction");
  assert.equal(step(s,"restriction").state,"failed");
  s.observations.recovery!.facts!.restore.unknown = 1;
  replace(s,"recovery");
  assert.equal(step(s,"recovery").state,"failed");
  replace(s,"handover","uncertain");
  assert.equal(step(s,"handover").reason,"uncertain");
  assert.equal(step(s,"engineering").state,"stale");
  assert.equal(step(s,"domain").details,undefined);
  const old = rehearsalFixture();
  old.observations.legacy!.facts!.startedAt = old.startedAt;
  replace(old,"legacy");
  assert.equal(step(old,"legacy").state,"unknown");
  old.checks.push("new required scan");
  assert.equal(step(old,"ci").state,"stale");
  old.policy = fingerprint("updated");
  assert.ok(readRehearsal(old).steps.every(row => row.state === "stale"));
});

test("#286 private projection picks reviewed fields, summary omits even opaque references", () => {
  const s = rehearsalFixture();
  const review = s.observations.assistant!.facts!.reviews[0];
  Object.assign(review,{ answer:"PRIVATE_ANSWER", prompt:"RAW_PROMPT", token:"RAW_TOKEN" });
  Object.assign(review.citations[0],{ private:"RAW_LOG" });
  replace(s,"assistant");
  const record = readRehearsal(s);
  const summary = redactedRehearsal(record);
  assert.match(JSON.stringify(record),/PRIVATE_ANSWER/);
  assert.doesNotMatch(JSON.stringify(record),/RAW_/);
  assert.doesNotMatch(JSON.stringify(summary),/PRIVATE_|RAW_|owner|author|demo|components|[a-f0-9]{32}|https?:/);
  assert.ok(summary.steps.every(s => Object.keys(s).length === 2));
  assert.throws(() => readRehearsal(summary as unknown as RehearsalSource));
});
