import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { sourceRecord } from "../runner/security-provenance.ts";
import { derived, type Pin } from "./workspace-context-store.ts";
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
  return { dir, root, files, map, project, identity, first, second, open, save, lock: join(dir, ".workspace-activating") };
}

function withSources(t: TestContext) {
  const f = fixture(t);
  const origin = { ...f.identity, number: 8, sourceId: "issue-r8" };
  const records = Array.from({ length: 32 }, (_, i) => sourceRecord({
    id: fingerprint(origin), revision: new Date(Date.parse(f.first.sourceRevision) + i).toISOString(),
    scope: { repo: "off/r", issue: 7, projects: ["roads"] }, authority: "github", content: "protected source " + i,
    handling: { categories: [], obligations: ["workspace-only", "review-required"], audiences: [], destinations: [] },
  }));
  const lineage = (change: typeof f.first, count = records.length) => {
    const pin: Pin = { origin, projects: [f.project], pinned: null, versions: records.slice(0, count) };
    return derived(f.identity, [pin], "document", String(change.base + 1), change.text)!;
  };
  const write = (change: typeof f.first, record = lineage(change)) =>
    f.open().save("Sam", f.map, [f.project], change, () => {}, () => record);
  return { ...f, write, lineage, path: () => join(f.files(), "index.json") };
}

test("#205 upgrade an existing draft and share one immutable input list across autosaves", t => {
  const { open, save, write, first, second, lineage, path } = withSources(t);
  const original = save().state.document;
  assert.equal(JSON.parse(readFileSync(path(), "utf8")).index.inputs, undefined);
  write(second);
  const length = readFileSync(path()).length;
  const third = { ...second, base: 2, requestId: randomUUID(), text: "Third draft" };
  const latest = write(third).state;
  const bytes = readFileSync(path(), "utf8");
  assert.ok(Buffer.byteLength(bytes) - length < 1200);
  const { entries, inputs } = JSON.parse(bytes).index;
  assert.deepEqual(Object.keys(inputs), [entries[1].lineage.inputs]);
  assert.equal(entries[2].lineage.inputs, entries[1].lineage.inputs);
  assert.deepEqual(inputs[entries[1].lineage.inputs], lineage(second).inputs);
  assert.notEqual(entries[2].lineage.fingerprint, entries[1].lineage.fingerprint);
  assert.doesNotMatch(bytes, /Third draft|protected source/);
  assert.doesNotMatch(JSON.stringify(latest), /inputs|lineage|recordDigest/);
  assert.deepEqual(open().read(1, (_, head) => assert.deepEqual(head, lineage(third)))!.document, original);
  assert.deepEqual(open().read(), latest);
  assert.deepEqual(save(first), { state: latest, replayed: true });
});

test("#205 a new input set may only retain or tighten the restrictions of prior versions", t => {
  const { open, save, write, first, second, lineage, path } = withSources(t);
  write(first, lineage(first, 2));
  assert.throws(() => write(second, lineage(second, 1)), /unavailable/);
  assert.throws(() => save(second), /unavailable/);
  assert.throws(() => write(second, { ...lineage(second), fingerprint: fingerprint("different") }), /unavailable/);
  write(second);
  const original = readFileSync(path(), "utf8");
  const { binding, index } = JSON.parse(original);
  const firstKey = index.entries[0].lineage.inputs, lastKey = index.entries[1].lineage.inputs;
  assert.notEqual(firstKey, lastKey);
  assert.deepEqual(open().read(1)!.document.text, first.text);
  // Even an otherwise consistent index must reject missing, substituted
  // and unreferenced inputs, as well as relaxed handling or history.
  for (const breakIndex of [
    (i: typeof index) => delete i.inputs[lastKey],
    (i: typeof index) => i.inputs[lastKey].pop(),
    (i: typeof index) => i.entries[1].lineage.inputs = firstKey,
    (i: typeof index) => i.entries[1].lineage.handling.destinations.push("external"),
    (i: typeof index) => { [i.entries[0].lineage.inputs, i.entries[1].lineage.inputs] = [lastKey, firstKey]; },
  ]) {
    const changed = structuredClone(index);
    breakIndex(changed);
    writeFileSync(path(), canonicalJSON({ binding, index: changed, digest: fingerprint([binding, changed]) }));
    assert.throws(() => open().read(), /unavailable/);
    assert.throws(() => write(second), /unavailable/);
  }
});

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
