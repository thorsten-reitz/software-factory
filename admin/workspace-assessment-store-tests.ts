import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { assessmentStore, type Archive, type Decision } from "./workspace-assessment-store.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "sf-assess-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = "roads", generation = randomUUID(), delivery = randomUUID();
  const open = (synthetic = true) => assessmentStore(dir, project, generation, delivery, synthetic);
  const lock = () => mkdirSync(join(dir, ".workspace-activating"), { mode: 0o700 });
  const event: Decision = {
    criterion: randomUUID(), assessment: 1, revision: 2, actor: "Lee", choice: "accept", at: new Date().toISOString(),
    binding: "a".repeat(64), policy: "b".repeat(64), evidence: "c".repeat(64), scope: "d".repeat(64),
    request: "e".repeat(64), digest: "f".repeat(64),
  };
  const snapshot: Archive = {
    assessment: 1, revision: 2, at: event.at, scope: event.scope, digest: event.digest, complete: true,
    criteria: [{ id: event.criterion, state: "confirmed", evidence: event.evidence }],
  };
  return { dir, project, generation, delivery, open, lock, event, snapshot };
}
const empty = { decisions: [], previous: [] };
const ok = () => {};
const denied = () => { throw Error("Access revoked"); };

test("#197 private decisions and prior assessments publish only after the final check under the plan lock", t => {
  const { open, lock, event, snapshot } = fixture(t);
  const store = open();
  assert.throws(() => store.append(event, ok));
  lock();
  assert.throws(() => store.append(event, denied), /Access revoked/);
  store.append(event, () => assert.deepEqual(open().read(), empty));
  assert.throws(() => store.append(event, ok));
  assert.throws(() => store.archive(snapshot, denied), /Access revoked/);
  assert.deepEqual(open().read(), { decisions: [event], previous: [] });
  store.archive({ ...snapshot, complete: false }, ok);
  store.archive(snapshot, ok);
  const withdrawal = { ...event, choice: "withdraw" as const, request: "1".repeat(64) };
  store.append(withdrawal, ok);
  const later = { ...snapshot, revision: 3, assessment: 2, complete: false };
  store.archive(later, ok);
  assert.deepEqual(open().read(), { decisions: [event, withdrawal], previous: [snapshot, later] });
});

test("#197 no decision crosses a project lifetime, delivery or synthetic boundary, even after file substitution", t => {
  const { dir, generation, delivery, project, open, lock, event } = fixture(t);
  assert.deepEqual(open().read(), empty);
  const root = join(dir, "workspace-synthetic-assessments");
  assert.equal(existsSync(root), false);
  lock();
  open().append(event, ok);
  for (const other of [open(false), assessmentStore(dir, project, generation, randomUUID(), true),
    assessmentStore(dir, project, randomUUID(), delivery, true), assessmentStore(dir, "other", generation, delivery, true)])
    assert.deepEqual(other.read(), empty);
  const path = join(root, readdirSync(root)[0], "index.json");
  const raw = readFileSync(path, "utf8");
  open(false).append(event, ok);
  const live = join(dir, "workspace-assessments");
  writeFileSync(join(live, readdirSync(live)[0], "index.json"), raw);
  assert.throws(() => open(false).read());
  writeFileSync(path, raw.replace("accept", "refuse"));
  assert.throws(() => open().read());
  rmSync(path);
  assert.throws(() => open().append(event, ok));
});

test("#197 reject unbound decisions, extra material and contradictory completed snapshots", t => {
  const { open, lock, event, snapshot } = fixture(t);
  lock();
  for (const extra of [{ policy: "" }, { scope: "x" }, { revision: 0 }, { assessment: 3 }, { at: "now" },
    { criterion: "other" }, { actor: "a/b" }, { receipt: "PRIVATE" }])
    assert.throws(() => open().append({ ...event, ...extra }, ok));
  const [criterion] = snapshot.criteria;
  for (const criteria of [[], [criterion, criterion], [{ ...criterion, state: "pending" as const }]])
    assert.throws(() => open().archive({ ...snapshot, criteria }, ok));
  assert.deepEqual(open().read(), empty);
});
