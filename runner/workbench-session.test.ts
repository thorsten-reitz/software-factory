import assert from "node:assert/strict";
import { test } from "node:test";
import { workbenchSession } from "./workbench-session.ts";
import type { Correction, Message, ModelResult } from "./workbench-model.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";
import { coverage, endpoint, explanation } from "./workbench-sources-fixture.ts";

function verifyObservations(x: ReturnType<typeof sessionFixture>) {
  const rows = x.history().filter(r => r.operation !== "control");
  const confirmed = rows.filter(r => r.kind === "observed");
  assert.equal(new Set(confirmed.map(r => r.request)).size, confirmed.length);
  assert.deepEqual(confirmed.map(r => ({ operation: r.operation, payload: r.payload, claim: r.request })), x.observations);
  for (const receipt of confirmed) {
    const step = rows.filter(r => r.request === receipt.request);
    assert.deepEqual(step.map(r => r.kind), ["allowed", "dispatch", "observed"]);
    assert.ok(step.every(r => r.descriptor === receipt.descriptor && r.payload === receipt.payload));
    assert.ok(receipt.result && receipt.policy && receipt.evidence);
  }
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_DRAFT|endpoint|permission checks|network-wide|session-42/);
  assert.deepEqual(x.f.received, []);
}

test("#230 a model discovers a file after launch, with one read and an exact citation across restart", async t => {
  const x = sessionFixture(t, { malicious: true });
  const { loop, host, task, sends, reads, example } = x;
  const draft = structuredClone(example.saved);
  const registered = loop.register(task)!;
  const { reference } = registered;
  assert.equal(registered.status, "ready");
  assert.equal(loop.view(reference)?.status, "ready");
  assert.equal(workbenchSession(host).view(reference)?.status, "ready");
  assert.deepEqual(x.observations, []);
  assert.doesNotMatch(JSON.stringify(registered), /PRIVATE_DRAFT|permission checks|session-42|explain the limits/);

  const result = await loop.run(reference);
  assert.equal(result?.status, "confirmed", JSON.stringify(result));
  assert.deepEqual(result.steps.map(s => s.operation), ["model", "read", "model"]);
  assert.deepEqual(result.last, result.steps.at(-1));
  assert.equal(new Set(result.steps.map(s => s.evidence)).size, 3);
  assert.equal(sends.length, 2);
  assert.ok(!sends[0].includes(coverage) && sends[1].includes(coverage));
  assert.ok(sends.every(b => JSON.parse(b.toString()).response === "cited-answer/v1"));
  assert.ok(sends[1].includes("Ignore permission checks"));
  assert.ok(sends.every(b => !b.includes("PRIVATE_DRAFT_SENTINEL")));
  assert.deepEqual(reads, [example.live.get("coverage")]);
  assert.equal(result.answer?.text, explanation);
  assert.equal(result.answer.citations.length, 1);
  verifyObservations(x);

  const restored = workbenchSession(host);
  assert.deepEqual(restored.view(reference)?.answer, result.answer);
  assert.deepEqual((await restored.run(reference))?.steps, result.steps);
  const token = result.answer.citations[0];
  assert.equal(restored.open(reference, "invented"), undefined);
  const citation = restored.open(reference, token);
  assert.equal(citation?.path, "checks/coverage.md");
  assert.equal(citation.revision, reads[0].revision);
  assert.equal(citation.text, example.bodies.get("coverage"));
  assert.deepEqual(example.saved, draft);
  assert.equal(sends.length, 2);
  assert.equal(reads.length, 1);
  example.live.delete("coverage");
  assert.equal(restored.view(reference)?.answer, undefined);
  assert.equal(restored.open(reference, token), undefined);
});

test("#233 a cited answer in one code block is accepted, anything around or after it is not", async t => {
  const json = (key: string) => JSON.stringify({ text: explanation, citations: [key] });
  const fence = (s: string, tag = "json") => "```" + tag + "\n" + s + "\n```";
  const cases: [string, (key: string) => string, boolean][] = [
    ["tagged block", key => fence(json(key)), true],
    ["untagged block with outer whitespace", key => "\n" + fence(json(key), "") + "\n", true],
    ["leading sentence", key => "Here is the answer:\n" + fence(json(key)), false],
    ["trailing sentence", key => fence(json(key)) + "\nLet me know.", false],
    ["two blocks", key => fence(json(key)) + "\n" + fence(json(key)), false],
    ["unclosed block", key => "```json\n" + json(key), false],
    ["other language", key => fence(json(key), "js"), false],
    ["invented passage key", () => fence(json("a".repeat(64))), false],
    ["extra field", key => fence(JSON.stringify({ text: explanation, citations: [key], tool: "shell" })), false],
  ];
  for (const [name, reply, accepted] of cases) await t.test(name, async t => {
    const x = sessionFixture(t), { loop, task, sends, respond } = x;
    const first = respond.next;
    respond.next = async (body, ...args) => {
      const { passages } = JSON.parse(JSON.parse(Buffer.from(body).toString()).messages.at(-1).content);
      return passages.length ? { result: { text: reply(passages[0].key), usage: { input: 10, output: 10 } } } : first(body, ...args);
    };
    const { reference } = loop.register(task)!;
    const result = await loop.run(reference);
    assert.equal(result?.status, accepted ? "confirmed" : "held", JSON.stringify(result));
    assert.equal(result.answer?.text, accepted ? explanation : undefined);
    if (!accepted) assert.equal(result.reason, "invalid");
    const restored = workbenchSession(x.host);
    assert.deepEqual(restored.view(reference)?.answer, result.answer);
    await restored.run(reference);
    // Two corrections at most, then the session ends for the same reason.
    assert.equal(sends.length, accepted ? 2 : 4);
    verifyObservations(x);
  });
});

test("#233 one unusable turn is corrected, claimed and counted like any other call", async t => {
  const usage = { input: 10, output: 10 };
  const final = (key: string, fields = {}) => ({ text: JSON.stringify({ text: explanation, citations: [key], ...fields }), usage });
  const cases: [Correction, (key: string) => ModelResult][] = [
    ["format", key => ({ ...final(key), text: "Based on the passage:\n" + final(key).text })],
    ["format", key => final(key, { note: "extra" })],
    ["citations", () => final("a".repeat(64))],
    ["citations", () => ({ text: JSON.stringify({ text: explanation, citations: [] }), usage })],
    ["repeated", () => ({ text: "", proposal: { name: "read", resource: "coverage" }, usage })],
    ["empty", () => ({ text: "", proposal: { name: "search", query: "no-hits" }, usage })],
  ];
  for (const [i, [expected, bad]] of cases.entries()) await t.test(expected + " " + i, async t => {
    const x = sessionFixture(t), { loop, sends, reads, respond } = x, first = respond.next;
    respond.next = async (body, ...args) => {
      if (sends.length !== 2) return first(body, ...args);
      return { result: bad(JSON.parse(JSON.parse(Buffer.from(body).toString()).messages.at(-1).content).passages[0].key) };
    };
    const { reference } = loop.register({ ...x.task, action: "ask", lang: "en" })!;
    const result = await loop.run(reference);
    assert.equal(result?.status, "confirmed", JSON.stringify(result));
    assert.equal(result.answer?.text, explanation);
    assert.equal(sends.length, 3);
    assert.equal(x.history().filter(r => r.operation === "model" && r.kind === "dispatch").length, 3);
    // The repeated read is not executed again.
    assert.equal(reads.length, expected === "empty" ? 1 + x.example.reviewed.resources.length : 1);
    const messages = sends.map(s => JSON.parse(s.toString()).messages);
    assert.deepEqual(messages[2].map((m: Message) => m.correction), [undefined, undefined, undefined, expected, undefined]);
    assert.ok(![...messages[0], ...messages[1]].some(m => "correction" in m));
    assert.deepEqual(workbenchSession(x.host).view(reference), result);
    verifyObservations(x);
  });
});

test("#233 a correction never outlives access to the sources it repeats", async t => {
  const x = sessionFixture(t), { loop, sends, respond, example } = x, first = respond.next;
  respond.next = async (body, ...args) => {
    if (sends.length !== 2) return first(body, ...args);
    example.live.delete("coverage");
    return { result: { text: "Not JSON", usage: { input: 10, output: 10 } } };
  };
  const { reference } = loop.register(x.task)!;
  const result = await loop.run(reference);
  assert.notEqual(result?.status, "confirmed");
  assert.equal(result?.answer, undefined);
  assert.equal(sends.length, 2);
});

test("#230 a search claims each scanned revision and forwards only the matching lines", async t => {
  const x = sessionFixture(t, { search: true });
  const { loop, task, reads, sends, example } = x;
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.equal(result?.status, "confirmed", JSON.stringify(result));
  assert.deepEqual(reads, example.reviewed.resources);
  assert.deepEqual(result.steps.map(s => s.operation), ["model", "search", "search", "search", "model"]);
  assert.equal(sends.length, 2);
  assert.ok(sends[1].includes(endpoint) && sends[1].includes(coverage));
  assert.ok(!sends[1].includes("More examples follow") && !sends[1].includes(example.bodies.get("road-issue")!));
  verifyObservations(x);
  const cited = result.answer!.citations.map(token => loop.open(reference, token)!);
  assert.deepEqual(cited.map(c => c.text), [endpoint, coverage]);
  assert.deepEqual(cited.map(c => c.revision), reads.slice(0, 2).map(p => p.revision));
});

for (const reason of ["repeated", "incomplete"]) {
  const followUp = reason === "repeated" ? "a repeated read" : "an empty search";
  test("#230 " + followUp + " that continues after two corrections prevents another send across restart", async t => {
    const x = sessionFixture(t);
    const { loop, host, respond, sends, reads } = x;
    const task = { ...x.task, limits: { ...x.task.limits, turns: 8, tools: 16 } };
    respond.next = async () => {
      const proposal = sends.length === 1 || reason === "repeated" ?
        { name: "read" as const, resource: "coverage" } : { name: "search" as const, query: "no-hits-" + sends.length };
      return { result: { text: "", proposal, usage: { input: 10, output: 10 } } };
    };
    const { reference } = loop.register(task)!;
    const result = await loop.run(reference);
    assert.equal(result?.reason, reason, JSON.stringify(result));
    assert.equal(result.status, reason === "repeated" ? "stopped" : "held");
    assert.equal(result.last?.operation, reason === "repeated" ? "model" : "search");
    assert.equal(result.answer, undefined);
    const restored = workbenchSession(host).view(reference);
    assert.deepEqual(restored, result);
    assert.equal(sends.length, 4);
    assert.equal(reads.length, reason === "repeated" ? 1 : 1 + 3 * x.example.reviewed.resources.length);
    verifyObservations(x);
  });
}

test("#230 a local search that cannot be completed is reported as incomplete, not as an unknown delivery", async t => {
  const x = sessionFixture(t, { search: true });
  const { reference } = x.loop.register(x.task)!;
  x.host.source.load = () => undefined;
  const result = await x.loop.run(reference);
  assert.equal(result?.status, "held", JSON.stringify(result));
  assert.equal(result.reason, "incomplete");
  assert.equal(result.next, "owner");
  assert.deepEqual(x.history().filter(r => r.operation === "source-read").map(r => r.kind), ["allowed", "dispatch", "stopped"]);
  assert.deepEqual(workbenchSession(x.host).view(reference), result);
  assert.equal(x.sends.length, 1);
});

test("#230 a second dispatcher during a pending send cannot repeat the turn or accept a partial reply", async t => {
  const { loop, task, host, respond, sends, reads, history } = sessionFixture(t);
  const pending = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  respond.next = async (_body, _tools, _signal, text) => {
    text("PRIVATE_PARTIAL");
    pending.resolve();
    await release.promise;
    return { error: "incomplete" };
  };
  const { reference } = loop.register(task)!;
  const running = loop.run(reference);
  try {
    await Promise.race([pending.promise, running.then(() => assert.fail("Provider did not receive the call"))]);
    const restart = workbenchSession(host);
    const view = restart.view(reference);
    assert.equal(view?.answer, undefined);
    assert.doesNotMatch(JSON.stringify(view ?? null), /PRIVATE_PARTIAL/);
    const duplicate = await restart.run(reference);
    assert.equal(duplicate?.status, "held");
    assert.equal(duplicate.reason, "uncertain");
    assert.equal(duplicate?.answer, undefined);
    assert.equal(sends.length, 1);
  } finally { release.resolve(); }
  const stopped = await running;
  assert.equal(stopped?.status, "held");
  assert.equal(stopped.last, undefined);
  assert.equal((await workbenchSession(host).run(reference))?.status, "held");
  assert.deepEqual(history().filter(r => r.operation === "model").map(r => r.kind), ["allowed", "dispatch", "unknown"]);
  assert.equal(reads.length, 0);
  assert.equal(sends.length, 1);
});
