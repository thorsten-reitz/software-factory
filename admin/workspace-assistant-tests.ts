import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint } from "../runner/security-action-storage.ts";
import { followUp } from "../runner/workbench-conversation.ts";
import {
  assistantChange, decide, decisionEvent, proposal, reviews, type AssistantEvent, type LiveReply, type Message,
} from "./workspace-assistant.ts";
import { documentStore } from "./workspace-document-store.ts";

const prefix = "🛣️ Endpoint checks\n", selection = "Match endpoints. Check connectivity.", tail = "\n\n" + selection;
const draft = prefix + selection + tail;
const ask: Message = { action: "ask", lang: "en", prompt: "What is checked?", selection,
  start: prefix.length, end: prefix.length + selection.length };
const edit: Message = { ...ask, action: "edit", prompt: "Draft two criteria" };
const reply: LiveReply = {
  mode: "test", provider: "fixture", model: "test", authority: fingerprint("current authority"), session: "test-session",
  steps: [{ operation: "read", evidence: fingerprint("read") }, { operation: "model", evidence: fingerprint("answer") }],
  citations: [{ label: "checks.md @ 1234", text: "Matching endpoints can leave disconnected groups." }],
  text: "The check only matches endpoints.", uncertainties: ["Connectivity is unspecified."],
};
const first = { start: 0, end: 16, before: "Match endpoints.", after: "Match endpoints within one metre." };
const second = { start: 17, end: selection.length, before: "Check connectivity.", after: "Measure connected components." };

function conversation(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "sf-conversation-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = { id: "off-engine", generation: randomUUID() }, revision = randomUUID();
  const item = { project: project.id, generation: project.generation, repo: "off-demo/engine",
    repoId: "repo-engine", type: "issue" as const, number: 42, sourceId: "issue-42" };
  const open = () => documentStore(home, item);
  const change = { requestId: randomUUID(), sourceRevision: "2026-11-01T08:00:00.000Z", repin: false };
  open().save("owner", revision, [project], { ...change, base: 0, text: draft }, () => {});
  const read = () => open().conversation(() => {});
  const receipt = (author: string) => ({
    id: fingerprint(randomUUID()), request: fingerprint(randomUUID()), author, revision, at: new Date().toISOString(),
    policy: fingerprint("policy"), pins: fingerprint([]), version: read().document.version,
  });
  function turn(input: Message, output?: LiveReply) {
    const row = receipt("owner");
    return { ...row, projects: [project], message: proposal(item, [], read().document, input, row.id, output) };
  }
  function append(event: AssistantEvent, text = read().document.text, state = read()) {
    const { document, snapshot, bytes } = state;
    open().save(event.author, revision, [project], { ...change, requestId: randomUUID(), base: document.version, text },
      () => {}, undefined, { event, snapshot, bytes, change: document.text !== text });
  }
  const review = (id: string) => reviews(read().events as AssistantEvent[]).get(id)!;
  function act(decision: Parameters<typeof decisionEvent>[0]) {
    const state = read(), text = decide(state.document, review(decision.turn), decision);
    append({ ...receipt("editor"), ...decisionEvent(decision) }, text, state);
  }
  return { open, read, turn, append, act, review };
}

test("#231 follow-up uses decision order when questions were answered in reverse", t => {
  const { read, turn, append, act } = conversation(t);
  const earlier = turn(ask, { ...reply, question: "Measure?" });
  const later = turn(ask, { ...reply, question: "Require connectivity?" });
  append(earlier);
  append(later);
  act({ action: "answer", turn: later.id, answer: "No" });
  act({ action: "answer", turn: earlier.id, answer: "Measure components" });
  const events = read().events as AssistantEvent[];
  assert.equal(followUp(events, reviews(events), reply.authority, 1)?.answer, "Measure components");
  assert.equal(followUp(events, reviews(events), reply.authority, 2), undefined);
});

test("#231 only a human can resolve a pending question, without changing Markdown or the model's answer", t => {
  const { read, turn, append, act, review } = conversation(t);
  const question = "Require one connected group or measure components?";
  const output = { ...reply, question, decision: { answer: "forged" } };
  const message = turn(ask, output), id = message.id, old = read();
  assert.throws(() => append(message, "Unreviewed answer"), /unavailable/);
  assert.deepEqual(read(), old);
  append(message);
  assert.equal(review(id).live?.decision, undefined);
  const answer = { action: "answer" as const, turn: id, answer: "Measure components" };
  const body = { requestId: randomUUID(), base: old.snapshot, version: 1, ...answer };
  assert.ok(assistantChange(body));
  for (const patch of [{ answer: "" }, { answer: "x".repeat(1025) }, { answer: "\ud83d" }, { answer: "\0" },
    { author: "owner" }, { hunk: 0 }, { live: reply }, { after: "injected" }])
    assert.ok(!assistantChange({ ...body, ...patch }));
  act(body);
  assert.equal(review(id).live?.decision?.author, "editor");
  assert.equal(review(id).live?.decision?.answer, answer.answer);
  assert.equal(review(id).live?.question, question);
  assert.deepEqual(review(id).live?.citations, reply.citations);
  assert.equal(review(id).answer, reply.text);
  assert.throws(() => act(answer), /stale/);
  assert.throws(() => act({ action: "accept", turn: id, hunk: 0 }), /stale/);
  const local = turn(ask);
  assert.throws(() => append(local, draft, old), /stale/);
  append(local);
  assert.throws(() => act({ ...answer, turn: local.id }), /stale/);
  assert.deepEqual(read().document, old.document);
  assert.equal(read().history.length, 1);
});

test("#231 reject the entire reply on an invalid selection, hunk, passage or question", t => {
  const { read, turn } = conversation(t);
  const hunks = [first, second];
  assert.throws(() => turn({ ...edit, selection: selection.toLowerCase() }, { ...reply, hunks }), /stale/);
  assert.throws(() => turn(ask, { ...reply, hunks }), /unavailable/);
  for (const invalid of [[], [second, first], [first, first], [first, second, second],
    [first, { ...second, before: "Wrong" }], [first, { ...second, start: 15 }],
    [first, { ...second, end: selection.length + 1 }], [first, { ...second, after: "\ud83d" }],
    [first, { ...second, after: "x".repeat(4001) }], [first, { ...second, action: "accept" }]])
    assert.throws(() => turn(edit, { ...reply, hunks: invalid }), /unavailable/);
  for (const patch of [{ question: "Edit?" }, { text: " " }, { citations: [] }, { steps: [] },
    { authority: "" }, { uncertainties: [""] }, { citations: [{ label: "file", text: "x".repeat(8193) }] }])
    assert.throws(() => turn(edit, { ...reply, hunks, ...patch }), /unavailable/);
  assert.deepEqual(read().events, []);
});

test("#231 review exact excerpts independently across reopen, cancel and undo through ordinary version history", t => {
  const { read, turn, append, act, review, open } = conversation(t);
  const output = { ...reply, hunks: [first, second] };
  const message = turn(edit, output), id = message.id;
  append(message);
  assert.equal(review(id).hunks[0].start, prefix.length);
  assert.equal(review(id).live?.authority, reply.authority);
  assert.throws(() => act({ action: "answer", turn: id, answer: "Skip" }), /stale/);
  act({ action: "accept", turn: id, hunk: 0 });
  act({ action: "reject", turn: id, hunk: 1 });
  assert.deepEqual(review(id).hunks.map(h => h.state), ["accepted", "rejected"]);
  act({ action: "undo", turn: id, hunk: 0 });
  assert.equal(open().read(2)?.document.text, prefix + first.after + " " + second.before + tail);
  assert.equal(read().document.text, draft);
  const later = turn(edit, output);
  append(later);
  act({ action: "cancel", turn: later.id });
  assert.deepEqual(review(later.id).hunks.map(h => h.state), ["cancelled", "cancelled"]);
  assert.throws(() => act({ action: "accept", turn: later.id, hunk: 1 }), /stale/);
  assert.deepEqual(read().history.map(v => v.author), ["owner", "editor", "editor"]);
});
