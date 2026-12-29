import assert from "node:assert/strict";
import { test } from "node:test";
import { readRehearsal, rehearsalReceipt } from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { recordedAssistant } from "./rehearsal-evidence-sources.ts";
import { fingerprint } from "./security-action-storage.ts";
import { modelAdapter } from "./workbench-model.ts";
import { verifiedCalls } from "./workbench-release.ts";
import { prompts, releasePilot, type PilotReview } from "./workbench-release-pilot.ts";

test("#233 the staging walkthrough can be exercised offline against real Git objects without live credit", async t => {
  // Advance by reviewed turns so filesystem latency cannot expire the
  // synthetic session. The live pilot continues to use wall time.
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const source = rehearsalFixture(), turns: PilotReview[] = [], pins: string[] = [];
  const posts: string[] = [];
  const adapter = modelAdapter(() => ({
    registration: { version: 1, deployment: "staging", target: "another-pilot", provider: "synthetic",
      model: "recording", revision: "rehearsal-v1", routes: {
        model: { destination: "recording", audience: "engine-team" }, source: { destination: "host", audience: "engine-team" },
      } },
    tools: ["read", "search"],
    limits: { maxRequestBytes: 8192, maxResponseBytes: 65536, maxOutputTokens: 512, timeoutMs: 30000 },
    encode: messages => JSON.stringify({ messages }),
    async send(payload) {
      const body = Buffer.from(payload).toString();
      posts.push(body);
      const { instruction, passages } = JSON.parse(JSON.parse(body).messages.at(-1).content);
      const step = prompts.indexOf(instruction);
      assert.ok(step >= 0);
      const usage = { input: 20, output: 15 };
      if (!passages.length) return { result: { usage, text: "", proposal: step < 2 ?
        { name: "read", resource: step === 0 ? "ends" : "coverage" } : { name: "search", query: "match" } } };
      const hunks = [{ start: 0, end: 16, before: "Match endpoints.", after: "Match within one metre." },
        { start: 17, end: 36, before: "Check connectivity.", after: "Count components." }];
      const text = JSON.stringify({ text: "Local matches alone are insufficient.",
        citations: passages.map((p: { key: string }) => p.key), ...(step === 3 && { hunks }) });
      // The live model asked for the same guide again on staging.
      if (step === 1 && !body.includes('"correction"'))
        return { result: { usage, text: "", proposal: { name: "read", resource: "coverage" } } };
      // The live model wrapped its first answer like this on staging.
      return { result: { usage, text: step % 3 ? text : "```json\n" + text + "\n```" } };
    },
  }));
  const pilot = releasePilot(adapter);
  t.after(pilot.cleanup);
  const reviews: string[] = [];
  const proof = await pilot.exercise(async (step, turn) => {
    assert.equal(turn.instruction, prompts[step]);
    assert.ok(turn.answer && turn.citations.length);
    assert.equal(turn.edits.length, step === 3 ? 2 : 0);
    reviews.push(turn.receipt);
    turns.push(turn);
    pins.push(fingerprint(turn));
    t.mock.timers.tick(1500);
  });
  assert.equal(proof.mode, "test");
  assert.equal(new Set(reviews).size, 4);
  assert.equal(proof.calls.length, 15);
  assert.equal(verifiedCalls(pilot.dataDir, proof).length, 15);
  assert.throws(() => verifiedCalls(pilot.dataDir, { ...proof, calls: proof.calls.slice(1) }));
  assert.throws(() => verifiedCalls(pilot.dataDir, { ...proof, mode: "live" }));
  assert.equal(proof.writes, 0);
  assert.ok(proof.disabled);
  assert.equal(posts.length, 9);
  assert.ok(posts.every(p => !p.includes("PRIVATE_")));
  assert.doesNotMatch(JSON.stringify(proof), /match|road|answer|passages|token|SECRET/i);
  await assert.rejects(pilot.exercise(async () => {}));
  assert.equal(posts.length, 9);

  await t.test("#286 reopens the original four-turn journal without another send", () => {
    const read = () => recordedAssistant(pilot.dataDir,proof,turns,pins);
    const first = read();
    assert.equal(first.live,false);
    assert.deepEqual(read(),first);
    const {receipt,pin} = rehearsalReceipt(source,"assistant",Date.now(),Date.now()+60000,"observed",first);
    source.observations.assistant = receipt;
    source.pins.assistant = pin;
    const step = readRehearsal(source).steps.find(s => s.id === "assistant")!;
    assert.equal(step.reason,"recording");
    assert.deepEqual(step.details?.reviews,turns.map(({receipt,answer,citations,edits}) =>
      ({reference:receipt,answer,citations,edits})));
    assert.doesNotMatch(JSON.stringify(step),/instruction|operations|payload/);
    assert.throws(() => recordedAssistant(pilot.dataDir,{...proof,mode:"live"},turns,pins));
    assert.throws(() => recordedAssistant(pilot.dataDir,{...proof,calls:proof.calls.slice(1)},turns,pins));
    turns[1].answer = "changed";
    assert.throws(read);
    assert.equal(posts.length,9);
  });
});
