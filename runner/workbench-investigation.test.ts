import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { EffectClaim, EffectProof } from "./execution-effects.ts";
import { currentEffects } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { workbenchInvestigation } from "./workbench-investigation.ts";
import { workbenchSession } from "./workbench-session.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";

function fixture(t: TestContext) {
  const x = sessionFixture(t);
  const { f, loop, task, respond } = x;
  respond.next = async () => ({ error: "incomplete" });
  const { reference } = loop.register(task)!;
  const options = {
    load: () => f.cfg, now: f.now, operator: () => "operator",
    lookup: (ref: string) => ref === reference ? { repo: f.repo, issue: f.item.number } : undefined,
  };
  const receipt = (claim: EffectClaim): EffectProof => {
    const { effect, attempt, binding } = claim;
    const observation = x.observations.find(o => o.claim === claim.request);
    assert.ok(observation);
    return { effect, attempt, binding, at: f.now(), final: true, result: "observed", evidence: fingerprint(observation) };
  };
  return { ...x, reference, options, receipt };
}

test("#232 only the operator can investigate a witnessed Workbench dispatch, even after restart", async t => {
  const { options, reference, loop, host, f, sends, receipt, history } = fixture(t);
  await loop.run(reference);
  const before = history();
  const [dispatch] = before.filter(r => r.kind === "dispatch");
  let calls = 0;
  const observe = async (claim: EffectClaim) => {
    calls++;
    assert.equal(claim.request, dispatch.request);
    return receipt(claim);
  };
  const denied = workbenchInvestigation({ ...options, operator: () => "owner", observe });
  assert.equal(denied.inspect(reference), undefined);
  assert.equal(await denied.investigate(reference), undefined);
  const desk = workbenchInvestigation({ ...options, observe });
  assert.equal(await desk.investigate(fingerprint("other")), undefined);
  assert.equal(desk.inspect(reference)?.steps[0].status, "unknown");
  assert.equal(calls, 0);
  const report = await desk.investigate(reference);
  assert.equal(report?.steps[0].status, "observed");
  assert.equal(report?.steps[0].sequence, dispatch.sequence);
  assert.doesNotMatch(JSON.stringify(report), /owner|operator|roads|OFF|session-42|example-|PRIVATE_/);
  assert.deepEqual(history().slice(0, before.length), before);
  const reconciled = history().at(-1)!;
  assert.equal(reconciled.kind, "reconciled");
  assert.equal(reconciled.reviewer, fingerprint("operator"));
  assert.equal(reconciled.request, dispatch.request);
  assert.equal(reconciled.attempt, dispatch.attempt);
  assert.equal(reconciled.effect, dispatch.effect);
  assert.equal(currentEffects(f.cfg).read(dispatch.effect!)?.state, "observed");
  assert.deepEqual(await workbenchInvestigation({ ...options, observe }).investigate(reference), report);
  assert.equal(calls, 1);
  const restarted = workbenchSession(host);
  await restarted.run(reference);
  await restarted.resume(reference);
  assert.equal(restarted.view(reference)?.answer, undefined);
  assert.equal(sends.length, 1);
});

test("#232 timeouts, weak proof and operator assertions do not settle a charge", async t => {
  const { reference, loop, options, receipt, history, sends, respond } = fixture(t);
  respond.next = async () => { throw Error("Connection lost before the destination accepted the request"); };
  await loop.run(reference);
  const before = history();
  const missing = workbenchInvestigation(options);
  assert.equal((await missing.investigate(reference))?.steps[0].status, "unknown");
  const timeout = workbenchInvestigation({ ...options, observe: async () => { throw Error("PRIVATE_TIMEOUT"); } });
  assert.equal((await timeout.investigate(reference))?.steps[0].status, "unknown");
  for (const override of [{ result: "absent" as const }, { final: false }, { evidence: "not-found" },
    { binding: fingerprint("other input") }, { effect: fingerprint("other step") }, { attempt: fingerprint("other attempt") },
    { at: options.now() - 1 }, { at: options.now() + 1 }, { result: "changed" as const }]) {
    const desk = workbenchInvestigation({ ...options, observe: async claim => ({ ...receipt(claim), ...override }) });
    assert.equal((await desk.investigate(reference))?.steps[0].status, "unknown");
  }
  assert.deepEqual(history(), before);
  const absent = workbenchInvestigation({ ...options,
    observe: async claim => ({ ...receipt(claim), result: "absent", fenced: true,
      evidence: fingerprint(["delivery-fenced", claim.request]) }) });
  assert.equal((await absent.investigate(reference))?.steps[0].status, "absent");
  assert.equal(history().at(-1)?.reason, "absent");
  assert.equal(sends.length, 1);
});

test("#232 a local result without an independent receipt is insufficient", async t => {
  const { reference, loop, options, receipt, f, history } = fixture(t);
  await loop.run(reference);
  const dispatch = history().find(r => r.kind === "dispatch")!;
  const ledger = currentEffects(f.cfg);
  const { claim } = ledger.read(dispatch.effect!, dispatch.request)!;
  assert.ok(ledger.observe(claim, receipt(claim)));
  const desk = workbenchInvestigation(options);
  assert.equal(desk.inspect(reference)?.steps[0].status, "unknown");
  assert.equal((await desk.investigate(reference))?.steps[0].status, "unknown");
  assert.equal(history().at(-1)?.kind, "unknown");
});

test("#232 active calls and changed operator access block reconciliation", async t => {
  const { reference, loop, respond, options, receipt, f, history } = fixture(t);
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  respond.next = async () => {
    started.resolve();
    await finish.promise;
    return { error: "incomplete" };
  };
  let calls = 0;
  const desk = workbenchInvestigation({ ...options, observe: async claim => {
    calls++;
    f.cfg.admin!.users = [];
    return receipt(claim);
  } });
  const running = loop.run(reference);
  try {
    await Promise.race([started.promise, running]);
    assert.equal((await desk.investigate(reference))?.steps[0].status, "in-flight");
    assert.equal(calls, 0);
  } finally { finish.resolve(); }
  await running;
  assert.equal(await desk.investigate(reference), undefined);
  assert.equal(calls, 1);
  assert.equal(history().at(-1)?.kind, "unknown");
});

test("#232 a received refusal is sent and cannot be reconciled as absent", async t => {
  const { reference, loop, respond, options, sends } = fixture(t);
  respond.next = async () => ({ error: "refused" });
  await loop.run(reference);
  let calls = 0;
  const desk = workbenchInvestigation({ ...options, observe: async () => { calls++; return undefined; } });
  assert.equal((await desk.investigate(reference))?.steps[0].status, "sent");
  assert.equal(calls, 0);
  assert.equal(sends.length, 1);
});
