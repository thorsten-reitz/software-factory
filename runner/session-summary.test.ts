import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { sessionSummary } from "../admin/session-summary.ts";
import { capture, render } from "./session-history.ts";
import { attemptDir } from "./session-work.ts";
import { SessionStore } from "./sessions.ts";

const at = "2026-01-01T12:00:00.000Z", head = "a".repeat(40), fingerprint = "b".repeat(64);

function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-session-summary-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = new SessionStore(dataDir);
  const job = { repo: "one/app", issue: 7, phase: "build", role: "builder", driver: "claude-code", model: "opus", effort: "high" } as const;
  const parent = store.create({ ...job, originalMode: "new" }, "PRIVATE parent");
  store.update(parent.sessionId, { status: "failed" });
  const { sessionId } = store.create({ ...job, originalMode: "retry", parentSessionId: parent.sessionId }, "PRIVATE task");
  const start = (attempt: string, continues?: string) => store.recordAttempt(sessionId, {
    schemaVersion: 1, sessionId, attempt, continues, startedAt: at, outcome: "running",
    cliVersion: "PRIVATE-cli", nativeId: "PRIVATE-native", imageDigest: "sha256:" + "c".repeat(64),
  }, "PRIVATE prompt");
  const dir = attemptDir(store, start("first"), "first");
  const view = () => sessionSummary(store, store.load(sessionId));
  return { store, sessionId, start, dir, view };
}

test("#110 inspection exposes only runner facts even when the Markdown and handover contain private text", t => {
  const { store, sessionId, dir, view } = fixture(t);
  const work = join(dir, "work");
  mkdirSync(work);
  const snapshot = { attempt: "first", at, text: "## Completed\nPRIVATE scenarios", git: { head, fingerprint } };
  for (const name of ["checkpoint", "workspace"]) writeFileSync(join(work, name + ".json"), JSON.stringify(snapshot));
  writeFileSync(join(work, "claude.jsonl"), "PRIVATE transcript");
  writeFileSync(join(dir, "facts.json"), JSON.stringify({ reason: "PRIVATE reason", pr: "PRIVATE url",
    buildCheck: { result: "passed", sha: head, log: "PRIVATE verification" } }));
  capture(store, store.load(sessionId), true);
  store.finishAttempt(sessionId, "first", "completed", at);
  render(store, store.update(sessionId, { status: "completed" }));
  const data = view();
  assert.equal(data.status, "completed");
  assert.equal(data.originalMode, "retry");
  assert.deepEqual(data.checkpoint, { at, freshness: "current" });
  assert.ok(data.summary.includes("Retry of " + data.parentSessionId));
  assert.match(data.summary, /one\/app#7/);
  assert.match(data.summary, /claude-code \/ opus \/ high/);
  assert.match(data.summary, new RegExp("Head " + head));
  assert.match(data.summary, /Runner build check passed/);
  assert.deepEqual(JSON.parse(JSON.stringify(data.attempts)), [{ attempt: "first", startedAt: at, endedAt: at, outcome: "completed" }]);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|nativeId|imageDigest|cliVersion|fingerprint|taskDigest|reason/);
});

test("#110 freshness follows the last observation and a new attempt makes the earlier checkpoint stale", t => {
  const { store, sessionId, dir, start, view } = fixture(t);
  assert.equal(view().checkpoint, undefined);
  writeFileSync(join(dir, "checkpoint.json"), JSON.stringify({ at, fingerprint }));
  assert.equal(view().checkpoint?.freshness, "unknown");
  store.finishAttempt(sessionId, "first", "interrupted", at);
  writeFileSync(join(dir, "workspace.json"), JSON.stringify({ head, fingerprint: "d".repeat(64) }));
  assert.equal(view().checkpoint?.freshness, "stale");
  writeFileSync(join(dir, "workspace.json"), JSON.stringify({ head, fingerprint }));
  assert.equal(view().checkpoint?.freshness, "current");
  start("second", "first");
  assert.deepEqual(view().checkpoint, { at, freshness: "stale" });
  assert.equal(view().attempts[1].continues, "first");
  assert.match(view().summary, /continues first/);
  const german = sessionSummary(store, store.load(sessionId), "de").summary;
  assert.match(german, /Neuer Versuch nach /);
  assert.match(german, /Bau \/ builder \/ erneut · claude-code \/ opus \/ high/);
  assert.match(german, /Prüfpunkt .* · veraltet[\s\S]*Versuche \(2\)[\s\S]*Läuft \(setzt first fort\)/);
  assert.doesNotMatch(german, /Checkpoint|Attempts|running|interrupted|Updated/);
});

test("#110 malformed or linked metadata cannot introduce text or fabricate a checkpoint", t => {
  const { store, sessionId, dir, view } = fixture(t);
  const path = join(dir, "checkpoint.json");
  writeFileSync(join(dir, "workspace.json"), JSON.stringify({ head: ["PRIVATE"], fingerprint: "PRIVATE" }));
  writeFileSync(join(dir, "facts.json"), JSON.stringify({ buildCheck: { result: "PRIVATE", sha: head } }));
  for (const value of ["{", JSON.stringify({ at: "PRIVATE" }), " ".repeat(8192) + JSON.stringify({ at })]) {
    writeFileSync(path, value);
    assert.equal(view().checkpoint, undefined);
    assert.doesNotMatch(JSON.stringify(view()), /PRIVATE|Runner build check/);
  }
  writeFileSync(path, JSON.stringify({ at, fingerprint: "PRIVATE" }));
  assert.deepEqual(view().checkpoint, { at, freshness: "unknown" });
  linkSync(path, join(dir, "alias.json"));
  assert.equal(view().checkpoint, undefined);
  const target = join(store.path(sessionId), "saved-attempt");
  renameSync(dir, target);
  symlinkSync(target, dir, "junction");
  assert.throws(view, /Unsafe/);
});
