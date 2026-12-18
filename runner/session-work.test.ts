import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { Config, Phase } from "./config.ts";
import { setContainerUid } from "./jobfiles.ts";
import { setState } from "./issues.ts";
import { mounts, sessions, attemptDir, scenarioSource } from "./session-work.ts";
import { capture, render } from "./session-history.ts";

const uid = process.getuid?.() ?? 1001;
setContainerUid(uid);
function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-isolation-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir, sessionLocalDays: { "one/app": 0 } } as Config;
  const store = sessions(cfg);
  function create(phase: Phase, repo = "one/app") {
    const { sessionId } = store.create({ repo, issue: 7, phase, role: phase, originalMode: "new",
      driver: "claude-code", model: "opus", effort: "default" }, "Task");
    return store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt: "first", startedAt: new Date().toISOString(),
      outcome: "running", imageDigest: "sha256:" + "a".repeat(64), cliVersion: "1" }, "prompt");
  }
  function check() {
    const s = create("check");
    const paths = mounts(cfg, s, "v1");
    store.finishAttempt(s.sessionId, "first", "completed", new Date().toISOString());
    store.update(s.sessionId, { status: "completed" });
    setState(cfg, s.repo, 7, { scenarios: { sessionId: s.sessionId, revision: "v1" } });
    return { s, ...paths };
  }
  return { cfg, store, create, check };
}

test("scenario provenance, separate repositories, unsafe resume path and retention", t => {
  const { cfg, store, create, check } = fixture(t);
  const { s, args } = check();
  assert.match(args.join(" "), /target=\/scenarios$/);
  const build = create("build");
  const b = mounts(cfg, build, "v1");
  assert.ok(!b.args.join(" ").includes(s.sessionId));
  assert.ok(!b.args.join(" ").includes("/scenarios"));
  const other = mounts(cfg, create("accept", "two/app"), "v1");
  assert.ok(!other.args.join(" ").includes(s.sessionId));
  // Another spec revision: stale scenarios are not mounted, acceptance derives them from the current spec
  assert.ok(!mounts(cfg, create("accept"), "v2").args.join(" ").includes("/scenarios"));
  assert.equal(scenarioSource(cfg, "one/app", 7, "v2"), null);
  assert.match(mounts(cfg, create("accept"), "v1").args.join(" "), /target=\/scenarios,readonly$/);
  const source = join(store.path(s.sessionId), "scenarios");
  rmSync(source, { recursive: true });
  symlinkSync(store.root, source, "junction");
  assert.throws(() => mounts(cfg, create("accept"), "v1"), /Unsafe/);
  assert.throws(() => scenarioSource(cfg, "one/app", 7, "v1"), /Unsafe/);
  assert.equal(store.expire(build.sessionId), false);
  store.update(s.sessionId, { pendingBackup: true });
  assert.equal(store.expire(s.sessionId), false);
  store.update(s.sessionId, { pendingBackup: false, preserve: true });
  assert.equal(store.expire(s.sessionId), false);
  store.update(s.sessionId, { preserve: false });
  store.markMerged("one/app", 7);
  assert.ok(!existsSync(join(store.root, s.sessionId)));
  store.sweepMerged();
  assert.equal(store.load(build.sessionId).status, "active");
});

test("checkpoint command is non-terminal, atomic, bounded and redacted", t => {
  const { cfg, create, store } = fixture(t);
  const s = create("build"), { work } = mounts(cfg, s, "v1");
  const file = join(work, "handover.md");
  const cli = join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs");
  const checkpoint = (attempt = "first", name = "handover.md") => execFileSync(process.execPath, [cli, "--file", name],
    { cwd: work, env: { ...process.env, ATTEMPT: attempt, FACTORY_WORK: work }, stdio: "pipe" });
  const dir = attemptDir(store, s, "first");
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  render(store, s);
  assert.match(readFileSync(join(store.path(s.sessionId), "SESSION.md"), "utf8"), /Missing checkpoint/);
  writeFileSync(file, "## Completed\nFirst");
  checkpoint();
  capture(store, s);
  const original = read("handover.md");
  assert.throws(() => checkpoint("../bad"));
  assert.throws(() => checkpoint("first", "../handover.md"));
  writeFileSync(file, "x".repeat(65537));
  assert.throws(() => checkpoint());
  writeFileSync(file, "foreign");
  checkpoint("wrong");
  capture(store, s);
  writeFileSync(join(work, "checkpoint.json"), "{");
  capture(store, s);
  assert.equal(read("handover.md"), original);
  writeFileSync(file, "## Completed\nAll tests passed GH_TOKEN=secret\n## Decisions\nKept API for compatibility.");
  checkpoint();
  capture(store, s, true);
  assert.doesNotMatch(read("handover.md"), /secret|First/);
  assert.ok(!existsSync(join(work, "status.json")));
  assert.equal(store.attempts(s)[0].outcome, "running");
  const at = new Date().toISOString();
  for (const [name, char] of [["checkpoint", "a"], ["workspace", "b"]]) {
    writeFileSync(join(work, name + ".json"), JSON.stringify({ attempt: "first", at, text: read("handover.md"),
      git: { fingerprint: char.repeat(64), head: "a".repeat(40), dirty: true } }));
  }
  capture(store, s, true);
  writeFileSync(join(dir, "facts.json"), JSON.stringify({ buildCheck: { result: "failed" } }));
  store.finishAttempt(s.sessionId, "first", "failed", at);
  render(store, store.update(s.sessionId, { status: "failed" }));
  for (const path of ["workspace", "native"]) rmSync(join(store.path(s.sessionId), path), { recursive: true });
  const summary = readFileSync(join(store.path(s.sessionId), "SESSION.md"), "utf8");
  assert.match(summary, /Stale. Workspace changed/);
  assert.match(summary, /Runner build check: \*\*failed/);
  assert.match(readFileSync(join(store.path(s.sessionId), "decisions.md"), "utf8"), /Kept API/);
});

test("real Docker phase mounts isolate histories, handovers, worktrees and stashes", {
  skip: process.env.FACTORY_DOCKER_TEST !== "1", timeout: 180000,
}, t => {
  const { cfg, create, store } = fixture(t);
  cfg.repos = ["one/app"];
  cfg.backup = { enabled: true, bucket: "private", endpoint: "https://fixture.invalid" };
  mkdirSync(join(cfg.dataDir, "archives"));
  writeFileSync(join(cfg.dataDir, "archives/worker.json"), "PRIVATE_QUEUE");
  writeFileSync(join(cfg.dataDir, "infisical-backup.json"), '{"clientSecret":"TEST_BACKUP_SECRET"}');
  const image = "node:24-bookworm";
  const run = (args: string[], script: string) => execFileSync("docker", ["run", "--rm", "--network=none",
    "--user", String(uid), "--mount", `type=bind,source=${join(import.meta.dirname, "../image/bin")},target=/tools,readonly`,
    ...args, image, "bash", "-euc", script], { timeout: 150000 });
  const s = create("check"), check = mounts(cfg, s, "v1");
  run(check.args, `
    test ! -e /etc/software-factory/credentials/infisical-backup.json
    test ! -e /run/credentials/software-factory-backup.service
    if env | grep -E 'R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|TEST_BACKUP_SECRET'; then exit 1; fi
    if grep -rE 'PRIVATE_QUEUE|TEST_BACKUP_SECRET' /work /scenarios; then exit 1; fi
    echo hidden > /scenarios/scenarios.md
    echo hidden > /work/claude-sessions/secret
    echo hidden > /work/claude.err
    echo hidden > /work/handover.md
    cd /work
    ATTEMPT=first bash /tools/factory-report checkpoint --file handover.md
    grep hidden /work/checkpoint.json
    test ! -e /work/status.json
    ln -s handover.md indirect.md
    if ATTEMPT=first bash /tools/factory-report checkpoint --file indirect.md; then exit 1; fi
    cd /work/repo
    git init -q
    git -c user.name=test -c user.email=test@example.org commit -q --allow-empty -m init
    echo hidden > file
    git -c user.name=test -c user.email=test@example.org stash push -qu
    test ! -e /work/session.json && test ! -e /session.json
  `);
  store.finishAttempt(s.sessionId, "first", "completed", new Date().toISOString());
  store.update(s.sessionId, { status: "completed" });
  setState(cfg, s.repo, 7, { scenarios: { sessionId: s.sessionId, revision: "v1" } });
  const b = create("build");
  run(mounts(cfg, b, "v1").args, `
    test ! -e /scenarios
    test ! -e /work/repo/.git
    test ! -e /work/session.json
    if grep -r hidden /work; then exit 1; fi
    echo builder > /work/claude-sessions/history
    echo builder > /work/repo/private
  `);
  run(mounts(cfg, create("accept"), "v1").args, `
    grep hidden /scenarios/scenarios.md
    if touch /scenarios/write; then exit 1; fi
    if grep -rE 'hidden|builder' /work; then exit 1; fi
  `);
  assert.equal(store.load(s.sessionId).status, "completed");
  assert.equal(store.load(s.sessionId).pendingBackup, true);
});

test("merge drops checkouts, provider files and raw output but keeps history; one bad session never stops the rest", t => {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-retention-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir, sessionLocalDays: { "one/app": 30 } } as Config;
  const store = sessions(cfg);
  const make = (status: "completed" | "active", preserve = false) => {
    const { sessionId } = store.create({ repo: "one/app", issue: 7, phase: "build", role: "builder", originalMode: "new",
      driver: "claude-code", model: "opus", effort: "default" }, "Task");
    const s = store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt: "first", startedAt: new Date().toISOString(),
      outcome: "running", imageDigest: "sha256:" + "a".repeat(64), cliVersion: "1" }, "prompt");
    const { work } = mounts(cfg, s, "v1");
    writeFileSync(join(work, "claude.jsonl"), "TRANSCRIPT");
    writeFileSync(join(store.path(sessionId), "workspace", "file"), "CHECKOUT");
    writeFileSync(join(attemptDir(store, s, "first"), "handover.md"), "## Completed\nDone");
    if (status === "completed") {
      store.finishAttempt(sessionId, "first", "completed", new Date().toISOString());
      store.update(sessionId, { status, preserve });
    }
    return sessionId;
  };
  const done = make("completed"), kept = make("completed", true), live = make("active"), locked = make("completed");
  mkdirSync(join(store.path(locked), ".writing"));
  const failed = store.markMerged("one/app", 7);
  assert.deepEqual(failed.map(f => f.sessionId), [locked]);
  const root = (id: string, ...p: string[]) => join(store.path(id), ...p);
  for (const p of ["workspace", "native", "attempts/first/work"]) assert.ok(!existsSync(root(done, p)), p);
  for (const p of ["SESSION.md", "session.json", "task.md", "attempts/first/attempt.json", "attempts/first/handover.md"])
    assert.ok(existsSync(root(done, p)), p);
  for (const id of [kept, live, locked]) assert.ok(existsSync(root(id, "workspace", "file")), id);
  assert.ok(existsSync(root(done, "merged")) && !existsSync(root(locked, "merged")));
  const later = Date.now() + 31 * 86400000;
  const sweep = store.sweepMerged(later);
  assert.deepEqual(sweep, []);
  assert.ok(!existsSync(join(store.root, done)), "expired after its local lifetime");
  for (const id of [kept, live, locked]) assert.ok(existsSync(join(store.root, id)));
});

test("#101 verify staged, unstaged and untracked content without modifying the checkout", t => {
  const work = mkdtempSync(join(tmpdir(), "sf-integrity-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const repo = join(work, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", ...args], { cwd: repo });
  const cli = join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs");
  const invoke = (mode: string, expected = "") => execFileSync(process.execPath, [cli, mode], {
    env: { ...process.env, ATTEMPT: "one", FACTORY_WORK: work, RESUME_WORKSPACE: expected }, stdio: "pipe",
  });
  git("init", "-q");
  const tracked = join(repo, "tracked"), other = join(repo, "other");
  writeFileSync(tracked, "base");
  git("add", ".");
  git("commit", "-qm", "local commit");
  writeFileSync(tracked, "staged");
  git("add", ".");
  writeFileSync(tracked, "unstaged");
  writeFileSync(other, "one");
  invoke("--observe");
  const fingerprint = JSON.parse(readFileSync(join(work, "workspace.json"), "utf8")).git.fingerprint;
  invoke("--verify", fingerprint);
  assert.equal(git("show", ":tracked").toString(), "staged");
  assert.equal(readFileSync(tracked, "utf8"), "unstaged");
  writeFileSync(other, "two");
  assert.throws(() => invoke("--verify", fingerprint));
  writeFileSync(other, "one");
  writeFileSync(tracked, "new work");
  assert.throws(() => invoke("--verify", fingerprint));
  writeFileSync(tracked, "other staged");
  git("add", "tracked");
  writeFileSync(tracked, "unstaged");
  assert.throws(() => invoke("--verify", fingerprint));
});

test("#101 untracked content beyond the budget counts by name, size and modification time", t => {
  const work = mkdtempSync(join(tmpdir(), "sf-budget-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const repo = join(work, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", ...args], { cwd: repo });
  const cli = join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs");
  const observe = () => {
    execFileSync(process.execPath, [cli, "--observe"], { env: { ...process.env, ATTEMPT: "one", FACTORY_WORK: work,
      FACTORY_CHECKPOINT_BUDGET: "8" }, stdio: "pipe" });
    return JSON.parse(readFileSync(join(work, "workspace.json"), "utf8")).git?.fingerprint;
  };
  git("init", "-q");
  writeFileSync(join(repo, "tracked"), "base");
  git("add", ".");
  git("commit", "-qm", "c");
  const big = join(repo, "build.out");
  writeFileSync(big, "x".repeat(64));
  const first = observe();
  assert.match(first ?? "", /^[a-f0-9]{64}$/, "no longer refused over the budget");
  assert.equal(observe(), first);
  utimesSync(big, new Date(), new Date(Date.now() + 60_000));
  assert.notEqual(observe(), first);
});
