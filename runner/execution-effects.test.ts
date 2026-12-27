import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { effectLedger, type EffectClaim, type EffectProof } from "./execution-effects.ts";
import { fingerprint } from "./security-action-events.ts";

function example(t: TestContext) {
  const data = mkdtempSync(join(tmpdir(), "sf-effects-"));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  return { data, ledger: effectLedger(data), root: join(data, "execution-effects") };
}
const call = (step: string, n: number): EffectClaim => ({
  effect: fingerprint(["OFF-42", step]), attempt: fingerprint(["run", n]), request: fingerprint(["call", step, n]),
  binding: fingerprint(["engine-team", "requested bytes", step]), at: 1000 * n,
});
const proof = (c: EffectClaim, result: EffectProof["result"]): EffectProof => ({
  effect: c.effect, binding: c.binding, attempt: c.attempt, result, at: c.at + 100, final: true,
  evidence: fingerprint(["trusted destination", c, result]),
});

// Each child has its own ledger instance. The recording destination on disk
// outlives the sending process, including one that exits without an outcome.
async function worker(dir: string, claim: EffectClaim, mode: "crash" | "lost" | "reply") {
  const script = `
    import { appendFileSync } from "node:fs";
    import { join } from "node:path";
    import { effectLedger } from "${new URL("./execution-effects.ts", import.meta.url).href}";
    const [dir, row, mode] = process.argv.slice(1);
    const ledger = effectLedger(dir), claim = JSON.parse(row);
    const won = ledger.claim(claim);
    if (won && mode !== "crash") {
      appendFileSync(join(dir, "receiver"), claim.effect + "\\n");
      if (mode === "reply") ledger.finish(claim, "changed", claim.at + 5);
    }
    console.log(won);
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--input-type=module", "-e", script, dir, JSON.stringify(claim), mode,
  ]);
  return JSON.parse(stdout) as boolean;
}

test("#182 two workers race on a partial handover, only destination evidence resolves the lost reply", async t => {
  const { data, ledger } = example(t);
  const file = call("file", 1);
  assert.ok(await worker(data, file, "reply"));
  assert.equal(ledger.read(file.effect)?.state, "changed");
  const proposals = [call("pr", 1), call("pr", 2)];
  const wins = await Promise.all(proposals.map(c => worker(data, c, "lost")));
  assert.equal(wins.filter(Boolean).length, 1);
  const winner = proposals[wins.indexOf(true)];
  assert.deepEqual(ledger.read(winner.effect), { state: "unknown", claim: winner, at: winner.at });
  assert.equal(ledger.claim(call("file", 3)), false);
  assert.equal(ledger.claim(call("pr", 3)), false);
  assert.equal(ledger.observe(winner, proof(proposals[wins.indexOf(false)], "changed")), false);
  assert.equal(ledger.observe(winner, proof(winner, "changed")), true);
  const fresh = effectLedger(data);
  assert.equal(fresh.read(winner.effect)?.state, "changed");
  assert.equal(fresh.observe(winner, proof(winner, "absent")), false);
  assert.equal(await worker(data, call("pr", 4), "reply"), false);
  assert.deepEqual(readFileSync(join(data, "receiver"), "utf8").trim().split("\n"), [file.effect, winner.effect]);
});

test("#182 crash before dispatch is unknown until a final fenced absence proof and a new attempt", async t => {
  const { data, ledger } = example(t);
  const first = call("question", 1), next = call("question", 2);
  assert.equal(await worker(data, first, "crash"), true);
  assert.equal(ledger.read(first.effect)?.state, "unknown");
  assert.equal(ledger.finish(first, "stopped", 1100), false);
  assert.equal(ledger.finish(first, "changed", 1100), false);
  const receipt = proof(first, "absent");
  for (const patch of [{ final: false }, { at: 999 }, { at: NaN }, { evidence: "" }, { binding: fingerprint("elsewhere") },
    { effect: fingerprint("other request") }, { result: "missing" }, { permission: true }]) {
    assert.equal(ledger.observe(first, { ...receipt, ...patch } as EffectProof), false);
    assert.equal(ledger.claim(next), false);
  }
  assert.equal(ledger.observe(first, receipt), true);
  assert.equal(ledger.read(first.effect)?.state, "absent");
  assert.equal(ledger.claim({ ...next, attempt: first.attempt }), false);
  assert.equal(ledger.claim({ ...next, request: first.request }), false);
  assert.equal(ledger.claim({ ...next, at: first.at }), false);
  assert.equal(ledger.claim(next), true);
  assert.equal(ledger.read(first.effect)?.state, "in-flight");
  assert.equal(ledger.finish(first, "changed", 2200), false);
  assert.equal(ledger.observe(first, receipt), false);
  assert.equal(ledger.finish(next, "stopped", 2200), true);
  const third = call("question", 3);
  assert.equal(ledger.claim({ ...third, attempt: first.attempt }), false);
  assert.equal(ledger.claim({ ...third, request: first.request }), false);
  assert.equal(ledger.claim(third), true);
  assert.equal(ledger.finish(third, "observed", 3300), true);
  assert.equal(ledger.claim(call("question", 4)), false);
});

test("#182 timeout and late reply converge on one terminal result without restarting the send", t => {
  const { data, ledger } = example(t);
  const c = call("model", 1);
  assert.ok(ledger.claim(c));
  assert.equal(ledger.read(c.effect)?.state, "in-flight");
  const fresh = effectLedger(data);
  assert.equal(fresh.read(c.effect)?.state, "unknown");
  assert.equal(fresh.finish(c, "changed", c.at + 1), false);
  assert.ok(ledger.finish(c, "unknown", c.at + 1));
  assert.equal(ledger.read(c.effect)?.state, "unknown");
  assert.equal(ledger.finish(c, "stopped", c.at + 2), false);
  assert.equal(fresh.finish(c, "changed", c.at + 2), false);
  assert.equal(ledger.finish({ ...c }, "changed", c.at + 2), false);
  assert.equal(fresh.claim(call("model", 2)), false);
  assert.ok(fresh.observe(c, proof(c, "observed")));
  assert.ok(ledger.finish(c, "observed", c.at + 200));
  assert.equal(ledger.finish(c, "changed", c.at + 201), false);
  assert.deepEqual(ledger.read(c.effect), { claim: c, state: "observed", at: c.at + 100, evidence: proof(c, "observed").evidence });

  const late = call("receive", 1);
  assert.ok(ledger.claim(late));
  assert.ok(ledger.finish(late, "unknown", late.at + 1));
  assert.ok(ledger.finish(late, "observed", late.at + 2));
  assert.equal(fresh.read(late.effect)?.state, "observed");
  assert.equal(fresh.observe(late, proof(late, "absent")), false);
});

test("#182 failed outcome persistence and missing receipts never reopen a consumed effect", t => {
  const { root, ledger, data } = example(t);
  const c = call("upload", 1);
  assert.equal(ledger.claim(c), true);
  renameSync(root, root + ".unavailable");
  writeFileSync(root, "");
  assert.throws(() => ledger.finish(c, "changed", c.at + 10));
  rmSync(root);
  renameSync(root + ".unavailable", root);
  assert.equal(ledger.read(c.effect)?.state, "unknown");
  assert.equal(ledger.claim(call("upload", 2)), false);
  assert.equal(ledger.observe(c, proof(c, "changed")), true);
  rmSync(join(root, c.effect, "1.final"), { recursive: true });
  const fresh = effectLedger(data);
  assert.equal(fresh.read(c.effect)?.state, "unknown");
  assert.equal(fresh.claim(call("upload", 3)), false);
});

test("#182 immutable effect slots reject unbound records, linked paths and mixed restores", t => {
  const { ledger, root, data } = example(t);
  const first = call("read", 1), other = call("write", 1);
  assert.throws(() => ledger.read("../outside"));
  assert.throws(() => ledger.claim({ ...first, attempt: "raw-id" }));
  assert.throws(() => ledger.claim({ ...first, private: "hidden" } as EffectClaim));
  assert.ok(ledger.claim(first));
  assert.ok(ledger.claim(other));
  const entry = (c: EffectClaim) => join(root, c.effect, "1.claim", "entry.json");
  assert.doesNotMatch(readFileSync(entry(first), "utf8"), /OFF-42|engine-team|requested bytes/);
  if (process.platform !== "win32") {
    chmodSync(entry(first), 0o644);
    assert.throws(() => ledger.read(first.effect));
    chmodSync(entry(first), 0o600);
  }
  copyFileSync(entry(first), entry(other));
  assert.throws(() => ledger.claim(call("write", 2)));
  symlinkSync(data, join(root, first.effect, "1.final"), "junction");
  assert.throws(() => ledger.read(first.effect));
});
