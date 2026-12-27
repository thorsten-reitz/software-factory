import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { completeFixture } from "./workspace-delivery-fixture.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";

function roads(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "sf-delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "workspace-deliveries");
  const project = "road-network", generation = randomUUID();
  const open = () => deliveryStore(dir, project, generation);
  const initial = {
    requestId: randomUUID(), base: 0, reopen: false, kind: "release", name: "Road validation", target: "v2.1", owner: "Lee",
    criteria: [{ id: randomUUID(), text: "The reviewer confirms the sample map", human: true },
      { id: randomUUID(), text: "The network passes topology checks", human: false }],
  };
  const save = (value: unknown, actor = "Sam") => open().save(actor, generation, value, owner => assert.equal(owner, "Lee"));
  const files = () => join(root, readdirSync(root)[0]);
  return { dir, root, files, project, generation, open, initial, save };
}

test("delivery plans require an explicit target, named owner and individually identified criteria, with no status input", t => {
  const { initial, save, open, root } = roads(t);
  const [first] = initial.criteria;
  const invalid = [
    { id: randomUUID() }, { base: 1 }, { base: -1 }, { requestId: "../test" }, { name: " " }, { name: "x".repeat(161) },
    { target: "" }, { target: "x".repeat(1001) }, { owner: "a/b" }, { owner: "" }, { kind: "version" },
    { actor: "admin" }, { state: "completed" }, { assessment: 3 }, { assessedAt: new Date().toISOString() },
    { reopen: true }, { criteria: [] }, { criteria: [first, first] }, { criteria: [null] },
    ...[{ id: "1" }, { text: "  " }, { text: "x".repeat(501) }, { human: 0 }, { passed: true }]
      .map(fields => ({ criteria: [{ ...first, ...fields }] })),
    { criteria: Array.from({ length: 51 }, () => ({ ...first, id: randomUUID() })) },
  ];
  for (const fields of invalid) assert.throws(() => save({ ...initial, ...fields }), { code: "invalid" });
  assert.deepEqual(open().list(), []);
  assert.equal(existsSync(root), false);
  const { delivery } = save(initial);
  assert.equal(delivery.state, "planned");
  assert.equal(delivery.assessment, 1);
  assert.deepEqual(delivery.criteria, initial.criteria);
  const edit = { ...initial, base: 1, id: delivery.id, requestId: randomUUID() };
  for (const fields of [{ kind: "outcome" }, { reopen: true }, { accepted: true }])
    assert.throws(() => save({ ...edit, ...fields }), { code: "invalid" });
  assert.deepEqual(open().detail(delivery.id), delivery);
});

test("delivery revisions preserve earlier decisions across rename, reopening, criteria and target changes", t => {
  const { initial, project, dir, generation, open, save } = roads(t);
  const { id } = save(initial).delivery;
  completeFixture(dir, project, generation, id);
  const old = open().detail(id)!;
  assert.equal(open().list()[0].assessedAt, old.assessedAt);
  const rename = { ...initial, id, name: "Renamed", base: 1, requestId: randomUUID() };
  const named = save(rename, "Lee").delivery;
  assert.equal(named.actor, "Lee");
  assert.equal(named.state, "completed");
  assert.equal(named.assessment, 1);
  assert.equal(named.assessedAt, old.assessedAt);
  const reopened = save({ ...rename, base: 2, reopen: true, requestId: randomUUID() }).delivery;
  assert.equal(reopened.assessedAt, undefined);
  assert.equal(reopened.state, "planned");
  assert.equal(reopened.assessment, 2);
  const target = { ...rename, base: 3, target: "v2.2", requestId: randomUUID() };
  assert.equal(save(target).delivery.assessment, 3);
  const criteria = initial.criteria.map(c => ({ ...c, human: true }));
  const changed = save({ ...target, base: 4, requestId: randomUUID(), criteria }).delivery;
  assert.equal(changed.assessment, 4);
  assert.equal(changed.history[0].actor, old.actor);
  assert.equal(changed.history[0].at, old.at);
  assert.deepEqual(changed.history[0].criteria, initial.criteria);
  assert.deepEqual(changed.history.map(s => [s.revision, s.state]), [[1, "completed"], [2, "completed"], [3, "planned"], [4, "planned"]]);
  assert.deepEqual(open().detail(id), changed);
  assert.doesNotMatch(JSON.stringify(changed), /requestId|generation|mapRevision|digest|previous|head/);
});

test("a delivery save is atomic across editor conflicts, lost responses, stale locks and interrupted publication", t => {
  const { dir, generation, initial, save, open, files } = roads(t);
  const lock = join(dir, ".workspace-activating");
  assert.throws(() => open().save("Sam", generation, initial, () => {
    assert.ok(existsSync(lock));
    assert.deepEqual(open().list(), []);
    throw new Error("revoked");
  }), /revoked/);
  assert.deepEqual(open().list(), []);
  const { id } = save(initial).delivery;
  const index = join(files(), "index.json");
  const before = readFileSync(index);
  const edit = { ...initial, base: 1, id, requestId: randomUUID(), target: "v2.2" };
  save(edit);
  // Simulate a crash after publishing the revision file but before switching
  // the index. The orphan must not count as a receipt.
  writeFileSync(index, before);
  assert.equal(open().detail(id)!.revision, 1);
  const edited = save(edit);
  assert.equal(edited.replayed, false);
  assert.equal(edited.delivery.revision, 2);
  const stale = save({ ...edit, requestId: randomUUID(), target: "v2.3" }, "Lee");
  assert.equal(stale.conflict, true);
  assert.deepEqual(stale.delivery, edited.delivery);
  for (const input of [initial, edit]) {
    const replay = save(Object.fromEntries(Object.entries(input).reverse()), "sam");
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.delivery, edited.delivery);
    assert.throws(() => save({ ...input, target: "v2.4" }), { code: "replay" });
  }
  const created = JSON.parse(before.toString()).rows[0].head;
  const original = join(files(), created + ".json");
  const revision = readFileSync(original);
  assert.equal(JSON.parse(revision.toString()).mapRevision, generation);
  rmSync(original);
  assert.throws(() => save(initial), "an unavailable creation receipt must never cause a second creation");
  writeFileSync(original, revision);
  mkdirSync(lock);
  assert.throws(() => save({ ...initial, requestId: randomUUID() }), /EEXIST/);
  assert.equal(open().list().length, 1);
  assert.deepEqual(open().detail(id), edited.delivery);
});

test("the lightweight index isolates retired references and lists without opening any history", t => {
  const { dir, project, generation, files, initial, save, open } = roads(t);
  const { id, revision, kind, name, state } = save(initial).delivery;
  for (const other of [deliveryStore(dir, "independent", generation), deliveryStore(dir, project, randomUUID())]) {
    assert.deepEqual(other.list(), []);
    assert.equal(other.detail(id), undefined);
    assert.throws(() => other.save("Sam", generation, { ...initial, id, base: 1 }, () => {}), { code: "not-found" });
  }
  assert.equal(open().detail("../index.json"), undefined);
  const index = join(files(), "index.json");
  assert.doesNotMatch(readFileSync(index, "utf8"), /criteria|target|actor|owner|requestId/);
  const file = readdirSync(files()).find(name => name !== "index.json")!;
  writeFileSync(join(files(), file), "corrupt");
  assert.deepEqual(open().list(), [{ id, revision, kind, name, state }]);
  assert.throws(() => open().detail(id));
  rmSync(index);
  assert.throws(() => open().list(), "a missing index in an existing store is not a new installation");
});
