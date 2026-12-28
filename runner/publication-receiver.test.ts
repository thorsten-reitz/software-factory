import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicationEffect, PublicationTarget, PublishedPull } from "./publication-effects.ts";
import { plannedCommit } from "./publication-git.ts";
import { canPublish, readPublication, recordingPublication, sendPublication } from "./publication-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";

function setup() {
  const target: PublicationTarget = {
    issue: { repo: "off-demo/shared", repoId: "OFF-SHARED", type: "issue", number: 43, sourceId: "ISSUE-43" },
    base: "a".repeat(40), baseRef: "main", headRef: "factory/43", identity: "builder", audience: "public",
    rules: fingerprint("reviewed-rules"),
  };
  const { receiver, state } = recordingPublication(target);
  const send = (e: PublicationEffect) => sendPublication(receiver, e, () => true);
  function effects(prior?: PublishedPull) {
    const parent = prior?.head ?? target.base, tree = (prior ? "c" : "b").repeat(40);
    const changes = { "src/roads.cjs": "module.exports = " + (prior ? "2" : "1") };
    const metadata = { name: "builder (Software Factory)", email: "builder@users.noreply.github.com", at: 1766666666,
      message: "feat: implement road connectivity (#43)" };
    const head = plannedCommit({ parent, tree, changes, metadata })!;
    const execution = { phase: "build" as const, session: "fixture", attempt: fingerprint(tree) };
    const common = { ...target, head, parent, tree, execution, ...(prior && { prior: structuredClone(prior) }) };
    const push: PublicationEffect = { ...common, kind: "push", key: fingerprint(["push", head]),
      destination: "github-branch", changes, metadata };
    const pull: PublicationEffect = { ...common, kind: prior ? "update" : "create", key: fingerprint(["pull", head]),
      destination: "github-pulls", title: "Check road connectivity", body: prior ? "Rework for #43" : "Implements #43" };
    return { push, pull };
  }
  return { receiver, state, send, effects };
}

test("#248 recording permits only an approved branch and a direct, metadata-bound push", () => {
  const { receiver, state, effects, send } = setup(), { push, pull } = effects();
  const fake = { ...receiver, send: () => assert.fail("network") };
  assert.equal(readPublication(fake), undefined);
  assert.throws(() => sendPublication(fake, push, () => true));
  assert.throws(() => send(pull));
  for (const changed of [
    { audience: "other" }, { branch: "another" }, { headRef: "main" }, { base: "d".repeat(40) },
    { issue: { ...push.issue, repo: "other/repo" } }, { parent: "d".repeat(40) }, { tree: "e".repeat(40) },
    { metadata: { ...push.metadata!, message: "Other message" } }, { changes: { ".github/workflows/ci.yml": "ci" } },
    { kind: "commit" as const }, { force: true }, { bypass: true }, { identity: "another" },
  ]) assert.throws(() => send({ ...push, ...changed }));
  for (const reason of ["open", "complete", "protected", "workflows", "allowed"] as const) {
    state[reason] = !state[reason];
    assert.throws(() => send(push), reason);
    state[reason] = !state[reason];
  }
  assert.throws(() => sendPublication(receiver, push, () => false));
  state.beforeAccept = () => { state.head = "f".repeat(40); };
  assert.throws(() => send(push));
  assert.equal(state.head, "f".repeat(40));
  assert.equal(state.writes.length, 0);
});

test("#248 a lost response leaves observable writes with a single fast-forward branch and PR", () => {
  const { receiver, state, effects, send } = setup();
  const first = effects();
  state.loseReply = true;
  for (const e of [first.push, first.pull]) {
    assert.ok(canPublish(readPublication(receiver)!, e));
    assert.throws(() => send(e), /reply unavailable/);
    assert.throws(() => send(e));
  }
  const snapshot = readPublication(receiver)!;
  const initial = snapshot.pulls[0];
  assert.equal(initial.head, first.push.head);
  assert.deepEqual(initial, snapshot.writes[1].pull);
  assert.equal(initial.open, true);
  const second = effects(initial);
  state.loseReply = false;
  assert.throws(() => send({ ...second.push, prior: undefined }));
  state.pulls[0].body += " human edit";
  assert.throws(() => send(second.push));
  assert.equal(state.head, initial.head);
  state.pulls[0].body = initial.body;
  send(second.push);
  assert.equal(state.pulls[0].head, second.push.head);
  assert.equal(state.pulls[0].body, initial.body);
  assert.throws(() => send({ ...second.pull, kind: "create" }));
  state.beforeAccept = () => { state.pulls[0].title = "Human title"; };
  assert.throws(() => send(second.pull));
  assert.equal(state.pulls[0].title, "Human title");
  state.pulls[0].title = initial.title;
  delete state.beforeAccept;
  send(second.pull);
  const latest = readPublication(receiver)!;
  assert.deepEqual(latest.pulls, [{ ...initial, head: second.pull.head, body: second.pull.body }]);
  assert.deepEqual(latest.writes[1].pull, initial);
  assert.deepEqual(latest.writes.map(w => w.effect.kind), ["push", "create", "push", "update"]);
  assert.equal(new Set(latest.writes.map(w => w.reference)).size, 4);
  assert.equal(state.head, second.pull.head);
  assert.equal(snapshot.head, first.pull.head);
});
