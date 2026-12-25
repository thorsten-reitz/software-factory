import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname, tmpdir } from "node:os";
import { SessionStore } from "./sessions.ts";
import type { Config } from "./config.ts";
import { archiveFactory, archiveRoot, archiveSession } from "./archive-capture.ts";
import { restoreSession, verifyArchive } from "./archive-restore.ts";
import { Files } from "./archive-files.ts";
import { captureGit, configureOrigin, GIT_INFO, readGitInfo } from "./archive-git.ts";
import { seal } from "./archive-envelope.ts";

const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
const writeKeys = { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
  signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) };
const readKeys = { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
  identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) };
const repo = "one/example";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-backup-")), dataDir = join(root, "live");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dataDir);
  const cfg = { dataDir, repos: [repo], archives: { [repo]: { mode: "recoverable", native: true } } } as unknown as Config;
  const store = new SessionStore(dataDir);
  const { sessionId } = store.create({ repo, issue: 7, role: "builder", phase: "build", model: "opus",
    effort: "high", driver: "claude-code", originalMode: "update" }, "Revise parser");
  const dir = store.path(sessionId);
  for (const attempt of ["one", "two"]) {
    const time = new Date().toISOString();
    store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt, outcome: "running",
      startedAt: time, cliVersion: "1", imageDigest: "sha256:" + "b".repeat(64), continues: attempt === "two" ? "one" : undefined }, "Check parser");
    store.finishAttempt(sessionId, attempt, "interrupted", time);
  }
  store.update(sessionId, { status: "paused" });
  writeFileSync(join(dir, "attempts/two/handover.md"), "Parser updated.");
  writeFileSync(join(dir, "evidence/verify.json"), '{"ok":true}');
  const expected = { sessionId, repo };
  const stage = join(root, "stage");
  return { cfg, root, store, dir, sessionId, expected, stage };
}

test("#111 host CLI returns a preview or the complete bundle offline, with no partial output on failure", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-export-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore(root);
  const { sessionId } = store.create({ repo, issue: 7, role: "builder", phase: "build", model: "opus",
    effort: "high", driver: "claude-code", originalMode: "new" }, "# Revise parser\n\nKeep the API stable.");
  const time = new Date().toISOString();
  store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt: "one", outcome: "running",
    startedAt: time, cliVersion: "1", imageDigest: "sha256:" + "b".repeat(64) }, "PRIVATE_PROMPT");
  store.finishAttempt(sessionId, "one", "completed", time);
  store.update(sessionId, { status: "completed" });
  const config = join(root, "config.json"), cli = join(import.meta.dirname, "../scripts/factory-sessions.ts");
  writeFileSync(config, JSON.stringify({ dataDir: root, repos: [repo], sessionExports: { [repo]: { enabled: true } } }));
  const run = (...args: string[]) => spawnSync(process.env.SF_ARCHIVE_TEST_RUNTIME || process.execPath,
    [cli, "export-preview", sessionId, ...args], { encoding: "utf8",
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, FACTORY_CONFIG: config } });
  const preview = run(), bundle = run("--bundle");
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(bundle.status, 0, bundle.stderr);
  const result = JSON.parse(bundle.stdout);
  assert.deepEqual(JSON.parse(preview.stdout), result.preview);
  assert.ok(result.files.some((f: { path: string; content: string }) =>
    f.path.endsWith("README.md") && f.content === result.preview.overview));
  assert.doesNotMatch(preview.stdout + bundle.stdout, /PRIVATE_PROMPT/);
  assert.ok(!existsSync(join(root, "archives")));
  const refused = (...flags: string[]) => {
    const r = run(...flags);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.ok(r.stderr && !r.stderr.includes(root) && !r.stderr.includes("PRIVATE_"));
  };
  refused("--prompts");
  refused("--bundle", "--evidence");
  refused("--bundle", "--bundle");
  refused("--PRIVATE_FLAG");
  writeFileSync(config, "PRIVATE_CONFIG");
  refused("--bundle");
});

test("#114 the host drill CLI works without installed configuration, keys, or write access", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-drill-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = join(root, "latest.json"), cli = join(import.meta.dirname, "../scripts/factory-backup.ts");
  const run = () => execFileSync(process.env.SF_ARCHIVE_TEST_RUNTIME || process.execPath, [cli, "drill", report], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, TMP: root, TEMP: root, TMPDIR: root, FACTORY_CONFIG: join(root, "missing") },
    encoding: "utf8", stdio: "pipe",
  });
  const first = JSON.parse(run());
  assert.equal(first.kind, "factory-drill");
  assert.ok(first.checkpointAgeMs >= 0 && first.elapsedMs > 0 && Number.isFinite(Date.parse(first.lastSuccessfulDrill)));
  assert.deepEqual(JSON.parse(readFileSync(report, "utf8")), first);
  writeFileSync(report, '{"unrelated":true}');
  assert.throws(run);
  assert.equal(readFileSync(report, "utf8"), '{"unrelated":true}');
});

test("offline history, metadata-only, opt-out, immutable inputs and retention protections", t => {
  const { cfg, store, dir, sessionId, stage, expected } = fixture(t);
  store.update(sessionId, { pendingBackup: true, preserve: true });
  const history = archiveSession(cfg, sessionId, writeKeys, "history");
  const metadata = archiveSession(cfg, sessionId, writeKeys, "metadata");
  assert.deepEqual(verifyArchive(metadata, readKeys).snapshot.entries.map(e => e.path),
    ["session.json", "attempts/one/attempt.json", "attempts/two/attempt.json"]);
  assert.throws(() => restoreSession(history, readKeys, expected, cfg.dataDir, { staging: stage }), /History/);
  assert.equal(restoreSession(history, readKeys, expected, cfg.dataDir, { staging: stage, historyOnly: true }).activated, false);
  assert.equal(readFileSync(join(stage, "task.md"), "utf8"), "Revise parser");
  assert.ok(!existsSync(join(stage, "workspace")));
  assert.ok(store.load(sessionId).pendingBackup && store.load(sessionId).preserve);
  assert.throws(() => store.withSnapshot(sessionId, () => archiveSession(cfg, sessionId, writeKeys, "history")), /EEXIST/);
  store.update(sessionId, { status: "active" });
  assert.throws(() => archiveSession(cfg, sessionId, writeKeys), /deferred/);
  cfg.archives![repo].mode = "off";
  assert.throws(() => archiveSession(cfg, sessionId, writeKeys, "metadata"), /disallows/);
  assert.equal(readdirSync(archiveRoot(cfg)).length, 2);
  assert.ok(!existsSync(join(dir, ".writing")));
});

test("untrusted input, secret quarantine and incomplete writes leave no usable archive", t => {
  const { cfg, dir, sessionId, store } = fixture(t);
  const note = join(dir, "attempts/two/handover.md");
  writeFileSync(note, "GH_TOKEN=ghp_" + "x".repeat(30));
  assert.throws(() => archiveSession(cfg, sessionId, writeKeys, "history"), /credential/);
  assert.ok(existsSync(join(dir, "quarantined")));
  store.update(sessionId, { status: "failed" });
  assert.equal(store.pruneRecoverable(sessionId), false);
  assert.deepEqual(readdirSync(archiveRoot(cfg)), ["quarantine"]);
  writeFileSync(note, "clean");
  rmSync(join(dir, "evidence"), { recursive: true });
  symlinkSync(cfg.dataDir, join(dir, "evidence"), "junction");
  writeFileSync(join(cfg.dataDir, "verify.md"), "outside");
  assert.throws(() => archiveSession(cfg, sessionId, writeKeys, "history"), /Unsafe/);
  assert.deepEqual(readdirSync(archiveRoot(cfg)), ["quarantine"]);
});

test("tamper, wrong key, schema, missing entries and unsafe paths fail before staging", t => {
  const { cfg, root, sessionId, stage, expected } = fixture(t);
  const good = archiveSession(cfg, sessionId, writeKeys, "history");
  const bytes = readFileSync(good);
  assert.ok(!bytes.includes(Buffer.from(repo)));
  const file = join(root, "invalid.sfa");
  const { snapshot } = verifyArchive(good, readKeys);
  const other = generateKeyPairSync("rsa", { modulusLength: 3072 });
  assert.throws(() => verifyArchive(good, { ...readKeys, identity: Buffer.from(other.privateKey.export({ format: "pem", type: "pkcs8" })) }), /key ID/);
  assert.throws(() => verifyArchive(good, readKeys, { ...expected, repo: "two/example" }), /identity/);
  const corrupt = Buffer.from(bytes);
  corrupt[500] ^= 1;
  for (const bad of [corrupt, bytes.subarray(0, -20), seal({ ...snapshot, version: 2 }, writeKeys),
    seal({ ...snapshot, role: "checker" }, writeKeys), seal({ ...snapshot, entries: snapshot.entries.filter(e => e.path !== "task.md") }, writeKeys),
    ...["../escape", "/root", "a\\b", "restricted/scenarios/hidden", "workspace/.git/config"].map(path =>
      seal({ ...snapshot, entries: [...snapshot.entries, { path, data: "", executable: false }] }, writeKeys))]) {
    writeFileSync(file, bad);
    assert.throws(() => restoreSession(file, readKeys, expected, cfg.dataDir, { staging: stage, historyOnly: true }));
    assert.ok(!existsSync(stage));
  }
  assert.throws(() => restoreSession(good, readKeys, expected, cfg.dataDir, { staging: join(cfg.dataDir, "new"), historyOnly: true }));
  assert.deepEqual(readFileSync(good), bytes);
});

test("factory archive selects durable state and credential references only", t => {
  const { cfg } = fixture(t);
  Object.assign(cfg, { preview: { password: "PRIVATE" }, heartbeatUrl: "PRIVATE",
    githubApps: { one: { appId: 42, keyRef: "owner-ref", keyFile: "PRIVATE" } } });
  for (const name of ["state", "runs", "actions"]) mkdirSync(join(cfg.dataDir, name));
  const put = (file: string, obj: object) => writeFileSync(join(cfg.dataDir, file), JSON.stringify(obj));
  put("state/one__example__7.json", { lastSession: "last", token: "PRIVATE" });
  // An opted-out repository whose name extends an allowed one stays out
  put("state/one__example__x__7.json", { lastSession: "OPTED_OUT" });
  put("runs/run.json", { repo, attempt: "a", result: "PRIVATE", acceptance: { decision: "passed" } });
  const now = Date.parse("2026-12-14T12:00:00Z"), day = 86400000, at = (d: number) => new Date(now - d * day).toISOString();
  put("events.jsonl", { t: at(1), repo, issue: 7, from: "new", to: "checking" });
  // Last 30 days only, one file per UTC day; a torn last line is skipped
  writeFileSync(join(cfg.dataDir, "metrics.jsonl"), [{ t: at(31), repo, seconds: "PRIVATE_OLD" }, { t: at(2), repo, seconds: 15 },
    { t: at(0), repo, seconds: 16 }].map(v => JSON.stringify(v)).join("\n") + "\n" + '{"repo":"one/exa');
  put("actions/stop.json", { command: "PRIVATE" });
  put("secrets.env", { gh: "PRIVATE" });
  const file = archiveFactory(cfg, "v1", writeKeys, now);
  const { snapshot } = verifyArchive(file, readKeys);
  assert.deepEqual(snapshot.entries.map(e => e.path).filter(p => /jsonl$/.test(p)),
    ["factory/metrics/2026-12-12.jsonl", "factory/metrics/2026-12-14.jsonl", "factory/events/2026-12-13.jsonl"]);
  const text = snapshot.entries.map(e => Buffer.from(e.data, "base64").toString()).join("");
  for (const word of ["owner-ref", "lastSession", "passed", "checking", "seconds", "sessionSchema"]) assert.ok(text.includes(word));
  assert.ok(!text.includes("PRIVATE") && !text.includes("OPTED_OUT"));
});

test("recover staged and unstaged edits, untracked work and local commits after source loss", {
  skip: process.platform === "win32",
}, t => {
  const { cfg, dir, sessionId, stage, expected, root } = fixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();
  // GitHub stand-in: pushed history, including an old test password that must not block capture
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", origin);
  const workspace = join(dir, "workspace");
  git(root, "clone", "-q", origin, workspace);
  git(workspace, "checkout", "-q", "-b", "factory/7");
  const put = (path: string, text: string) => {
    mkdirSync(join(workspace, path, ".."), { recursive: true });
    writeFileSync(join(workspace, path), text);
  };
  put("parser", "original");
  put("gone", "tracked, deleted in the working tree");
  put(".gitignore", "*.cache\n");
  put(".env.example", "PORT=3000\n");
  put(".claude/settings.json", "{}\n");
  put("test/login.test.ts", 'const password = "correcthorse";\n');
  git(workspace, "add", ".");
  git(workspace, "commit", "-qm", "pushed");
  git(workspace, "push", "-q", "origin", "factory/7");
  put("parser", "committed locally");
  git(workspace, "commit", "-qam", "local only");
  git(workspace, "gc", "--quiet");
  const head = git(workspace, "rev-parse", "HEAD");
  put("parser", "staged");
  git(workspace, "add", "parser");
  put("parser", "unstaged");
  put(".env.example", "PORT=4000\n");
  rmSync(join(workspace, "gone"));
  put("new.txt", "new");
  put("temp.cache", "ignored");
  put(".env", "excluded");
  put(".git/hooks/post-checkout", "excluded");
  mkdirSync(join(dir, "native"));
  writeFileSync(join(dir, "native/session.jsonl"), "private history");
  mkdirSync(join(dir, "scenarios"));
  writeFileSync(join(dir, "scenarios/secret"), "hidden");
  const cli = join(import.meta.dirname, "../scripts/factory-sessions.ts");
  const env = { ...process.env, FACTORY_CONFIG: join(root, "missing-config"),
    FACTORY_ARCHIVE_IDENTITY: join(root, "identity"), FACTORY_ARCHIVE_VERIFY_KEY: join(root, "verifier") };
  writeFileSync(env.FACTORY_ARCHIVE_IDENTITY, readKeys.identity, { mode: 0o600 });
  writeFileSync(env.FACTORY_ARCHIVE_VERIFY_KEY, readKeys.verifier);
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify(cfg));
  writeFileSync(join(root, "recipient"), writeKeys.recipient);
  writeFileSync(join(root, "signing"), writeKeys.signing, { mode: 0o600 });
  const runtime = process.env.SF_ARCHIVE_TEST_RUNTIME || process.execPath;
  const file = execFileSync(runtime, [cli, "archive", sessionId], { encoding: "utf8", env: {
    ...process.env, FACTORY_CONFIG: config, FACTORY_ARCHIVE_RECIPIENT: join(root, "recipient"),
    FACTORY_ARCHIVE_SIGNING_KEY: join(root, "signing"),
  } }).trim();
  assert.ok(!existsSync(join(dir, "quarantined")));
  // Only unpushed work travels: the pushed file content is not in the archive
  const { snapshot } = verifyArchive(file, readKeys, expected);
  const paths = snapshot.entries.map(e => e.path);
  assert.ok(!paths.includes("workspace/test/login.test.ts") && !paths.includes("workspace/.claude/settings.json"));
  assert.ok(paths.includes("workspace/.env.example") && paths.includes("recovery/workspace.bundle"));
  const offline = join(root, "copy.sfa");
  writeFileSync(offline, readFileSync(file));
  rmSync(cfg.dataDir, { recursive: true });
  const command = (...args: string[]) => execFileSync(runtime, [cli, ...args], { env, encoding: "utf8" });
  assert.match(command("inspect-archive", offline), /## Objective/);
  assert.match(command("verify", offline), /"git": "base-not-checked"/);
  const options = ["restore", offline, "--repo", repo, "--session", sessionId];
  assert.match(command(...options, "--dry-run"), /verified/);
  assert.throws(() => command(...options, "--staging", stage), /base-repo/);
  assert.ok(!existsSync(stage));
  // Recovery host: a fresh clone of GitHub supplies the pushed history
  const base = join(root, "base");
  git(root, "clone", "-q", "--mirror", origin, base);
  assert.match(command("verify", offline, "--base-repo", base), /"git": "verified"/);
  assert.match(command(...options, "--staging", stage, "--base-repo", base), /"activated":false/);
  assert.throws(() => restoreSession(offline, readKeys, expected, cfg.dataDir, { staging: stage, baseRepo: base }));
  const restored = join(stage, "workspace");
  assert.equal(git(restored, "rev-parse", "HEAD"), head);
  assert.equal(git(restored, "symbolic-ref", "HEAD"), "refs/heads/factory/7");
  assert.equal(git(restored, "show", ":parser"), "staged");
  assert.equal(readFileSync(join(restored, "parser"), "utf8"), "unstaged");
  assert.equal(readFileSync(join(restored, ".env.example"), "utf8"), "PORT=4000\n");
  assert.equal(readFileSync(join(restored, ".claude/settings.json"), "utf8"), "{}\n");
  assert.equal(readFileSync(join(restored, "new.txt"), "utf8"), "new");
  assert.ok(!existsSync(join(restored, "gone")));
  assert.match(git(restored, "status", "--porcelain"), /^ D gone$/m);
  for (const name of [".git/hooks/post-checkout", ".env", "temp.cache"]) assert.ok(!existsSync(join(restored, name)), name);
  // A new repository: its config is Git's default, without the job's remotes, hooks or credential helpers
  assert.doesNotMatch(readFileSync(join(restored, ".git/config"), "utf8"), /remote|url|helper|hooksPath/);
  assert.equal(git(restored, "for-each-ref", "--format=%(refname)"), "refs/heads/factory/7");
  assert.equal(readFileSync(join(stage, "native/session.jsonl"), "utf8"), "private history");
  assert.ok(!existsSync(join(stage, "restricted")));
  const s = JSON.parse(readFileSync(join(stage, "session.json"), "utf8"));
  assert.deepEqual([s.sessionId, s.role, s.originalMode, s.attempts], [sessionId, "builder", "update", ["one", "two"]]);
  // A backup immediately after activation must still exclude the pushed test password, before any network fetch.
  const info = readGitInfo(Buffer.from(snapshot.entries.find(e => e.path === GIT_INFO)!.data, "base64"));
  configureOrigin(restored, repo, info.prerequisites);
  const again = new Files();
  captureGit(stage, again);
  const saved = readGitInfo(Buffer.from(again.entries.find(e => e.path === GIT_INFO)!.data, "base64"));
  assert.deepEqual(saved.prerequisites, info.prerequisites);
  assert.ok(!existsSync(cfg.dataDir));
});

test("an unpushed credential quarantines; the operator lists and releases it; a stale lock is cleared only when its holder is gone", {
  skip: process.platform === "win32",
}, t => {
  const { cfg, dir, sessionId, store, root } = fixture(t);
  const workspace = join(dir, "workspace");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", ...args], { cwd: workspace, encoding: "utf8" });
  mkdirSync(workspace);
  git("init", "-q");
  writeFileSync(join(workspace, "config.ts"), 'export const token = "ghp_' + "x".repeat(36) + '";\n');
  git("add", ".");
  git("commit", "-qm", "unpushed secret");
  assert.throws(() => archiveSession(cfg, sessionId, writeKeys, "recoverable"), /credential/);
  const cli = join(import.meta.dirname, "../scripts/factory-sessions.ts");
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify(cfg));
  const command = (...args: string[]) => execFileSync(process.env.SF_ARCHIVE_TEST_RUNTIME || process.execPath, [cli, ...args],
    { encoding: "utf8", env: { ...process.env, FACTORY_CONFIG: config } });
  assert.match(command("quarantined"), new RegExp(sessionId + ".*Possible credential"));
  assert.doesNotMatch(command("quarantined"), /ghp_/);
  assert.match(command("list"), /\tquarantined/);
  assert.match(command("release-quarantine", sessionId), /released/);
  assert.equal(command("quarantined"), "");
  // A lock whose holder is gone; one held by a live process is kept
  const lock = join(dir, ".writing");
  mkdirSync(lock);
  writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: 2 ** 22 + 7, started: "1", host: hostname(), at: "x" }));
  assert.match(command("unlock", sessionId), /Released lock/);
  assert.ok(!existsSync(lock));
  store.withSnapshot(sessionId, () => {
    assert.throws(() => command("unlock", sessionId), /still running/);
    assert.ok(existsSync(lock));
  });
  mkdirSync(lock);
  assert.throws(() => command("unlock", sessionId), /no owner record/);
  assert.match(command("unlock", sessionId, "--force"), /without owner/);
});

test("failed publication removes the partial ciphertext and leaves the session usable", t => {
  const { cfg, sessionId, store } = fixture(t);
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => {
      if (String(to).endsWith(".sfa")) throw new Error("interrupted");
      rename(from, to);
    };
    syncBuiltinESMExports();
    assert.throws(() => archiveSession(cfg, sessionId, writeKeys, "history"), /interrupted/);
  } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
  assert.deepEqual(readdirSync(archiveRoot(cfg)), []);
  assert.equal(store.load(sessionId).status, "paused");
});
