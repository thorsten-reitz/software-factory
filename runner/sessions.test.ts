import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canExpire, eligibleFor, SessionStore, type Attempt } from "./sessions.ts";

const job = { repo: "one/demo", issue: 23, phase: "build", role: "builder", originalMode: "update",
  driver: "claude-code", model: "opus", effort: "high" } as const;
const time = "2026-12-14T08:00:00.000Z";
const attempt = (sessionId: string, id: string, continues?: string): Attempt => ({
  schemaVersion: 1, sessionId, attempt: id, continues, cliVersion: "1.2", imageDigest: "sha256:" + "b".repeat(64),
  startedAt: time, outcome: "running", nativeId: "provider-1",
});
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-session-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore(root, { "one/demo": 2 });
  const s = store.create(job, "Update the parser");
  const id = s.sessionId, dir = join(store.root, id);
  return { root, store, s, id, dir };
}

test("multi-attempt history and host CLI survive removal of provider files and checkout", t => {
  const { root, store, id, dir } = fixture(t);
  const first = "one__demo-23-build-20261214T080000000Z-123abc";
  const second = first + "-2";
  store.recordAttempt(id, attempt(id, first), "PRIVATE_PROMPT");
  assert.throws(() => store.recordAttempt(id, attempt(id, second, first), "concurrent"));
  store.finishAttempt(id, first, "interrupted", time);
  store.update(id, { status: "paused" });
  store.update(id, { status: "active" });
  assert.throws(() => store.recordAttempt(id, attempt(id, second), "no link"));
  assert.throws(() => store.recordAttempt(id, { ...attempt(id, second, first), outcome: "completed", endedAt: time }, "done"),
    /must be running/);
  store.recordAttempt(id, attempt(id, second, first), "Continue the update");
  store.finishAttempt(id, second, "completed", time);
  store.update(id, { status: "completed", headSha: "a".repeat(40), branch: "factory/23" });
  const put = (file: string, data: string) => writeFileSync(join(dir, file), data);
  for (const a of [first, second]) {
    put(`attempts/${a}/steps.jsonl`, JSON.stringify({ attempt: a, step: "implementing" }) + "\n");
    put(`attempts/${a}/report.json`, JSON.stringify({ attempt: a, outcome: a === first ? "interrupted" : "completed" }));
    put(`attempts/${a}/handover.md`, a === first ? "Parser updated. Run tests." : "Tests passed.");
  }
  put("evidence/verify.json", JSON.stringify({ head: "a".repeat(40), passed: true }));
  put("decisions.md", "# Decisions\nKeep the parser API stable to protect callers.");
  put("SESSION.md", readFileSync(join(dir, "SESSION.md"), "utf8")
    .replace("## Outcome", "## Outcome\nCompleted").replace("## Progress", "## Progress\nParser updated.")
    .replace("## Verification", "## Verification\n[Passed](evidence/verify.json)")
    + `[${first} interrupted](attempts/${first}/handover.md)\n[${second} completed](attempts/${second}/handover.md)`);
  for (const name of ["workspace", "native"]) {
    mkdirSync(join(dir, name));
    put(name + "/private", "PRIVATE_NATIVE");
  }
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({ dataDir: root }));
  const cli = (...args: string[]) => execFileSync(process.execPath, [
    fileURLToPath(new URL("../scripts/factory-sessions.ts", import.meta.url)), ...args,
  ], { encoding: "utf8", env: { ...process.env, FACTORY_CONFIG: config } });
  assert.match(cli("list"), /one\/demo#23/);
  assert.doesNotMatch(cli("inspect", id), /PRIVATE_/);
  for (const name of ["workspace", "native"]) rmSync(join(dir, name), { recursive: true });
  assert.match(cli("show", id), /completed/);
  const info = JSON.parse(cli("inspect", id));
  assert.equal(info.session.originalMode, "update");
  assert.equal(info.attempts[1].continues, first);
  assert.match(cli("preserve", id), /preserved/);
  assert.equal(store.load(id).preserve, true);
  const md = readFileSync(join(dir, "SESSION.md"), "utf8");
  for (const [, link] of md.matchAll(/\]\((?!https:)([^)]+)\)/g)) assert.ok(readFileSync(join(dir, link)).length);
});

test("identity and provider independence, expiry and retry lineage", t => {
  const { store, id, s } = fixture(t);
  const other = store.create({ ...job, repo: "two/demo", driver: "fake", model: "mock" }, "Same number");
  assert.equal(store.load(other.sessionId).driver, "fake");
  assert.equal(other.localDays, null);
  assert.throws(() => store.create({ ...job, parentSessionId: other.sessionId }, "bad"));
  const retry = store.create({ ...job, parentSessionId: id, driver: "fake", model: "mock" }, "retry");
  assert.deepEqual(store.load(retry.sessionId).attempts, []);
  assert.equal(store.list().sessions.length, 3);
  assert.throws(() => store.update(id, JSON.parse('{"model":"mock"}')));
  assert.equal(store.load(id).model, job.model);
  const later = Date.parse(s.updatedAt) + 3 * 86400000;
  assert.equal(canExpire(s, later), false);
  const ended = store.update(id, { status: "completed" });
  assert.equal(canExpire(ended), false);
  assert.equal(canExpire(ended, later), true);
  for (const flag of [{ preserve: true }, { pendingBackup: true }]) assert.equal(canExpire({ ...ended, ...flag }, later), false);
});

test("partial writes, unsupported versions and mismatched identities fail safely", t => {
  const { dir, store, id, s } = fixture(t);
  writeFileSync(join(dir, "session.json.partial.tmp"), "{");
  mkdirSync(join(dir, ".writing"));
  assert.throws(() => store.update(id, { preserve: true }));
  assert.deepEqual(store.load(id), s);
  for (const patch of [{ schemaVersion: 2 }, { sessionId: "different" }, { taskDigest: "bad" }, { attempts: [".."] }]) {
    writeFileSync(join(dir, "session.json"), JSON.stringify({ ...s, ...patch }));
    assert.throws(() => store.load(id));
  }
});

test("reject traversal, symlinks, unrecognised fields and sensitive input", t => {
  const { store, id, dir, root } = fixture(t);
  assert.throws(() => store.load("../outside"));
  assert.throws(() => store.recordAttempt(id, attempt(id, "../outside"), "bad"));
  assert.throws(() => store.create({ ...job, repo: "one/.." }, "bad"));
  assert.throws(() => store.create({ ...job, ...JSON.parse('{"auth":"secret"}') }, "bad"));
  assert.throws(() => store.create(job, "-----BEGIN PRIVATE KEY-----"));
  const safe = store.create(job, "GH_TOKEN=secret");
  assert.doesNotMatch(readFileSync(join(store.root, safe.sessionId, "task.md"), "utf8"), /secret/);
  rmSync(join(dir, "attempts"), { recursive: true });
  symlinkSync(root, join(dir, "attempts"), "junction");
  assert.throws(() => store.recordAttempt(id, attempt(id, "first"), "bad"));
});

test("derived text inherits all restrictions, phase transfer and export are independent", () => {
  assert.ok(eligibleFor("accept", "scenarios"));
  assert.ok(eligibleFor("export", "summary", ["verification"]));
  assert.ok(!eligibleFor("build", "scenarios"));
  assert.ok(!eligibleFor("build", "task", ["scenarios"]));
  assert.ok(!eligibleFor("export", "summary", ["scenarios"]));
  assert.ok(!eligibleFor("export", "summary", ["native"]));
  assert.ok(!eligibleFor("build", "summary"));
});

test("an interrupted manifest replacement leaves the previous record intact", t => {
  const { store, id, s, dir } = fixture(t);
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (to === join(dir, "session.json")) throw new Error("injected interruption");
      rename(from, to);
    };
    syncBuiltinESMExports();
    assert.throws(() => store.update(id, { preserve: true }), /injected interruption/);
  } finally {
    fs.renameSync = rename;
    syncBuiltinESMExports();
  }
  assert.deepEqual(store.load(id), s);
  assert.equal(store.update(id, { preserve: true }).preserve, true);
});

test("a symlinked data directory works, one damaged record does not hide the others", t => {
  const base = mkdtempSync(join(tmpdir(), "sf-session-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, "disk"));
  symlinkSync(join(base, "disk"), join(base, "data"), "junction");
  const store = new SessionStore(join(base, "data"));
  const good = store.create(job, "good"), bad = store.create(job, "bad");
  writeFileSync(join(store.root, bad.sessionId, "session.json"), "{");
  const { sessions, invalid } = store.list();
  assert.deepEqual(sessions.map(s => s.sessionId), [good.sessionId]);
  assert.deepEqual(invalid, [{ sessionId: bad.sessionId, reason: "Invalid JSON" }]);
  const config = join(base, "config.json");
  writeFileSync(config, JSON.stringify({ dataDir: join(base, "data") }));
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/factory-sessions.ts", import.meta.url)), "list"],
    { encoding: "utf8", env: { ...process.env, FACTORY_CONFIG: config } });
  assert.equal(run.status, 1);
  assert.match(run.stdout, new RegExp(good.sessionId));
  assert.match(run.stderr, new RegExp(bad.sessionId + "\tinvalid\tInvalid JSON"));
  assert.throws(() => new SessionStore(join(base, "missing")));
});
