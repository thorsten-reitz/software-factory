import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs, { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { actionEvents, appendReceipt, hasReceipt, historyStatus, inspectHistory, pruneHistory, sweepHistory,
  withVerifiedHistory, witnessPath } from "./action-history.ts";
import { legacyGate } from "./agent-gate.ts";
import { actionFixture } from "./security-action-fixture.ts";
import { fingerprint } from "./security-action-events.ts";
import { ra } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";

const item = fingerprint(policyWorkItem(ra, "issue", 42)), day = 86_400_000;
const mark = (n: number) => fingerprint(["#258", n]);
const slot = (n: number) => String(n).padStart(15, "0") + ".json";

// Three receipts from one dispatch, then `count` more. The files count as
// settled because this process believes that some seconds have passed.
async function history(t: TestContext, count: number) {
  const f = await actionFixture(t), { cfg } = f;
  assert.equal((await f.service.dispatch("example-model")).status, "allow");
  const { sequence: _, ...receipt } = inspectHistory(cfg, item, f.now()).rows[0];
  const add = (n: number) => appendReceipt(cfg, receipt, mark(n));
  for (let n = 0; n < count; n++) add(n);
  const real = Date.now;
  let ahead = 5000;
  t.mock.method(Date, "now", () => real() + ahead);
  const event = (n: number) => join(cfg.dataDir, "action-events", slot(n));
  const witness = (n: number) => join(witnessPath(cfg), slot(n));
  const status = () => inspectHistory(cfg, item, f.now()).status;
  status();
  return { ...f, receipt, add, event, witness, status, later: (ms: number) => { ahead += ms; } };
}
// How many files does this read? Independent of the speed of the machine.
function opened(fn: () => unknown) {
  const open = fs.openSync;
  let n = 0;
  fs.openSync = ((...args: Parameters<typeof open>) => { n++; return open(...args); }) as typeof open;
  syncBuiltinESMExports();
  try { fn(); } finally {
    fs.openSync = open;
    syncBuiltinESMExports();
  }
  return n;
}
function elsewhere(cfg: { dataDir: string }, code: string) {
  const module = pathToFileURL(resolve("runner/action-history.ts")).href;
  return execFileSync(process.execPath, ["--input-type=module", "-e",
    `import * as h from ${JSON.stringify(module)}; const cfg = ${JSON.stringify(cfg)}; ${code}`], { encoding: "utf8" });
}

test("#258 a gate check reads the same few files however long the history is", async t => {
  const reads: number[] = [];
  for (const count of [5, 60]) {
    const { cfg } = await history(t, count);
    const gate = () => assert.notEqual(legacyGate(cfg, ra, "plain-session").reason, "unavailable");
    gate();
    reads.push(opened(() => { for (let i = 0; i < 10; i++) gate(); }) / 10);
    assert.equal(opened(() => hasReceipt(cfg, mark(0))), 2); // the origin and the position
    t.mock.restoreAll();
  }
  assert.equal(reads[0], reads[1]);
});

test("#285 indexed reads preserve item order, independent expiry and global pruning status", async t => {
  const { cfg, receipt, now, add } = await history(t, 6);
  const other = mark(100), empty = mark(101), at = now() + day;
  appendReceipt(cfg, { ...receipt, item: other, at: at - 100 });
  add(20);
  appendReceipt(cfg, { ...receipt, item: other, at: at - 200 });
  cfg.actionHistoryDays = 1;
  const initial = inspectHistory(cfg, other, at - 1);
  assert.equal(initial.status, "verified");
  assert.equal(initial.expiresAt, at - 200 + day);
  assert.deepEqual(initial.rows.map(r => r.sequence), [10, 12]);
  assert.deepEqual(inspectHistory(cfg, empty, at - 1), { status: "empty", rows: [] });
  assert.deepEqual(inspectHistory(cfg, other, at), { ...initial, status: "pruned" });
  assert.deepEqual(inspectHistory(cfg, empty, at), { status: "pruned", rows: [] });
  assert.equal(actionEvents(cfg, item, at - 1).length, 3);
  assert.deepEqual(actionEvents(cfg, item, at), []);
  cfg.actionHistoryDays = 0;
  assert.equal(inspectHistory(cfg, other, at).status, "verified");
  cfg.actionHistoryDays = 1;
  assert.equal(pruneHistory(cfg, at), 10);
  assert.equal(pruneHistory(cfg, initial.expiresAt!), 1);
  cfg.actionHistoryDays = 0;
  assert.deepEqual(inspectHistory(cfg, other, at), { status: "pruned", rows: [initial.rows[0]] });
  assert.deepEqual(inspectHistory(cfg, item, at), { status: "pruned", rows: [] });
});

test("#285 one synchronous projection reuses a verified version and rejects mixed or damaged reads", async t => {
  const { cfg, receipt, event, now } = await history(t, 12);
  const selected = mark(90);
  appendReceipt(cfg, { ...receipt, item: selected });
  const read = () => inspectHistory(cfg, selected, now());
  assert.deepEqual(read().rows.map(r => r.sequence), [16]);
  const n = opened(() => withVerifiedHistory(cfg, () => {
    for (let i = 0; i < 10; i++) {
      assert.ok(hasReceipt(cfg, mark(i)));
      assert.equal(read().rows.length, 1);
      assert.deepEqual(actionEvents(cfg, selected, now()), []);
    }
  }));
  assert.equal(n, 4, "origin and position at the start and end of a projection");
  assert.throws(() => withVerifiedHistory(cfg, () => Promise.resolve()));
  assert.throws(() => withVerifiedHistory(cfg, () => appendReceipt(cfg, receipt)));
  assert.throws(() => withVerifiedHistory(cfg, () => {
    const first = read();
    elsewhere(cfg, `h.appendReceipt(cfg, ${JSON.stringify({ ...receipt, item: selected })})`);
    return first;
  }));
  assert.deepEqual(read().rows.map(r => r.sequence), [16, 17]);
  writeFileSync(event(4), "broken");
  assert.equal(withVerifiedHistory(cfg, read).status, "damaged", "recheck even unrelated receipts on a new projection");
});

test("#292 measure a warm Legacy gate at 1,000 witnessed receipts", async t => {
  const { cfg } = await history(t, 997);
  assert.equal(historyStatus(cfg).sequence, 1000);
  const pilot = { ...cfg, securityProfiles: { mode: "foss" as const }, policySources: {}, agentExecution: undefined };
  const gate = () => legacyGate(pilot, "off-demo/legacy", "plain-session");
  const expected = gate();
  assert.equal(expected.reason, "legacy");
  assert.ok(opened(gate) >= 2, "the measured gate must reach the witness");
  const start = performance.now();
  for (let i = 0; i < 100; i++) assert.deepEqual(gate(), expected);
  t.diagnostic(((performance.now() - start) / 100).toFixed(3) + " ms/check at 1,000 receipts (100 warm gates)");
  assert.equal(opened(() => hasReceipt(cfg, mark(996))), 2);
});

test("#258 a receipt from another process counts on the next check, without rereading the others", async t => {
  const { cfg, receipt } = await history(t, 40);
  assert.equal(hasReceipt(cfg, mark(99)), false);
  elsewhere(cfg, `h.appendReceipt(cfg, ${JSON.stringify(receipt)}, "${mark(99)}")`);
  const n = opened(() => assert.equal(hasReceipt(cfg, mark(99)), true));
  assert.ok(n <= 6, String(n));
});

test("#258 a check during another process's write waits or refuses, and never answers wrongly", async t => {
  const { cfg, add, event, witness } = await history(t, 10);
  const position = join(cfg.dataDir, "action-position"), before = readFileSync(position);
  add(10);
  const files = [event(14), witness(14), position].map(path => [path, readFileSync(path, "utf8")]);
  unlinkSync(event(14));
  unlinkSync(witness(14));
  writeFileSync(position, before);
  assert.equal(hasReceipt(cfg, mark(10)), false);
  const lock = join(cfg.dataDir, ".action-history-lock");
  const writer = spawn(process.execPath, ["-e", `const fs = require("node:fs"), [lock, files] = process.argv.slice(1);
    fs.mkdirSync(lock); process.stdout.write("held"); const left = JSON.parse(files);
    const next = () => left.length ? (fs.writeFileSync(...left.shift(), { mode: 0o600 }), setTimeout(next, 30)) : fs.rmdirSync(lock);
    setTimeout(next, 30);`, lock, JSON.stringify(files)], { stdio: ["ignore", "pipe", "inherit"] });
  const done = once(writer, "exit");
  await once(writer.stdout, "data");
  while (existsSync(lock)) {
    try { if (!hasReceipt(cfg, mark(10))) assert.equal(hasReceipt(cfg, mark(9)), true); }
    catch (error) { assert.doesNotMatch(String(error), /AssertionError/); }
  }
  await done;
  assert.equal(hasReceipt(cfg, mark(10)), true);
});

test("#258 a gate check notices added, missing, exchanged and rolled back files at once", async t => {
  const { cfg, add, event, witness, status } = await history(t, 12);
  const kept = join(cfg.dataDir, "..", "kept-" + process.pid), proof = witnessPath(cfg);
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  cpSync(cfg.dataDir, join(kept, "data"), { recursive: true });
  cpSync(proof, join(kept, "proof"), { recursive: true });
  const swap = (a: string, b: string) => { renameSync(a, a + "x"); renameSync(b, a); renameSync(a + "x", b); };
  const position = join(cfg.dataDir, "action-position");
  const faults: Record<string, () => void> = {
    "receipt removed": () => unlinkSync(event(5)),
    "receipts reordered": () => swap(event(4), event(7)),
    "receipts reordered after a new one": () => { add(60); swap(event(4), event(7)); },
    "receipt added": () => writeFileSync(event(16), readFileSync(event(5)), { mode: 0o600 }),
    "proof removed": () => unlinkSync(witness(5)),
    "proofs reordered": () => swap(witness(4), witness(7)),
    "proofs reordered after a new one": () => { add(60); swap(witness(4), witness(7)); },
    "proof added": () => writeFileSync(witness(16), readFileSync(witness(5)), { mode: 0o600 }),
    "last receipt taken back": () => {
      const { previous } = JSON.parse(readFileSync(witness(15), "utf8"));
      unlinkSync(event(15));
      writeFileSync(position, JSON.stringify({ head: previous, sequence: 14 }));
    },
    "position missing": () => unlinkSync(position),
    "other origin": () => writeFileSync(join(proof, "origin"), JSON.stringify({ head: mark(0), sequence: 0 })),
    "proof folder missing": () => rmSync(proof, { recursive: true }),
  };
  for (const [name, damage] of Object.entries(faults)) {
    assert.equal(hasReceipt(cfg, mark(3)), true, name);
    damage();
    assert.throws(() => hasReceipt(cfg, mark(3)), name);
    assert.equal(legacyGate(cfg, ra, "plain-session").allowed, false, name);
    assert.match(status(), /damaged|unavailable/, name);
    // Restoring the exact files is enough. Nothing of the doubt remains.
    rmSync(join(cfg.dataDir, "action-events"), { recursive: true });
    rmSync(proof, { recursive: true, force: true });
    cpSync(join(kept, "data"), cfg.dataDir, { recursive: true });
    cpSync(join(kept, "proof"), proof, { recursive: true });
    assert.equal(status(), "verified", name);
  }
});

test("#258 a file overwritten in place is noticed by the next read, write or runner tick, and by every gate check within a minute", async t => {
  const f = await history(t, 12), { cfg, event, witness, status } = f;
  const noticed: Record<string, () => void> = {
    read: () => assert.equal(status(), "damaged"),
    write: () => assert.throws(() => f.add(50)),
    tick: () => {
      let unavailable = 0;
      sweepHistory(cfg, () => unavailable++);
      assert.equal(unavailable, 1);
    },
    "gate check a minute later": () => f.later(60000),
  };
  for (const path of [event(5), witness(5)]) for (const [name, check] of Object.entries(noticed)) {
    const bytes = readFileSync(path), { atime, mtime } = fs.statSync(path);
    // Same length and the old modification time. Only the change time tells.
    writeFileSync(path, bytes.toString().replace(/[0-9a-f]{64}/, mark(1)));
    utimesSync(path, atime, mtime);
    assert.equal(hasReceipt(cfg, mark(3)), true); // the verified copy, not the changed file
    assert.equal(hasReceipt(cfg, mark(50)), false);
    check();
    assert.throws(() => hasReceipt(cfg, mark(3)), name);
    writeFileSync(path, bytes);
    assert.equal(status(), "verified", name);
  }
});

test("#258 the complete history is read again once a day", async t => {
  const { status, later } = await history(t, 20);
  assert.ok(opened(status) < 5);
  later(day);
  assert.ok(opened(status) > 2 * 23);
  assert.ok(opened(status) < 5);
});

test("#258 callers cannot change the verified copy", async t => {
  const { cfg, status } = await history(t, 3);
  const [row] = inspectHistory(cfg, item).rows;
  assert.throws(() => { row.kind = "refused"; });
  assert.throws(() => { row.projects.push(mark(1)); });
  assert.equal(status(), "verified");
});

test("#258 pruning by another process, a restart and a restore keep the same answers", async t => {
  const { cfg, now, clock, status, event } = await history(t, 6);
  const kept = join(cfg.dataDir, "..", "before-" + process.pid);
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  cpSync(cfg.dataDir, kept, { recursive: true });
  cfg.actionHistoryDays = 1;
  clock.now += day;
  const data = { dataDir: cfg.dataDir, actionHistoryDays: 1 };
  assert.equal(elsewhere(data, `process.stdout.write(String(h.pruneHistory(cfg, ${now()})))`), "9");
  // The proof outlives the receipt, in this process and in a new one.
  assert.equal(hasReceipt(cfg, mark(2)), true);
  assert.equal(hasReceipt(cfg, mark(77)), false);
  assert.deepEqual(inspectHistory(cfg, item, now()), { status: "pruned", rows: [] });
  assert.equal(elsewhere(data, `process.stdout.write(String(h.hasReceipt(cfg, "${mark(2)}")))`), "true");
  assert.equal(readdirSync(join(cfg.dataDir, "action-events")).length, 0);
  // One deleted receipt comes back from a backup: hidden, then erased again.
  cpSync(join(kept, "action-events", slot(4)), event(4));
  assert.equal(status(), "pruned");
  assert.equal(historyStatus(cfg, now()).pending, true);
  assert.equal(pruneHistory(cfg, now()), 1);
  // The complete older copy with the current proof is a rollback.
  cpSync(kept, cfg.dataDir, { recursive: true });
  assert.notEqual(historyStatus(cfg, now()).status, "damaged"); // only the last, authorised prune is missing
  assert.equal(pruneHistory(cfg, now()), 9);
  assert.ok(appendReceipt(cfg, { ...JSON.parse(readFileSync(join(kept, "action-events", slot(4)), "utf8")).receipt,
    sequence: undefined, at: now() }, mark(8)));
  cpSync(kept, cfg.dataDir, { recursive: true });
  assert.throws(() => hasReceipt(cfg, mark(2)));
  assert.equal(historyStatus(cfg, now()).status, "damaged");
});

test("#258 a writer that has already begun the next receipt does not cost the verified copy", async t => {
  const { cfg, receipt, event, witness } = await history(t, 30);
  elsewhere(cfg, `h.appendReceipt(cfg, ${JSON.stringify(receipt)}, "${mark(99)}")`);
  writeFileSync(event(35), "{}", { mode: 0o600 });
  let answer: unknown;
  const n = opened(() => {
    const pause = t.mock.method(Atomics, "wait", () => { rmSync(event(35), { force: true }); return "timed-out"; });
    answer = hasReceipt(cfg, mark(99));
    assert.equal(pause.mock.callCount(), 1);
  });
  assert.equal(answer, true);
  assert.ok(existsSync(witness(34)) && n < 12, String(n));
});
