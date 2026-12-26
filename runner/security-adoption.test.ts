import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { adoption } from "./security-adoption.ts";
import { a, b, c, ra, rb, rc, repo, adoptionFixture, disclosure } from "./security-adoption-fixture.ts";
import { publishEvent, readJournal } from "./security-history.ts";
import { digest } from "./security-manifest.ts";
import { localPolicy } from "./security-local.ts";
import type { PolicyAction } from "./security-policy.ts";

async function setup(t: TestContext) {
  const f = adoptionFixture(t);
  const first = await f.stage();
  const sample = disclosure(first);
  const restart = () => adoption(f.load, { now: f.now, samples: () => [sample] });
  const host = restart();
  const review = (project: string, actor = "owner") => host.review(actor, project, f.revision);
  const decide = (project: string, choice: "approve" | "refuse" = "approve", actor = "owner") => {
    const report = review(project, actor);
    assert.equal(report.status, "review");
    assert.ok(report.review);
    return host.decide(actor, project, f.revision, report.review, choice);
  };
  const activate = (project: string) => {
    decide(project);
    assert.equal(host.apply().activated, 1);
    assert.equal(review(project).status, "active");
  };
  const read = (name: string = repo, action: PolicyAction = "send", preview = false, project = name === rb ? b : name === rc ? c : a) => {
    const local = localPolicy(f.load(), { now: f.now });
    const service = workspaceSecurity(f.load, "owner", (scope, op, candidate) => ({
      ...local(scope, op, candidate), ...(scope.repo === sample.repo && op === sample.action &&
        { inputs: sample.inputs, evidence: sample.evidence }),
    }));
    const target = { revision: f.revision, repo: name, project, action };
    return preview ? service.preview(target) : service.resolve(target);
  };
  return { ...f, first, sample, restart, host, review, decide, activate, read };
}

test("#167 signed OFF rollout holds the shared resource, rechecks approvals and preserves independent work", async t => {
  const { host, read, review, activate, stage, first, restart } = await setup(t);
  const unrelated = read(rc);
  const initial = read(repo, "send", true);
  assert.ok(!initial.ready && initial.checks[0].verified);
  assert.ok(review(a).impact!.rows.some(r => r.repo === repo && r.action === "send" && r.change === "permitted"));
  activate(a);
  assert.ok(read(ra).policyReady && !read(rb).policyReady && !read().policyReady);
  activate(b);
  const approved = read();
  assert.equal(approved.policyRevision, initial.policyRevision);
  assert.ok(approved.ready);
  assert.deepEqual(approved.constraints, initial.constraints);

  const second = await stage({ restricted: true, compatibility: "v2" });
  assert.deepEqual(read(), approved);
  const reviewA = review(a);
  assert.equal(reviewA.previous, first.commit);
  assert.equal(reviewA.candidate, second.commit);
  const row = reviewA.impact!.rows.find(r => r.repo === repo && r.action === "send")!;
  assert.ok(row.recheck && row.before.ready && !row.proposed.ready);
  assert.equal(row.change, "blocked");
  assert.equal(row.before.constraints.maxApprovalMinutes, 60);
  assert.equal(row.proposed.constraints.maxApprovalMinutes, 30);
  assert.ok(row.proposed.reasons.includes("excluded-destination"));
  assert.ok(row.proposed.checks.some(check => check.origins.some(o => o.level === "offering")));
  const preview = read(repo, "send", true);
  assert.equal(row.proposed.policyRevision, preview.policyRevision);

  activate(a);
  assert.equal(read(ra).projects[0].revision, second.commit);
  assert.equal(read(rb).projects[0].revision, first.commit);
  assert.ok(read().reasons.includes("incompatible-revisions"));
  assert.deepEqual(read(), read(repo, "send", false, b));
  activate(b);
  const after = read();
  assert.ok(after.policyReady && !after.ready && after.reasons.includes("excluded-destination"));
  assert.ok(after.reasons.includes("unverified"));
  assert.equal(after.policyRevision, preview.policyRevision);
  assert.deepEqual(after.checks, preview.checks);
  assert.deepEqual(after.constraints, preview.constraints);
  assert.deepEqual(read(rc), unrelated);
  assert.deepEqual(host.history(c), []);
  const applied = restart().history(a).filter(entry => entry.outcome === "active");
  assert.equal(applied.length, 2);
  assert.equal(applied[1].predecessor!.commit, first.commit);
  assert.equal(applied[1].candidate.commit, second.commit);
  const replay = restart().replay(applied[1].correlation);
  assert.deepEqual(replay.affected, [a, b]);
  assert.deepEqual(replay.unchanged, [c]);
  assert.ok(replay.rows.some(row => row.repo === repo && row.recheck && row.change === "blocked"));
  assert.doesNotMatch(JSON.stringify(host.history(a)), /private-purpose|private-queue-reference|private-audience|example:disclosure-decisions/);
});

test("#167 one owner's two explicit decisions, refusal and restart reconcile independently", async t => {
  const { host, restart, review, decide, revision, first, stage } = await setup(t);
  const stamp = review(a).review!;
  const accepted = decide(a);
  assert.equal(accepted.status, "pending");
  assert.ok(accepted.correlation);
  assert.equal(host.decide("owner", a, revision, stamp, "approve").correlation, accepted.correlation);
  assert.throws(() => host.decide("owner", a, revision, stamp, "refuse"));
  assert.equal(restart().review("owner", a, revision).correlation, accepted.correlation);
  assert.equal(review(b).status, "review");
  assert.throws(() => host.decide("owner", b, revision, stamp, "approve"));
  assert.equal(decide(b, "refuse").status, "refused");
  assert.equal(restart().apply().activated, 1);
  assert.equal(host.apply().activated, 0);
  assert.equal(review(a).status, "active");
  assert.equal(review(b).status, "refused");
  assert.ok(!review(b).review);
  assert.equal(host.history(a).filter(r => r.outcome === "approved").length, 1);
  assert.equal(host.history(a).filter(r => r.outcome === "active").length, 1);
  assert.equal(host.history(b).filter(r => r.outcome === "refused").length, 1);
  const next = await stage({ restricted: true });
  assert.equal(review(b).status, "review");
  assert.equal(review(b).candidate, next.commit);
  assert.equal(review(a).previous, first.commit);
});

test("#167 losing the owner's grant and linking another project invalidate a pending approval", async t => {
  const { decide, draft, publish, host, revision, read } = await setup(t);
  decide(a);
  draft.memberships = draft.memberships.filter(m => m.project !== a || m.login !== "owner");
  draft.projects.find(p => p.id === c)!.repositories.push(repo);
  assert.notEqual(publish(), revision);
  assert.equal(host.apply().activated, 0);
  assert.ok(!host.history(a).some(e => e.outcome === "active"));
  assert.throws(() => read());
});

test("#167 previous policy is bounded by expiry, mandatory dates and authenticated action-specific withdrawal", async t => {
  const { first, clock, stage, read, activate } = await setup(t);
  activate(a);
  activate(b);
  const due = clock.now + 500;
  const next = await stage({ restricted: true, effectiveAt: due });
  await stage({ noticeOnly: true, notices: [
    { type: "require", project: a, repo, action: "send", revision: next.commit, effectiveAt: due },
  ] });
  clock.now = due - 1;
  assert.ok(read().ready);
  clock.now++;
  assert.ok(read().reasons.includes("update-required"));
  assert.ok(read(ra).policyReady && read(repo, "verify-change").policyReady);
  await stage({ noticeOnly: true, notices: [
    { type: "withdraw", project: a, repo: ra, action: "send", revision: first.commit, effectiveAt: clock.now },
  ] });
  assert.ok(read(ra).reasons.includes("withdrawn"));
  assert.ok(read(ra, "review-access").policyReady && read(rb).policyReady);
  clock.now = first.bundle!.expiresAt;
  assert.ok(read(rb).reasons.includes("expired"));
});

test("#167 a future effective time delays adoption and a later rollback needs fresh review and audit history", async t => {
  const { activate, decide, read, host, review, first, restart, stage, clock } = await setup(t);
  activate(a);
  activate(b);
  const due = clock.now + 5000;
  const next = await stage({ restricted: true, effectiveAt: due });
  decide(a);
  assert.equal(host.apply().activated, 0);
  assert.equal(read(ra).projects[0].revision, first.commit);
  clock.now = due;
  assert.equal(restart().apply().activated, 1);
  activate(b);
  const previous = host.history(b).find(r => r.outcome === "active" && r.candidate.commit === next.commit)!;
  const original = host.replay(previous.correlation);
  const restored = await stage();
  assert.equal(review(b).status, "review");
  assert.equal(read(rb).projects[0].revision, next.commit);
  activate(a);
  activate(b);
  assert.equal(read(rb).projects[0].revision, restored.commit);
  assert.ok(read().constraints.allowedDestinations?.includes("example-public-forum"));
  assert.ok(!read().ready);
  assert.deepEqual(restart().replay(previous.correlation).replay, original.replay);
  assert.deepEqual(host.history(b).filter(r => r.outcome === "active").map(r => r.candidate.commit),
    [first.commit, next.commit, restored.commit]);
});

test("#167 opaque authors require an explicit exemption on every project and the host checks it again at activation", async t => {
  const { load, now, revision } = await setup(t);
  const exempt = new Set([a]);
  const host = adoption(() => {
    const cfg = load();
    cfg.policySources!.service.allowAuthorSignoff = [...exempt];
    return cfg;
  }, { now });
  const strict = host.review("author", b, revision);
  assert.equal(strict.status, "identity-required");
  assert.ok(!strict.review);
  const allowed = host.review("author", a, revision);
  assert.equal(allowed.status, "review");
  assert.throws(() => host.decide("author", b, revision, allowed.review!, "approve"));
  assert.equal(host.decide("author", a, revision, allowed.review!, "approve").status, "pending");
  exempt.delete(a);
  assert.equal(host.apply().activated, 0);
  assert.equal(host.review("author", a, revision).status, "identity-required");
  assert.ok(!host.history(a).some(r => r.outcome === "active"));
});

test("#167 an owner with partial access can approve A without reading shared details or B", async t => {
  const { host, review, decide, read } = await setup(t);
  const limited = review(a, "partial");
  assert.ok(limited.impact?.hidden && limited.impact.complete);
  assert.ok(limited.impact.rows.some(r => r.repo === ra));
  for (const secret of [repo, rb, b, "private-audience", "private-queue-reference", "person-1", "person-2"])
    assert.ok(!JSON.stringify(limited).includes(secret), "private detail in owner review");
  assert.equal(decide(a, "approve", "partial").status, "pending");
  assert.equal(host.apply().activated, 1);
  assert.ok(read(ra).policyReady && !read().policyReady);
  assert.equal(review(b).status, "review");
});

test("#167 competing publications and an interrupted write leave one complete authoritative decision", async t => {
  const { decide, host, restart, cfg, read, root } = await setup(t);
  const empty = readJournal(cfg);
  decide(a);
  const pending = readJournal(cfg);
  assert.equal(pending.events.length, 1);
  assert.throws(() => publishEvent(cfg, empty, pending.events[0]));
  assert.deepEqual(readJournal(cfg), pending);
  const dir = join(root, "policy-adoption");
  const partial = join(dir, ".tmp-interrupted");
  mkdirSync(partial, { mode: 0o700 });
  writeFileSync(join(partial, "event.json"), "{", { mode: 0o600 });
  assert.equal(restart().apply().activated, 1);
  const complete = readJournal(cfg);
  assert.equal(complete.events.length, 2);
  assert.throws(() => publishEvent(cfg, pending, complete.events[1]));
  assert.deepEqual(readJournal(cfg), complete);
  assert.equal(host.apply().activated, 0);
  assert.ok(read(ra).policyReady);
  const event = join(dir, "000000000002", "event.json");
  if (process.platform !== "win32") {
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(event).mode & 0o777, 0o600);
  }
  const unrelated = read(rc);
  const edited = JSON.parse(readFileSync(event, "utf8"));
  edited.event.actor = "other";
  writeFileSync(event, JSON.stringify(edited));
  assert.throws(() => read(ra));
  assert.deepEqual(read(rc), unrelated);
});

test("#167 a corrupted candidate cannot displace a healthy predecessor", async t => {
  const { activate, decide, first, stage, root, read, host } = await setup(t);
  activate(a);
  activate(b);
  const candidate = await stage({ restricted: true });
  decide(a);
  const file = join(root, "policy-cache", digest("service"), candidate.commit + ".json");
  writeFileSync(file, "altered");
  assert.equal(host.apply().activated, 0);
  assert.equal(read(ra).projects[0].revision, first.commit);
  assert.ok(read().ready);
  assert.equal(host.history(a).filter(r => r.outcome === "active").length, 1);
});

test("#167 a reissued release cannot restore a withdrawn payload or downgrade the required baseline", async t => {
  const { activate, review, stage, first, clock, read } = await setup(t);
  activate(a);
  activate(b);
  const next = await stage({ restricted: true, baselineRevision: 2 });
  activate(a);
  activate(b);
  await stage({ noticeOnly: true, notices: [
    { type: "withdraw", project: a, revision: first.commit, effectiveAt: clock.now },
    { type: "require", project: b, revision: next.commit, effectiveAt: clock.now },
  ] });
  const rollback = await stage();
  // Supersede the exact-pin requirement to exercise the baseline check as well.
  clock.now++;
  await stage({ noticeOnly: true, notices: [
    { type: "require", project: b, revision: rollback.commit, effectiveAt: clock.now },
  ] });
  for (const project of [a, b]) {
    assert.equal(review(project).status, "ineligible");
    assert.ok(!review(project).review);
  }
  assert.equal(read(ra).projects[0].revision, next.commit);
  assert.equal(read(rb).projects[0].revision, next.commit);
  assert.ok(!read(rb).policyReady);
});

test("#167 a common report supports two pending owners and replay against the archived map", async t => {
  const { host, read, decide, restart, publish, draft, clock, sample } = await setup(t);
  const report = host.impact(a);
  assert.ok(report.complete);
  const first = decide(a, "approve", "partial");
  decide(b);
  assert.equal(restart().apply().activated, 2);
  assert.ok(read().ready);
  draft.memberships = draft.memberships.filter(m => m.login !== "partial");
  publish();
  clock.now += 86_400_000;
  const replay = restart().replay(first.correlation!);
  assert.deepEqual(replay.replay, report.replay);
  sample.inputs.audience = "changed";
  assert.throws(() => host.replay(first.correlation!));
  sample.inputs.audience = "private-audience";
  assert.deepEqual(host.replay(first.correlation!).replay, replay.replay);
});

test("#167 changed inputs, incomplete material and superseding releases invalidate old consent", async t => {
  const { host, sample, review, stage, revision, decide } = await setup(t);
  const stale = review(a).review!;
  sample.inputs.audience = "";
  assert.equal(review(a).status, "incomplete");
  assert.throws(() => host.decide("owner", a, revision, stale, "approve"));
  sample.inputs.audience = "another-audience";
  assert.throws(() => host.decide("owner", a, revision, stale, "approve"));
  decide(a);
  sample.inputs.audience = "again";
  assert.equal(host.apply().invalidated, 1);
  assert.equal(review(a).status, "review");
  decide(a);
  const pendingB = review(b).review!;
  await stage({ restricted: true });
  assert.equal(host.apply().invalidated, 1);
  assert.throws(() => host.decide("owner", b, revision, pendingB, "approve"));
  assert.ok(!host.history(a).some(r => r.outcome === "active"));
});

test("#167 an A-only release can combine with B's earlier compatible approval on a shared repository", async t => {
  const { activate, read, stage, first } = await setup(t);
  activate(a);
  activate(b);
  assert.ok(read().ready);
  const scoped = await stage({ projects: [a], restricted: true });
  activate(a);
  assert.equal(read(ra).projects[0].revision, scoped.commit);
  assert.equal(read(rb).projects[0].revision, first.commit);
  assert.ok(read(ra).policyReady && read(rb).policyReady);
  const mixed = read();
  assert.ok(mixed.policyReady && !mixed.ready && mixed.reasons.includes("excluded-destination"));
  assert.deepEqual(mixed.constraints.allowedDestinations, ["example-review-space"]);
  assert.equal(mixed.constraints.maxApprovalMinutes, 30);
  assert.deepEqual(mixed, read(repo, "send", false, b));
  const complete = await stage({ restricted: true });
  activate(b);
  assert.ok(!read().policyReady && read().reasons.includes("shared-approval-required"));
  activate(a);
  assert.ok(read().policyReady);
  assert.ok(read().projects.every(p => p.revision === complete.commit));
});
