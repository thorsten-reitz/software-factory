import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionFixture } from "./security-action-fixture.ts";
import { reviewFixture } from "./action-review-fixture.ts";
import { recordingAgent } from "./agent-calls.ts";
import { executionFixture } from "./execution-fixture.ts";
import { ra } from "./security-adoption-fixture.ts";
import { actionJournal, fingerprint } from "./security-action-events.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { historyDays, loadConfig } from "./config.ts";
import { appendReceipt, hasReceipt, historyStatus, initializeHistory, inspectHistory, pruneHistory, sweepHistory, witnessPath } from "./action-history.ts";
import { operatorStatus } from "../scripts/action-history.ts";

const item = fingerprint(policyWorkItem(ra, "issue", 42));
const key = "example-model", day = 86_400_000;
const history = async (t: TestContext) => {
  const f = await actionFixture(t), { cfg, now } = f;
  const dir = join(cfg.dataDir, "action-events"), witness = witnessPath(cfg);
  const rows = () => inspectHistory(cfg, item, now());
  const order = () => readdirSync(dir).sort().map(name => join(dir, name));
  const dispatch = () => f.service.dispatch(key);
  return { ...f, dir, witness, rows, order, dispatch };
};

test("#183 zero is indefinite, positive retention expires at the day boundary on every read and on disk", async t => {
  const f = await history(t);
  const { cfg, clock, now, rows } = f;
  assert.equal(historyDays(undefined), 0);
  assert.equal(rows().status, "empty");
  assert.equal((await f.dispatch()).status, "allow");
  assert.deepEqual(rows().rows.map(e => e.kind), ["allowed", "dispatch", "observed"]);
  const events = f.order().map(file => readFileSync(file));
  const start = now();
  cfg.actionHistoryDays = 0;
  clock.now += 1800 * day;
  assert.equal(pruneHistory(cfg, now()), 0);
  assert.equal(rows().rows.length, 3);
  cfg.actionHistoryDays = 1801;
  assert.equal(rows().expiresAt, start + 1801 * day);
  clock.now += day - 1;
  assert.equal(pruneHistory(cfg, now()), 0);
  assert.equal(actionJournal(cfg, now).activity(item)?.observed, 1);
  clock.now++;
  assert.deepEqual(rows(), { status: "pruned", rows: [] });
  assert.deepEqual(actionJournal(cfg, now).records(item), []);
  assert.equal(actionJournal(cfg, now).activity(item), undefined);
  assert.equal(pruneHistory(cfg, now()), 3);
  assert.deepEqual(f.order(), []);
  assert.equal(historyStatus(cfg, now()).pruned, 3);
  // Simulate an interrupted prune after authorisation, including one
  // restored file. Resetting retention must never bring old bytes back.
  writeFileSync(join(f.dir, "000000000000002.json"), events[1], { mode: 0o600 });
  cfg.actionHistoryDays = 0;
  assert.deepEqual(rows(), { status: "pruned", rows: [] });
  assert.ok(historyStatus(cfg).pending);
  sweepHistory(cfg, () => assert.fail("Authorised cleanup should resume"));
  assert.deepEqual(f.order(), []);
  assert.equal(pruneHistory(cfg, now()), 0);
  const proof = readdirSync(f.witness).map(name => readFileSync(join(f.witness, name), "utf8")).join("");
  for (const field of ["item", "descriptor", "service", "actor", "policy", "evidence", "request", "correlation"])
    assert.ok(!proof.includes(JSON.parse(events[0].toString())[field]), field);
});

test("#183 invalid or stale installation settings cannot remove a single receipt", async t => {
  const f = await history(t);
  await f.dispatch();
  const path = join(f.root, "config.json");
  const before = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...before, actionHistoryDays: 1 }));
  const old = loadConfig(path);
  for (const value of [-1, 0.1, "0", "30", null, true, {}, [], Number.MAX_SAFE_INTEGER + 1]) {
    writeFileSync(path, JSON.stringify({ ...before, actionHistoryDays: value }));
    assert.throws(() => loadConfig(path), /actionHistoryDays/);
    assert.throws(() => pruneHistory(old, f.now() + 3 * day));
    const bad = { ...f.cfg, actionHistoryDays: value as number };
    assert.throws(() => pruneHistory(bad, f.now() + 3 * day));
    assert.equal(inspectHistory(bad, item).status, "unavailable");
  }
  for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => historyDays(value));
  writeFileSync(path, JSON.stringify({ ...before, actionHistoryDays: 0 }));
  assert.equal(pruneHistory(old, f.now() + 3 * day), 0);
  assert.equal(f.order().length, 3);
});

test("#183 detect edits, missing entries, inserted files, reordering, truncation and stale restores", async t => {
  const f = await history(t);
  const initial = readFileSync(join(f.root, "action-position"));
  assert.equal((await f.dispatch()).status, "allow");
  f.facts.record.request = "next";
  const [first, second, last] = f.order();
  const files = new Map(f.order().map(p => [p, readFileSync(p)]));
  const reset = () => {
    for (const [p, bytes] of files) writeFileSync(p, bytes, { mode: 0o600 });
  };
  async function check(n: number, end = n) {
    const view = f.rows();
    assert.deepEqual(view, { status: "damaged", range: { first: n, last: end }, rows: [] });
    assert.equal((await f.dispatch()).status, "deny");
    assert.throws(() => pruneHistory({ ...f.cfg, actionHistoryDays: 1 }, f.now() + day));
    assert.equal(f.received.length, 1);
    reset();
  }
  writeFileSync(second, "OFF_PRIVATE_SENTINEL");
  await check(2);
  unlinkSync(second);
  await check(2);
  const inserted = join(f.dir, "000000000000004.json");
  writeFileSync(inserted, files.get(first)!);
  await check(4);
  unlinkSync(inserted);
  writeFileSync(first, files.get(second)!);
  writeFileSync(second, files.get(first)!);
  await check(1);
  unlinkSync(last);
  unlinkSync(second);
  await check(2, 3);
  for (const file of f.order()) unlinkSync(file);
  writeFileSync(join(f.root, "action-position"), initial);
  await check(1, 3);
  assert.throws(() => initializeHistory(f.cfg));
});

test("#183 interrupted erasure resumes from an independent proof, never from a caller's proposed range", async t => {
  const f = await history(t);
  const { cfg } = f;
  await f.dispatch();
  cfg.actionHistoryDays = 1;
  const previous = readFileSync(join(f.root, "action-position"));
  const files = f.order().map(p => [p, readFileSync(p)] as const);
  assert.equal(pruneHistory(cfg, f.now() + day), 3);
  // Crash between publishing the independent proof and local position.
  writeFileSync(join(f.root, "action-position"), previous);
  for (const [p, bytes] of files) writeFileSync(p, bytes, { mode: 0o600 });
  assert.ok(historyStatus(cfg).pending);
  assert.deepEqual(f.rows().rows, []);
  assert.equal(pruneHistory(cfg, f.now() + day), 3);
  assert.equal(historyStatus(cfg).pending, false);
  assert.equal((await f.dispatch()).reasons[0], "claimed");
  assert.equal(f.received.length, 1);
});

test("#183 failed independent checks and failed evidence writes prevent dispatch under the claim", async t => {
  for (const fault of ["missing", "changed", "claim", "evidence"]) {
    const f = await history(t);
    if (fault === "missing") unlinkSync(join(f.witness, "origin"));
    if (fault === "changed") writeFileSync(join(f.witness, "origin"), "private");
    if (fault === "claim") {
      const lookup = f.host.lookup;
      f.host.lookup = k => {
        if (existsSync(f.dir) && f.order().length === 2) unlinkSync(f.order()[0]);
        return lookup(k);
      };
    }
    if (fault === "evidence") writeFileSync(f.dir, "blocked");
    const result = await f.dispatch();
    assert.equal(result.status, "deny", fault);
    assert.equal(f.received.length, 0);
    assert.doesNotMatch(JSON.stringify([result, historyStatus(f.cfg)]), /private|blocked|action-witness/);
  }
});

test("#183 failed final write preserves unknown and prohibits replay even after pruning", async t => {
  const f = await history(t);
  const { cfg } = f;
  let calls = 0;
  f.host.receive = async () => {
    calls++;
    // The receiver accepted the request but the writer is now unavailable.
    mkdirSync(join(f.root, ".action-history-lock"));
    return "changed";
  };
  const result = await f.dispatch();
  assert.deepEqual(result.reasons, ["unknown"]);
  assert.equal(actionJournal(cfg, f.now).activity(item), undefined);
  assert.deepEqual(f.rows().rows.map(r => r.kind), ["allowed", "dispatch"]);
  rmSync(join(f.root, ".action-history-lock"), { recursive: true });
  cfg.actionHistoryDays = 1;
  assert.equal(pruneHistory(cfg, f.now() + day), 2);
  assert.deepEqual((await f.dispatch()).reasons, ["claimed"]);
  assert.equal(calls, 1);
});

test("#183 another process briefly holding the history lock delays a receipt instead of failing it", async t => {
  const f = await history(t);
  await f.dispatch();
  const lock = join(f.root, ".action-history-lock");
  const holder = spawn(process.execPath, ["-e", `const fs = require("node:fs"); fs.mkdirSync(process.argv[1]);
    process.stdout.write("held"); setTimeout(() => fs.rmdirSync(process.argv[1]), 200)`, lock], { stdio: ["ignore", "pipe", "inherit"] });
  await once(holder.stdout, "data");
  assert.ok(existsSync(lock));
  const { sequence: _, ...receipt } = f.rows().rows[0];
  assert.equal(appendReceipt(f.cfg, receipt, "a".repeat(64)), true);
  assert.equal(hasReceipt(f.cfg, "a".repeat(64)), true);
  assert.equal(existsSync(lock), false);
});

test("#183 a restored operational ledger cannot repeat a logical effect with a different request", async t => {
  const f = await executionFixture(t, false);
  const { cfg, runner, key } = f;
  const before = join(f.root, "before");
  assert.ok(runner.queue(key));
  cpSync(join(f.root, "execution-runs"), before, { recursive: true });
  let calls = 0;
  f.host.recorded = async () => { calls++; };
  assert.equal((await runner.dispatch(key)).status, "queued");
  cfg.actionHistoryDays = 1;
  pruneHistory(cfg, f.now() + day);
  renameSync(join(f.root, "execution-effects"), join(f.root, "effects-after"));
  renameSync(join(f.root, "execution-runs"), join(f.root, "runs-after"));
  renameSync(before, join(f.root, "execution-runs"));
  f.spec.mode = "resume";
  f.spec.previous = key;
  f.facts.record.attempt = "another";
  f.spec.steps.forEach(s => s.key += "-new");
  assert.ok(runner.queue("resume"));
  assert.equal((await runner.dispatch("resume")).status, "blocked");
  assert.equal(calls, 1);
});

test("#183 diagnostics expose only the current recovery status and the last confirmed effect", async t => {
  const f = await executionFixture(t);
  const view = f.runner.status(f.key);
  const recovery = operatorStatus(f.cfg, view.correlation);
  assert.equal(recovery.last?.operation, "model");
  assert.equal(recovery.status, "queued");
  assert.throws(() => operatorStatus(f.cfg, "../untrusted"));
  assert.throws(() => operatorStatus(f.cfg, "0".repeat(16) + view.correlation.slice(16)));
  const diagnostic = JSON.stringify([historyStatus(f.cfg), recovery]);
  assert.doesNotMatch(diagnostic, /owner|actor|evidence|scope|correlation|descriptor|request|source|prompt|session|road|payload|OFF/);
});

test("#183 host CLI initialises once and verifies without printing paths, keys or content", t => {
  const dir = mkdtempSync(join(tmpdir(), "sf-history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const dataDir = join(dir, "factory");
  mkdirSync(dataDir);
  writeFileSync(path, JSON.stringify({ dataDir, actionHistoryDays: 7 }));
  function run(command: string) {
    return JSON.parse(execFileSync(process.execPath, ["scripts/action-history.ts", command], {
      env: { ...process.env, FACTORY_CONFIG: path }, encoding: "utf8", stdio: "pipe",
    })).history;
  }
  assert.equal(run("init").status, "empty");
  assert.throws(() => run("init"));
  assert.equal(run("verify").days, 7);
  assert.equal(run("prune").pruned, 0);
  assert.throws(() => run("repair"));
});

test("#183 restoring a spent approval without its claim cannot publish again after pruning", async t => {
  const f = await reviewFixture(t);
  const [{ id }] = f.provider.list("owner", ra);
  const detail = f.provider.detail("owner", ra, 42, id)!;
  assert.ok(f.provider.submit("owner", ra, 42, id, detail.reference!, "approve"));
  f.process();
  assert.equal((await f.agent.dispatch(f.key)).status, "allow");
  f.cfg.actionHistoryDays = 1;
  assert.ok(pruneHistory(f.cfg, f.now() + day));
  // Restore a pre-claim review folder and even the old clock. Force a new
  // request so only the independent approval key can prevent replay.
  const dir = join(f.root, "action-reviews");
  const claim = readdirSync(dir).find(name => name.endsWith(".claim"))!;
  renameSync(join(dir, claim), join(f.root, "old-claim"));
  f.facts.record.request = "different";
  f.facts.record.attempt = "another";
  const retry = recordingAgent(f.host, [{ key: f.key, route: "report" }]);
  assert.ok(retry.ready);
  assert.deepEqual((await retry.dispatch(f.key)).reasons, ["claimed"]);
  assert.equal(retry.receipts().length, 0);
  const rows = inspectHistory(f.cfg, item, f.now()).rows;
  assert.deepEqual(rows.map(r => r.kind), ["allowed", "blocked"]);
  assert.equal(rows.at(-1)!.reason, "claimed");
});

test("#183 raw excerpts and secrets cannot enter receipts, proofs, projections or diagnostics", async t => {
  const f = await history(t);
  const secret = "OFF_PRIVATE_SENTINEL";
  const record = f.facts.record;
  record.request = secret;
  record.correlation = secret;
  record.attempt = secret;
  assert.equal((await f.dispatch()).status, "allow");
  record.request += "-next";
  record.payload = Buffer.from("Bearer " + secret);
  assert.equal((await f.dispatch()).status, "deny");
  const journal = actionJournal(f.cfg, f.now);
  const rows = journal.records(item);
  const bad = { ...rows[0], detail: { ...rows[0].detail, prompt: secret } };
  assert.throws(() => journal.append(bad));
  const injected = { ...f.rows().rows[0], prompt: secret };
  assert.throws(() => appendReceipt(f.cfg, injected));
  const files = [f.witness, f.dir].flatMap(dir => readdirSync(dir).map(name => join(dir, name)));
  files.push(join(f.root, "action-position"));
  const projections = [f.rows(), journal.resolved(item), journal.activity(item), historyStatus(f.cfg)];
  const text = files.map(file => readFileSync(file, "utf8")).join("") + JSON.stringify(projections);
  assert.doesNotMatch(text, /OFF_PRIVATE|Bearer|example-model|owner|road-guide|session-42|example-review-space|engine-team|off-demo/);
});
