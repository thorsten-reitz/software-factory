import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { documentStore, validDocumentText, type DocumentIdentity } from "./workspace-document-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "sf-document-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const map = randomUUID(), project = { id: "roads", generation: randomUUID() };
  const identity: DocumentIdentity = {
    project: project.id, generation: project.generation, repo: "OFF/R", repoId: "repo-r",
    type: "issue", number: 7, sourceId: "issue-r7",
  };
  const open = (patch: Partial<DocumentIdentity> = {}) => documentStore(dir, { ...identity, ...patch });
  const first = {
    requestId: randomUUID(), base: 0, sourceRevision: "2026-11-01T08:00:00.000Z", repin: false,
    text: "\ufeff# Prüfung 🚲\r\n\n  PRIVATE_ROADS   \n",
  };
  const second = { ...first, requestId: randomUUID(), base: 1, text: "# Next\n" };
  const save = (input = first, actor = "Sam") => open().save(actor, map, [project], input, () => {});
  const root = join(dir, "workspace-documents");
  const files = () => join(root, readdirSync(root)[0]);
  return { dir, root, files, map, project, first, second, open, save, lock: join(dir, ".workspace-activating") };
}

test("#204 retain exact Markdown and scoped authorship, load only the selected immutable version", t => {
  const { open, first, second, save, root, files } = fixture(t);
  assert.equal(open().read(), undefined);
  assert.equal(existsSync(root), false);
  const initial = save().state;
  assert.equal(initial.document.text, first.text);
  const prior = readdirSync(files()).find(p => p.endsWith(".md"))!;
  const latest = save(second, "Lee").state;
  assert.deepEqual(open({ repo: "off/r" }).read(), latest);
  assert.deepEqual(latest.history.map(h => [h.version, h.author]), [[1, "Sam"], [2, "Lee"]]);
  assert.equal(open().read(2)!.document.text, second.text);
  assert.deepEqual(open().read(1)!.document, initial.document);
  for (const n of [-1, 0, 1.5, 3, NaN]) assert.equal(open().read(n), undefined);
  const raw = readFileSync(join(files(), "index.json"), "utf8");
  assert.doesNotMatch(raw, /PRIVATE_ROADS|# Next|issue-r7|repo-r/);
  assert.ok(!raw.includes(first.requestId));
  assert.doesNotMatch(JSON.stringify(latest), /PRIVATE_ROADS|requestId|repin|mapRevision|binding|digest/);
  for (const patch of [{ type: "pr" as const }, { number: 8 }, { repoId: "repo-s" }, { repo: "OFF/S" },
    { sourceId: "replacement" }, { project: "other" }, { generation: randomUUID() }])
    assert.equal(open(patch).read(), undefined);
  writeFileSync(join(files(), prior), "corrupt");
  assert.deepEqual(open().read(), latest);
  assert.throws(() => open().read(1), /unavailable/);
});

test("#204 replay a committed autosave without losing a concurrent edit, require explicit source revision changes", t => {
  const { first, second, save, open } = fixture(t);
  assert.throws(() => save(second), /stale/);
  save();
  const later = save(second, "Lee");
  const stale = save({ ...second, requestId: randomUUID(), text: "LOCAL DRAFT" });
  assert.deepEqual(stale, { ...later, conflict: true });
  assert.deepEqual(save(first, "sam"), { ...later, replayed: true });
  for (const patch of [{ text: "different" }, { repin: true }, { base: 2 }])
    assert.throws(() => save({ ...first, ...patch }), { code: "replay" });
  const proposal = { ...first, requestId: randomUUID(), base: 2, sourceRevision: "2026-11-02T08:00:00.000Z" };
  assert.deepEqual(save(proposal), { ...later, conflict: true });
  const repinned = save({ ...proposal, repin: true });
  assert.equal(repinned.state.document.version, 3);
  assert.equal(repinned.state.document.sourceRevision, proposal.sourceRevision);
  assert.equal(open().read(2)!.document.sourceRevision, first.sourceRevision);
});

test("#204 retain the union of project lifetimes and recheck it under the activation lock on conflict and retry", t => {
  const { map, project, open, first, second, lock } = fixture(t);
  const old = { id: "shared", generation: randomUUID() }, next = { id: "other", generation: randomUUID() };
  const check = (projects: typeof project[]) => {
    assert.ok(existsSync(lock));
    assert.deepEqual(projects, [project, old, next]);
  };
  open().save("Sam", map, [project, old], first, () => {});
  for (const input of [first, { ...first, requestId: randomUUID() }, second]) {
    assert.throws(() => open().save("Sam", map, [project, next], input, scope => {
      check(scope);
      throw new ScopeError("denied");
    }), /denied/);
  }
  assert.equal(open().read()!.document.version, 1);
  const result = open().save("Lee", randomUUID(), [project, next], second, check);
  assert.deepEqual(result.state.projects, [project, old, next]);
  assert.deepEqual(open().read(1)!.projects, result.state.projects);
  const replacement = { ...old, generation: randomUUID() };
  assert.throws(() => open().save("Sam", map, [project, replacement], first, scope => {
    assert.deepEqual(scope, [project, old, next, replacement]);
    throw new ScopeError("denied");
  }), /denied/);
});

test("#204 revoked writes, unindexed bodies, lost replies and existing writer locks preserve the committed head", t => {
  const { map, open, project, first, second, save, files, lock } = fixture(t);
  for (const input of [first, second]) {
    const before = open().read();
    let checks = 0;
    assert.throws(() => open().save("Sam", map, [project], input, () => {
      assert.ok(existsSync(lock));
      assert.deepEqual(open().read(), before);
      if (++checks === 2) throw new ScopeError("scope-changed");
    }), /scope-changed/);
    assert.deepEqual(open().read(), before);
    assert.equal(existsSync(lock), false);
    if (!before) save();
  }
  const path = join(files(), "index.json"), previous = readFileSync(path);
  save(second);
  // A crash after the body was published but before the index was switched.
  writeFileSync(path, previous);
  assert.equal(open().read()!.document.version, 1);
  assert.equal(save(second).replayed, false);
  assert.equal(save(second).replayed, true);
  assert.equal(open().read()!.history.length, 2);
  mkdirSync(lock);
  assert.throws(() => save(second), /unavailable/);
  assert.ok(existsSync(lock));
  assert.equal(open().read()!.document.version, 2);
});

test("#204 reject damaged, substituted or linked data and never overwrite a missing index", t => {
  const { first, second, save, files, open, dir } = fixture(t);
  save();
  const path = join(files(), "index.json"), raw = readFileSync(path, "utf8");
  const alias = join(dir, "alias");
  linkSync(path, alias);
  assert.throws(() => open().read(), /unavailable/);
  rmSync(alias);
  writeFileSync(path, raw.replace("Sam", "Dan"));
  assert.throws(() => open().read(), /unavailable/);
  writeFileSync(path, raw);
  const file = join(files(), readdirSync(files()).find(p => p.endsWith(".md"))!);
  writeFileSync(file, first.text + ".");
  assert.throws(() => save(second), /unavailable/);
  rmSync(path);
  assert.throws(() => save(), /unavailable/);
});

test("#204 a document may be emptied and uses a UTF-8 byte limit without silent replacement", t => {
  const { open, first, second, save } = fixture(t);
  const maximum = "🌐".repeat(64 * 1024);
  for (const text of [maximum + "X", "a\0b", "\ud800", "\udfff"]) {
    assert.ok(!validDocumentText(text));
    assert.throws(() => save({ ...first, text }));
  }
  assert.ok(validDocumentText(maximum));
  save({ ...first, text: maximum });
  assert.equal(open().read()!.document.text, maximum);
  save({ ...second, text: "" });
  assert.equal(open().read()!.document.text, "");
});
