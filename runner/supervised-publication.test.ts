import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { checkoutTestImage } from "./checkout-sandbox-fixture.ts";
import { checkoutAuthority } from "./checkout-scope.ts";
import { publicationPolicyFixture } from "./publication-authority-fixture.ts";
import { publicationTarget, type PublicationPlan } from "./publication-effects.ts";
import { recordingPublication } from "./publication-receiver.ts";
import { publicationStore } from "./publication-store.ts";
import { reportPolicyFixture } from "./report-authority-fixture.ts";
import { recordingReports } from "./report-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { buildCandidate, boundCandidate } from "./supervised-build.ts";
import { buildFixture, review, solution } from "./supervised-build-fixture.ts";
import { code, edit, spec } from "./supervised-checkout-fixture.ts";
import { completePickup } from "./supervised-pickup.ts";
import { implementationHead, publishCandidate, type PublicationHost } from "./supervised-publication.ts";
import { reportFixtureEvent } from "./supervised-report-event-fixture.ts";
import { publishReport, type ReportHost } from "./supervised-reports.ts";
import { checkSpecification } from "./supervised-specification.ts";
import { pilotGit } from "./workbench-release-sources.ts";

async function fixture(t: TestContext, image?: string) {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await buildFixture(t, image);
  const approved = await checkSpecification(f.checkout, f.lease, review);
  assert.equal(approved.status, "approved");
  const { handling } = f.profile.files.find(p => p.path === code)!.source;
  handling.destinations.push("local-git", "github-branch");
  handling.audiences.push("public");
  const specGrant = f.profile.files.find(p => p.path === spec)!.source.handling;
  specGrant.destinations.push("github-pulls");
  specGrant.audiences.push("public");
  const build = f.advance(f.lease, "build"), { execution } = build;
  const { origin } = checkoutAuthority(f.checkout, build, false)!;
  const plan: PublicationPlan = {
    report: { issue: f.issue, revision: fingerprint("reviewed issue"), audience: "public",
      identities: { check: "checker", build: "builder", accept: "assessor" } },
    baseRef: "main", headRef: "factory/43", rules: fingerprint("reviewed rules"), scan: "candidate",
    at: Math.floor(now / 1000),
  };
  const { receiver, state } = recordingPublication(publicationTarget(origin, plan)!);
  const { controls, policy } = publicationPolicyFixture(f.checkout, build);
  const host: PublicationHost = { checkout: f.checkout, receiver, policy, resolve: () => plan };
  const store = publicationStore(f.cfg, execution);
  const git = (...args: string[]) => pilotGit(f.repository, args).toString().trim();
  return { ...f, host, controls, state, build, plan, store, git };
}

test("#248 no builder claim, stale lease or invented checkout can produce a local or remote publication", async t => {
  const f = await fixture(t);
  const before = f.git("count-objects", "-v");
  for (const lease of [f.lease, f.build, { ...f.build, token: "stale" }]) {
    assert.equal((await publishCandidate(f.host, lease)).status, "held");
    assert.equal(implementationHead(f.host, lease), undefined);
  }
  assert.equal(f.store.read(), undefined);
  assert.equal(f.state.writes.length, 0);
  assert.equal(f.git("count-objects", "-v"), before);
});

const docker = { skip: process.env.FACTORY_DOCKER_TEST !== "1" && "pending Linux verification" };
test("#248 reconcile commit, push, PR creation and rework after lost replies on one implementation branch", docker, async t => {
  const f = await fixture(t, checkoutTestImage());
  const { host, state, build, checkout, plan, git, controls, store } = f;
  const edits = [{ ...edit, content: solution }];
  const candidate = await buildCandidate(checkout, build, () => edits.shift());
  assert.equal(candidate.status, "verified", JSON.stringify(candidate));
  const replay = () => publishCandidate({ ...host }, build);
  const expectHold = async (reason: string, effect?: string) => {
    const result = await replay();
    assert.equal(result.status, "held", JSON.stringify(result));
    assert.equal(result.reason, reason, JSON.stringify(result));
    if (effect) assert.equal(result.effect, effect);
  };
  plan.scan = "history";
  await expectHold("target");
  plan.scan = "candidate";
  controls.blocked = "commit";
  await expectHold("policy", "commit");
  assert.equal(store.read(), undefined);
  controls.blocked = "push";
  let commits = 0;
  host.afterCommit = () => { commits++; throw Error("Lost local reply"); };
  await expectHold("reconcile", "commit");
  assert.equal(commits, 1);
  const pending = store.read()!.value;
  assert.ok(pending.rows[0].intent && !pending.rows[0].observed);
  assert.equal(git("show", pending.head + ":" + code), solution);
  assert.equal(git("rev-parse", pending.head + "^"), f.profile.commit);
  assert.equal(git("rev-parse", pending.head + "^{tree}"), candidate.frozen.tree);
  assert.deepEqual(git("diff-tree", "--no-commit-id", "--name-only", "-r", pending.head), code);
  assert.ok(!completePickup(f.pickup, build, "passed", fingerprint("unconfirmed")));

  await expectHold("policy", "push");
  assert.ok(boundCandidate(checkout, build, pending.head)?.checks.every(c => c.check.revision === pending.head));
  assert.equal(state.head, undefined);
  controls.blocked = undefined;
  state.target.audience = "other";
  await expectHold("target", "push");
  state.target.audience = plan.report.audience;
  state.target.base = "a".repeat(40);
  await expectHold("target", "push");
  state.target.base = f.profile.commit;
  state.head = "f".repeat(40);
  await expectHold("target", "push");
  assert.equal(state.head, "f".repeat(40));
  assert.equal(state.writes.length, 0);
  delete state.head;

  state.loseReply = true;
  state.beforeAccept = e => {
    const intent = store.read()!.value.rows.find(r => r.key === e.key)!;
    assert.equal(intent.intent?.payload, fingerprint(e));
    assert.ok(!intent.observed);
  };
  await expectHold("reconcile", "push");
  assert.equal(state.head, pending.head);
  assert.equal(state.pulls.length, 0);
  controls.blocked = "create";
  await expectHold("policy", "create");
  assert.equal(state.writes.length, 1);
  assert.equal(implementationHead(host, build), undefined);
  controls.blocked = undefined;
  await expectHold("reconcile", "create");
  const first = await replay();
  assert.equal(first.status, "pending", JSON.stringify(first));
  assert.equal(first.tested, false);
  assert.equal(first.pr.head, pending.head);
  assert.equal(first.pr.base, f.profile.commit);
  assert.equal(first.headRef, "factory/43");
  assert.equal(first.baseRef, "main");
  assert.equal(first.observation.change.pr?.head, pending.head);
  assert.equal(first.observation.check.control, "publication");
  assert.equal(first.observation.change.origin.route, "recording");
  assert.deepEqual(first.receipts.map(r => r.reference), [pending.head, ...state.writes.map(w => w.reference)]);
  assert.deepEqual(await replay(), first);
  assert.equal(commits, 1);
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["push", "create"]);
  assert.equal(state.pulls.length, 1);
  assert.match(state.pulls[0].body, /Refs #43/);
  assert.ok(state.pulls[0].body.includes(f.profile.commit + "/features/PROJ-55-roads/spec.md"));
  assert.deepEqual(implementationHead(host, build), first);
  const original = structuredClone(state.pulls[0]);
  state.pulls[0].body = "A human changed this.";
  assert.equal(implementationHead(host, build), undefined);
  await expectHold("reconcile", "create");
  assert.equal(state.pulls[0].body, "A human changed this.");
  state.pulls[0] = original;
  assert.ok(!completePickup(f.pickup, build, "passed", first.reference));
  const target = { ...plan.report, pr: first.pr };
  const report = { origin: first.observation.change.origin, execution: build.execution, pr: first.pr,
    language: "en" as const, stage: "built", sequence: 1, summary: "Road changes are ready for acceptance." };
  const recording = recordingReports(target, "working");
  const reporter: ReportHost = { checkout, receiver: recording.receiver,
    policy: reportPolicyFixture(checkout, build, first.pr).policy, resolve: () => ({ target, plan: report }) };
  const event = reportFixtureEvent(report);
  assert.equal(publishReport(reporter, build, event).status, "held");
  reporter.implementation = host.receiver;
  state.head = "b".repeat(40);
  assert.equal(publishReport(reporter, build, event).status, "held");
  assert.equal(recording.state.writes.length, 0);
  state.head = first.pr.head;
  assert.equal(publishReport(reporter, build, event).status, "published");
  assert.equal(recording.state.label, "accepting");
  assert.ok(recording.state.writes[0].effect.body.includes("https://github.com/off-demo/shared/pull/" + first.pr.number));
  assert.ok(completePickup(f.pickup, build, "passed", first.reference));
  const acceptance = f.advance(build, "accept");
  assert.deepEqual(implementationHead(host, acceptance), first);
  assert.ok(completePickup(f.pickup, acceptance, "rework", fingerprint("reviewed rework")));

  const second = f.advance(acceptance, "build", true);
  const replacement = solution + "\n// Count each connected component once.";
  const changes = [{ ...edit, content: replacement }];
  const rework = await buildCandidate(checkout, second, () => changes.shift());
  assert.equal(rework.status, "verified", JSON.stringify(rework));
  assert.equal(rework.frozen.parent, first.pr.head);
  assert.notEqual(rework.frozen.tree, first.tree);
  plan.report.pr = first.pr;
  const next = publicationPolicyFixture(checkout, second);
  const retry = () => publishCandidate({ ...host, policy: next.policy, afterCommit: undefined }, second);
  delete state.beforeAccept;
  state.loseReply = false;
  next.controls.blocked = "update";
  const stopped = await retry();
  assert.equal(stopped.status, "held", JSON.stringify(stopped));
  assert.equal(stopped.effect, "update");
  assert.equal(implementationHead(host, second), undefined);
  assert.equal(implementationHead(host, acceptance), undefined);
  next.controls.blocked = undefined;
  state.loseReply = true;
  const lost = await retry();
  assert.equal(lost.status, "held");
  assert.equal(lost.reason, "reconcile");
  const updated = await retry();
  assert.equal(updated.status, "pending", JSON.stringify(updated));
  assert.equal(updated.tested, false);
  assert.equal(updated.pr.number, first.pr.number);
  assert.equal(updated.pr.sourceId, first.pr.sourceId);
  assert.notEqual(updated.pr.head, first.pr.head);
  assert.notEqual(updated.reference, first.reference);
  assert.equal(updated.observation.check.revision, updated.pr.head);
  assert.equal(git("rev-parse", updated.pr.head + "^"), first.pr.head);
  assert.equal(git("show", updated.pr.head + ":" + code), replacement);
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["push", "create", "push", "update"]);
  assert.equal(state.pulls.length, 1);
  assert.equal(state.pulls[0].open, true);
  assert.equal(state.head, updated.pr.head);
  assert.equal(state.target.base, f.profile.commit);
  assert.equal(git("remote"), "");
  assert.doesNotMatch(JSON.stringify([state, first, updated, store.read()]), /PRIVATE_|Count two loops|Two components/);
});
