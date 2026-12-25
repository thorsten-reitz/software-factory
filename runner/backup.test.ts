import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionStore } from "./sessions.ts";
import type { Config } from "./config.ts";
import { verifyArchive } from "./archive-restore.ts";
import { backupPass, backupStatus, DEFAULT_DAYS, migrationObjects, releaseHold } from "./backup-worker.ts";
import { hash, storage } from "./backup-storage.ts";
import { setState } from "./issues.ts";
import { rehearseBackup } from "./migration-transfer.ts";

const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
const writeKeys = { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
  signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) };
const readKeys = { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
  identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) };
const repo = "one/example";


const minute = 60000, day = 1440 * minute;
function fixture(t: TestContext, mode = "history") {
  const root = mkdtempSync(join(tmpdir(), "sf-worker-")), dataDir = join(root, "live");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(dataDir);
  const cfg = { dataDir, repos: [repo], archives: { [repo]: { mode, remoteRecoveryDays: 1, localRecoveryDays: 1,
    remoteHistoryDays: 10, localHistoryDays: 2 } },
    backup: { enabled: true, endpoint: "https://fixture.invalid", bucket: "private" } } as unknown as Config;
  const store = new SessionStore(dataDir, {}, () => mode !== "off");
  const { sessionId: id } = store.create({ repo, issue: 7, role: "builder", phase: "build", model: "opus",
    effort: "high", driver: "claude-code", originalMode: "update" }, "Private task");
  const workspace = join(store.path(id), "workspace");
  mkdirSync(workspace);
  const objects = new Map<string, Buffer>();
  const fault = { interrupt: false, corrupt: false, duplicates: 0 };
  const send = async (input: URL, init: RequestInit) => {
    const key = input.pathname.slice("/private/".length);
    const headers = new Headers(init.headers);
    assert.match(headers.get("Authorization")!, /^AWS4-HMAC-SHA256 Credential=TESTACCESS\//);
    assert.equal(init.redirect, "error");
    if (!key) {
      assert.equal(input.searchParams.get("prefix"), "factory/v1/");
      return new Response("<ListBucketResult><IsTruncated>false</IsTruncated>" +
        [...objects.keys()].map(k => "<Contents><Key>" + k + "</Key></Contents>").join("") + "</ListBucketResult>");
    }
    if (init.method === "PUT") {
      assert.equal(headers.get("If-None-Match"), "*");
      if (objects.has(key)) { fault.duplicates++; return new Response(null, { status: 412 }); }
      const bytes = Buffer.from(init.body as Uint8Array);
      assert.equal(headers.get("x-amz-content-sha256"), hash(bytes));
      objects.set(key, fault.corrupt ? Buffer.from("corrupt") : bytes);
      if (fault.interrupt) throw new Error("TESTSECRET");
      return new Response(null);
    }
    if (init.method === "DELETE") { objects.delete(key); return new Response(null); }
    return objects.has(key) ? new Response(objects.get(key)) : new Response(null, { status: 404 });
  };
  const connect = async () => storage(cfg.backup!, "TESTACCESS", "TESTSECRET", send as typeof fetch);
  const start = Date.now();
  const run = (elapsed = 0, freeMiB = 4096) => backupPass(cfg, { now: start + elapsed, keys: writeKeys, release: "v1", connect, freeMiB });
  const queue = () => JSON.parse(readFileSync(join(dataDir, "archives/worker.json"), "utf8")).tasks;
  return { cfg, store, workspace, run, id, queue, objects, fault, connect, root, start };
}

test("#114 a final checkpoint captures the factory again without waiting for the daily interval", async t => {
  const { cfg, run, queue, start, connect } = fixture(t);
  await run();
  await run(minute);
  const factory = () => queue().filter((task: any) => task.kind === "factory");
  assert.equal(factory().length, 1);
  await backupPass(cfg, { checkpoint: true, now: start + 2 * minute, freeMiB: 4096, release: "v1", keys: writeKeys, connect });
  assert.equal(factory().length, 2);
  assert.ok(factory().every((task: any) => task.receipt?.verified));
});

test("#126 a final checkpoint retries at once what an earlier failure put on hold", async t => {
  const { cfg, store, run, id, fault, queue, start, connect } = fixture(t);
  store.update(id, { status: "completed" });
  const checkpoint = (elapsed: number) => backupPass(cfg, { checkpoint: true, now: start + elapsed, freeMiB: 4096, release: "v1", keys: writeKeys, connect });
  fault.corrupt = true;
  for (const n of [0, 2, 5, 10, 20]) await run(n * minute);
  fault.corrupt = false;
  const at = 20 * minute + 1000;
  assert.ok(queue().every((task: any) => task.error && task.retry > start + at));
  assert.equal((await run(at)).alerts.length, 1); // the timer still waits
  assert.deepEqual((await checkpoint(at + 1000)).alerts, []);
  assert.ok(queue().every((task: any) => task.receipt && !task.error));
  assert.equal(migrationObjects(cfg, start + at).sessions[0].sessionId, id);
  // A failure in the checkpoint itself still counts
  fault.corrupt = true;
  assert.match((await checkpoint(at + 2 * minute)).alerts.join(), /Backup failures/);
});

/** A finished check with hidden scenarios that its issue still refers to, and a build on the same issue */
function checked({ cfg, store, id }: ReturnType<typeof fixture>) {
  const { sessionId } = store.create({ repo, issue: 7, role: "checker", phase: "check", model: "opus",
    effort: "high", driver: "claude-code", originalMode: "new" }, "Private task");
  const root = store.path(sessionId), workspace = join(root, "workspace");
  for (const dir of [workspace, join(root, "scenarios")]) mkdirSync(dir);
  writeFileSync(join(root, "scenarios/private"), "hidden");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", ...args], { cwd: workspace, stdio: "pipe" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  store.update(sessionId, { status: "completed" });
  const scenarios = { sessionId, revision: "a".repeat(64) };
  return { sessionId, build: (active: boolean) => setState(cfg, repo, 7, { scenarios,
    ...(active ? { active: { sessionId: id, attempt: "one", revision: scenarios.revision } } : {}) }) };
}

test("#126 a recovery copy waits for the run that owns its issue, without a failure or an age alert", async t => {
  const f = fixture(t, "recoverable"), { cfg, store, run, id, queue, start } = f;
  const { sessionId, build } = checked(f);
  build(true);
  for (const minutes of [1, 200, 400]) {
    const status = await run(minutes * minute);
    assert.deepEqual([status.alerts, status.failures], [[], []], "a long build is routine");
    assert.ok(status.deferred.includes(sessionId));
  }
  assert.ok(store.load(sessionId).pendingBackup, "nothing is cleaned up before the copy exists");
  // An owner that ended without releasing the issue is not routine
  store.update(id, { status: "failed" });
  rmSync(join(store.path(id), "workspace"), { recursive: true });
  assert.match((await run(401 * minute)).alerts.join(), /Stale/);
  build(false);
  store.update(id, { status: "active" });
  assert.deepEqual((await run(402 * minute)).alerts, []);
  assert.ok(queue().find((x: any) => x.source === sessionId && x.kind === "recoverable").receipt);
  // Marked active, but no container is left after a fence: this session is left out, the rest can move
  const final = migrationObjects(cfg, start);
  assert.deepEqual([final.sessions.map(s => s.sessionId), final.skipped], [[sessionId], [{ repo, issue: 7 }]]);
});

test("#126 the copy with the hidden scenarios outlives other recovery copies and is the one that moves", async t => {
  const f = fixture(t, "recoverable"), { cfg, store, run, id, queue, objects, start } = f;
  const { sessionId, build } = checked(f);
  rmSync(store.path(id), { recursive: true });
  build(false);
  const pinned = () => {
    const { key } = migrationObjects(cfg, start).sessions.find(s => s.sessionId === sessionId)!;
    return queue().find((x: any) => x.key === key).kind;
  };
  await run();
  assert.equal(pinned(), "recoverable");
  await run(3 * day);
  assert.equal(pinned(), "recoverable");
  // Another check replaced them: the ordinary lifetime applies, the history remains
  setState(cfg, repo, 7, {});
  assert.equal(pinned(), "history");
  await run(4 * day);
  assert.ok(!objects.has(queue().find((x: any) => x.source === sessionId && x.kind === "recoverable").key));
  build(false);
  assert.equal(pinned(), "history", "no copy left, so the acceptance has to derive its scenarios");
});

test("#126 a handover checks the backups while the source still runs", async t => {
  const { cfg, store, id, fault, connect } = fixture(t);
  store.update(id, { status: "completed" });
  let passes = 0;
  const pass = async () => { passes++; await backupPass(cfg, { checkpoint: true, keys: writeKeys, release: "v1", connect, freeMiB: 4096 }); };
  fault.corrupt = true;
  await assert.rejects(rehearseBackup(cfg, pass), (e: Error) => {
    assert.match(e.message, /Nothing was stopped, the factory keeps running\.\nBackup failures/);
    assert.ok(e.message.includes(id + " (history): Upload or remote integrity verification failed"));
    return true;
  });
  fault.corrupt = false;
  await rehearseBackup(cfg, pass);
  await assert.rejects(rehearseBackup(cfg, async () => { throw Error("TESTSECRET"); }), (e: Error) => /did not finish/.test(e.message) && !/TESTSECRET/.test(e.message));
  // A repeated handover on a source that is already stopping goes straight to the final checkpoint
  mkdirSync(join(cfg.dataDir, ".migration-drain"));
  fault.corrupt = true;
  await rehearseBackup(cfg, pass);
  assert.equal(passes, 2);
});

test("lost PUT response, merge before first scan, restart, duplicate pass and independent discovery", async t => {
  const { cfg, store, workspace, run, id, objects, fault, connect, root } = fixture(t);
  store.update(id, { status: "completed" });
  store.withSnapshot(id, () => {
    assert.equal(store.markMerged(repo, 7).length, 1);
    assert.ok(existsSync(join(store.path(id), "merged")));
  });
  assert.ok(existsSync(workspace));
  fault.interrupt = true;
  const result = await run();
  assert.equal(result.pending, 2);
  assert.doesNotMatch(JSON.stringify(result), /TESTSECRET/);
  assert.ok(store.load(id).pendingBackup);
  fault.interrupt = false;
  assert.deepEqual((await run(minute)).alerts, []);
  assert.equal(fault.duplicates, 2);
  assert.ok(!existsSync(workspace));
  await run(2 * minute);
  assert.equal(objects.size, 2);
  rmSync(cfg.dataDir, { recursive: true });
  const client = await connect(), kinds = [];
  for (const key of await client.list()) {
    const bytes = (await client.get(key))!;
    assert.doesNotMatch(key + bytes.toString(), /TESTACCESS|TESTSECRET|Private task|one\/example|PRIVATE KEY/);
    const path = join(root, key.split("/").pop()!);
    writeFileSync(path, bytes);
    kinds.push(verifyArchive(path, readKeys).snapshot.kind);
  }
  assert.deepEqual(kinds.sort(), ["factory", "history"]);
});

test("bad readback and stale receipt protect local data until repaired", async t => {
  const { store, run, id, objects, fault, queue, cfg } = fixture(t);
  store.update(id, { status: "completed" });
  fault.corrupt = true;
  assert.equal((await run()).pending, 2);
  assert.ok(store.load(id).pendingBackup);
  fault.corrupt = false;
  await run(minute);
  assert.ok(!store.load(id).pendingBackup);
  const history = queue().find((x: any) => x.kind === "history");
  objects.delete(history.key);
  assert.equal((await run(2 * day)).pending, 1);
  const file = join(cfg.dataDir, "archives", history.file);
  assert.ok(existsSync(file));
  assert.equal((await run(2 * day + minute)).pending, 0);
  assert.ok(!existsSync(file));
});

test("recoverable expires separately from history, merge after verification", { skip: process.platform === "win32" }, async t => {
  const { store, run, id, workspace, objects, queue } = fixture(t, "recoverable");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e", ...args], { cwd: workspace });
  git("init", "-q");
  writeFileSync(join(workspace, "a"), "version one");
  git("add", ".");
  git("commit", "-qm", "first");
  store.update(id, { status: "completed" });
  assert.deepEqual((await run()).alerts, []);
  assert.ok(existsSync(workspace));
  store.markMerged(repo, 7);
  assert.ok(!existsSync(workspace));
  await run(day);
  assert.ok(!objects.has(queue().find((x: any) => x.kind === "recoverable").key));
  assert.ok(objects.has(queue().find((x: any) => x.kind === "history").key));
});

test("running builds wait without alarm, paused sessions once per change, pressure, stale worker, config change and indefinite preservation", async t => {
  const { store, run, id, objects, queue, cfg, start } = fixture(t);
  const busy = await run(31 * minute, 0);
  assert.ok(!busy.alerts.some(x => x.includes(id)), "a long build is routine, not an alert");
  assert.deepEqual(busy.deferred, [id]);
  store.update(id, { status: "paused" });
  assert.ok((await run(32 * minute, 0)).alerts.includes("Low disk space"));
  await run(35 * minute);
  assert.ok(backupStatus(cfg, start + 45 * minute).alerts.length);
  await run(65 * minute);
  assert.equal(objects.size, 2, "an unchanged paused workspace is not captured again");
  store.update(id, { preserve: true, status: "completed" });
  cfg.label = "changed";
  await run(66 * minute);
  assert.equal(objects.size, 4);
  await run(100 * day);
  for (const x of queue().filter((x: any) => x.source === id)) {
    assert.match(x.key, /\/keep\//);
    assert.ok(objects.has(x.key));
  }
});

test("opt-out and metadata-only policy", async t => {
  for (const mode of ["off", "metadata"]) {
    const { store, run, id, queue, objects, root } = fixture(t, mode);
    store.update(id, { status: "completed" });
    await run();
    assert.equal(objects.size, mode === "off" ? 1 : 2);
    if (mode === "metadata") {
      const path = join(root, "record.sfa");
      writeFileSync(path, objects.get(queue().find((x: any) => x.kind === mode).key)!);
      assert.deepEqual(verifyArchive(path, readKeys).snapshot.entries.map(e => e.path), ["session.json"]);
    }
  }
});

test("a factory capture sealed before a repository change is dropped instead of blocking the queue", async t => {
  const { cfg, connect, store, id } = fixture(t);
  store.update(id, { status: "completed" });
  let down = true;
  const pass = (elapsed: number) => backupPass(cfg, { now: Date.now() + elapsed, keys: writeKeys, release: "v1", freeMiB: 4096,
    connect: async () => { if (down) throw new Error("unreachable"); return connect(); } });
  await pass(0);
  const archives = join(cfg.dataDir, "archives");
  const sealed = JSON.parse(readFileSync(join(archives, "worker.json"), "utf8")).tasks.find((x: any) => x.kind === "factory").file;
  assert.ok(sealed && existsSync(join(archives, sealed)));
  cfg.repos = [...cfg.repos, "two/other"];
  down = false;
  for (const minutes of [2, 4]) await pass(minutes * minute);
  const result = await pass(6 * minute);
  assert.deepEqual(result.alerts, []);
  const factory = JSON.parse(readFileSync(join(archives, "worker.json"), "utf8")).tasks.filter((x: any) => x.kind === "factory");
  assert.equal(factory.length, 1);
  assert.ok(factory[0].receipt && factory[0].file !== sealed);
  assert.ok(!existsSync(join(archives, sealed)));
});

test("default lifetimes, queue pruning and an operator release of a stuck hold", async t => {
  const { cfg, store, run, id, queue, objects, connect } = fixture(t, "recoverable");
  for (const k of ["remoteRecoveryDays", "localRecoveryDays", "remoteHistoryDays", "localHistoryDays"]) delete (cfg.archives as any)[repo][k];
  store.update(id, { status: "completed" });
  // The workspace is not a Git checkout: the recoverable capture is rejected on every pass and holds the workspace
  await run(1 * minute);
  await run(200 * minute);
  const history = queue().find((x: any) => x.kind === "history");
  assert.deepEqual([history.localDays, history.remoteDays], [DEFAULT_DAYS.localHistory, DEFAULT_DAYS.remoteHistory]);
  assert.ok(history.receipt);
  const stuck = queue().find((x: any) => x.kind === "recoverable");
  assert.deepEqual([stuck.localDays, stuck.remoteDays, !!stuck.error], [DEFAULT_DAYS.localRecovery, DEFAULT_DAYS.remoteRecovery, true]);
  assert.equal(store.load(id).pendingBackup, true);
  store.markMerged(repo, 7);
  assert.ok(existsSync(join(store.path(id), "workspace")), "held until released");
  await assert.rejects(releaseHold(cfg, id, {}), /No verified history/);
  const result = await releaseHold(cfg, id, { connect, by: "operator" });
  assert.deepEqual([result.released, result.pruned], [true, true]);
  assert.ok(!existsSync(join(store.path(id), "workspace")));
  assert.match(readFileSync(join(store.path(id), "backup-released.json"), "utf8"), /"by":"operator".*verified history/);
  assert.equal(store.load(id).pendingBackup, false);
  const after = await run(201 * minute);
  assert.ok(!queue().some((x: any) => x.kind === "recoverable"), "the released capture is not retried");
  assert.deepEqual(after.alerts, []);
  // Both copies past their lifetimes: older factory records go, the newest record per source stays
  for (const days of [400, 401, 800]) await run(days * day);
  const factory = queue().filter((x: any) => x.kind === "factory");
  assert.equal(factory.length, 1, "superseded factory records whose copies are gone are forgotten");
  const kept = queue().filter((x: any) => x.source === id && x.kind === "history");
  assert.equal(kept.length, 1);
  assert.ok(kept[0].localDeleted && kept[0].remoteDeleted, "the newest record stays and prevents a second capture");
  assert.ok(objects.size >= 1);
  await assert.rejects(releaseHold(cfg, id, { connect }), /No backup hold/);
});

test("the admin page reads the worker state without credentials", async t => {
  const { cfg, store, id, run } = fixture(t);
  const { backupView } = await import("../admin/health.ts");
  assert.deepEqual(backupView({ ...cfg, backup: undefined } as Config), { enabled: false });
  store.update(id, { status: "completed" });
  const r = await run(minute);
  const view = backupView(cfg, Date.now() + minute) as any;
  assert.equal(view.enabled, true);
  assert.ok(view.latestVerified && view.pending === r.pending && Array.isArray(view.alerts) && view.heartbeat === false);
});
