import assert from "node:assert/strict";
import { test } from "node:test";
import { policyCommand } from "../admin/policy-cli.ts";
import { adoption, reconcileAdoptions } from "./security-adoption.ts";
import { a, b, repo, adoptionFixture, disclosure } from "./security-adoption-fixture.ts";

test("#167 root can compare and reconcile existing requests but cannot nominate a pin or actor", async t => {
  const f = adoptionFixture(t);
  const first = await f.stage();
  const host = adoption(f.load);
  const run = (...args: string[]) => policyCommand(args, f.load, 0);
  for (const args of [["impact", a], ["history", a], ["reconcile"], ["replay", "a".repeat(36)], ["rechecks", a]])
    await assert.rejects(policyCommand(args, f.load, 123), /maintainer/);
  for (const args of [["reconcile", a], ["history", "../"], ["replay", "../../"], ["reconcile", a, first.commit]])
    await assert.rejects(run(...args), /Invalid/);
  const report = await run("impact", a);
  assert.ok("complete" in report && report.complete);
  assert.deepEqual(await run("reconcile"), { activated: 0, pending: 0, failed: 0, invalidated: 0 });
  const seen = host.review("owner", a, f.revision);
  const request = host.decide("owner", a, f.revision, seen.review!, "approve");
  assert.deepEqual(await run("reconcile"), { activated: 1, pending: 0, failed: 0, invalidated: 0 });
  const events = await run("history", a);
  assert.deepEqual(events, host.history(a));
  const replay = await run("replay", request.correlation!);
  assert.ok("digest" in replay && report.digest === replay.digest);
  assert.deepEqual(await run("rechecks", a), []);
  assert.deepEqual(await run("reconcile"), { activated: 0, pending: 0, failed: 0, invalidated: 0 });
});

test("#167 normal host cycles apply one local request exactly once without starting a release pull", async t => {
  const f = adoptionFixture(t);
  await f.stage();
  const host = adoption(f.load);
  const fail = () => assert.fail("unexpected failure");
  const abort = (): never => { throw new Error("unavailable"); };
  reconcileAdoptions({ ...f.cfg, policySources: undefined }, abort, fail);
  host.decide("owner", a, f.revision, host.review("owner", a, f.revision).review!, "approve");
  let failures = 0;
  reconcileAdoptions(f.cfg, abort, () => { failures++; });
  assert.equal(failures, 1);
  assert.equal(host.review("owner", a, f.revision).status, "pending");
  for (let i = 0; i < 2; i++) reconcileAdoptions(f.cfg, f.load, fail);
  assert.equal(host.review("owner", a, f.revision).status, "active");
  assert.equal(host.history(a).length, 2);
});

test("#167 a queued approval is flagged only on activation and retained for input-bound replay", async t => {
  const f = adoptionFixture(t);
  const first = await f.stage();
  const original = disclosure(first);
  const current = structuredClone(original);
  const host = adoption(f.load, { now: f.now, samples: () => [current], originals: () => [original] });
  const sign = (project: string) => host.decide("owner", project, f.revision,
    host.review("owner", project, f.revision).review!, "approve");
  sign(a);
  sign(b);
  assert.equal(host.apply().activated, 2);
  const old = host.rechecks(a);
  await f.stage({ restricted: true });
  const pending = sign(a);
  assert.deepEqual(host.rechecks(a), old);
  assert.equal(host.apply().activated, 1);
  const changed = host.rechecks(a).filter(e => e.correlation === pending.correlation);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].reason, "policy-changed");
  assert.equal(changed[0].repo, repo);
  assert.notEqual(changed[0].previous, changed[0].revision);
  assert.doesNotMatch(JSON.stringify(changed), /private-/);
  current.inputs.audience = "changed";
  assert.ok(host.replay(pending.correlation!).rows.some(r => r.recheck && r.change === "blocked"));
});

test("#167 the latest release for A cannot downgrade a peer covered by a newer scoped release", async t => {
  const f = adoptionFixture(t);
  const host = adoption(f.load, { now: f.now });
  const activate = (project: string) => {
    const review = host.review("owner", project, f.revision);
    host.decide("owner", project, f.revision, review.review!, "approve");
    assert.equal(host.apply().activated, 1);
  };
  await f.stage();
  activate(a);
  activate(b);
  const shared = await f.stage();
  const newer = await f.stage({ projects: [b], restricted: true });
  activate(b);
  const report = host.impact(a);
  const next = report.rows.find(r => r.repo === repo && r.action === "send")!.proposed;
  assert.deepEqual(next.projects.map(p => p.revision), [shared.commit, newer.commit]);
  assert.equal(next.constraints.maxApprovalMinutes, 30);
  activate(a);
  assert.equal(host.review("owner", b, f.revision).candidate, newer.commit);
});

test("#167 changing release coverage cannot reinstate the same withdrawn project rules", async t => {
  const f = adoptionFixture(t);
  const first = await f.stage();
  const host = adoption(f.load, { now: f.now });
  await f.stage({ noticeOnly: true, notices: [
    { type: "withdraw", project: a, revision: first.commit, effectiveAt: f.now() },
  ] });
  await f.stage({ projects: [a] });
  assert.equal(host.review("owner", a, f.revision).status, "ineligible");
  await f.stage({ projects: [a], restricted: true });
  assert.equal(host.review("owner", a, f.revision).status, "review");
});

test("#167 a fresh B comparison shows A's actual active state after an independent switch", async t => {
  const f = adoptionFixture(t);
  const release = await f.stage();
  const host = adoption(f.load, { now: f.now });
  const decision = host.review("owner", a, f.revision);
  host.decide("owner", a, f.revision, decision.review!, "approve");
  host.apply();
  const row = host.review("owner", b, f.revision).impact!.rows.find(r => r.repo === repo && r.action === "send")!;
  assert.deepEqual(row.before.projects.map(p => p.revision), [release.commit, null]);
  assert.deepEqual(row.proposed.projects.map(p => p.revision), [release.commit, release.commit]);
});

test("#167 missing owners leave a complete host comparison but no project decision", async t => {
  const f = adoptionFixture(t);
  f.draft.memberships = f.draft.memberships.filter(m => m.project !== a || m.role !== "owner");
  const revision = f.publish();
  await f.stage();
  const host = adoption(f.load, { now: f.now });
  assert.ok(host.impact(a).affected.includes(a));
  assert.throws(() => host.review("owner", a, revision));
  assert.throws(() => host.decide("operator", a, revision, "a".repeat(64), "approve"));
  assert.deepEqual(host.history(a), []);
  assert.equal(host.apply().activated, 0);
});
