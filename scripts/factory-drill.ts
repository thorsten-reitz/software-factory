// Host-loss exercise. Only temporary fixtures and ephemeral keys participate, even on an installed factory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveFactory, archiveSession } from "../runner/archive-capture.ts";
import { regular } from "../runner/archive-files.ts";
import { objectName, type Storage } from "../runner/backup-storage.ts";
import type { Config } from "../runner/config.ts";
import type { FactoryHost } from "../runner/factory-reconcile.ts";
import type { RestorePlan } from "../runner/factory-restore.ts";
import { rollbackFactory } from "../runner/factory-publish.ts";
import { getState, setState } from "../runner/issues.ts";
import { baseline, receipt, type Remote } from "../runner/reconciliation.ts";
import { roleFor } from "../runner/recovery.ts";
import { revisionOf } from "../runner/session-work.ts";
import { atomic, SessionStore } from "../runner/sessions.ts";

const repo = "drill/example", binding = "a".repeat(64), imageDigest = "sha256:" + "b".repeat(64);
function host(dataDir: string, name: string): Config {
  return { dataDir, repos: [repo], label: "factory", model: "sonnet", workflow: "starter-kit",
    image: "fixture", maxParallel: 1, maxReworks: 1, ciWaitMinutes: 60, pollSeconds: 60, containerMemory: "3g", jobTimeoutMinutes: 90,
    allowedUsers: ["operator"], archives: { [repo]: { mode: "recoverable", native: true } },
    githubApps: { drill: { appId: 12, installationId: 34, slug: "fixture", keyRef: "app" } },
    infisical: { url: "https://vault.example.com", projectId: "fixture", environment: "drill", references: {
      github: { app: { name: "PEM", path: "/drill" } }, backup: {
        "r2-access-key-id": { name: "ACCESS", path: "/backup" }, "r2-secret-access-key": { name: "SECRET", path: "/backup" },
      } } },
    backup: { enabled: true, endpoint: "https://storage.example.com", bucket: "fixture" },
    preview: { host: name, domain: "preview." + name, password: "fixture-" + name },
    admin: { domain: "admin." + name, users: ["operator"], oauthClientId: "fixture-" + name },
    observability: { domain: "grafana." + name }, incidents: { enabled: false }, improve: { everyDays: 0 },
    heartbeatUrl: "https://ping.example.com/" + name };
}

export async function drillFixture(root: string, preserveSource = false) {
  const previousHost = "old.example.com";
  const old = host(mkdtempSync(join(root, "old-")), previousHost), cfg = host(join(root, "live"), "new.example.com");
  mkdirSync(cfg.dataDir);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
  const writeKeys = { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
    signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) };
  const keys = { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
    identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) };
  const objects = new Map<string, Buffer>(), remotes = new Map<number, Remote>();
  const storage: Storage = {
    async put(k, bytes) { assert.ok(!objects.has(k)); objects.set(k, Buffer.from(bytes)); },
    async get(k) { const data = objects.get(k); return data ? Buffer.from(data) : null; },
    async remove() { throw Error("Unexpected object deletion"); },
    async list() { return [...objects.keys()]; },
  };
  const upload = async (path: string) => {
    const key = objectName(false);
    await storage.put(key, readFileSync(path));
    return key;
  };

  // No user Git config, hooks, tokens, service environment or network. Exercise the image's own fingerprint check.
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty"), GIT_ALLOW_PROTOCOL: "file" };
  function checkpoint(workspace: string, attempt: string, expected?: string) {
    const work = mkdtempSync(join(root, "mount-"));
    try {
      symlinkSync(workspace, join(work, "repo"), "junction");
      execFileSync(process.execPath, [join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs"), expected ? "--verify" : "--observe"],
        { env: { ...env, FACTORY_WORK: work, ATTEMPT: attempt, RESUME_WORKSPACE: expected }, stdio: "pipe" });
      if (!expected) return JSON.parse(readFileSync(join(work, "workspace.json"), "utf8")).git;
    } finally { rmSync(work, { recursive: true, force: true }); }
  }
  const store = new SessionStore(old.dataDir), at = new Date().toISOString();
  for (const number of [7, 8, 9]) {
    const comments = number === 9 ? [] : [{ author: { login: "fixture[bot]" }, createdAt: at,
      body: "<!-- software-factory:paused:build -->\n" + receipt("build-" + number) }];
    remotes.set(number, { issue: { number, title: "Drill", body: "Task", comments, updatedAt: at,
      url: "https://github.com/" + repo + "/issues/" + number, state: "OPEN",
      labels: [{ name: "factory" }, { name: number === 9 ? "factory:working" : "factory:paused" }] },
      comments, branch: null, truncated: false });
  }
  async function session(issue: number, phase: "check" | "build") {
    const attempt = phase + "-" + issue, nativeId = "native-" + attempt;
    const { sessionId, createdAt } = store.create({ repo, issue, phase, role: roleFor(phase), originalMode: "new",
      driver: "claude-code", model: "opus", effort: "high" }, "Task");
    const dir = store.path(sessionId), workspace = join(dir, "workspace");
    mkdirSync(workspace);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Drill", "-c", "user.email=test@example.com",
      ...args], { cwd: workspace, env, stdio: "pipe" });
    git("init", "-q", "-b", "factory/" + issue);
    writeFileSync(join(workspace, "file"), "committed");
    git("add", "file");
    git("commit", "-qm", "local work");
    store.recordAttempt(sessionId, { sessionId, schemaVersion: 1, attempt, outcome: "running", startedAt: createdAt,
      cliVersion: "1", imageDigest, nativeId }, "Task");
    const done = phase === "check";
    store.finishAttempt(sessionId, attempt, done ? "completed" : "interrupted", createdAt);
    store.update(sessionId, { status: done ? "completed" : "paused" });
    const remote = remotes.get(issue)!, revision = await revisionOf(old, repo, remote.issue!);
    if (done) {
      mkdirSync(join(dir, "scenarios"));
      writeFileSync(join(dir, "scenarios", "private"), "hidden scenario");
      setState(old, repo, issue, { scenarios: { sessionId, revision } });
    } else {
      writeFileSync(join(workspace, "file"), "staged");
      git("add", "file");
      writeFileSync(join(workspace, "file"), "unstaged");
      writeFileSync(join(workspace, "extra"), "untracked");
      mkdirSync(join(dir, "native", "project"), { recursive: true });
      writeFileSync(join(dir, "native/.factory-current"), nativeId);
      writeFileSync(join(dir, "native/project", nativeId + ".jsonl"), "{}\n");
      writeFileSync(join(dir, "runtime.sha256"), binding);
      const { head, fingerprint } = checkpoint(workspace, attempt);
      remote.branch = head;
      remote.latest = { number: issue + 10, state: "OPEN" };
      remote.pull = { headRefOid: head, baseRefName: "main", state: "OPEN", isCrossRepository: false,
        url: "https://github.com/" + repo + "/pull/" + remote.latest.number, comments: { totalCount: 0, nodes: [] } };
      setState(old, repo, issue, { ...getState(old, repo, issue), lastSession: sessionId, resume: {
        sessionId, revision, attempt, phase, at: createdAt, cause: "lost", count: 1, model: "opus", effort: "high",
        mode: "new", baseline: baseline(old, repo, remote), fingerprint } });
    }
    return { repo, issue, sessionId, key: await upload(archiveSession(old, sessionId, writeKeys)) };
  }

  const checked = await session(7, "check"), paused = await session(7, "build"), stale = await session(8, "build");
  setState(old, repo, 9, { delivery: { attempt: "build-9", stage: "failed", marker: "failed:build", text: "Do not resend" } });
  mkdirSync(join(old.dataDir, "runs"));
  writeFileSync(join(old.dataDir, "runs/check.json"), JSON.stringify({ repo, issue: 7, phase: "check", status: "approved",
    attempt: "check-7", sessionId: checked.sessionId, endedAt: at }));
  writeFileSync(join(old.dataDir, "events.jsonl"), JSON.stringify({ t: at, repo, issue: 7, from: "working", to: "paused" }));
  mkdirSync(join(old.dataDir, "actions/requests"), { recursive: true });
  writeFileSync(join(old.dataDir, "actions/requests/retry.json"), JSON.stringify({ repo, issue: 7, action: "retry" }));
  const plan: RestorePlan = { version: 1, previousHost, factory: await upload(archiveFactory(old, "v1", writeKeys)),
    sessions: [paused, checked, stale] };
  if (!preserveSource) rmSync(old.dataDir, { recursive: true });
  Object.assign(remotes.get(8)!, { branch: null, pull: undefined, latest: { number: 18, state: "MERGED" } });
  const deps: FactoryHost = {
    stopped: async () => {}, authorize: async () => {}, login: async () => { throw Error("Unexpected legacy login"); },
    open: async () => [7, 8, 9], ci: async () => "green",
    remote: async (name, issue) => { assert.equal(name, repo); return structuredClone(remotes.get(issue)!); },
    runtime: async () => ({ binding, imageDigest, imageCli: undefined, uid: process.getuid?.() ?? 1001 }),
    matches: async (_, workspace, attempt, expected) => { checkpoint(workspace, attempt, expected); return true; },
  };
  return { cfg, old, plan, keys, writeKeys, storage, deps, objects, remotes, repo, builder: paused.sessionId,
    checker: checked.sessionId, merged: stale.sessionId };
}

/** A failed exercise leaves the last successful report intact. No live config, real recovery keys or external services. */
export async function drill(reportFile: string) {
  const kind = "factory-drill";
  if (lstatSync(reportFile, { throwIfNoEntry: false })) {
    const prior = JSON.parse(regular(reportFile, 4096).data.toString());
    assert.ok(prior?.kind === kind && prior.version === 1, "Choose a new file or an existing factory drill report");
  }
  const { restoreFactory } = await import("../runner/factory-restore.ts");
  const started = performance.now(), root = mkdtempSync(join(tmpdir(), "sf-drill-"));
  let checkpointAgeMs: number;
  try {
    const { cfg, plan, keys, storage, deps, builder, checker, remotes } = await drillFixture(root);
    const before = structuredClone(remotes);
    const stage = join(root, "stage");
    const dry = await restoreFactory(cfg, plan, keys, storage, { dryRun: true }, deps);
    const staged = await restoreFactory(cfg, plan, keys, storage, { staging: stage }, deps);
    assert.deepEqual(readdirSync(cfg.dataDir), []);
    assert.equal(dry.review, staged.review);
    const config = JSON.parse(readFileSync(join(stage, "config.review.json"), "utf8"));
    assert.deepEqual(config.repos, [repo]);
    assert.ok(!config.preview && !config.admin && !config.heartbeatUrl);
    assert.equal(readFileSync(join(stage, "sessions", checker, "restricted/scenarios/private"), "utf8"), "hidden scenario");
    assert.ok(!existsSync(join(stage, "sessions", builder, "restricted")));
    const cutover = { activate: staged.review, fenced: plan.previousHost, networkReady: true as const };
    for (let n = 0; n < 2; n++) {
      const result = await restoreFactory(cfg, plan, keys, storage, cutover, deps);
      checkpointAgeMs = result.checkpointAgeMs;
      const store = new SessionStore(cfg.dataDir), dir = store.path(builder);
      const state = getState(cfg, repo, 7), merged = getState(cfg, repo, 8), uncertain = getState(cfg, repo, 9);
      assert.equal(state.resume?.sessionId, builder);
      assert.equal(state.resume?.restored, "manual");
      assert.equal(merged.restoreHold, "merged");
      assert.equal(uncertain.restoreHold, "publication_unconfirmed");
      assert.ok(!merged.resume && !uncertain.resume && ![state, merged, uncertain].some(s => s.active || s.delivery));
      assert.equal(store.load(builder).status, "paused");
      assert.equal(store.load(builder).attempts.length, 1);
      assert.equal(readFileSync(join(dir, "workspace/file"), "utf8"), "unstaged");
      assert.equal(readFileSync(join(dir, "workspace/extra"), "utf8"), "untracked");
      assert.ok(!existsSync(join(dir, "scenarios")) && !existsSync(join(dir, "restricted")));
      assert.ok(!existsSync(join(dir, "workspace/private")));
      for (const name of ["actions", "stop", "recovery", "jobs", "runner.json"]) assert.ok(!existsSync(join(cfg.dataDir, name)));
      const run = JSON.parse(readFileSync(join(cfg.dataDir, "runs/check.json"), "utf8"));
      assert.equal(run.sessionId, checker);
      assert.deepEqual(remotes, before);
      if (n === 0) {
        await rollbackFactory(cfg, staged.review, join(root, "rolled-back"), deps.stopped);
        assert.deepEqual(readdirSync(cfg.dataDir), []);
        assert.ok(existsSync(join(root, "rolled-back/runs/check.json")));
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
  const result = { version: 1, kind, lastSuccessfulDrill: new Date().toISOString(),
    checkpointAgeMs: checkpointAgeMs!, elapsedMs: Math.round(performance.now() - started) };
  atomic(reportFile, JSON.stringify(result, null, 2) + "\n");
  return result;
}
