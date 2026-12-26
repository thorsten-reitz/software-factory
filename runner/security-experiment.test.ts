import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { adoption, reconcileAdoptions } from "./security-adoption.ts";
import { a, b, c, ra, rb, rc, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { localPolicy } from "./security-local.ts";
import type { PolicyAction } from "./security-policy.ts";

function setup(t: TestContext) {
  const f = adoptionFixture(t, { experiments: true });
  const restart = () => adoption(f.load, { now: f.now });
  const host = restart();
  const revision = () => activeWorkspace(f.cfg).revision;
  const review = (id: string) => host.review("owner", id, revision());
  function approveStrict() {
    const { status, review: stamp } = review(b);
    assert.equal(status, "review");
    assert.ok(stamp);
    host.decide("owner", b, revision(), stamp, "approve");
    assert.equal(host.apply().activated, 1);
    assert.equal(review(b).status, "active");
  }
  const read = (name: string, project: string, preview = false, workItem?: string, action: PolicyAction = "send") => {
    const service = workspaceSecurity(f.load, "owner", localPolicy(f.load(), { now: f.now }));
    const target = { revision: revision(), repo: name, project, action, workItem };
    return preview ? service.preview(target) : service.resolve(target);
  };
  return { ...f, restart, host, review, approveStrict, read };
}

test("#174 one signed rule covers two experiments, with no owner request or action approval", async t => {
  const { stage, host, review, read, restart, revision } = setup(t);
  const first = await stage({ automatic: true, restricted: true });
  assert.deepEqual(first.bundle!.approval.projects, []);
  assert.deepEqual(first.bundle!.coverage.targets, []);
  const preview = read(ra, a, true);
  assert.ok(!preview.ready && !read(ra, a).policyReady);
  for (const project of [a, c]) {
    const view = review(project);
    assert.equal(view.status, "automatic-pending");
    assert.ok(!view.review);
    assert.throws(() => host.decide("owner", project, revision, "forged", "approve"));
    assert.deepEqual(host.history(project), []);
  }

  assert.deepEqual(host.apply(), { activated: 2, pending: 0, invalidated: 0, failed: 0 });
  assert.deepEqual(restart().apply(), { activated: 0, pending: 0, invalidated: 0, failed: 0 });
  for (const project of [a, c]) {
    const history = restart().history(project);
    assert.equal(history.length, 1);
    const [event] = history;
    assert.equal(event.outcome, "automatic");
    assert.equal(event.reason, "organisation-rule");
    assert.equal(event.actor, "factory");
    assert.ok(!("review" in event));
    assert.deepEqual(event.rule, { id: "internal", revision: 1 });
    assert.deepEqual(event.mandatoryBaseline, first.bundle!.coverage.mandatoryBaseline);
    assert.equal(event.binding, revision);
    assert.equal(event.candidate.commit, first.commit);
    assert.equal(event.effectiveAt, first.bundle!.effectiveAt);
    assert.equal(event.reviewer, first.bundle!.approval.reviewer);
    assert.deepEqual(restart().replay(event.correlation).replay, event.impact);
    assert.equal(review(project).status, "automatic");
    assert.ok(!review(project).review);
  }
  assert.deepEqual(host.history(b), []);

  const applied = read(ra, a);
  assert.equal(applied.policyRevision, preview.policyRevision);
  assert.deepEqual(applied.checks, preview.checks);
  assert.deepEqual(applied.constraints, preview.constraints);
  assert.deepEqual(applied.constraints.allowedDestinations, ["example-review-space"]);
  assert.deepEqual(applied.checks[0].origins.map(o => o.level), ["organisation", "offering"]);
  assert.ok(applied.policyReady && !applied.ready && applied.reasons.includes("unverified"));
  const inherited = read(ra, a, false, "unlisted-item");
  assert.ok(inherited.policyReady && !inherited.ready);
  assert.deepEqual(inherited.checks, applied.checks);
  assert.deepEqual(inherited.constraints, applied.constraints);
  const exclusive = read(rc, c);
  assert.equal(exclusive.mode, "managed");
  assert.equal(exclusive.constraints.maxApprovalMinutes, 60);
  assert.deepEqual(exclusive.checks[0].origins.map(o => o.level), ["organisation"]);
  const release = read(rc, c, false, undefined, "release");
  assert.ok(release.policyReady && !release.ready);
  assert.ok(release.checks.some(c => c.action === "release" && c.kind === "manual-review" && !c.verified));
});

test("#174 a strict peer holds shared work across baseline updates without delaying exclusive work", async t => {
  const { stage, host, read, review, approveStrict, restart, clock } = setup(t);
  const initial = await stage({ automatic: true });
  await stage({ projects: [b], restricted: true });
  assert.equal(host.apply().activated, 2);
  assert.equal(review(b).status, "review");
  assert.ok(read(ra, a).policyReady && !read(rb, b).policyReady && !read(repo, a).policyReady);
  approveStrict();
  assert.ok(read(repo, a).policyReady);
  assert.equal(read(ra, a).constraints.maxApprovalMinutes, 60);
  assert.equal(read(repo, a).constraints.maxApprovalMinutes, 30);
  assert.deepEqual(read(repo, a), read(repo, b));

  const due = clock.now + 1000;
  const update = await stage({ automatic: true, baselineRevision: 2, effectiveAt: due });
  assert.equal(host.apply().activated, 0);
  assert.equal(read(ra, a).projects[0].revision, initial.commit);
  assert.ok(read(repo, a).policyReady);
  clock.now = due;
  assert.equal(restart().apply().activated, 2);
  assert.equal(read(ra, a).projects[0].revision, update.commit);
  assert.equal(read(rc, c).projects[0].revision, update.commit);
  assert.ok(read(ra, a).policyReady && read(rb, b).policyReady);
  assert.ok(read(repo, b).reasons.includes("incompatible-baselines"));
  assert.deepEqual(read(repo, a), read(repo, b));

  await stage({ projects: [b], restricted: true, baselineRevision: 2 });
  assert.equal(host.apply().activated, 0);
  assert.ok(!read(repo, a).policyReady);
  approveStrict();
  assert.ok(read(repo, a).policyReady);
  assert.equal(read(repo, a).constraints.maxApprovalMinutes, 30);
  assert.deepEqual(host.history(b).map(e => e.outcome), ["approved", "active", "approved", "active"]);
  for (const project of [a, c]) {
    const history = host.history(project);
    assert.deepEqual(history.map(e => e.outcome), ["automatic", "automatic"]);
    assert.equal(history[1].predecessor?.commit, initial.commit);
    for (const event of history) {
      assert.equal(event.outcome, "automatic");
      assert.deepEqual(restart().replay(event.correlation).replay, event.impact);
    }
  }
});

test("#174 an existing template applies at setup, then binds the added repository and item limits", async t => {
  const { stage, host, read, draft, publish, restart, review } = setup(t);
  const later = draft.projects.find(p => p.id === c)!;
  draft.projects = draft.projects.filter(p => p !== later);
  draft.memberships = draft.memberships.filter(m => m.project !== c);
  publish();
  const first = await stage({ automatic: true, workItem: "restricted-item" });
  assert.equal(host.apply().activated, 1);
  const before = host.history(a)[0];
  later.repositories = [];
  draft.projects.push(later);
  draft.memberships.push({ project: c, login: "owner", role: "owner" });
  const setupBinding = publish();
  assert.equal(restart().apply().activated, 2);
  assert.equal(review(c).status, "automatic");
  assert.throws(() => read(rc, c));

  later.repositories.push(rc);
  const binding = publish();
  assert.ok(!read(rc, c).policyReady);
  assert.equal(restart().apply().activated, 2);
  const [atSetup, decision] = host.history(c);
  assert.equal(atSetup.binding, setupBinding);
  assert.equal(atSetup.candidate.commit, first.commit);
  assert.equal(atSetup.outcome, "automatic");
  assert.deepEqual(restart().replay(atSetup.correlation).replay, atSetup.impact);
  assert.equal(decision.binding, binding);
  assert.equal(decision.candidate.commit, first.commit);
  assert.equal(read(rc, c).constraints.maxApprovalMinutes, 60);
  const limited = read(rc, c, false, "restricted-item");
  assert.ok(limited.policyReady);
  assert.equal(limited.constraints.maxApprovalMinutes, 30);
  assert.deepEqual(limited.checks[0].origins.map(o => o.level), ["organisation", "work-item"]);
  assert.equal(before.outcome, "automatic");
  assert.deepEqual(restart().replay(before.correlation).replay, before.impact);
});

test("#174 a label cannot grant eligibility and a declared experiment cannot bypass an explicit assignment", async t => {
  const { stage, draft, publish, host, review, read } = setup(t);
  const facts = draft.projects.find(p => p.id === a)!.policyFacts!;
  const strict = draft.projects.find(p => p.id === b)!;
  strict.name = "Experiment";
  strict.policyFacts = { ...facts };
  const unclassified = draft.projects.find(p => p.id === a)!;
  unclassified.name = "Eligible experiment";
  delete unclassified.policyFacts;
  draft.memberships = draft.memberships.filter(m => m.project !== c);
  publish();
  await stage({ automatic: true });
  await stage({ projects: [b] });
  assert.equal(host.apply().activated, 0);
  for (const id of [a, b, c]) assert.deepEqual(host.history(id), []);
  assert.ok(!read(ra, a).policyReady && !read(rb, b).policyReady);
  assert.equal(review(b).status, "review");
});

test("#174 promotion to customer work stops automatic use immediately and preserves the earlier decision", async t => {
  const { stage, draft, publish, host, read, restart } = setup(t);
  await stage({ automatic: true });
  assert.equal(host.apply().activated, 2);
  const approved = host.history(c)[0];
  draft.projects.find(p => p.id === c)!.policyFacts!.customerObligations = true;
  publish();
  const held = read(rc, c);
  assert.equal(held.mode, "managed");
  assert.ok(!held.policyReady);
  assert.equal(restart().apply().activated, 1);
  assert.ok(!read(rc, c).policyReady && read(ra, a).policyReady);
  assert.deepEqual(host.history(c), [approved]);
  assert.equal(approved.outcome, "automatic");
  assert.deepEqual(restart().replay(approved.correlation).replay, approved.impact);
  // Deleting the declaration must not put previously managed work on FOSS.
  delete draft.projects.find(p => p.id === c)!.policyFacts;
  publish();
  assert.equal(read(rc, c).mode, "managed");
  assert.ok(!read(rc, c).policyReady);
});

test("#174 an updated organisation rule can narrow eligibility before the next cycle", async t => {
  const { stage, draft, publish, host, read } = setup(t);
  draft.projects.find(p => p.id === a)!.policyFacts!.data = "synthetic";
  publish();
  await stage({ automatic: true });
  assert.equal(host.apply().activated, 2);
  const next = await stage({ automatic: true, ruleRevision: 2, allowedData: ["synthetic"] });
  assert.ok(!read(rc, c).policyReady);
  assert.equal(host.apply().activated, 1);
  assert.equal(read(ra, a).projects[0].revision, next.commit);
  assert.ok(!read(rc, c).policyReady);
  assert.equal(host.history(c).length, 1);
});

test("#174 an effective notice holds affected activity without inventing an owner request", async t => {
  const { stage, host, read, now, clock, review } = setup(t);
  const first = await stage({ automatic: true });
  await stage({ projects: [b] });
  assert.equal(host.apply().activated, 2);
  const due = now() + 1000;
  await stage({ automatic: true, noticeOnly: true, notices: [
    { type: "require", revision: "f".repeat(40), project: "*", action: "send", effectiveAt: due },
  ] });
  assert.ok(read(ra, a).policyReady);
  clock.now = due;
  assert.ok(read(ra, a).reasons.includes("update-required"));
  assert.ok(read(rc, c).reasons.includes("update-required"));
  assert.ok(!read(rb, b).reasons.includes("update-required"));
  assert.ok(read(ra, a, false, undefined, "verify-change").policyReady);
  await stage({ automatic: true, noticeOnly: true, notices: [
    { type: "withdraw", revision: first.commit, project: "*", effectiveAt: now() },
  ] });
  assert.ok(read(rc, c).reasons.includes("withdrawn"));
  assert.equal(review(a).status, "automatic-blocked");
  assert.equal(host.apply().activated, 0);
  assert.equal(host.history(c).length, 1);
});

test("#174 expiry, independent approval, immutable rules and missing assignments fail closed", async t => {
  const f = setup(t);
  const expiresAt = f.now() + 1000;
  await f.stage({ automatic: true, expiresAt });
  f.host.apply();
  f.clock.now = expiresAt;
  assert.ok(f.read(rc, c).reasons.includes("expired"));
  assert.equal(f.review(c).status, "automatic-blocked");
  assert.equal(f.host.apply().activated, 0);
  await assert.rejects(f.stage({ automatic: true, allowedData: ["internal"] }), /refresh failed/);
  assert.ok(!f.read(rc, c).policyReady);
  const unsigned = setup(t);
  await assert.rejects(unsigned.stage({ automatic: true, author: "same", reviewer: "SAME" }), /refresh failed/);
  assert.equal(unsigned.host.apply().activated, 0);
  assert.ok(!unsigned.read(rc, c).policyReady);
  const missing = setup(t);
  await missing.stage({ automatic: true });
  missing.draft.offerings.push({ id: "undistributed", name: "Undistributed" });
  missing.draft.projects.find(p => p.id === a)!.offerings.push("undistributed");
  missing.publish();
  const result = missing.host.apply();
  assert.equal(result.activated, 1);
  assert.equal(missing.review(a).status, "automatic-blocked");
  assert.ok(!missing.read(ra, a).policyReady && missing.read(rc, c).policyReady);
});

test("#174 ordinary internal data is allowed, customer, sensitive and production facts cannot qualify", async t => {
  const f = setup(t);
  await f.stage({ automatic: true });
  const project = f.draft.projects.find(p => p.id === c)!;
  const original = project.policyFacts!;
  for (const facts of [
    { production: true }, { data: "sensitive" }, { data: "customer" }, { requiresProfile: true },
    { kind: "standard" }, { customerObligations: true },
  ] as const) {
    project.policyFacts = { ...original, ...facts };
    f.publish();
    f.host.apply();
    assert.equal(f.review(c).status, "owner-required");
    assert.ok(!f.read(rc, c).policyReady);
    assert.deepEqual(f.host.history(c), []);
  }
  for (const change of [{ data: "internal " }, { production: undefined }, { customerObligations: "false" }, { eligible: true }]) {
    project.policyFacts = Object.assign({}, original, change);
    assert.throws(f.publish, /policyFacts/);
  }
});

test("#174 unrelated offering edits cannot restore a withdrawn experiment baseline", async t => {
  const f = setup(t);
  const first = await f.stage({ automatic: true });
  f.host.apply();
  await f.stage({ automatic: true, noticeOnly: true, notices: [
    { type: "withdraw", revision: first.commit, project: "*", effectiveAt: f.now() },
  ] });
  await f.stage({ automatic: true, restricted: true });
  assert.equal(f.host.apply().activated, 1);
  assert.ok(f.read(ra, a).policyReady);
  assert.ok(f.read(rc, c).reasons.includes("withdrawn"));
  assert.equal(f.host.history(c).length, 1);
});

test("#174 an unknown strict item stays held without preventing either independent activation", async t => {
  const f = setup(t);
  await f.stage({ automatic: true, workItem: "limited" });
  await f.stage({ projects: [b] });
  assert.equal(f.host.apply().activated, 2);
  f.approveStrict();
  assert.ok(f.read(rb, b).policyReady && f.read(ra, a).policyReady);
  assert.ok(f.read(repo, a).policyReady);
  assert.ok(!f.read(repo, a, false, "limited").policyReady);
  assert.ok(!f.read(repo, b, false, "limited").policyReady);
  assert.equal(f.read(ra, a, false, "limited").constraints.maxApprovalMinutes, 30);
  await f.stage({ automatic: true, workItem: "new-item" });
  const samples = () => [{
    repo: ra, action: "send" as const, workItem: "new-item", queued: "q",
    inputs: { provider: "example-assistant", destination: "example-review-space", audience: "example",
      sourceRevision: "a".repeat(40), payloadDigest: "b".repeat(64) },
  }];
  const next = adoption(f.load, { now: f.now, samples });
  assert.equal(next.apply().activated, 2);
  assert.equal(next.rechecks(a).length, 1);
  assert.deepEqual(next.rechecks(c), []);
  assert.ok(!f.read(repo, a, false, "new-item").policyReady);
});

test("#174 installation defaults apply only without an organisation mandate or earlier adoption", async t => {
  const f = setup(t);
  const unmanaged = (mode: "foss" | "off") => () => {
    const cfg = f.load();
    delete cfg.policySources;
    cfg.securityProfiles!.mode = mode;
    return cfg;
  };
  const result = (mode: "foss" | "off", project = c, name = rc) => {
    const load = unmanaged(mode);
    return workspaceSecurity(load, "owner", localPolicy(load(), { now: f.now })).resolve({
      revision: activeWorkspace(load()).revision, repo: name, project, action: "send", workItem: "new-item",
    });
  };
  for (const mode of ["foss", "off"] as const) {
    assert.equal(result(mode).mode, mode);
    assert.equal(result(mode, a, ra).mode, "managed");
    assert.equal(adoption(unmanaged(mode)).baselines(f.revision, [c]).size, 0);
  }
  assert.equal(f.read(rc, c).mode, "managed");
  assert.ok(!f.read(rc, c).policyReady);
  await f.stage({ automatic: true });
  reconcileAdoptions(f.cfg, f.load, () => assert.fail("unexpected failure"));
  assert.ok(f.read(rc, c).policyReady);
  for (const mode of ["foss", "off"] as const) {
    assert.equal(result(mode).mode, "managed");
    assert.ok(!result(mode).policyReady);
  }
  delete f.draft.projects.find(p => p.id === c)!.policyFacts;
  f.publish();
  assert.equal(result("foss").mode, "managed");
  assert.ok(!result("foss").policyReady);
});
