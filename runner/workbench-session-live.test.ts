import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { modelFixture } from "./workbench-model-fixture.ts";
import { workbenchSession, type SessionProgress } from "./workbench-session.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";
import { explanation } from "./workbench-sources-fixture.ts";

const question = "Measure connected components or require a connected graph?";
const uncertainties = ["No traversal result is available."];
const first = { start: 0, end: 4, before: "What", after: "Which areas" };
const second = { start: 5, end: 7, before: "do", after: "should" };

function live(t: TestContext, action: "ask" | "edit", fields: object) {
  const x = sessionFixture(t), send = x.respond.next;
  const events: SessionProgress[] = [];
  x.host.onProgress = event => events.push(event);
  x.respond.next = async (...args) => {
    args[3]("PRIVATE_PARTIAL");
    const response = await send(...args);
    if ("result" in response && !response.result.proposal)
      response.result.text = JSON.stringify({ ...JSON.parse(response.result.text), ...fields });
    return response;
  };
  const { reference } = x.loop.register({ ...x.task, action, lang: "en" })!;
  return { ...x, events, reference };
}

test("#231 Ask streams only durable progress and verified text, with a question and evidence after restart", async t => {
  const { loop, host, reference, events, sends, task, example } = live(t, "ask", { question, uncertainties });
  const saved = structuredClone(example.saved);
  assert.deepEqual(events, []);
  assert.equal(loop.register({ ...task, action: "edit", lang: "en" }), undefined);
  const result = await loop.run(reference);
  assert.ok(result?.answer, JSON.stringify(result));
  const { answer, steps } = result;
  assert.deepEqual(events, [
    ...steps.flatMap(step => [{ reference, type: "proposed", operation: step.operation },
      { reference, type: "confirmed", ...step }]),
    { reference, type: "answer", text: explanation },
  ]);
  assert.equal(events.length, 7);
  for (const body of sends) assert.deepEqual(JSON.parse(body.toString()).response, { action: "ask", lang: "en" });
  assert.equal(answer.question, question);
  assert.deepEqual(answer.uncertainties, uncertainties);
  assert.equal(answer.hunks, undefined);
  const restart = workbenchSession(host);
  assert.deepEqual(restart.view(reference)?.answer, answer);
  assert.equal(restart.open(reference, answer.citations[0])?.text, example.bodies.get("coverage"));
  assert.deepEqual(example.saved, saved);
  assert.equal(events.length, 7);
});

test("#231 complete relative edits survive restart without applying them or repeating a call", async t => {
  const hunks = [first, second];
  const { loop, host, reference, sends, example } = live(t, "edit", { hunks });
  const saved = structuredClone(example.saved);
  host.onProgress = () => { throw Error("Disconnected"); };
  const result = await loop.run(reference);
  assert.deepEqual(result?.answer?.hunks, hunks);
  assert.deepEqual((await workbenchSession(host).run(reference))?.answer, result?.answer);
  assert.equal(sends.length, 2);
  assert.deepEqual(example.saved, saved);
  example.saved.text = "Changed selection";
  assert.equal(loop.view(reference)?.answer, undefined);
});

for (const action of ["ask", "edit"] as const) {
  test("#231 withhold the whole reply for " + (action === "ask" ? "an edit in Ask" : "overlapping edits"), async t => {
    const hunks = action === "ask" ? [first] : [first, first];
    const { loop, reference, events, host } = live(t, action, { hunks });
    const result = await loop.run(reference);
    assert.equal(result?.reason, "invalid", JSON.stringify(result));
    assert.equal(result.answer, undefined);
    assert.equal(workbenchSession(host).view(reference)?.answer, undefined);
    assert.equal(events.at(-1)?.type, "confirmed");
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE_PARTIAL|Which areas|network-wide|coverage/);
  });
}

test("#231 losing access after the final send prevents answering the connected observer", async t => {
  const { loop, host, reference, events, sends } = live(t, "ask", { question });
  host.onProgress = event => {
    events.push(event);
    if (event.type === "confirmed" && sends.length === 2) host.source.target.actor = "other";
  };
  assert.equal(await loop.run(reference), undefined);
  assert.equal(sends.length, 2);
  assert.equal(loop.view(reference), undefined);
  assert.equal(events.some(event => event.type === "answer"), false);
});

test("#231 bind the Anthropic language and response contract to the exact model payload", t => {
  const { adapter, runtime, turn } = modelFixture(t, 12345);
  const prepare = (action: "ask" | "edit", lang: "de" | "en") =>
    adapter.prepare(runtime.sources, { ...turn, response: { action, lang } });
  const ask = prepare("ask", "de")!, edit = prepare("edit", "en")!;
  const prompt = (body: Buffer) => JSON.parse(body.toString()).system;
  assert.match(prompt(ask.payload), /German.*uncertainties.*question.*Never include edits/);
  assert.match(prompt(edit.payload), /English.*hunks.*UTF-16 offsets relative to the selection/);
  assert.notDeepEqual(ask.root, prepare("ask", "en")!.root);
  assert.notDeepEqual(edit.root, prepare("ask", "en")!.root);
  assert.equal(prepare("write" as "ask", "en"), undefined);
  // The API enforces the shape. Ask cannot return edits, Edit cannot ask.
  const format = (body: Buffer) => JSON.parse(body.toString()).output_config.format;
  assert.equal(format(ask.payload).type, "json_schema");
  const { schema } = format(ask.payload), edits = format(edit.payload).schema;
  assert.deepEqual([schema.required, Object.keys(schema.properties), schema.additionalProperties],
    [["text", "citations"], ["text", "citations", "question", "uncertainties"], false]);
  assert.deepEqual([edits.required, Object.keys(edits.properties)],
    [["text", "citations", "hunks"], ["text", "citations", "hunks", "uncertainties"]]);
  assert.equal(edits.properties.hunks.items.additionalProperties, false);
  assert.equal(JSON.parse(adapter.prepare(runtime.sources, turn)!.payload.toString()).output_config, undefined);
});
