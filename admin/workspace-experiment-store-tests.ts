import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint } from "../runner/security-action-storage.ts";
import { contextStore, contributors, derived } from "./workspace-context-store.ts";
import { documentStore, DocumentError } from "./workspace-document-store.ts";
import { experimentStore, validExperimentLabel, type Experiment } from "./workspace-experiment-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

const sourceRevision = "2026-12-11T10:00:00.000Z";
const policy = fingerprint("OFF workspace");
const verify = () => {};
const stale = (run: () => unknown) => assert.throws(run, { name: "Error", message: "stale" });

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-private-alternative-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const revision = randomUUID();
  const projects = [{ id: "roads", generation: revision }];
  const item = { project: "roads", generation: revision, type: "issue" as const,
    repo: "off/r", repoId: "repo-r", number: 7, sourceId: "issue-r7" };
  const doc = documentStore(root, item), context = contextStore(root, item);
  const open = (actor = "editor") => experimentStore(root, item, actor);
  const store = open();
  const common = (id = randomUUID(), version = 0) => ({
    id, version, requestId: randomUUID(), request: fingerprint(randomUUID()), projects, policy, revision,
  });
  function write(base: number, text: string) {
    return doc.save("other", revision, projects, { base, requestId: randomUUID(), text, sourceRevision, repin: false },
      verify, () => derived(item, context.read().pins, "document", String(base + 1), text));
  }
  const fork = (label = "Restricted experiment", base = 1) => ({
    ...common(), action: "fork" as const, pins: context.read().pins, label, base,
  });
  const edit = (row: Experiment, text = "Test another route") => ({
    ...common(row.id, row.version), action: "edit" as const, text,
  });
  const discard = (row: Experiment) => ({ ...common(row.id, row.version), action: "discard" as const });
  const promote = (row: Experiment, base = 1) => ({
    ...common(row.id, row.version), action: "promote" as const, pins: context.read().pins,
    base, resolve: base !== row.base, review: fingerprint(["review", row.id, row.version, base]),
  });
  write(0, "Original roads");
  return { root, doc, context, item, projects, revision, write, open, store, fork, edit, discard, promote };
}

test("#209 forks, edits and discard are private and leave the working index and conversation untouched", t => {
  const { root, store, doc, open, fork, edit, discard } = fixture(t);
  const original = doc.conversation(verify);
  const input = fork(), a = store.save(input, verify), b = store.save(fork("Second"), verify);
  assert.equal(store.text(a), original.document.text);
  const changed = store.save(edit(a), verify);
  assert.equal(store.text(changed), "Test another route");
  assert.equal(store.text(b), "Original roads");
  stale(() => store.text(a));
  stale(() => store.save(discard(a), verify));
  const rejected = store.save(discard(b), verify);
  assert.equal(rejected.status, "discarded");
  assert.deepEqual(open("EDITOR").list(), [changed, rejected]);
  assert.deepEqual(open("other").list(), []);
  assert.equal(open("other").receipt(input.requestId, input.request), undefined);
  stale(() => open("other").text(changed));
  assert.equal(store.receipt(input.requestId, input.request)?.version, 2);
  assert.throws(() => store.save({ ...input, request: fingerprint("other input") }, verify), DocumentError);
  assert.deepEqual(doc.conversation(verify), original);
  const dir = join(root, "workspace-experiments");
  const files = readdirSync(join(dir, readdirSync(dir)[0]));
  assert.equal(files.filter(name => name.endsWith(".md")).length, 3);
  assert.deepEqual(store.list().map(r => r.history.map(d => d.action)), [["fork", "edit"], ["fork", "discard"]]);
});

test("#209 one working index commit publishes the attributed promotion and durable decision, even after a later edit", t => {
  const { store, doc, open, fork, edit, promote, discard, write } = fixture(t);
  const input = fork(), branch = store.save(input, verify);
  const edited = store.save(edit(branch), verify);
  stale(() => store.promote(promote(branch), verify));
  write(1, "Concurrent edit");
  stale(() => store.promote(promote(edited), verify));
  const decision = promote(edited, 2);
  stale(() => store.promote({ ...decision, resolve: false }, verify));
  const result = store.promote(decision, verify);
  assert.equal(result.status, "promoted");
  assert.equal(result.promotedVersion, 3);
  const receipt = result.history.at(-1)!;
  assert.equal(receipt.review, decision.review);
  assert.equal(receipt.previousVersion, 2);
  assert.equal(receipt.resolve, true);
  assert.equal(receipt.version, 3);
  assert.equal(doc.read(1)?.document.text, "Original roads");
  assert.equal(doc.read(2)?.document.text, "Concurrent edit");
  assert.equal(doc.read()?.document.text, store.text(result));
  assert.equal(doc.read()?.document.author, "editor");
  assert.equal(doc.read()?.document.at, receipt.at);
  assert.doesNotMatch(JSON.stringify(doc.conversation(verify)), /Restricted experiment|promotion|resolve|review/);
  write(3, "After promotion");
  assert.deepEqual(open().promote(decision, verify), result);
  assert.deepEqual(open().receipt(input.requestId, input.request), result);
  assert.equal(doc.read()?.history.length, 4);
  assert.equal(doc.read()?.document.text, "After promotion");
  stale(() => store.save(discard(edited), verify));
  stale(() => store.promote(promote(result, 4), verify));
  const next = store.save(fork("Next", 4), verify);
  assert.equal(store.list().length, 2);
  assert.deepEqual(store.list()[0], result);
  store.save(discard(next), verify);
  stale(() => store.promote(promote(next, 4), verify));
});

test("#209 promotion and edit recheck grants under one writer lock, leaving no partial versions after refusal", t => {
  const { store, doc, fork, edit, promote, discard } = fixture(t);
  const a = store.save(fork(), verify);
  const forbidden = () => { throw new ScopeError("denied"); };
  assert.throws(() => store.save(edit(a), forbidden), /denied/);
  const edited = store.save(edit(a), verify), request = promote(edited);
  let calls = 0;
  assert.throws(() => store.promote(request, () => {
    // A concurrent discard must not be able to interrupt publication.
    assert.throws(() => store.save(discard(edited), verify), /unavailable/);
    if (++calls === 2) forbidden();
  }), /denied/);
  assert.equal(store.receipt(request.requestId, request.request), undefined);
  assert.equal(doc.read()?.document.version, 1);
  assert.deepEqual(store.list(), [edited]);
  store.promote(request, verify);
  assert.equal(doc.read()?.document.version, 2);
});

test("#209 exact detached pins and their original project lifetimes follow the alternative into the new version", t => {
  const { store, context, revision, projects, doc, fork, edit, promote } = fixture(t);
  const origin = { type: "issue" as const, repo: "off/shared", repoId: "repo-s", number: 2, sourceId: "issue-s2" };
  const shared = { id: "shared", generation: revision };
  const target = { origin, projects: [...projects, shared], current: sourceRevision };
  function change(action: "pin" | "remove") {
    context.save("editor", revision, projects, { action, requestId: randomUUID(), source: "shared", sourceRevision,
      base: context.version(context.read()) }, target, index => index.pins);
  }
  change("pin");
  const pinned = store.save(fork(), verify);
  change("remove");
  stale(() => store.promote(promote(pinned), verify));
  assert.equal(store.list()[0].pins[0].pinned, sourceRevision);
  const detached = store.save(fork("After detaching"), verify);
  assert.deepEqual(detached.projects, target.projects);
  assert.equal(detached.pins[0].pinned, null);
  assert.equal(detached.pins[0].versions[0].revision, sourceRevision);
  const edited = store.save(edit(detached), verify);
  store.promote(promote(edited), verify);
  doc.read(undefined, (scope, lineage) => {
    assert.deepEqual(scope, target.projects);
    assert.deepEqual(contributors(context.read().pins, lineage), detached.pins);
  });
});

test("#209 fail closed on damaged text, private index or missing owner state after promotion", t => {
  const { root, store, doc, fork, promote } = fixture(t);
  assert.equal(validExperimentLabel("x".repeat(80)), true);
  for (const label of ["", " ", " draft", "bad\nline", "\ud800", "x".repeat(81)])
    assert.equal(validExperimentLabel(label), false);
  const row = store.save(fork(), verify);
  const parent = join(root, "workspace-experiments"), dir = join(parent, readdirSync(parent)[0]);
  const file = join(dir, readdirSync(dir).find(name => name.endsWith(".md"))!);
  const saved = readFileSync(file);
  writeFileSync(file, "Different bytes");
  assert.throws(() => store.promote(promote(row), verify), /unavailable/);
  assert.equal(doc.read()?.document.version, 1);
  writeFileSync(file, saved);
  store.promote(promote(row), verify);
  writeFileSync(join(dir, "index.json"), "{}");
  assert.throws(() => store.list(), /unavailable/);
  rmSync(dir, { recursive: true });
  assert.throws(() => store.list(), /unavailable/);
  assert.equal(doc.read()?.document.version, 2);
});

test("#209 an unrelated same-number revision after a partial restore cannot supply the original fork base", t => {
  const { root, store, doc, fork, write, promote } = fixture(t);
  const row = store.save(fork(), verify);
  rmSync(join(root, "workspace-documents"), { recursive: true });
  write(0, "Restored different roads");
  assert.throws(() => store.list(), /unavailable/);
  assert.throws(() => store.promote(promote(row), verify), /unavailable/);
  assert.equal(doc.read()?.document.text, "Restored different roads");
});
