import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionStore } from "./sessions.ts";
import type { Config } from "./config.ts";
import { archiveFactory, archiveRoot, archiveSession } from "./archive-capture.ts";
import { restoreSession, verifyArchive } from "./archive-restore.ts";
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
  put("events.jsonl", { repo, issue: 7, from: "new", to: "checking" });
  writeFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({ repo, seconds: 15 }) + "\n" + '{"repo":"one/exa');
  put("actions/stop.json", { command: "PRIVATE" });
  put("secrets.env", { gh: "PRIVATE" });
  const file = archiveFactory(cfg, "v1", writeKeys);
  const { snapshot } = verifyArchive(file, readKeys);
  const text = snapshot.entries.map(e => Buffer.from(e.data, "base64").toString()).join("");
  for (const word of ["owner-ref", "lastSession", "passed", "checking", "seconds", "sessionSchema"]) assert.ok(text.includes(word));
  assert.ok(!text.includes("PRIVATE") && !text.includes("OPTED_OUT"));
});

test("recover staged and unstaged edits, untracked work and local commits after source loss", {
  skip: process.platform === "win32",
}, t => {
  const { cfg, dir, sessionId, stage, expected, root } = fixture(t);
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args],
    { cwd, encoding: "utf8" }).trim();
  git(workspace, "init", "-q", "-b", "factory/7");
  const put = (path: string, text: string) => writeFileSync(join(workspace, path), text);
  put("parser", "original");
  put(".gitignore", "*.cache\n");
  git(workspace, "add", ".");
  git(workspace, "commit", "-qm", "local only");
  git(workspace, "gc", "--quiet");
  const head = git(workspace, "rev-parse", "HEAD");
  put("parser", "staged");
  git(workspace, "add", "parser");
  put("parser", "unstaged");
  put("new.txt", "new");
  put("temp.cache", "excluded");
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
  verifyArchive(file, readKeys, expected);
  const offline = join(root, "copy.sfa");
  writeFileSync(offline, readFileSync(file));
  rmSync(cfg.dataDir, { recursive: true });
  const command = (...args: string[]) => execFileSync(runtime, [cli, ...args], { env, encoding: "utf8" });
  assert.match(command("inspect-archive", offline), /## Objective/);
  const options = ["restore", offline, "--repo", repo, "--session", sessionId];
  assert.match(command(...options, "--dry-run"), /verified/);
  assert.ok(!existsSync(stage));
  assert.match(command(...options, "--staging", stage), /"activated":false/);
  assert.throws(() => restoreSession(offline, readKeys, expected, cfg.dataDir, { staging: stage }));
  const restored = join(stage, "workspace");
  assert.equal(git(restored, "rev-parse", "HEAD"), head);
  assert.equal(git(restored, "show", ":parser"), "staged");
  assert.equal(readFileSync(join(restored, "parser"), "utf8"), "unstaged");
  assert.equal(readFileSync(join(restored, "new.txt"), "utf8"), "new");
  for (const name of [".git/config", ".git/hooks/post-checkout", ".env", "temp.cache"]) assert.ok(!existsSync(join(restored, name)));
  assert.equal(readFileSync(join(stage, "native/session.jsonl"), "utf8"), "private history");
  assert.ok(!existsSync(join(stage, "restricted")));
  const s = JSON.parse(readFileSync(join(stage, "session.json"), "utf8"));
  assert.deepEqual([s.sessionId, s.role, s.originalMode, s.attempts], [sessionId, "builder", "update", ["one", "two"]]);
  assert.ok(!existsSync(cfg.dataDir));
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
