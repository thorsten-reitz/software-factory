import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { activateSession } from "./archive-activation.ts";
import { archiveSession } from "./archive-capture.ts";
import { seal } from "./archive-envelope.ts";
import { restoreSession, verifyArchive } from "./archive-restore.ts";
import type { Config, Phase } from "./config.ts";
import { getState, setFactoryLogin, setState } from "./issues.ts";
import { baseline, receipt, type Remote } from "./reconciliation.ts";
import { checkBinding, recoveryDecision, roleFor } from "./recovery.ts";
import { revisionOf } from "./session-work.ts";
import { SessionStore } from "./sessions.ts";

const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
const writeKeys = { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
  signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) };
const readKeys = { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
  identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) };
const repo = "one/example";

const binding = "a".repeat(64), imageDigest = "sha256:" + "b".repeat(64);
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c",
  "user.email=t@example.org", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

async function fixture(t: TestContext, phase: Phase = "build", opts: { resume?: object; prepare?: (store: SessionStore, id: string, dir: string) => void } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sf-import-")), dataDir = join(root, "live"), source = join(root, "lost");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dataDir);
  mkdirSync(source);
  const cfg = { dataDir, repos: [repo], label: "factory", model: "sonnet", sessionLocalDays: { [repo]: 14 },
    archives: { [repo]: { mode: "recoverable", native: true } } } as unknown as Config;
  const store = new SessionStore(source), issue = 7, attempt = "one", nativeId = "native-one";
  const { sessionId, createdAt } = store.create({ repo, issue, role: roleFor(phase), phase, driver: "claude-code",
    model: "opus", effort: "high", originalMode: "new" }, "task");
  const dir = store.path(sessionId), workspace = join(dir, "workspace");
  mkdirSync(workspace);
  git(workspace, "init", "-q", "-b", "factory/7");
  writeFileSync(join(workspace, "f"), "local");
  git(workspace, "add", "f");
  git(workspace, "commit", "-qm", "local");
  writeFileSync(join(workspace, "f"), "index");
  git(workspace, "add", "f");
  writeFileSync(join(workspace, "f"), "work");
  writeFileSync(join(workspace, "new"), "untracked");
  if (phase === "check") {
    mkdirSync(join(dir, "scenarios"));
    writeFileSync(join(dir, "scenarios", "private"), "hidden");
  }
  mkdirSync(join(dir, "native", "project"), { recursive: true });
  writeFileSync(join(dir, "native", ".factory-current"), nativeId);
  writeFileSync(join(dir, "native", "project", nativeId + ".jsonl"), "{}\n");
  writeFileSync(join(dir, "runtime.sha256"), binding);
  writeFileSync(join(source, "runner.json"), JSON.stringify({ login: "alex" }));
  store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt, cliVersion: "1", imageDigest,
    startedAt: createdAt, outcome: "running", nativeId }, "prompt");
  store.finishAttempt(sessionId, attempt, "interrupted", createdAt);
  store.update(sessionId, { status: "paused" });
  opts.prepare?.(store, sessionId, dir);
  setFactoryLogin("alex");
  const comments = [{ author: { login: "alex" }, body: "<!-- software-factory:paused:" + phase + " -->\n" + receipt(attempt),
    createdAt, updatedAt: createdAt }];
  const task = { number: issue, title: "Test", body: "task", state: "OPEN", url: "https://github.com/" + repo + "/issues/7",
    updatedAt: createdAt, labels: [{ name: "factory" }, { name: "factory:paused" }], comments };
  const remote: Remote = { issue: task, comments, branch: null, truncated: false };
  const revision = await revisionOf(cfg, repo, task);
  const original = { ...cfg, dataDir: source };
  setState(original, repo, issue, { lastSession: sessionId, resume: { sessionId, attempt, phase, model: "opus", effort: "high",
    mode: "new", revision, count: 1, cause: "lost", at: createdAt, baseline: baseline(cfg, repo, remote), fingerprint: "d".repeat(64), ...opts.resume } });
  const file = join(root, "backup.sfa"), history = join(root, "history.sfa");
  copyFileSync(archiveSession(original, sessionId, writeKeys), file);
  copyFileSync(archiveSession(original, sessionId, writeKeys, "history"), history);
  rmSync(source, { recursive: true });
  const target = { repo, issue, sessionId };
  const deps = { stopped: async () => {}, remote: async () => remote, login: async () => "alex",
    runtime: async () => ({ binding, imageDigest, imageCli: undefined, uid: process.getuid?.() ?? 1001 }), matches: async () => true };
  const request = { repo, issue, phase, revision, imageDigest, action: "resume" as const };
  function modify(change: (r: any) => void) {
    const { snapshot } = verifyArchive(file, readKeys, target, true);
    const e = snapshot.entries.find(x => x.path === "recovery/resume.json")!;
    const value = JSON.parse(Buffer.from(e.data, "base64").toString());
    change(value);
    e.data = Buffer.from(JSON.stringify(value)).toString("base64");
    const copy = join(root, "copy.sfa");
    writeFileSync(copy, seal(snapshot, writeKeys));
    return copy;
  }
  return { cfg, root, file, history, deps, target, remote, request, modify, sessionId };
}

test("#103 recover after host loss from the signed file only, then use the normal resume checks", async t => {
  const { cfg, root, file, deps, target, request, sessionId } = await fixture(t);
  const staging = join(root, "inspect");
  restoreSession(file, readKeys, target, cfg.dataDir, { staging });
  assert.ok(!readFileSync(join(staging, "recovery/resume.json"), "utf8").includes(binding));
  writeFileSync(join(staging, "workspace/f"), "tampered");
  const result = await activateSession(cfg, file, readKeys, target, deps);
  assert.ok(result.canResume && result.requiresAdminRequest);
  const state = getState(cfg, repo, 7), store = new SessionStore(cfg.dataDir), dir = store.path(sessionId);
  assert.equal(state.resume?.restored, "manual");
  assert.deepEqual(Object.keys(state).sort(), ["lastSession", "resume"]);
  assert.equal(store.load(sessionId).localDays, 14);
  assert.equal(store.load(sessionId).status, "paused");
  assert.equal(recoveryDecision(store, state, request).action, "resume");
  checkBinding(dir, binding);
  assert.throws(() => checkBinding(dir, "other"));
  const work = join(dir, "workspace");
  assert.equal(git(work, "show", "HEAD:f"), "local");
  assert.equal(git(work, "show", ":f"), "index");
  assert.equal(readFileSync(join(work, "f"), "utf8"), "work");
  assert.equal(readFileSync(join(work, "new"), "utf8"), "untracked");
  assert.equal(git(work, "remote", "get-url", "origin"), "https://github.com/one/example.git");
  for (const name of ["scenarios", "restricted", "recovery", "attempts/one/work", "lock"]) assert.ok(!existsSync(join(dir, name)));
  await assert.rejects(activateSession(cfg, file, readKeys, target, deps), /already exists/);
  assert.deepEqual(getState(cfg, repo, 7), state);
});

test("#103 migration and missing runtime evidence never promote an old pause to resumable", async t => {
  const { cfg, root, file, deps, target, request, modify, sessionId, remote } = await fixture(t, "check");
  remote.comments.push({ ...remote.comments[0], body: "<!-- software-factory:paused:check -->\n" + receipt("one-blocked-native_missing") });
  const legacy = modify(r => { for (const key of ["version", "account", "cause", "baseline", "fingerprint", "proof"]) delete r[key]; });
  const original = readFileSync(legacy);
  const codes: Record<string, string> = { legacy: "legacy_pause", policy: "native_policy", rotated: "runtime_changed",
    model_unavailable: "model_unavailable", cli: "runtime_incompatible", workspace: "workspace_incomplete" };
  for (const reason of Object.keys(codes)) {
    const dataDir = join(root, reason);
    mkdirSync(dataDir);
    const copy = reason === "legacy" ? legacy : reason === "model_unavailable" ? modify(r => r.cause = reason) : file;
    const local = { ...cfg, dataDir, archives: { [repo]: { mode: "recoverable" as const, native: reason !== "policy" } } };
    const changed = { ...deps, matches: async () => reason !== "workspace", runtime: async () => ({
      ...await deps.runtime(), ...(reason === "rotated" ? { binding: "f".repeat(64) } : {}),
      ...(reason === "cli" ? { imageDigest: "sha256:" + "f".repeat(64), imageCli: "2" } : {}) }) };
    // Losing Resume is permanent, so it takes an explicit decision; the refusal and the dry run name the cause
    await assert.rejects(activateSession(local, copy, readKeys, target, changed), /Only a fresh Retry .* Nothing was changed\. .*--retry-only/);
    const dry = await activateSession(local, copy, readKeys, { ...target, dryRun: true }, changed);
    assert.deepEqual([dry.activated, dry.canResume, dry.resumeBlocked?.code], [false, false, codes[reason]], reason);
    assert.ok(dry.resumeBlocked!.reason.length > 20);
    assert.deepEqual(readdirSync(dataDir), []);
    const result = await activateSession(local, copy, readKeys, { ...target, retryOnly: true }, changed);
    assert.deepEqual([result.canResume, result.resumeBlocked?.code], [false, codes[reason]], reason);
    const store = new SessionStore(dataDir), dir = store.path(sessionId), state = getState(local, repo, 7);
    assert.ok(!existsSync(join(dir, "runtime.sha256")));
    assert.equal(existsSync(join(dir, "native")), reason !== "policy");
    assert.equal(readFileSync(join(dir, "scenarios/private"), "utf8"), "hidden");
    assert.ok(!existsSync(join(dir, "workspace/private")));
    assert.equal(recoveryDecision(store, state, request).code, "restore_retry_only");
    const retry = recoveryDecision(store, state, { ...request, action: "retry" });
    assert.ok(retry.action === "retry" && retry.parentSessionId === sessionId);
    if (reason === "legacy") {
      assert.deepEqual(readFileSync(legacy), original);
      const recaptured = archiveSession(local, sessionId, writeKeys);
      assert.ok(verifyArchive(recaptured, readKeys, target).pause?.legacy);
    }
  }
});

test("#103 unsafe, stale and conflicting activation never publishes a live session", async t => {
  const { cfg, history, file, deps, target, remote, modify } = await fixture(t);
  const activate = (changes = {}, path = file) => activateSession(cfg, path, readKeys, target, { ...deps, ...changes });
  await assert.rejects(activate({}, history), /complete recoverable/);
  await assert.rejects(activate({}, modify(r => r.version = 99)), /Unsupported/);
  await assert.rejects(activate({}, modify(r => r.mode = "update")), /pause identity/);
  await assert.rejects(activate({}, modify(r => r.cause = "uncertain_write")), /uncertain/);
  await assert.rejects(activateSession(cfg, file, readKeys, { ...target, issue: 8 }, deps), /Wrong issue/);
  await assert.rejects(activate({ stopped: async () => { throw Error("running"); } }), /running/);
  await assert.rejects(activate({ login: async () => "bob" }), /account/);
  await assert.rejects(activate({ runtime: async () => { throw Error("credentials"); } }), /credentials/);
  for (const diff of [{ truncated: true }, { branch: "e".repeat(40) }, { latest: { number: 2, state: "MERGED" } },
    { issue: { ...remote.issue, comments: [] } }, { issue: { ...remote.issue, body: "new spec" } }])
    await assert.rejects(activate({ remote: async () => ({ ...remote, ...diff }) }));
  let calls = 0;
  await assert.rejects(activate({ remote: async () => ++calls === 1 ? remote : { ...remote, branch: "e".repeat(40) } }));
  assert.equal(calls, 2);
  assert.deepEqual(readdirSync(cfg.dataDir), []);
  const marker = join(cfg.dataDir, ".activation");
  mkdirSync(marker);
  await assert.rejects(activate(), /EEXIST/);
  assert.ok(existsSync(marker));
});

test("#103 a pause without a verifiable workspace observation stays readable and allows a retry", async t => {
  // The last checkpoint of a lost container can carry no fingerprint (null), e.g. after a Git timeout
  const { cfg, root, file, deps, target } = await fixture(t, "build", { resume: { fingerprint: null } });
  const staging = join(root, "inspect");
  assert.equal(restoreSession(file, readKeys, target, cfg.dataDir, { staging }).action, "staged");
  const result = await activateSession(cfg, file, readKeys, { ...target, retryOnly: true }, deps);
  assert.deepEqual([result.canResume, result.resumeBlocked?.code], [false, "no_observation"]);
});

test("#103 a resume that was rolled back before its container started does not invalidate the published pause", async t => {
  const second = (reason: string) => ({ resume: { attempt: "two" }, prepare: (store: SessionStore, id: string, dir: string) => {
    const at = new Date().toISOString();
    store.update(id, { status: "active" });
    store.recordAttempt(id, { schemaVersion: 1, sessionId: id, attempt: "two", continues: "one", cliVersion: "1", imageDigest,
      startedAt: at, outcome: "running", nativeId: "native-one" }, "prompt");
    store.finishAttempt(id, "two", "interrupted", at);
    writeFileSync(join(dir, "attempts/two/facts.json"), JSON.stringify({ reason }));
    store.update(id, { status: "paused" });
  } });
  const rolledBack = await fixture(t, "build", second("launch failed: HTTP 502"));
  assert.ok((await activateSession(rolledBack.cfg, rolledBack.file, readKeys, rolledBack.target, rolledBack.deps)).canResume);
  // An attempt that ran must have published its own pause
  const ran = await fixture(t, "build", second("limit"));
  await assert.rejects(activateSession(ran.cfg, ran.file, readKeys, ran.target, ran.deps), /published pause changed/);
});

test("#103 a dry run checks everything next to a running factory and changes nothing", async t => {
  const { cfg, file, deps, target } = await fixture(t);
  const seen: string[] = [];
  const busy = { ...deps, stopped: async () => { throw Error("Stop software-factory.service before activation"); },
    runtime: async (_c: Config, _s: unknown, _t: unknown, scratch: string) => { seen.push(scratch); return deps.runtime(); } };
  const dry = await activateSession(cfg, file, readKeys, { ...target, dryRun: true }, busy as any);
  assert.deepEqual([dry.activated, dry.canResume, dry.resumeBlocked], [false, true, undefined]);
  assert.match((dry as any).stopFirst, /Stop software-factory/);
  assert.deepEqual(readdirSync(cfg.dataDir), []);
  assert.ok(!seen[0].startsWith(cfg.dataDir) && !existsSync(seen[0]), "the decrypted copy is outside live data and gone");
  await assert.rejects(activateSession(cfg, file, readKeys, target, busy as any), /Stop software-factory/);
  assert.ok((await activateSession(cfg, file, readKeys, target, deps)).activated, "a dry run does not use up the activation");
});
