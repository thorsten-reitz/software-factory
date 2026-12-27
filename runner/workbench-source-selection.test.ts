import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { documentStore } from "../admin/workspace-document-store.ts";
import { experimentStore } from "../admin/workspace-experiment-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { selectionPins, type SavedSelection } from "./workbench-source-selection.ts";

const item = {
  type: "draft" as const, id: randomUUID(), project: "roads", generation: randomUUID(),
  owner: "editor", revision: fingerprint("saved version"),
};
const prefix = "PRIVATE 🚦\r\n", selection = "Straße e\u0301 🌍";
const input = {
  start: prefix.length, end: prefix.length + selection.length, selection, instruction: "Check the endpoint rule.",
};
const contributor = {
  id: fingerprint("detached"), revision: "1", fingerprint: fingerprint("content"), recordDigest: fingerprint("record"),
};
const saved: SavedSelection = {
  item, kind: "saved", text: prefix + selection + selection + " PRIVATE", contributors: [contributor],
};

test("#228 a private draft binds only the proposed bytes and instruction to independent pins", () => {
  const first = selectionPins(item, saved, input);
  assert.equal(first.start, Buffer.byteLength(prefix));
  assert.equal(Buffer.from(saved.text).subarray(first.start, first.end).toString(), selection);
  assert.equal(first.instruction, input.instruction);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE|editor|detached/);
  const edited = selectionPins(item, saved, { ...input, instruction: "Explain the result." });
  assert.equal(first.selectionPin, edited.selectionPin);
  assert.notEqual(first.instructionPin, edited.instructionPin);
  for (const changed of [
    selectionPins(item, saved, { ...input, start: input.end, end: input.end + selection.length }),
    selectionPins(item, { ...saved, text: saved.text + "!" }, input),
    selectionPins(item, { ...saved, contributors: [] }, input),
  ]) {
    assert.notEqual(first.selectionPin, changed.selectionPin);
    assert.equal(first.instructionPin, changed.instructionPin);
  }
  const other = { ...item, id: randomUUID() };
  const fresh = selectionPins(other, { ...saved, item: other }, input);
  assert.notEqual(first.selectionPin, fresh.selectionPin);
  assert.notEqual(first.instructionPin, fresh.instructionPin);
  first.contributors[0].revision = "later";
  assert.equal(saved.contributors[0].revision, "1");
});

test("#228 invalid ranges, changed versions, extra authority and incomplete contributor pins fail closed", () => {
  const denied = { message: "Selection unavailable" };
  for (const patch of [
    { start: -1 }, { start: 0.5 }, { end: Infinity }, { end: saved.text.length + 1 }, { selection: "PRIVATE" },
    { start: 0, end: 0, selection: "" }, { start: 7, end: 8, selection: " " },
    { end: input.end - 1, selection: selection.slice(0, -1) }, { selection: selection.normalize() },
    { instruction: " " }, { instruction: "a".repeat(4001) }, { instruction: "\0" }, { instruction: "\ud800" },
    { approved: true }, { branch: "PRIVATE" }, { contributors: [] },
  ]) assert.throws(() => selectionPins(item, saved, { ...input, ...patch }), denied);
  for (const patch of [
    { id: randomUUID() }, { owner: "other" }, { generation: randomUUID() }, { revision: fingerprint("other") },
  ]) assert.throws(() => selectionPins({ ...item, ...patch }, saved, input), denied);
  for (const patch of [
    { contributors: [contributor, contributor] }, { contributors: [{ ...contributor, revision: "" }] },
    { contributors: new Array(1) }, { transcript: "PRIVATE" }, { text: saved.text + "\0" },
  ]) assert.throws(() => selectionPins(item, { ...saved, ...patch }, input), denied);
  const text = "a".repeat(16001);
  assert.throws(() => selectionPins(item, { ...saved, text }, { ...input, start: 0, end: text.length, selection: text }), denied);
});

test("#228 reopen a saved issue document without including a private experiment or modifying the original", t => {
  const dir = mkdtempSync(join(tmpdir(), "sf-selection-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = { id: "roads", generation: randomUUID() }, revision = randomUUID();
  const identity = { type: "issue" as const, project: project.id, generation: project.generation,
    repo: "off/roads", repoId: "OFF", number: 42, sourceId: "issue-42" };
  const doc = documentStore(dir, identity), verify = () => {};
  const sourceRevision = "2026-12-11T10:00:00.000Z";
  const original = doc.save("editor", revision, [project], {
    requestId: randomUUID(), base: 0, repin: false, text: saved.text, sourceRevision,
  }, verify).state;
  const experiments = experimentStore(dir, identity, "editor");
  const change = () => ({ requestId: randomUUID(), request: fingerprint(randomUUID()), revision,
    policy: fingerprint("policy"), projects: [project] });
  const fork = experiments.save({ ...change(), action: "fork", id: randomUUID(), label: "Alternative",
    base: 1, version: 0, pins: [] }, verify);
  const privateText = "PRIVATE EXPERIMENT";
  const branch = experiments.save({ ...change(), action: "edit", id: fork.id, version: fork.version,
    text: prefix + privateText }, verify);
  const document = doc.read()!.document;
  const issue = { ...identity, sourceRevision, revision: fingerprint(document) };
  const current: SavedSelection = { item: issue, text: document.text, kind: "saved", contributors: [] };
  const result = selectionPins(issue, current, input);
  assert.equal(result.selection, selection);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  const alternative = { ...current, text: experiments.text(branch), kind: "experiment" };
  const request = { ...input, selection: privateText, end: input.start + privateText.length };
  assert.throws(() => selectionPins(issue, alternative as SavedSelection, request), /Selection unavailable/);
  assert.throws(() => selectionPins(issue, current, request), /Selection unavailable/);
  assert.deepEqual(doc.read(), original);
  assert.equal(experiments.text(branch), alternative.text);
});
