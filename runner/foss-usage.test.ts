import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { initializeHistory, pruneHistory } from "./action-history.ts";
import type { Config } from "./config.ts";
import { fossUsage } from "./foss-usage.ts";
import { fingerprint } from "./security-action-storage.ts";

const session = "private-OFF-session";
const limits = { maxCalls: 3, maxBytes: 10 };

function fixture(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(), "sf-foss-usage-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dataDir = join(tmp, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const cfg = { dataDir, actionHistoryDays: 1 } as Config;
  initializeHistory(cfg);
  const root = join(dataDir, "foss-usage");
  return { cfg, root, tmp, usage: (key: string, bytes: number, bound = limits) =>
    fossUsage(cfg, session, key, bytes, bound, 0) };
}

test("#227 usage checks are read-only and recheck cumulative bytes and calls under the claim", t => {
  const { usage, root, cfg, tmp } = fixture(t);
  const first = usage("private-prompt", 4), stale = usage("private-read", 7);
  assert.ok(first.available && stale.available);
  assert.equal(existsSync(root), false);
  assert.ok(first.reserve());
  assert.equal(stale.reserve(), false);
  assert.equal(usage("private-prompt", 3).available, false);
  assert.ok(usage("private-child", 6).reserve());
  assert.equal(usage("private-next", 1).available, false);
  const same = usage("private-prompt", 4);
  assert.ok(same.available);
  assert.equal(same.reserve(), false);
  assert.equal(usage("private-prompt", 4, { ...limits, maxBytes: 9 }).available, false);
  assert.equal(usage("private-next", 1, { maxCalls: 2, maxBytes: 20 }).available, false);
  assert.ok(fossUsage(cfg, "new-session", "private-next", 10, limits).reserve());
  for (const path of readdirSync(tmp, { recursive: true, encoding: "utf8" })) {
    assert.doesNotMatch(path, /private|new-session/);
    if (path.endsWith(".json")) assert.doesNotMatch(readFileSync(join(tmp, path), "utf8"), /private|new-session/);
  }
});

test("#227 competing processes cannot overspend the last slot or retry it after restart", async t => {
  const { cfg: { dataDir }, usage } = fixture(t);
  const script = `
    import { fossUsage } from "${new URL("./foss-usage.ts", import.meta.url).href}";
    const [dataDir, session, request] = process.argv.slice(1);
    console.log(fossUsage({ dataDir }, session, request, 6, { maxCalls: 3, maxBytes: 10 }).reserve());
  `;
  const requests = ["child-A", "child-B"];
  const wins = await Promise.all(requests.map(async request => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, dataDir, session, request]);
    return JSON.parse(stdout);
  }));
  assert.equal(wins.filter(Boolean).length, 1);
  assert.equal(usage(requests[wins.indexOf(true)], 6).reserve(), false);
  assert.ok(usage("remaining", 4).reserve());
});

test("#227 invalid limits and damaged usage entries block new reservations and final reassessment", t => {
  const { usage, root } = fixture(t);
  for (const n of [-1, 0, NaN, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(usage("read", n).reserve(), false);
    assert.equal(usage("read", 1, { ...limits, maxCalls: n }).available, false);
    assert.equal(usage("read", 1, { ...limits, maxBytes: n }).available, false);
  }
  assert.ok(usage("read", 4).reserve());
  const next = usage("prompt", 5);
  const [id] = readdirSync(root);
  const entry = join(root, id, "1.json");
  const row = JSON.parse(readFileSync(entry, "utf8"));
  for (const damage of ["{", JSON.stringify({ ...row, bytes: 1 }),
    JSON.stringify({ ...row, bytes: 1, hash: fingerprint([id, row.key, 1]) })]) {
    writeFileSync(entry, damage);
    assert.equal(next.reserve(), false);
    assert.equal(usage("read", 4).available, false);
  }
});

test("#227 deleting a suffix or the entire session cannot restore credit, even after history pruning", t => {
  const { cfg, root, usage } = fixture(t);
  assert.ok(usage("read", 4).reserve());
  assert.ok(usage("child", 5).reserve());
  assert.equal(pruneHistory(cfg, 86400000), 2);
  assert.ok(usage("child", 5).available);
  const stale = usage("another", 1);
  assert.ok(stale.available);
  const dir = join(root, readdirSync(root)[0]);
  for (const path of [join(dir, "2.json"), dir]) {
    rmSync(path, { recursive: true });
    assert.equal(stale.reserve(), false);
    assert.equal(usage("read", 4).available, false);
    assert.equal(usage("child", 5).reserve(), false);
    assert.equal(usage("another", 1).available, false);
  }
  assert.ok(fossUsage(cfg, "other", "another", 1, limits).reserve());
});

test("#227 an interrupted witness commit leaves its session blocked", t => {
  const { cfg, usage, root } = fixture(t);
  const next = usage("read", 1);
  const lock = join(cfg.dataDir, ".action-history-lock");
  mkdirSync(lock, { mode: 0o700 });
  assert.equal(next.reserve(), false);
  rmSync(lock, { recursive: true });
  assert.ok(existsSync(join(root, readdirSync(root)[0], "1.json")));
  assert.equal(usage("read", 1).available, false);
  assert.equal(usage("child", 1).reserve(), false);
});
