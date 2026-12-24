import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { receipt, terminal } from "./reconciliation.ts";

test("terminal report contains an intent before the first write and cannot be posted twice", {
  skip: process.platform === "win32",
}, t => {
  const dir = mkdtempSync(join(tmpdir(), "sf-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "gh"), `#!/bin/bash
set -eu
test -s "$FACTORY_WORK/report-intent.json"
if [ "$2" = comment ]; then
  cat >> "$FACTORY_WORK/post"
  exit 1 # remote write succeeded but its response was lost
fi
`, { mode: 0o755 });
  const report = () => spawnSync("bash", [join(import.meta.dirname, "../image/bin/factory-report"), "approved", "Checked"],
    { env: { ...process.env, PATH: dir + ":" + process.env.PATH, REPO: "a/b", ISSUE: "7", PHASE: "check",
      FACTORY_SESSION: "s", FACTORY_WORK: dir, ATTEMPT: "one" } });
  assert.notEqual(report().status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "report-intent.json"), "utf8")).attempt, "one");
  assert.ok(!existsSync(join(dir, "status.json")));
  assert.notEqual(report().status, 0);
  const posted = readFileSync(join(dir, "post"), "utf8");
  assert.equal(posted.split(receipt("one")).length, 2);
  assert.ok(posted.trimEnd().endsWith(receipt("one")));
});

test("a live checkpoint retains the CLI init ID without requiring normal exit", t => {
  const dir = mkdtempSync(join(tmpdir(), "sf-native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "claude-sessions"));
  writeFileSync(join(dir, "handover.md"), "Ready for verification");
  writeFileSync(join(dir, "claude.jsonl"), '{"type":"system","subtype":"init","session_id":"first-id"}\n{"partial":');
  execFileSync(process.execPath, [join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs"), "--file", "handover.md"],
    { cwd: dir, env: { ...process.env, ATTEMPT: "one", FACTORY_SESSION: "s", FACTORY_WORK: dir } });
  for (const path of ["native-id", "claude-sessions/.factory-current"])
    assert.equal(readFileSync(join(dir, path), "utf8").trim(), "first-id");
});

test("manual holds cannot be bypassed through the shared recovery decision", async () => {
  const { recoveryDecision } = await import("./recovery.ts");
  const { SessionStore } = await import("./sessions.ts");
  const request = { action: "resume", repo: "a/b", issue: 7, phase: "build", revision: "v", imageDigest: "d" } as const;
  const resume = { at: new Date(0).toISOString(), phase: "build" as const, count: 1 };
  const dir = mkdtempSync(join(tmpdir(), "sf-holds-"));
  try {
    const store = new SessionStore(dir);
    assert.equal(recoveryDecision(store, { resume: { ...resume, cause: "credentials" } }, request).action, "wait");
    assert.equal(recoveryDecision(store, { resume: { ...resume, cause: "uncertain_write" } }, { ...request, revalidated: true }).action, "blocked");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a progress label after a crash is not evidence of terminal publication", () => {
  assert.ok(!terminal("check", "new", "checking"));
  assert.ok(!terminal("build", "reverify", "working"));
  assert.ok(!terminal("accept", "new", "accepting"));
  assert.ok(terminal("build", "new", "accepting"));
  assert.ok(terminal("accept", "new", "working"));
  assert.ok(terminal("build", "update", "review"));
  assert.ok(!terminal("build", "reverify", "review"));
});
