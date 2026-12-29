import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { finishTurns, guidedTurns, recordTurns } from "./guided-turns.ts";
import { legacyExercise } from "./guided-turns-legacy.ts";
import { recordingLegacy } from "./guided-turns-recording.ts";
import { rehearsalReceipt } from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";

function fixture() {
  const s = rehearsalFixture();
  s.guidance = {provider:"synthetic",model:"recording",maxCalls:8,maxCostCents:0,
    assistant:"recording-assistant",publisher:"recording-publisher",observer:"recording-observer"};
  const {pin,receipt} = rehearsalReceipt(s,"grants",Date.now(),Date.now()+3600000,"observed",s.observations.grants!.facts);
  s.pins.grants = pin;
  s.observations.grants = receipt;
  return s;
}

test("#288 four verified turns stop with edits pending. Only reviewer choices can complete a saved draft",async () => {
  const turns = await recordTurns(fixture(),() => true);
  const saved = JSON.stringify(turns);
  const {assistant,legacy} = turns;
  assert.equal(assistant.live,false);
  assert.equal(assistant.disabled,true);
  assert.equal(assistant.writes,0);
  assert.ok(!("accepted" in assistant) && !("rejected" in assistant));
  assert.deepEqual(assistant.reviews.map(r => r.citations.length),[1,1,2,2]);
  for (const row of assistant.reviews) for (const {label} of row.citations)
    assert.match(label,/\.md @ [a-f0-9]{40} \[\d+, \d+\)$/);
  const sends = assistant.calls.filter(c => c.operation === "model");
  assert.equal(sends.length,8);
  assert.ok(sends[1].at < legacy.startedAt && legacy.startedAt+1000 <= sends[2].at);
  assert.doesNotMatch(saved,/PRIVATE_|authorization|payload|credential|token|dataDir/);
  for (const pair of [["accept","reject"],["reject","accept"],["reject","reject"],["accept","accept"]] as const) {
    const chosen = finishTurns(JSON.parse(saved),[...pair]);
    assert.equal(chosen.accepted,pair.filter(c => c === "accept").length);
    assert.equal(chosen.rejected,2-chosen.accepted);
  }
  assert.throws(() => finishTurns(turns,[]));
  assert.throws(() => finishTurns(turns,Array(2)));
  turns.assistant.reviews[3].edits[0].after = "Changed";
  assert.throws(() => finishTurns(turns,["accept","reject"]));
});

test("#288 no paid fallback on missing onboarding, revoked permission or changed publisher",async () => {
  const s = fixture();
  assert.equal(await guidedTurns({...s,recording:false},() => true),undefined);
  await assert.rejects(recordTurns({...s,recording:false},() => true));
  await assert.rejects(recordTurns(s,() => false));
  s.guidance!.publisher = s.guidance!.assistant;
  await assert.rejects(recordTurns(s,() => true));
});

test("#288 Legacy publishing is once-only and observed under a different identity, with exact acceptance and CI",async t => {
  const root = mkdtempSync(join(tmpdir(),"guided-legacy-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const s = fixture(), host = recordingLegacy(s,join(root,"legacy"));
  const exercise = legacyExercise(s,host,() => true);
  const before = Date.now();
  const start = await exercise.start();
  await assert.rejects(exercise.start());
  const id = fingerprint("recording"), calls = [before,Date.now()].map(at =>
    ({operation:"model",run:id,at,request:id,outcome:id}));
  const read = host.observer.read;
  const finish = () => exercise.finish(start,calls);
  const receipt = await finish();
  assert.equal(receipt.head,s.legacyHead);
  assert.equal(receipt.startedAt,start.observed.at);
  for (const fault of ["head","checks","author","duplicate","paged","missing","stale"]) {
    let first = true;
    host.observer.read = async path => {
      const {body,complete} = await read(path), row = body as any;
      if (fault === "checks" && path.startsWith("commits/")) row.check_runs[0].conclusion = "skipped";
      if (fault === "author" && path === "issues/"+start.issue) row.user.id++;
      if (fault === "stale" && path === "issues/"+start.issue) row.created_at = new Date(0).toISOString();
      if (fault === "missing" && path.includes("/events?")) row.shift();
      if (path.startsWith("pulls?")) {
        if (fault === "head" && !first) row[0].head.sha = "e".repeat(40);
        if (fault === "duplicate") row.push(row[0]);
        first = false;
      }
      return {body,complete:complete && fault !== "paged"};
    };
    await assert.rejects(finish);
  }
  host.observer.read = read;
  assert.deepEqual(await finish(),receipt);
  const lost = recordingLegacy(s,join(root,"lost"));
  let submissions = 0;
  lost.publisher.submit = async () => { submissions++; throw Error("Lost acknowledgement"); };
  const interrupted = legacyExercise(s,lost,() => true);
  await assert.rejects(interrupted.start());
  await assert.rejects(interrupted.start());
  assert.equal(submissions,1);
  let active = true;
  const revoked = legacyExercise(s,lost,() => active);
  const pending = revoked.start();
  active = false;
  await assert.rejects(pending);
  assert.equal(submissions,1);
});
