import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { initializeHistory, pruneHistory, witnessPath } from "./action-history.ts";
import type { Config } from "./config.ts";
import { sessionStore } from "./workbench-session-store.ts";

const key = "private-OFF-session", state = { status: "pending", result: "PRIVATE_SENTINEL" };
function fixture(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), "sf-workbench-session-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dataDir = join(tmp, "data"), root = join(dataDir, "workbench-sessions");
  mkdirSync(dataDir, { mode: 0o700 });
  const cfg = { dataDir, actionHistoryDays: 1 } as Config;
  initializeHistory(cfg);
  const store = sessionStore<typeof state>(cfg, key);
  const file = (n: number) => join(root, readdirSync(root)[0], n + ".json");
  return { cfg, root, store, file };
}

test("#230 only a private checkpoint contains inputs and results, even across restart", t => {
  const { store, cfg, root } = fixture(t);
  assert.equal(store.read(), undefined);
  assert.equal(existsSync(root), false);
  assert.ok(store.append(0, state, 1));
  const restored = sessionStore<typeof state>(cfg, key).read()!;
  assert.deepEqual(restored, { version: 1, value: state });
  restored.value.status = "done";
  assert.deepEqual(store.read()!.value, state);
  assert.equal(store.append(1, restored.value, 0), false);
  assert.ok(store.append(1, restored.value, 2));
  assert.equal(store.append(1, state, 3), false);
  assert.equal(store.read()!.value.status, "done");
  for (const dir of [join(cfg.dataDir, "action-events"), witnessPath(cfg)])
    for (const file of readdirSync(dir))
      assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /PRIVATE_SENTINEL|private-OFF-session/);
});

test("#230 competing workers cannot both pick up one pending operation", async t => {
  const { cfg, store } = fixture(t);
  assert.ok(store.append(0, state, 0));
  const script = `
    import { sessionStore } from "${new URL("./workbench-session-store.ts", import.meta.url).href}";
    const [dataDir, key, result] = process.argv.slice(1);
    console.log(sessionStore({ dataDir }, key).append(1, { status: "claimed", result }, 1));
  `;
  const wins = await Promise.all(["A", "B"].map(async worker => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, cfg.dataDir, key, worker]);
    return JSON.parse(stdout) ? worker : undefined;
  }));
  assert.deepEqual(wins.filter(Boolean), [store.read()!.value.result]);
  assert.equal(store.read()!.version, 2);
});

test("#230 changed state, rollback and full deletion cannot recreate a turn after receipt pruning", t => {
  const { store, cfg, file, root } = fixture(t);
  assert.ok(store.append(0, state, 0));
  assert.ok(store.append(1, { ...state, status: "done" }, 0));
  assert.equal(pruneHistory(cfg, 86400000), 2);
  assert.equal(store.read()!.version, 2);
  for (const n of [1, 2]) {
    const path = file(n), original = readFileSync(path, "utf8");
    writeFileSync(path, original.replace("PRIVATE_SENTINEL", "changed"));
    assert.throws(store.read, /checkpoint unavailable/);
    assert.equal(store.append(2, state, 1), false);
    writeFileSync(path, original);
  }
  rmSync(file(2));
  assert.throws(store.read, /checkpoint unavailable/);
  assert.equal(store.append(1, state, 1), false);
  rmSync(root, { recursive: true });
  assert.throws(store.read, /checkpoint unavailable/);
  assert.equal(store.append(0, state, 1), false);
});

test("#230 an interrupted witness write cannot authorise a later operation", t => {
  const { cfg, file, store } = fixture(t);
  const lock = join(cfg.dataDir, ".action-history-lock");
  mkdirSync(lock, { mode: 0o700 });
  assert.equal(store.append(0, state, 0), false);
  rmSync(lock, { recursive: true });
  assert.ok(existsSync(file(1)));
  assert.throws(store.read, /checkpoint unavailable/);
  assert.equal(store.append(1, state, 1), false);
});
