import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkoutAuthority } from "./checkout-scope.ts";
import { containerName, stopDir, stopRequests } from "./control.ts";
import { reportPolicyFixture } from "./report-authority-fixture.ts";
import { recordingReports } from "./report-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { checkoutFixture } from "./supervised-checkout-fixture.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";
import { pickupOccupancy, pickupView, signalPickup, stopPickups } from "./supervised-pickup.ts";
import { executionEffects } from "./supervised-reconciliation.ts";
import { reportFixtureEvent } from "./supervised-report-event-fixture.ts";
import { reportStore } from "./supervised-report-store.ts";
import { publishReport, reconcileReport } from "./supervised-reports.ts";

async function rehearsal(t: TestContext) {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await checkoutFixture(t, "check");
  const { issue, checkout, lease, cfg } = f, { execution } = lease;
  const { origin } = checkoutAuthority(checkout, lease, false)!;
  const { policy, controls } = reportPolicyFixture(checkout, lease);
  const target = { issue, revision: fingerprint("roads"), audience: "public",
    identities: { check: "checker", build: "builder", accept: "assessor" } };
  const { receiver, state } = recordingReports(target, "checking");
  const plan = { origin, execution, sequence: 1, language: "en" as const, stage: "approved",
    summary: "The road network specification is ready." };
  const event = reportFixtureEvent(plan);
  const host = { checkout, policy, receiver, resolve: () => ({ target, plan }) };
  return { ...f, host, plan, controls, state, journal: reportStore(cfg, execution),
    inspect: () => executionEffects(cfg, execution),
    send: () => publishReport(host, lease, event), recover: () => reconcileReport(host, lease, event) };
}

test("#251 a dispatch with no acknowledgement remains consumed across repeated recovery", async t => {
  const { state, journal, starts, inspect, send, recover } = await rehearsal(t);
  assert.equal(recover().status, "held");
  assert.equal(journal.read(), undefined);
  let dispatch: ReturnType<typeof inspect> | undefined;
  state.beforeAccept = () => {
    dispatch = inspect();
    throw Error("Stopped after dispatch");
  };
  assert.equal(send().status, "uncertain");
  assert.equal(dispatch?.report?.state, "dispatched");
  assert.equal(dispatch?.uncertain, true);
  const before = inspect();
  assert.equal(before.report?.state, "unknown");
  assert.ok(before.held && before.uncertain);
  assert.notEqual(dispatch?.binding, before.binding);
  delete state.beforeAccept;
  for (const replay of [recover, recover, send]) {
    assert.equal(replay().status, "uncertain");
    assert.deepEqual(inspect(), before);
  }
  assert.deepEqual([state.writes.length, starts.length], [0, 1]);
});

test("#251 drain prevents new dispatch, retains an uncertain stop and allows cancellation after reconciliation", async t => {
  const { cfg, issue, operator, state, send, recover, inspect, pickup } = await rehearsal(t);
  const { repo, number } = issue;
  state.loseReply = true;
  assert.equal(send().status, "uncertain");
  const drain = previewSupervision(operator, repo, "draining")!;
  assert.equal(drain.work.uncertain, 1);
  assert.equal(confirmSupervision(operator, drain.confirmation), "confirmed");
  const name = containerName(repo, number);
  mkdirSync(stopDir(cfg), { recursive: true });
  writeFileSync(join(stopDir(cfg), name + ".json"), JSON.stringify({ login: "operator" }));
  const stops = stopRequests(cfg);
  const pending = new Set<string>();
  assert.ok(stopPickups(cfg, stops, pending));
  assert.ok(pending.has(name));
  assert.equal(pickupView(pickup, "owner")?.effects?.report?.state, "unknown");
  assert.equal(pickupView(pickup, "partial"), undefined);
  assert.equal(send().status, "held");
  assert.equal(pickupOccupancy(cfg), 1);
  assert.equal(previewSupervision(operator, repo, "disabled")?.blocked, "drain");
  assert.equal(recover().status, "held");
  assert.equal(inspect().report?.lastConfirmed, "comment");
  assert.equal(inspect().uncertain, false);
  assert.equal(send().status, "held");
  assert.ok(stopPickups(cfg, stops));
  assert.equal(pickupOccupancy(cfg), 0);
  assert.equal(signalPickup(pickup, "restart"), "stopped");
  const off = previewSupervision(operator, repo, "disabled")!;
  assert.equal(off.work.stopped, 1);
  assert.equal(confirmSupervision(operator, off.confirmation), "confirmed");
  assert.equal(send().status, "held");
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["comment"]);
});

test("#251 a new report must still see the last confirmed operation before dispatch", async t => {
  const { state, journal, host, lease, plan, controls } = await rehearsal(t);
  plan.stage = "checking";
  assert.equal(publishReport(host, lease, reportFixtureEvent(plan)).status, "published");
  plan.stage = "approved";
  plan.sequence++;
  const event = reportFixtureEvent(plan);
  const send = () => publishReport(host, lease, event);
  const first = journal.read(), last = state.writes.pop()!;
  assert.equal(send().status, "held");
  assert.deepEqual(journal.read(), first);
  state.writes.push(last);
  controls.allow = false;
  assert.equal(send().status, "held");
  assert.equal(journal.read()!.value.sequence, 2);
  controls.allow = true;
  const body = last.effect.body;
  last.effect.body = "Edited elsewhere";
  assert.equal(send().status, "held");
  assert.equal(state.writes.length, 1);
  last.effect.body = body;
  assert.equal(send().status, "published");
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["comment", "comment", "label"]);
});

test("#251 settle an acknowledged report twice without publishing its next step or replacing a withdrawn approval", async t => {
  const { state, journal, inspect, rights, controls, send, recover } = await rehearsal(t);
  state.afterAccept = () => { throw Error("Acknowledged before local checkpoint"); };
  assert.equal(send().status, "uncertain");
  const consumed = journal.read()!.value.effects[0].intent;
  const before = inspect();
  assert.equal(before.report?.state, "unknown");
  assert.equal(state.writes.length, 1);
  delete state.afterAccept;
  rights.source = false;
  recover();
  assert.deepEqual(inspect(), before);
  rights.source = true;
  state.complete = false;
  recover();
  assert.deepEqual(inspect(), before);
  state.complete = true;
  assert.equal(recover().status, "held");
  const prefix = inspect();
  assert.equal(prefix.report?.lastConfirmed, "comment");
  assert.equal(prefix.report?.state, "proposed");
  assert.ok(prefix.held && !prefix.uncertain);
  assert.doesNotMatch(JSON.stringify(prefix), /PRIVATE_|network|owner|off-demo|audience|payload|token/);
  assert.equal(recover().status, "held");
  assert.deepEqual(inspect(), prefix);
  controls.allow = false;
  assert.equal(send().status, "held");
  assert.deepEqual(inspect(), prefix);
  assert.equal(state.writes.length, 1);
  controls.allow = true;
  state.loseReply = true;
  assert.equal(send().status, "uncertain");
  assert.equal(inspect().report?.lastConfirmed, "comment");
  assert.equal(recover().status, "published");
  const complete = inspect();
  assert.equal(complete.report?.state, "observed");
  assert.equal(complete.report?.lastConfirmed, "label");
  assert.ok(!complete.held && !complete.uncertain);
  assert.equal(recover().status, "published");
  assert.deepEqual(inspect(), complete);
  assert.deepEqual(journal.read()!.value.effects[0].intent, consumed);
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["comment", "label"]);
});
