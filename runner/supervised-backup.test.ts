import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyStatus, pruneHistory, witnessPath } from "./action-history.ts";
import { reviewFixture } from "./action-review-fixture.ts";
import { recordingAgent } from "./agent-calls.ts";
import { legacyIssueGate } from "./agent-gate.ts";
import { registeredSession } from "./agent-limits.ts";
import type { Config } from "./config.ts";
import { effectLedger } from "./execution-effects.ts";
import { getState, setState } from "./issues.ts";
import { localFixture } from "./local-handover-fixture.ts";
import { localRequests } from "./local-inbox.ts";
import { fingerprint } from "./security-action-storage.ts";
import { ra, rc } from "./security-adoption-fixture.ts";
import { digest } from "./security-manifest.ts";
import { installation } from "./supervised-activation.ts";
import { captureSupervisedBackup, restoreSupervisedBackup } from "./supervised-backup.ts";
import { previewSupervision } from "./supervised-operations.ts";
import { claimPickup, completePickup, pickupView, signalPickup, startPickup } from "./supervised-pickup.ts";
import { pickupFixture } from "./supervised-pickup-fixture.ts";
import { queue } from "./supervised-queue.ts";

const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
const writeKeys = { recipient: Buffer.from(rsa.publicKey.export({ format: "pem", type: "spki" })),
  signing: Buffer.from(ed.privateKey.export({ format: "pem", type: "pkcs8" })) };
const readKeys = { verifier: Buffer.from(ed.publicKey.export({ format: "pem", type: "spki" })),
  identity: Buffer.from(rsa.privateKey.export({ format: "pem", type: "pkcs8" })) };

function recovery(t: TestContext, cfg: Config) {
  const root = mkdtempSync(join(tmpdir(), "sf-off-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, "stage"), registry = join(root, "registry");
  mkdirSync(registry, { mode: 0o700 });
  const pins = { fenced: true, grants: fingerprint("access-1"), policy: fingerprint("FOSS:1"),
    credentials: fingerprint("escrow-1") };
  writeFileSync(join(registry, "bindings.json"), JSON.stringify({ worker: "PRIVATE_WORKER",
    vaultRef: "off-escrow/1", projects: ["off-engine", "off-portal"] }), { mode: 0o600 });
  const host = { load: () => cfg, inspect: () => pins, registry };
  const capture = () => captureSupervisedBackup(host, writeKeys);
  const restore = (copy: ReturnType<typeof capture>, reference = copy.reference) =>
    restoreSupervisedBackup(host, copy.archive, readKeys, reference, stage);
  const restored = { ...cfg, dataDir: join(stage, "data") };
  return { stage, pins, registry, host, capture, restore, restored };
}

test("#306 a private restore retains the local owner, receipt and exclusive reservation behind the activation fence", async t => {
  const { cfg, handle, local } = await localFixture(t);
  const response = await handle(new Request("https://factory.example.org/workspace/local", {
    headers: { "x-forwarded-user": "owner" },
  }));
  const { id, confirmation } = (await response.json()).items[0];
  const requestId = randomUUID();
  assert.ok(localRequests.enqueue(cfg, "owner", { id, confirmation, action: "claim", requestId }));
  local.tick();
  const { capture, restore, restored } = recovery(t, cfg);
  const copy = capture();
  assert.equal(restore(copy).status, "held");
  const q = queue(restored);
  assert.ok(q.claimed(id));
  assert.equal(q.local[0].actor, "owner");
  assert.equal(q.local[0].changes[0].requestId, requestId);
  assert.equal(q.save(), false);
});

test("#251 restore the same private OFF recovery point twice without reusing a lease or dispatch", async t => {
  const f = await pickupFixture(t);
  setState(f.cfg, rc, 8, { ready: { phase: "build" } });
  setState(f.cfg, rc, 9, { resume: { sessionId: randomUUID(), phase: "check", revision: "prior",
    count: 1, at: new Date().toISOString() } });
  assert.equal(signalPickup(f.pickup, "poll"), "requested");
  const lease = claimPickup(f.pickup, 1)!;
  assert.ok(startPickup(f.pickup, lease));
  const effect = fingerprint("report");
  const claim = { effect, request: fingerprint("report-1"), attempt: lease.execution.attempt,
    binding: fingerprint("approved bytes"), at: Date.now() };
  assert.ok(effectLedger(f.cfg.dataDir).claim(claim));
  const { capture, restore, stage, restored, registry } = recovery(t, f.cfg);
  writeFileSync(join(registry, "registration.json"), JSON.stringify(f.registration), { mode: 0o600 });
  const copy = capture();
  assert.ok(!copy.archive.includes("PRIVATE_WORKER"));
  const result = restore(copy);
  assert.deepEqual(result, { status: "held", sequence: copy.sequence, pruned: 0, running: 1, unknown: 1 });
  assert.deepEqual(restore(copy), result);
  assert.deepEqual(historyStatus(restored), historyStatus(f.cfg));
  assert.deepEqual(readFileSync(join(stage, "registry", "bindings.json")), readFileSync(join(registry, "bindings.json")));
  const lookup = (repo: string) => repo === f.issue.repo ?
    JSON.parse(readFileSync(join(stage, "registry", "registration.json"), "utf8")) : undefined;
  assert.deepEqual(installation(restored, f.issue.repo, lookup)?.registered, f.registration);
  const recovered = { ...f.pickup, handover: { ...f.pickup.handover, load: () => restored, registry: lookup } };
  for (const n of [8, 9]) assert.deepEqual(getState(restored, rc, n), getState(f.cfg, rc, n));
  assert.equal(previewSupervision({ ...f.operator, load: () => restored }, f.issue.repo, "draining"), undefined);
  assert.equal(pickupView(recovered, "owner")?.attempt, pickupView(f.pickup, "owner")!.attempt);
  assert.equal(legacyIssueGate(restored, f.issue.repo, f.issue.number).allowed, false);
  assert.equal(claimPickup(recovered, 1), undefined);
  assert.ok(!startPickup(recovered, lease));
  assert.ok(!completePickup(recovered, lease, "passed", fingerprint("stale owner")));
  assert.equal(f.starts.length, 1);
  const ledger = effectLedger(restored.dataDir);
  assert.equal(ledger.read(effect)?.state, "unknown");
  assert.ok(!ledger.claim(claim));
  assert.ok(!ledger.finish(claim, "changed", Date.now()));
  assert.deepEqual(restore(copy), result);
  unlinkSync(join(stage, "registry", "bindings.json"));
  assert.throws(() => restore(copy));
  assert.ok(existsSync(join(restored.dataDir, ".activation")));
});

test("#251 an older restore cannot undo pruning, replay an approval or discard a session registration", async t => {
  const f = await reviewFixture(t);
  const [{ id }] = f.provider.list("owner", ra);
  const detail = f.provider.detail("owner", ra, 42, id)!;
  assert.ok(f.provider.submit("owner", ra, 42, id, detail.reference!, "approve"));
  f.process();
  f.cfg.actionHistoryDays = 1;
  const { capture, restore, restored, stage } = recovery(t, f.cfg);
  const earlier = capture();
  assert.equal((await f.agent.dispatch(f.key)).status, "allow");
  assert.throws(() => restore(earlier));
  const spent = capture();
  const count = pruneHistory(f.cfg, f.now() + 86400000);
  assert.ok(count);
  assert.throws(() => restore(spent));
  const latest = capture();
  assert.throws(() => restore(earlier, latest.reference));
  assert.equal(existsSync(stage), false);
  assert.equal(restore(latest).pruned, count);
  assert.ok(registeredSession(restored, f.facts.record.session, ra, 42));
  // Even a rollback of just the local claim and request identifiers cannot
  // override the independent one-use approval commitment.
  const dir = join(restored.dataDir, "action-reviews");
  const claim = readdirSync(dir).find(name => name.endsWith(".claim"))!;
  renameSync(join(dir, claim), join(stage, "removed-claim"));
  f.facts.record.request = "another-request";
  f.facts.record.attempt = "another-attempt";
  const retry = recordingAgent({ ...f.host, load: () => restored }, [{ key: f.key, route: "report" }]);
  assert.ok(retry.ready);
  assert.deepEqual((await retry.dispatch(f.key)).reasons, ["claimed"]);
  assert.equal(retry.receipts().length, 0);
  assert.throws(() => restore(latest));
});

test("#251 require a stable fence, current grants, matching policy, credential versions and independent witness", async t => {
  const f = await pickupFixture(t);
  const { stage, host, pins, capture, restore } = recovery(t, f.cfg);
  const copy = capture();
  const damaged = Buffer.from(copy.archive);
  damaged[damaged.length - 1] ^= 1;
  assert.throws(() => restore({ ...copy, archive: damaged }, digest(damaged)), /signature/);
  for (const field of ["policy", "credentials", "grants"] as const) {
    const saved = pins[field];
    pins[field] = fingerprint("revoked");
    assert.throws(() => restore(copy));
    pins[field] = saved;
  }
  pins.fenced = false;
  assert.throws(capture);
  assert.throws(() => restore(copy));
  pins.fenced = true;
  let reads = 0;
  host.inspect = () => ({ ...pins, fenced: ++reads === 1 });
  assert.throws(capture);
  host.inspect = () => pins;
  unlinkSync(join(witnessPath(f.cfg), "origin"));
  assert.throws(() => restore(copy));
  assert.throws(capture);
  assert.equal(existsSync(stage), false);
});

test("#251 refuse a partial catalogue, unexpected credential or file change while sealing", async t => {
  const f = await pickupFixture(t);
  const { registry, host, pins, capture } = recovery(t, f.cfg);
  const file = join(registry, "bindings.json");
  unlinkSync(file);
  assert.throws(capture);
  writeFileSync(file, "password=SYNTHETIC_SENTINEL", { mode: 0o600 });
  assert.throws(capture, /credential/);
  writeFileSync(file, "off-engine");
  let reads = 0;
  host.inspect = () => {
    if (++reads === 2) writeFileSync(file, "off-portal");
    return pins;
  };
  assert.throws(capture);
});
