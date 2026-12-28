import assert from "node:assert/strict";
import fs, { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { SessionStore, sessionMetadata } from "./sessions.ts";

const job = { repo: "off/r", issue: 7, phase: "build", role: "builder", originalMode: "new",
  driver: "synthetic", model: "fake", effort: "default" } as const;

function disposable(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-session-metadata-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function resumed(t: TestContext) {
  const root = disposable(t), store = new SessionStore(root);
  const { sessionId } = store.create(job, "PRIVATE TASK");
  const dir = store.path(sessionId);
  const start = (attempt: string, continues?: string) => store.recordAttempt(sessionId, {
    schemaVersion: 1, sessionId, attempt, continues, outcome: "running", imageDigest: "sha256:" + "a".repeat(64),
    startedAt: new Date().toISOString(), cliVersion: "test",
  }, "PRIVATE PROMPT");
  start("first");
  store.finishAttempt(sessionId, "first", "interrupted", new Date().toISOString());
  start("resume", "first");
  store.finishAttempt(sessionId, "resume", "completed", new Date().toISOString());
  store.update(sessionId, { status: "completed" });
  return { root, store, sessionId, dir };
}

test("#196 one scoped metadata pass, then only the selected attempt manifests, with no content reads", t => {
  const { root, store, sessionId, dir } = resumed(t);
  const other = store.create({ ...job, repo: "off/s" }, "PRIVATE OTHER");
  for (let i = 0; i < 12; i++) store.create({ ...job, issue: i + 20 }, "PRIVATE UNRELATED");
  rmSync(join(dir, "task.md")); // Metadata-only history remains readable.
  const events: string[] = [], opened: string[] = [];
  const reader = sessionMetadata(root, event => events.push(event));
  const open = fs.openSync, read = fs.readFileSync;
  try {
    fs.openSync = (path, flags, mode) => {
      opened.push(String(path));
      return open(path, flags, mode);
    };
    fs.readFileSync = ((path, options) => {
      if (typeof path !== "number") opened.push(String(path));
      return read(path, options);
    }) as typeof read;
    syncBuiltinESMExports();
    const result = reader.scan((_, issue) => issue === 7);
    assert.equal(result.incomplete, false);
    assert.deepEqual(result.sessions.map(s => s.sessionId).sort(), [sessionId, other.sessionId].sort());
    assert.deepEqual(events, ["pass", ...Array(14).fill("metadata")]);
    assert.equal(opened.length, 14);
    assert.ok(opened.every(path => path.endsWith("session.json")));
    const selected = result.sessions.find(s => s.sessionId === sessionId)!;
    assert.equal(selected.attempts.length, 2);
    assert.deepEqual(reader.attempts(selected).map(a => a.outcome), ["interrupted", "completed"]);
    assert.deepEqual(events.slice(15), ["attempt", "attempt"]);
    assert.deepEqual(opened.slice(14), ["first", "resume"].map(id => join(dir, "attempts", id, "attempt.json")));
  } finally {
    fs.openSync = open;
    fs.readFileSync = read;
    syncBuiltinESMExports();
  }
});

test("#196 missing data, unknown damage, expired and busy sessions cannot imply a verified zero", t => {
  const root = disposable(t), reader = sessionMetadata(root);
  assert.deepEqual(reader.scan(), { sessions: [], incomplete: true });
  assert.equal(existsSync(join(root, "sessions")), false);
  const store = new SessionStore(root, { [job.repo]: 0 });
  assert.deepEqual(reader.scan(), { sessions: [], incomplete: false });
  const create = (issue: number) => store.create({ ...job, issue }, "PRIVATE TASK");
  const good = create(7);
  const expired = store.update(create(8).sessionId, { status: "completed" });
  // Retention counts from the merge (docs/sessions.md). Before it, the session is history like any other.
  assert.deepEqual(reader.scan().sessions.map(s => s.issue).sort(), [7, 8]);
  writeFileSync(join(store.path(expired.sessionId), "merged"), "merged\n");
  const kept = store.update(create(9).sessionId, { status: "completed", preserve: true });
  store.markQuarantined(create(10).sessionId, "PRIVATE REASON");
  mkdirSync(join(store.path(create(11).sessionId), ".writing"));
  const broken = create(12), manifest = join(store.path(broken.sessionId), "session.json");
  writeFileSync(manifest, JSON.stringify({ ...broken, attempts: ["same", "same"] }));
  const invalid = new Map<number, string>();
  const partial = reader.scan(undefined, (repo, issue, id) => {
    assert.equal(repo, job.repo);
    assert.ok(id);
    invalid.set(issue!, id);
  });
  assert.equal(partial.incomplete, true);
  assert.deepEqual([...invalid.keys()].sort((a, b) => a - b), [8, 10, 11, 12]);
  assert.equal(invalid.get(8), expired.sessionId);
  assert.equal(invalid.get(12), broken.sessionId);
  assert.deepEqual(partial.sessions.map(s => s.issue).sort(), [7, 9]);
  assert.deepEqual(reader.scan((_, issue) => issue === 7), { sessions: [good], incomplete: false });
  writeFileSync(manifest, JSON.stringify({ ...broken, repo: "../invalid" }));
  assert.equal(reader.scan((_, issue) => issue === 9).incomplete, true);
  writeFileSync(manifest, "{");
  const unknownScope: unknown[][] = [];
  const unknown = reader.scan((_, issue) => issue === 9, (...args) => unknownScope.push(args));
  assert.deepEqual(unknownScope, [[]]);
  assert.deepEqual(unknown, { sessions: [kept], incomplete: true });
  assert.equal(store.load(expired.sessionId).status, "completed");
});

test("#196 detail rejects stale snapshots, altered continuation order and interrupted reads", t => {
  const { root, store, dir, sessionId } = resumed(t);
  const reader = sessionMetadata(root), [session] = reader.scan().sessions;
  const second = join(dir, "attempts", "resume", "attempt.json");
  const row = JSON.parse(readFileSync(second, "utf8"));
  for (const patch of [{ continues: "another" }, { sessionId: "other" }, { startedAt: "2001-01-01T00:00:00.000Z" }]) {
    writeFileSync(second, JSON.stringify({ ...row, ...patch }));
    assert.throws(() => reader.attempts(session), /^Error: Session history unavailable$/);
  }
  writeFileSync(second, JSON.stringify(row));
  assert.equal(reader.attempts(session).length, 2);
  const first = join(dir, "attempts", "first", "attempt.json");
  const initial = JSON.parse(readFileSync(first, "utf8"));
  writeFileSync(first, JSON.stringify({ ...initial, outcome: "completed" }));
  assert.throws(() => reader.attempts(session), /unavailable/);
  writeFileSync(first, JSON.stringify(initial));
  store.update(sessionId, { preserve: true });
  assert.throws(() => reader.attempts(session), /unavailable/);
  assert.throws(() => reader.attempts({ ...session, attempts: ["../private"] }), /unavailable/);
  const racing = sessionMetadata(root, event => {
    if (event === "attempt") store.markQuarantined(sessionId, "PRIVATE REASON");
  });
  const [fresh] = racing.scan().sessions;
  assert.throws(() => racing.attempts(fresh), /unavailable/);
});

test("#196 session and attempt history reject links without opening their targets", t => {
  const { root, dir } = resumed(t);
  const reader = sessionMetadata(root), [session] = reader.scan().sessions;
  const attempts = join(dir, "attempts");
  rmSync(attempts, { recursive: true });
  symlinkSync(root, attempts, "junction");
  assert.throws(() => reader.attempts(session), /unavailable/);
  linkSync(join(dir, "session.json"), join(root, "duplicate"));
  assert.deepEqual(reader.scan(), { sessions: [], incomplete: true });
  const second = disposable(t);
  symlinkSync(join(root, "sessions"), join(second, "sessions"), "junction");
  assert.deepEqual(sessionMetadata(second).scan(), { sessions: [], incomplete: true });
});
