import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drillFixture } from "../scripts/factory-drill.ts";
import { archiveFactory, archiveSession } from "./archive-capture.ts";
import { seal } from "./archive-envelope.ts";
import { objectName } from "./backup-storage.ts";
import { backupPass, migrationObjects } from "./backup-worker.ts";
import { getState } from "./issues.ts";
import { activate, destinationHost, prepare, rollback } from "./migration.ts";
import { discover, finalSelection, getHandover, handoverKey, mirror, sendHandover } from "./migration-transfer.ts";
import { defaultDeps } from "./run-tokens.ts";
import { SessionStore } from "./sessions.ts";

test("#126 planned move rehearses, drains, reconciles, rolls back before startup and keeps pauses manual", async t => {
  const root = mkdtempSync(join(tmpdir(), "sf-move-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = await drillFixture(root, true);
  const { cfg, old, plan, keys, writeKeys, storage, deps, objects, repo } = f;
  const reports: string[] = [], events: string[] = [];
  let accepted = false, started = false;
  const host: typeof destinationHost = {
    root: join(root, "migration"), factory: deps, load: () => cfg,
    async configure(local, saved) {
      assert.deepEqual(saved.githubApps, old.githubApps);
      assert.ok(!saved.admin && !saved.preview);
      assert.notEqual(local.admin?.domain, old.admin?.domain);
      return local;
    },
    async mirror() { throw Error("Unexpected clone"); },
    preflight() {}, show(result) { reports.push(JSON.stringify(result)); },
    async confirm() {
      assert.ok(!existsSync(join(cfg.dataDir, "sessions")));
      events.push("confirmed");
      return accepted;
    },
    async start() {
      assert.ok(existsSync(join(cfg.dataDir, "factory-restore.json")));
      assert.ok(!started);
      started = true;
    },
  };
  const source = {
    async rehearse() { events.push("rehearsed"); },
    async fence() { events.push("fenced"); },
    async verify() { events.push("verified"); },
    async checkpoint() {
      events.push("checkpoint");
      const status = await backupPass(old, { checkpoint: true, keys: writeKeys, freeMiB: 4096,
        release: "v2", connect: async () => storage });
      assert.deepEqual(status.alerts, []);
    },
  };
  const handover = (id: string) => sendHandover(old, storage, writeKeys, id, plan.previousHost, source);
  const begin = () => prepare(cfg, storage, keys, host);
  const connect = async () => storage;
  const cutover = (start = true) => activate(cfg, connect, keys, start, host);
  const checkClean = () => assert.deepEqual(readdirSync(cfg.dataDir), []);
  await assert.rejects(prepare(cfg, storage, keys, { ...host, preflight() { throw Error("Missing credentials"); } }), /credentials/);
  const retired = await begin();
  checkClean();
  assert.deepEqual(events, []);
  await rollback(cfg, host);
  await assert.rejects(cutover(), /unused/);
  // Ctrl+C during a trial skips its cleanup
  mkdirSync(join(host.root, "trial-Ab12Cd/stage/sessions"), { recursive: true });
  mkdirSync(join(host.root, "final-Ab12Cd"));
  const ticket = await begin();
  assert.deepEqual(readdirSync(host.root), ["journal.json"]);
  assert.notEqual(retired, ticket);
  await assert.rejects(cutover(), /No final/);
  await assert.rejects(sendHandover(old, storage, writeKeys, ticket, plan.previousHost,
    { ...source, async fence() { throw Error("not fenced"); } }), /not fenced/);
  assert.ok(!objects.has(handoverKey(ticket)));
  assert.deepEqual(events.splice(0), ["rehearsed"]);
  const result = await handover(ticket);
  assert.deepEqual(events, ["rehearsed", "fenced", "checkpoint", "verified"]);
  assert.equal(result.sessions, 3);
  await assert.rejects(handover(ticket), /already used/);
  const { manifest, source: pinned } = await getHandover(cfg, storage, keys, ticket);
  await assert.rejects(getHandover(cfg, storage, keys, ticket, manifest.at + 86_400_000), /expired/);
  const final = await finalSelection(manifest, pinned, keys);
  assert.equal(final.sessions.find(s => s.sessionId === f.checker)?.kind, "recoverable", "the only copy with its scenarios");
  assert.equal(final.sessions.find(s => s.sessionId === f.builder)?.kind, "recoverable");
  const pin = manifest.sessions[0];
  objects.get(pin.key)![100] ^= 1;
  await assert.rejects(cutover(), /changed migration object/);
  objects.get(pin.key)![100] ^= 1;
  await assert.rejects(activate({ ...cfg, allowedUsers: ["other"] }, async () => { throw Error("unexpected R2 call"); }, keys, true, host), /trust changed/);
  await assert.rejects(cutover(), /declined/);
  checkClean();
  assert.ok(!started);
  assert.ok(reports.some(r => r.includes("publication_unconfirmed") && r.includes("merged") && r.includes("canResume")));
  assert.ok(!reports.join("").includes(cfg.preview!.password));
  accepted = true;
  const changed = { ...deps, runtime: async (...args: Parameters<typeof deps.runtime>) =>
    ({ ...await deps.runtime(...args), binding: "c".repeat(64) }) };
  await activate(cfg, connect, keys, false, { ...host, factory: changed });
  assert.match(reports.at(-1)!, /runtime_changed/);
  assert.equal(getState(cfg, repo, 7).resume?.restored, "retry");
  assert.ok(!started);
  const moved = await rollback(cfg, host);
  assert.ok(existsSync(join(moved.directory!, "sessions", f.builder)));
  checkClean();
  const next = await begin();
  objects.set(handoverKey(next), objects.get(handoverKey(ticket))!);
  await assert.rejects(cutover(), /expired handover/);
  objects.delete(handoverKey(next));
  await handover(next);
  await cutover();
  assert.ok(started);
  assert.equal(getState(cfg, repo, 7).resume?.restored, "manual");
  assert.equal(getState(cfg, repo, 8).restoreHold, "merged");
  assert.equal(getState(cfg, repo, 9).restoreHold, "publication_unconfirmed");
  assert.ok(!getState(cfg, repo, 9).delivery);
  assert.equal(new SessionStore(cfg.dataDir).list().sessions.length, 3);
  assert.equal(readFileSync(join(cfg.dataDir, "sessions", f.builder, "workspace/file"), "utf8"), "unstaged");
  assert.equal(readFileSync(join(cfg.dataDir, "sessions", f.checker, "scenarios/private"), "utf8"), "hidden scenario");
  assert.equal(getState(cfg, repo, 7).scenarios?.sessionId, f.checker);
  for (const name of ["actions", "jobs", "run-tokens", "recovery"]) assert.ok(!existsSync(join(cfg.dataDir, name)));
  await assert.rejects(rollback(cfg, host), /Startup may/);
  await assert.rejects(cutover(), /unused/);
  assert.deepEqual(readdirSync(host.root), ["journal.json"]);
});

test("#126 cannot publish without a fresh checkpoint and readback, and discovery respects policy downgrades", async t => {
  const root = mkdtempSync(join(tmpdir(), "sf-transfer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { old, keys, storage, objects, writeKeys, repo, builder } = await drillFixture(root, true);
  const ticket = randomUUID();
  const source = { async rehearse() {}, async fence() {}, async checkpoint() {}, async verify() {} };
  const send = () => sendHandover(old, storage, writeKeys, ticket, "previous", source);
  await assert.rejects(send(), /No verified final/);
  source.checkpoint = async () => {
    await backupPass(old, { keys: writeKeys, release: "v2", connect: async () => storage, checkpoint: true, freeMiB: 4096 });
    // Session directory order varies. A completed session's last upload may be its unused recovery tier.
    const selected = migrationObjects(old, 0).factory;
    objects.get(selected.key)![100] ^= 1;
  };
  await assert.rejects(send(), /changed migration object/);
  assert.ok(!objects.has(handoverKey(ticket)));
  old.archives![repo] = { mode: "metadata" };
  await storage.put(objectName(false), readFileSync(archiveSession(old, builder, writeKeys, "metadata")));
  await storage.put(objectName(false), readFileSync(archiveFactory(old, "v3", writeKeys, Date.now() + 1)));
  const trial = await discover(storage, keys);
  assert.ok(trial.unreadable >= 1);
  assert.deepEqual(trial.sessions.map(s => s.kind), ["metadata"]);
  await storage.put(handoverKey(ticket), seal({ kind: "handover", ticket }, writeKeys));
  await assert.rejects(getHandover(old, storage, keys, ticket), /expired/);
});

test("#126 mirror uses a temporary read-only token outside arguments, revoked even on failure", async () => {
  const repo = "drill/example", cfg = { repos: [repo] } as Parameters<typeof mirror>[0];
  const token = "private-token", encoded = Buffer.from("x-access-token:" + token).toString("base64");
  const revoked: string[] = [];
  const deps = { ...defaultDeps, async mint(_cfg: unknown, name: string, permissions: unknown) {
    assert.equal(name, repo);
    assert.deepEqual(permissions, { contents: "read" });
    return { token } as Awaited<ReturnType<typeof defaultDeps.mint>>;
  }, async revoke(value: string) { revoked.push(value); } };
  let checked = false;
  const execute = (file: string, args: string[], opts: { env: Record<string, string> }) => {
    assert.equal(file, "git");
    assert.ok(args.includes("--mirror") && args.includes("https://github.com/drill/example.git"));
    assert.ok(!args.join("").includes(token) && !args.join("").includes(encoded));
    assert.equal(opts.env.GIT_CONFIG_VALUE_0, "Authorization: Basic " + encoded);
    assert.ok(!opts.env.ADMIN_OAUTH_CLIENT_SECRET);
    checked = true;
    throw Error(token);
  };
  await assert.rejects(mirror(cfg, repo, "private", deps, execute as typeof import("node:child_process").execFileSync),
    { message: "Cannot obtain pushed history for drill/example" });
  assert.ok(checked);
  assert.deepEqual(revoked, [token]);
});

test("#126 command rejects unexpected flags before touching the host", () => {
  const cli = join(import.meta.dirname, "../scripts/factory-migrate.ts");
  for (const args of [["activate", "--yes"], ["handover", "ticket", "--force"], ["rollback", "elsewhere"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: factory-migrate/);
  }
});

test("#126 a refused restore names its reason, other errors stay hidden", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-messages-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "config.json"), plan = join(root, "plan.json");
  const cli = join(import.meta.dirname, "../scripts/factory-backup.ts");
  writeFileSync(config, JSON.stringify({ dataDir: join(root, "data"), repos: [] }));
  const run = (content: string) => {
    writeFileSync(plan, content);
    const env = { ...process.env, FACTORY_CONFIG: config };
    for (const name of Object.keys(env)) if (name.startsWith("FACTORY_ARCHIVE_")) delete env[name as keyof typeof env];
    const result = spawnSync(process.execPath, ["--no-warnings", cli, "restore", plan, "--dry-run"], { encoding: "utf8", env });
    assert.equal(result.status, 1);
    return result.stderr;
  };
  assert.match(run("{}"), /^Set FACTORY_ARCHIVE_IDENTITY to a PEM file path/);
  const hidden = run("private-token");
  assert.match(hidden, /^Backup operation failed/);
  assert.doesNotMatch(hidden, /private/);
});
