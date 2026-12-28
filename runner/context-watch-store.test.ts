import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "./config.ts";
import type { ContextSource, WatchAction, WatchObservation } from "./context-watch.ts";
import { watchStore, type WatchRequest } from "./context-watch-store.ts";
import { tickWatches, type WatchHost } from "./context-watch-worker.ts";
import { fingerprint } from "./security-action-storage.ts";

const first = "a".repeat(40), second = "b".repeat(40), start = 1000, interval = 300000;
function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-watch-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const path = join(dataDir, "config.json"), root = join(dataDir, "context-watches");
  const source: ContextSource = {
    organisation: "example", offering: "off", repo: "off-demo/context", repoId: 42,
    branches: ["main", "next"], maintainers: ["lead"], readers: ["reader"], proposers: [],
    app: { appId: 123, installationId: 32, slug: "example", keyRef: "example" },
  };
  writeFileSync(path, JSON.stringify({ dataDir, repos: ["off-demo/shared"], contextSources: { off: source } }));
  const cfg = loadConfig(path), store = watchStore(cfg, "off");
  const host: WatchHost = {
    authorise: async req => ({ status: "ok", commit: req.commit ?? first }),
    poll: async () => ({ status: "ok", commit: first }),
  };
  const tick = (at = start) => tickWatches(cfg, host, at);
  function request(action: WatchAction, commit = first): WatchRequest {
    const state = store.read(), id = randomUUID();
    const target = action === "change" ? { branch: "next", root: "docs" } :
      action === "add" ? { branch: "main", root: "" } : state!.target;
    const binding = action === "change" || action === "add" ? fingerprint([id, target]) : state!.binding;
    return { id, sourceId: "off", actor: "lead", revision: randomUUID(), expires: start + 3600000, action,
      base: state?.version ?? 0, binding, target, commit, confirmation: fingerprint(id) };
  }
  async function apply(action: WatchAction, commit = first) {
    const r = request(action, commit);
    assert.equal(store.enqueue(r), "queued");
    await tick();
    assert.equal(store.last()?.status, "applied");
    return store.read()!;
  }
  return { cfg, root, store, host, request, apply, tick };
}

test("#173 a lost confirmation or interrupted inbox cleanup resolves to one watch and receipt", async t => {
  const { cfg, root, request, store, tick, host } = fixture(t);
  const add = request("add");
  const authorise = t.mock.fn(host.authorise);
  host.authorise = authorise;
  assert.equal(store.enqueue(add), "queued");
  assert.deepEqual(store.pending(), add);
  assert.equal(store.read(), undefined);
  assert.equal(store.enqueue(add), "duplicate");
  assert.equal(store.enqueue({ ...add, actor: "other" }), "stale");
  assert.equal(store.enqueue(request("add")), "stale");
  const file = join(root, readdirSync(root).find(name => name.endsWith(".request"))!);
  const pending = readFileSync(file);
  await tick();
  const current = watchStore(cfg, "off").read()!;
  assert.equal(current.instance, add.id);
  assert.equal(current.binding, add.binding);
  assert.equal(current.commit, first);
  assert.equal(current.last.revision, add.revision);
  assert.equal(current.last.actor, add.actor);
  assert.equal(current.last.digest, fingerprint(add));
  writeFileSync(file, pending, { mode: 0o600 });
  await tick();
  assert.equal(store.pending(), undefined);
  assert.equal(store.enqueue(add), "duplicate");
  assert.equal(store.enqueue({ ...add, target: { branch: "next", root: "" } }), "stale");
  assert.equal(authorise.mock.callCount(), 1);
  assert.deepEqual(store.read(), current);
  assert.deepEqual(cfg.repos, ["off-demo/shared"]);
  assert.deepEqual(readdirSync(cfg.dataDir).sort(), ["config.json", "context-watches"]);
});

test("#173 expired, denied or moved previews can be re-reviewed without inheriting stale authority", async t => {
  const { store, request, host, apply, tick } = fixture(t);
  const check = host.authorise;
  const add = request("add");
  assert.equal(store.enqueue(add), "queued");
  await tick(add.expires);
  assert.equal(store.last()?.status, "rejected");
  assert.equal(store.read(), undefined);
  host.authorise = async () => ({ status: "ok", commit: second });
  assert.equal(store.enqueue(request("add")), "queued");
  await tick();
  assert.equal(store.last()?.status, "rejected");
  assert.equal(store.read(), undefined);
  host.authorise = check;
  const active = await apply("add");
  const change = request("change");
  host.authorise = async () => undefined;
  assert.equal(store.enqueue(change), "queued");
  await tick();
  assert.equal(store.last()?.status, "rejected");
  assert.equal(store.read()!.binding, active.binding);
  host.authorise = check;
  const changed = await apply("change", second);
  assert.notEqual(changed.binding, active.binding);
  assert.equal(changed.instance, changed.last.id);
  assert.equal(changed.commit, second);
  assert.deepEqual(changed.history, []);
  assert.equal(store.enqueue(change), "stale");
});

test("#173 interrupted polls retain exact pins and last successful observation while health changes", async t => {
  const { apply, store, host, tick } = fixture(t);
  const initial = await apply("add");
  let at = start + interval;
  await tick(at - 1);
  assert.deepEqual(store.read(), initial);
  await tick(at);
  assert.equal(store.read()!.checkedAt, at);
  assert.equal(store.read()!.version, initial.version);
  host.poll = async () => { throw Error("PRIVATE_GITHUB_RESPONSE"); };
  await tick(at += interval);
  assert.equal(store.read()!.health, "failed");
  host.poll = async () => ({ status: "missing" });
  await tick(at += interval);
  assert.equal(store.read()!.health, "missing");
  host.poll = async () => undefined;
  await tick(at += interval);
  assert.equal(store.read()!.health, "revoked");
  assert.equal(store.read()!.checkedAt, start + interval);
  assert.equal(store.read()!.commit, first);
  assert.doesNotMatch(JSON.stringify(store.read()), /PRIVATE_/);
  host.poll = async () => ({ status: "ok", commit: second });
  await tick(at += interval);
  await tick(at += interval);
  assert.equal(store.read()!.health, "updated");
  assert.deepEqual(store.read()!.history, [first]);
  assert.equal(store.read()!.commit, second);
  assert.equal(store.read()!.checkedAt, at);
  assert.equal(store.read()!.last.digest, initial.last.digest);
});

test("#173 a pending pause or a concurrent refresh takes precedence over a slow poll", async t => {
  const { apply, host, tick, store, request } = fixture(t);
  const active = await apply("add");
  const pending = Promise.withResolvers<WatchObservation>();
  host.poll = () => pending.promise;
  const slow = tick(start + interval);
  const refreshed = await apply("refresh", second);
  pending.resolve({ status: "ok", commit: first });
  await slow;
  assert.deepEqual(store.read(), refreshed);
  const other = Promise.withResolvers<WatchObservation>();
  host.poll = () => other.promise;
  const interrupted = tick(start + interval);
  assert.equal(store.enqueue(request("pause")), "queued");
  other.resolve({ status: "ok", commit: first });
  await interrupted;
  assert.deepEqual(store.read(), refreshed);
  await tick();
  const paused = store.read()!;
  assert.equal(paused.paused, true);
  assert.equal(paused.commit, second);
  await tick(start + interval);
  assert.deepEqual(store.read(), paused);
  const resumed = await apply("resume");
  assert.equal(resumed.paused, false);
  assert.equal(resumed.instance, active.instance);
  assert.deepEqual(resumed.history, [second]);
  const removed = await apply("remove");
  assert.equal(removed.removed, true);
  assert.deepEqual(removed.history, []);
  assert.equal(removed.commit, undefined);
  await tick(start + interval);
  assert.deepEqual(store.read(), removed);
  const replacement = await apply("add");
  assert.notEqual(replacement.binding, active.binding);
  assert.notEqual(replacement.instance, active.instance);
});

test("#173 a fenced recovery point cannot consume requests and damaged records fail closed", async t => {
  const { cfg, store, root, host, tick, request } = fixture(t);
  const marker = join(cfg.dataDir, ".activation");
  const add = request("add");
  assert.equal(store.enqueue(add), "queued");
  writeFileSync(marker, "held");
  const authorise = t.mock.fn(host.authorise);
  host.authorise = authorise;
  await tick();
  assert.equal(authorise.mock.callCount(), 0);
  assert.deepEqual(store.pending(), add);
  rmSync(marker);
  await tick();
  assert.equal(store.read()?.commit, first);
  const file = join(root, readdirSync(root).find(name => name.endsWith(".json"))!);
  const record = JSON.parse(readFileSync(file, "utf8"));
  record.value.commit = second;
  writeFileSync(file, JSON.stringify(record));
  assert.throws(() => store.read());
  assert.throws(() => store.enqueue(add));
  await tick(start + interval);
  assert.throws(() => store.read());
});
