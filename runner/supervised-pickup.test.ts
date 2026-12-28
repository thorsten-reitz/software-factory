import assert from "node:assert/strict";
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyStatus } from "./action-history.ts";
import { legacyGate, legacyIssueGate } from "./agent-gate.ts";
import { containerName, holdFile, stopDir, stopRequests } from "./control.ts";
import { handoverHeld } from "./handover-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { ra, repo } from "./security-adoption-fixture.ts";
import { pickupFixture } from "./supervised-pickup-fixture.ts";
import {
  claimPickup, completePickup, pickupOccupancy, pickupView, schedulePickups, signalPickup, startPickup, stopPickups,
} from "./supervised-pickup.ts";

const proof = fingerprint("synthetic phase result");
function clock(t: TestContext) {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  return () => { now += 61000; };
}

test("#244 no delivery signal, retry or view can start work or grant ownership", async t => {
  const { cfg, pickup, starts, received } = await pickupFixture(t);
  assert.equal(pickupView(pickup, "owner"), undefined);
  assert.equal(claimPickup(pickup, 1), undefined);
  assert.equal(signalPickup(pickup, "poll"), "requested");
  const before = historyStatus(cfg);
  const requested = pickupView(pickup, "owner")!;
  assert.equal(requested.state, "requested");
  assert.equal(requested.route, "recording");
  assert.equal(requested.next, "runner");
  for (const signal of ["webhook", "retry", "restart", "poll"] as const) {
    assert.equal(signalPickup(pickup, signal), "existing");
    assert.deepEqual(pickupView(pickup, "auditor"), requested);
  }
  for (const reader of ["partial", "operator", "stranger"]) assert.equal(pickupView(pickup, reader), undefined);
  assert.equal(pickupView({ ...pickup, visible: () => false }, "owner"), undefined);
  assert.deepEqual(historyStatus(cfg), before);
  assert.equal(claimPickup(pickup, 0), undefined);
  assert.equal(pickupView(pickup, "owner")?.reason, "capacity");
  const waiting = historyStatus(cfg);
  schedulePickups(cfg, { free: 0, held: false, stopped: new Set() }, [pickup]);
  assert.deepEqual(historyStatus(cfg), waiting);
  assert.equal(starts.length, 0);
  assert.equal(received.length, 1);
  const lease = claimPickup(pickup, 1)!;
  const view = pickupView(pickup, "owner")!;
  assert.equal(view.state, "claimed");
  assert.equal(view.attempt, requested.attempt);
  assert.ok(!JSON.stringify(view).includes(lease.token));
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE|off-demo|ISSUE|worker-1|access-1/);
  assert.ok(!startPickup(pickup, { ...lease, token: "other" }));
  assert.ok(!completePickup(pickup, lease, "passed", proof));
});

test("#244 reopen after claim, then after a lost start acknowledgement, and fence both former owners", async t => {
  const { cfg, pickup, starts, worker, issue } = await pickupFixture(t);
  const expire = clock(t);
  signalPickup(pickup, "webhook");
  const before = claimPickup(pickup, 1)!;
  const reopened = { ...pickup, handover: { ...pickup.handover, load: () => ({ ...cfg }) } };
  assert.equal(signalPickup(reopened, "restart"), "existing");
  assert.equal(claimPickup(reopened, 1), undefined);
  expire();
  assert.equal(pickupView(reopened, "owner")?.reason, "recovery");
  assert.equal(pickupOccupancy(cfg), 0);
  assert.equal(claimPickup(reopened, 0), undefined);
  const owner = claimPickup(reopened, 1)!;
  assert.deepEqual(owner.execution, before.execution);
  assert.notEqual(owner.token, before.token);
  assert.ok(!startPickup(pickup, before));
  worker.started = execution => { starts.push(execution); throw Error("lost acknowledgement"); };
  assert.equal(startPickup(reopened, owner), false);
  assert.equal(pickupView(reopened, "owner")?.state, "running");
  assert.equal(legacyGate(cfg, repo, owner.execution.session, "retry").allowed, false);
  assert.equal(legacyIssueGate(cfg, repo, issue.number).allowed, false);
  expire();
  assert.equal(pickupOccupancy(cfg), 1);
  const recovery = claimPickup(reopened, 1)!;
  assert.deepEqual(recovery.execution, owner.execution);
  assert.ok(!startPickup(reopened, recovery));
  assert.ok(!completePickup(pickup, owner, "passed", proof));
  assert.ok(!completePickup(pickup, recovery, "passed", "untrusted text"));
  assert.ok(completePickup(reopened, recovery, "passed", proof));
  assert.ok(!completePickup(reopened, recovery, "passed", proof));
  assert.equal(pickupOccupancy(cfg), 0);
  assert.equal(pickupView(reopened, "owner")?.last?.outcome, "passed");
  assert.equal(starts.length, 1);
});

test("#244 repeated polls cannot consume the journal after a second lost worker", async t => {
  const { cfg, pickup, starts, owners } = await pickupFixture(t);
  const expire = clock(t);
  const poll = () => schedulePickups(cfg, { free: 1, held: false, stopped: new Set() }, [pickup]);
  poll();
  expire();
  poll();
  assert.equal(starts.length, 1);
  assert.equal(owners.length, 2);
  expire();
  const before = historyStatus(cfg);
  poll();
  poll();
  assert.deepEqual(historyStatus(cfg), before);
  const view = pickupView(pickup, "owner");
  assert.deepEqual([view?.reason, view?.next], ["recovery", "operator"]);
  const recovery = claimPickup(pickup, 1)!;
  assert.ok(!completePickup(pickup, owners[1], "passed", proof));
  assert.ok(completePickup(pickup, recovery, "passed", proof));
  assert.equal(starts.length, 1);
});

test("#244 dependencies and clarification preserve the reviewed decision without following a newer branch", async t => {
  const { pickup, plan, planPickup, starts } = await pickupFixture(t);
  plan.pending = ["dependency"];
  assert.equal(signalPickup(pickup, "poll"), "dependency");
  const first = pickupView(pickup, "owner")!;
  assert.deepEqual([first.state, first.next], ["held", "dependency"]);
  plan.pending = ["clarification"];
  assert.equal(signalPickup(pickup, "retry"), "clarification");
  assert.equal(pickupView(pickup, "owner")?.next, "owner");
  assert.equal(claimPickup(pickup, 1), undefined);
  plan.pending = [];
  const base = plan.head;
  plan.head = "f".repeat(40);
  assert.equal(signalPickup(pickup, "webhook"), "stale");
  assert.equal(claimPickup(pickup, 1), undefined);
  plan.head = base;
  const lease = claimPickup(pickup, 1)!;
  planPickup.dependencies = fingerprint("unreviewed graph");
  assert.ok(!startPickup(pickup, lease));
  const original = planPickup.decision.dependencies;
  planPickup.decision.dependencies = planPickup.dependencies;
  assert.equal(signalPickup(pickup, "retry"), "stale");
  assert.ok(!startPickup(pickup, lease));
  planPickup.decision.dependencies = planPickup.dependencies = original;
  assert.ok(startPickup(pickup, lease));
  assert.equal(starts[0].attempt, first.attempt);
  assert.equal(starts.length, 1);
});

test("#244 only an explicit successor can advance or rework a completed phase", async t => {
  const { pickup, planPickup, starts } = await pickupFixture(t);
  const { decision } = planPickup;
  const perform = (outcome: "passed" | "rework") => {
    assert.equal(signalPickup(pickup, "poll"), "requested");
    const owner = claimPickup(pickup, 1)!;
    assert.ok(startPickup(pickup, owner));
    assert.ok(!startPickup(pickup, owner));
    assert.ok(completePickup(pickup, owner, outcome, proof));
    assert.equal(pickupView(pickup, "owner")?.state, "confirmed");
    assert.equal(signalPickup(pickup, "retry"), "existing");
    assert.equal(claimPickup(pickup, 1), undefined);
    return owner.execution.attempt;
  };
  const check = perform("passed");
  decision.phase = "build";
  assert.equal(signalPickup(pickup, "webhook"), "stale");
  decision.previous = check;
  const build = perform("passed");
  decision.previous = build;
  decision.phase = "accept";
  const accept = perform("rework");
  decision.previous = accept;
  decision.phase = "build";
  assert.equal(signalPickup(pickup, "retry"), "stale");
  decision.rework = true;
  assert.equal(signalPickup(pickup, "retry"), "requested");
  const view = pickupView(pickup, "owner")!;
  assert.equal(view.previous, accept);
  assert.equal(view.last?.outcome, "rework");
  const rework = claimPickup(pickup, 1)!;
  assert.ok(startPickup(pickup, rework));
  assert.deepEqual(starts.map(s => s.phase), ["check", "build", "accept", "build"]);
  assert.equal(new Set(starts.map(s => s.attempt)).size, 4);
  assert.equal(new Set(starts.map(s => s.session)).size, 4);
});

test("#244 a missing runtime, changed identity, permission, scope or grant never permits fallback", async t => {
  const f = await pickupFixture(t);
  const { cfg, pickup, plan, planPickup, issue, starts, worker, host } = f;
  assert.equal(signalPickup({ ...pickup, worker: undefined }, "poll"), "runtime");
  assert.equal(pickupView({ ...pickup, worker: undefined }, "owner")?.reason, "runtime");
  const lease = claimPickup(pickup, 1)!;
  const denied = () => {
    assert.ok(!startPickup(pickup, lease));
    assert.ok(!legacyIssueGate(cfg, repo, issue.number).allowed);
    assert.ok(!handoverHeld(cfg, ra, issue.number));
    assert.ok(!handoverHeld(cfg, repo, 8));
  };
  for (const change of [{ repo: ra }, { repoId: "replaced" }, { sourceId: "new" }, { number: 8 }]) {
    planPickup.issue = { ...issue, ...change };
    assert.equal(signalPickup(pickup, "webhook"), "unbound");
    denied();
  }
  planPickup.issue = { ...issue };
  const deployment = cfg.agentExecution;
  delete (cfg as Partial<typeof cfg>).agentExecution;
  denied();
  cfg.agentExecution = deployment;
  worker.target = "other";
  denied();
  worker.target = deployment.target;
  const held = planPickup.decision.policy;
  planPickup.decision.policy = fingerprint("other");
  denied();
  planPickup.decision.policy = held;
  plan.mode = "legacy";
  denied();
  plan.mode = "supervised";
  host.actor = "author";
  denied();
  host.actor = "owner";
  f.access.source = false;
  denied();
  f.access.source = true;
  cfg.allowedUsers = [];
  denied();
  cfg.allowedUsers = ["owner"];
  f.draft.memberships = f.draft.memberships.filter(m => m.login !== "owner" || m.project !== "off-portal");
  f.publish();
  denied();
  assert.equal(pickupView(pickup, "owner"), undefined);
  assert.equal(starts.length, 0);
});

test("#244 a warm host cannot bypass the scheduler's current deployment, pause or access settings", async t => {
  const { cfg, pickup, starts, owners } = await pickupFixture(t);
  const slots = () => ({ free: 1, held: false, stopped: new Set<string>() });
  for (const change of [{ agentExecution: undefined }, { allowedUsers: [] }, { paused: { [repo]: {} } }]) {
    schedulePickups({ ...cfg, ...change }, slots(), [pickup]);
    assert.equal(starts.length, 0);
    assert.equal(owners.length, 0);
  }
  schedulePickups(cfg, slots(), [pickup]);
  assert.equal(starts.length, 1);
});

test("#244 an expired grant cannot be refreshed with an unreviewed replacement", async t => {
  const { pickup, planPickup, starts, cfg, issue } = await pickupFixture(t);
  const advance = clock(t);
  planPickup.decision.validUntil = Date.now() + 30000;
  signalPickup(pickup, "webhook");
  const lease = claimPickup(pickup, 1)!;
  advance();
  assert.equal(signalPickup(pickup, "restart"), "expired");
  assert.ok(!startPickup(pickup, lease));
  planPickup.decision.validUntil += 3600000;
  assert.equal(signalPickup(pickup, "retry"), "stale");
  assert.equal(claimPickup(pickup, 1), undefined);
  assert.ok(handoverHeld(cfg, repo, issue.number));
  assert.equal(starts.length, 0);
});

test("#244 a persisted stop or withdrawn label defeats late completion and duplicate delivery", async t => {
  for (const stopped of ["operator", "label"]) {
    const { cfg, issue, pickup, planPickup, starts } = await pickupFixture(t);
    signalPickup(pickup, "poll");
    const lease = claimPickup(pickup, 1)!;
    assert.ok(startPickup(pickup, lease));
    if (stopped === "operator") {
      const dir = stopDir(cfg), file = join(dir, containerName(repo, issue.number) + ".json");
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify({ login: "operator" }));
      assert.ok(!completePickup(pickup, lease, "passed", proof));
      assert.ok(stopPickups(cfg, stopRequests(cfg)));
      unlinkSync(file);
    } else {
      planPickup.labelled = false;
      assert.equal(signalPickup(pickup, "poll"), "stopped");
      planPickup.labelled = true;
    }
    assert.equal(signalPickup(pickup, "webhook"), "stopped");
    assert.equal(pickupView(pickup, "owner")?.reason, "stopped");
    assert.ok(!completePickup(pickup, lease, "passed", proof));
    assert.equal(pickupOccupancy(cfg), 0);
    assert.ok(!legacyIssueGate(cfg, repo, issue.number, lease.execution.session, "retry").allowed);
    assert.equal(starts.length, 1);
  }
});

test("#244 an installation hold takes effect after claim, missing queue suffix cannot recreate the attempt", async t => {
  const { cfg, pickup, issue, starts } = await pickupFixture(t);
  signalPickup(pickup, "webhook");
  const lease = claimPickup(pickup, 1)!;
  writeFileSync(holdFile(cfg), JSON.stringify({ until: new Date(Date.now() + 60000).toISOString() }));
  assert.ok(!startPickup(pickup, lease));
  unlinkSync(holdFile(cfg));
  const root = join(cfg.dataDir, "workbench-sessions");
  const before = new Map(readdirSync(root).map(dir => [dir, readdirSync(join(root, dir)).length]));
  assert.ok(startPickup(pickup, lease));
  const changed = [...before].find(([dir, count]) => readdirSync(join(root, dir)).length > count)!;
  unlinkSync(join(root, changed[0], (changed[1] + 1) + ".json"));
  assert.equal(signalPickup(pickup, "restart"), "unavailable");
  assert.equal(claimPickup(pickup, 1), undefined);
  assert.equal(pickupView(pickup, "owner"), undefined);
  const slots = { free: 2, held: false, stopped: new Set<string>() };
  schedulePickups(cfg, slots, [pickup]);
  assert.equal(slots.free, 0);
  assert.ok(slots.held && handoverHeld(cfg, repo, issue.number));
  assert.equal(starts.length, 1);
});
