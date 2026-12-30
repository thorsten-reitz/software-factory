import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { changesFixture } from "../admin/workspace-changes-fixture.ts";
import { historyStatus } from "./action-history.ts";

const security = "security-data-protection";

function fixture(t:TestContext,mode:"first"|"policy"|"rebase"|"force") {
  const data = changesFixture(t,"en","light",mode);
  const { shared,specialists } = data;
  const { target } = shared;
  const read = () => specialists.changes("owner",target);
  const topic = () => read()!.topics.find(row => row.perspective === security)!;
  const id = shared.read("owner")!.findings.find(r => !r.stale && r.key === "road-parser")!.id;
  const facts = () => specialists.facts("owner",target,id,"merge")![0];
  return { ...data,target,id,read,topic,facts };
}

test("#219 a new requirement reopens an optional assessment on the identical base and head",t => {
  const { cfg,topic,target,facts,id } = fixture(t,"policy");
  const before = historyStatus(cfg);
  const current = topic();
  assert.equal(current.baseline,"available");
  assert.equal(current.previous!.head,target.subject.head);
  assert.equal(current.previous!.base,target.subject.base);
  assert.equal(current.previous!.judgement,"clear");
  assert.ok(current.required && current.attention && current.reasons.includes("policy"));
  assert.ok(current.rows.some(row => row.before === id && row.after === id && row.renew));
  assert.equal(facts().state,"outstanding");
  assert.equal(facts().reference,undefined);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#219 a change of base alone invalidates the previous decision even for identical findings",t => {
  const { topic,revisions,target,id,facts } = fixture(t,"rebase");
  const current = topic();
  assert.equal(current.previous!.head,target.subject.head);
  assert.equal(current.previous!.base,revisions.base);
  assert.notEqual(current.previous!.base,target.subject.base);
  assert.ok(current.reasons.includes("base") && current.attention);
  assert.ok(current.rows.some(row => row.after === id && row.renew && row.before && row.before !== id));
  assert.equal(facts().reference,undefined);
});

test("#219 a first review can be explicitly assessed and withdrawn without restoring a decision",t => {
  const { specialists,target,id,topic,facts } = fixture(t,"first");
  const initial = topic();
  assert.equal(initial.baseline,"first");
  assert.equal(initial.previous,undefined);
  assert.ok(initial.required && initial.attention);
  const submit = (action:object) => {
    const { version } = specialists.read("owner",target,id)!.detail!;
    return specialists.submit("owner",target,id,{ version,perspective:security,...action });
  };
  const decision = submit({ kind:"assess",judgement:"clear",text:"Checked the names in parser errors." });
  assert.equal(decision.status,200);
  assert.equal(topic().previous!.head,target.subject.head);
  assert.ok(facts().reference);
  assert.equal(submit({ kind:"withdraw",reply:decision.id,text:"I need to inspect another input." }).status,200);
  const withdrawn = topic();
  assert.equal(withdrawn.baseline,"withdrawn");
  assert.ok(withdrawn.attention);
  assert.equal(facts().reference,undefined);
});

test("#219 losing retained access after a replacement head hides the earlier revision and feedback",t => {
  const { cfg,read,shared,revisions } = fixture(t,"force");
  const before = historyStatus(cfg);
  const visible = read()!;
  const ui = visible.topics.find(row => row.perspective === "ui-ux")!;
  assert.equal(ui.previous!.head,revisions.a);
  assert.ok(ui.rows.some(row => row.open.some(event => event.text === "Which road is missing from the map?")));
  // Revoke the historical grant between opening an original and returning
  // the comparison. Neither an interrupted read nor a retry may disclose it.
  const hidden = new RegExp(revisions.a + "|Which road is missing|Flag missing roads");
  shared.controls.after = () => { shared.controls.retained = false; };
  const interrupted = read();
  if (interrupted) assert.doesNotMatch(JSON.stringify(interrupted),hidden);
  shared.controls.after = () => {};
  const limited = read()!;
  assert.doesNotMatch(JSON.stringify(limited),hidden);
  const current = limited.topics.find(row => row.perspective === security)!;
  assert.equal(current.baseline,"unavailable");
  assert.ok(current.attention);
  assert.equal(current.previous,undefined);
  assert.equal(current.rows.length,2);
  assert.ok(current.rows.every(row => row.after && !row.before && row.status === "unverified"));
  shared.controls.retained = true;
  assert.deepEqual(read(),visible);
  assert.deepEqual(historyStatus(cfg),before);
});
