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
import { backupPass, backupStatus } from "./backup-worker.ts";
import { hash, storage } from "./backup-storage.ts";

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

test("paused intervals, pressure, stale worker, config change and indefinite preservation", async t => {
  const { store, run, id, objects, queue, cfg, start } = fixture(t);
  assert.ok((await run(31 * minute, 0)).alerts.some(x => x.includes("active")));
  store.update(id, { status: "paused" });
  assert.ok((await run(32 * minute, 0)).alerts.includes("Low disk space"));
  await run(35 * minute);
  assert.ok(backupStatus(cfg, start + 45 * minute).alerts.length);
  await run(65 * minute);
  assert.equal(objects.size, 3);
  store.update(id, { preserve: true, status: "completed" });
  cfg.label = "changed";
  await run(66 * minute);
  assert.equal(objects.size, 5);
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
