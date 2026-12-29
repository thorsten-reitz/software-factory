import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { acceptanceFeedback, acceptanceStore } from "./acceptance-store.ts";
import { publicationChecks } from "./check-build.ts";
import { checkoutTestImage } from "./checkout-sandbox-fixture.ts";
import { checkoutAuthority } from "./checkout-scope.ts";
import { canary, recordRoadCI, rehearseHandover } from "./off-journey-engineering-fixture.ts";
import { acceptanceHistory } from "./pr-acceptance-history.ts";
import { observeMerge } from "./pr-merge.ts";
import { mergeFixture } from "./pr-merge-fixture.ts";
import { readReviews } from "./pr-reviews.ts";
import { reviewFixture } from "./pr-reviews-fixture.ts";
import { readPrEvidence } from "./pr-evidence.ts";
import { recordingPrSource } from "./pr-recording.ts";
import { publicationPolicyFixture } from "./publication-authority-fixture.ts";
import { publicationTarget, type PublicationPlan } from "./publication-effects.ts";
import { recordingPublication } from "./publication-receiver.ts";
import { publicationStore } from "./publication-store.ts";
import { reportPolicyFixture } from "./report-authority-fixture.ts";
import { recordingReports } from "./report-receiver.ts";
import { comparison, impactFixture, prediction } from "./review-reports-fixture.ts";
import { reviewSummary } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { verifyImplementation } from "./supervised-acceptance.ts";
import { buildCandidate, boundCandidate } from "./supervised-build.ts";
import { brief, buildFixture, criterion, review, solution } from "./supervised-build-fixture.ts";
import { code, edit, model, spec } from "./supervised-checkout-fixture.ts";
import type { BeforeHandover } from "./supervised-pickup-fixture.ts";
import { completePickup, currentAcceptance, pickupView, signalPickup } from "./supervised-pickup.ts";
import { implementationHead, publishCandidate, reconcilePublication, type PublicationHost } from "./supervised-publication.ts";
import { executionEffects } from "./supervised-reconciliation.ts";
import { reportFixtureEvent } from "./supervised-report-event-fixture.ts";
import { continueReport, publishReport, type ReportHost } from "./supervised-reports.ts";
import { acceptanceScenarios, builderInput, checkSpecification } from "./supervised-specification.ts";
import { pilotGit } from "./workbench-release-sources.ts";

async function fixture(t: TestContext, image?: string, beforeHandover?: BeforeHandover) {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await buildFixture(t, image, beforeHandover);
  f.cfg.maxReworks = 1;
  const approved = await checkSpecification(f.checkout, f.lease, input => ({
    ...review(input), ...(beforeHandover && { impacts:[prediction] }),
  }));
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
  f.pickup.implementation = receiver;
  const { controls, policy } = publicationPolicyFixture(f.checkout, build);
  const host: PublicationHost = { checkout: f.checkout, receiver, policy, resolve: () => plan };
  const store = publicationStore(f.cfg, execution);
  const git = (...args: string[]) => pilotGit(f.repository, args).toString().trim();
  function accept(previous: typeof build, publication: string) {
    return f.advance(previous, "accept", false, { identity: "assessor", publication,
      checked: approved.reference, image: image!, timeoutMs: 15000 });
  }
  function reporter(lease: typeof build, pr: NonNullable<typeof plan.report.pr>) {
    const target = { ...plan.report, pr };
    const remote = recordingReports(target, lease.execution.phase === "build" ? "working" : "accepting");
    const journal = acceptanceStore(f.cfg, lease.execution);
    const record = journal.read()?.value;
    const report = { origin, execution: lease.execution, pr, language: "en" as const,
      stage: record?.stage ?? "built", sequence: 1, summary: "Road changes are ready for acceptance.",
      ...(record && acceptanceFeedback(record, "en")) };
    const event = reportFixtureEvent(report);
    const service: ReportHost = { checkout: f.checkout, receiver: remote.receiver, implementation: receiver,
      policy: reportPolicyFixture(f.checkout, lease, pr).policy, resolve: () => ({ target, plan: report }) };
    return { ...remote, report, event, service, send: () => publishReport(service, lease, event) };
  }
  return { ...f, host, controls, state, build, plan, store, git, accept, reporter };
}

// This implementation passes both developer examples on acyclic roads.
// Endpoints alone cannot establish connectivity when roads form cycles.
const incomplete = "module.exports = edges => Math.max(1, new Set(edges.flat()).size - edges.length);";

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
test("#248 reconcile commit, push, PR creation and #249 independent rework on one PR in the #252 OFF journey", docker, async t => {
  const { startOffJourney } = await import("./off-journey-fixture.ts");
  const journey = await startOffJourney(t);
  assert.equal(journey.criterion, criterion);
  const f = await fixture(t, checkoutTestImage(), rehearseHandover);
  const { host, state, build, checkout, plan, git, controls, store } = f;
  assert.ok(git("show", f.profile.commit + ":" + spec).split("\n").includes(journey.criterion));
  const links = f.links();
  assert.deepEqual(links.map(link => link.issue), [f.issue]);
  assert.deepEqual(f.received, [f.publication]);
  const edits = [model, { ...edit, content: incomplete }];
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
  assert.equal(git("show", pending.head + ":" + code), incomplete);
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
  // #251 observes the lost push in isolation. A normal retry may only
  // propose creating the PR after this prefix has been proved again.
  const inspect = () => executionEffects(f.cfg, build.execution);
  const uncertain = inspect();
  assert.equal(uncertain.publication?.state, "unknown");
  assert.equal(uncertain.publication?.lastConfirmed, "commit");
  controls.blocked = "push";
  assert.equal((await reconcilePublication(host, build)).status, "held");
  assert.deepEqual(inspect(), uncertain);
  controls.blocked = undefined;
  assert.equal((await reconcilePublication(host, build)).status, "held");
  const prefix = inspect();
  assert.equal(prefix.publication?.lastConfirmed, "push");
  assert.equal(prefix.publication?.state, "proposed");
  assert.ok(prefix.held && !prefix.uncertain);
  assert.equal((await reconcilePublication(host, build)).status, "held");
  assert.deepEqual(inspect(), prefix);
  assert.deepEqual([commits, state.writes.length, state.pulls.length], [1, 1, 0]);
  controls.blocked = "create";
  await expectHold("policy", "create");
  assert.equal(state.writes.length, 1);
  assert.equal(implementationHead(host, build), undefined);
  controls.blocked = undefined;
  await expectHold("reconcile", "create");
  const first = await reconcilePublication(host, build);
  assert.equal(inspect().publication?.state, "observed");
  assert.equal(inspect().held, false);
  assert.equal(first.status, "pending", JSON.stringify(first));
  assert.equal(first.tested, false);
  assert.equal(first.pr.head, pending.head);
  assert.equal(first.pr.base, f.profile.commit);
  assert.equal(first.headRef, "factory/43");
  assert.equal(first.baseRef, "main");
  assert.equal(first.observation.change.pr?.head, pending.head);
  assert.equal(first.observation.check.control, "publication");
  assert.equal(first.observation.change.origin.route, "recording");
  assert.deepEqual(publicationChecks(f.cfg, first.observation.change.origin, store.read()!.value),
    [first.observation, ...boundCandidate(checkout, build, first.pr.head)!.checks]);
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
  const impacts = impactFixture(f.cfg,first.observation.change,recordingPrSource(f.pickup,{
    inventory:() => ({ requirements:fingerprint("pending"),ci:[],rows:[] }),
    permitted:() => true,visible:() => true,decide:() => undefined,
  }));
  const builtReview = comparison(code);
  impacts.approve("specification",[prediction]);
  impacts.approve("build",builtReview);
  reporter.impacts = impacts.archive;
  const reported = publishReport(reporter,build,{ ...event,review:builtReview });
  assert.equal(reported.status,"published");
  assert.equal(reported.impacts,"recorded");
  assert.equal(publishReport(reporter,build,{ ...event,review:{ format:"unknown" } }).impacts,"unsupported");
  assert.doesNotMatch(JSON.stringify(recording.state.writes),/road-import|undirected|two-roads/);
  assert.equal(recording.state.label, "accepting");
  assert.ok(recording.state.writes[0].effect.body.includes("https://github.com/off-demo/shared/pull/" + first.pr.number));
  assert.ok(completePickup(f.pickup, build, "passed", first.reference));
  const acceptance = f.accept(build, first.reference);
  assert.deepEqual(implementationHead(host, acceptance), first);
  assert.notEqual(acceptance.execution.session, build.execution.session);
  assert.ok(!completePickup(f.pickup, acceptance, "passed", fingerprint("builder claimed success")));
  assert.equal((await verifyImplementation(checkout, build)).status, "held");
  state.head = "f".repeat(40);
  assert.equal((await verifyImplementation(checkout, acceptance)).status, "held");
  state.head = first.pr.head;
  const rejected = await verifyImplementation(checkout, acceptance);
  assert.equal(rejected.status, "rework", JSON.stringify(rejected));
  assert.equal(rejected.remaining, 0);
  assert.equal(rejected.observations[0].check.producer, "assessor");
  assert.equal(rejected.observations[0].raw, "mismatch");
  const feedback = f.reporter(acceptance, first.pr);
  assert.deepEqual(acceptanceScenarios(checkout,acceptance)?.impacts,[prediction]);
  const counterexample = comparison(code,true);
  impacts.approve("acceptance",counterexample);
  feedback.service.impacts = impacts.archive;
  const sendFeedback = () => publishReport(feedback.service,acceptance,{ ...feedback.event,review:counterexample });
  const forged = { ...feedback.report, stage: "accepted", summary: "Builder claims success." };
  assert.equal(publishReport({ ...feedback.service, resolve: () => ({ target: feedback.state.target, plan: forged }) },
    acceptance, reportFixtureEvent(forged)).status, "held");
  assert.equal(feedback.state.writes.length, 0);
  feedback.state.loseReply = true;
  assert.equal(sendFeedback().status, "uncertain");
  assert.ok(!completePickup(f.pickup, acceptance, "rework", rejected.reference));
  feedback.state.loseReply = false;
  assert.deepEqual(await verifyImplementation(checkout, acceptance), rejected);
  assert.equal(sendFeedback().impacts,"recorded");
  assert.equal(sendFeedback().impacts,"replayed");
  assert.deepEqual(feedback.state.writes.map(w => w.effect.kind), ["comment", "label"]);
  assert.match(feedback.state.writes[0].effect.body, /AC-1 requires rework/);
  assert.ok(completePickup(f.pickup, acceptance, "rework", rejected.reference));
  assert.equal(currentAcceptance(f.pickup)?.stage, "rework");
  const impact = reviewSummary(impacts.read()!)!.findings[0];
  assert.equal(impact.expectation,"anticipated");
  assert.equal(impact.verification,"contradicted");

  const second = f.advance(acceptance, "build", true);
  assert.equal(currentAcceptance(f.pickup), undefined);
  assert.equal(acceptanceScenarios(checkout, second), undefined);
  const followUp = builderInput(checkoutAuthority(checkout, second, false)!)!.content;
  assert.doesNotMatch(JSON.stringify([followUp, feedback.state, rejected]), /PRIVATE_|Count two loops|Two components|\[3,1\]/);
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
  const built = f.reporter(second, updated.pr);
  assert.equal(built.send().status, "published");
  assert.ok(completePickup(f.pickup, second, "passed", updated.reference));
  const independent = f.accept(second, updated.reference);
  const scenario = acceptanceScenarios(checkout, independent)!.scenarios[0];
  const accepted = await verifyImplementation(checkout, independent);
  assert.equal(accepted.status, "accepted", JSON.stringify(accepted));
  assert.equal(accepted.tested, false);
  assert.equal(accepted.observations[0].check.revision, updated.pr.head);
  assert.notEqual(accepted.reference, rejected.reference);
  const verified = f.reporter(independent, updated.pr);
  assert.equal(verified.send().status, "published");
  state.head = first.pr.head;
  assert.ok(!completePickup(f.pickup, independent, "passed", accepted.reference));
  state.head = updated.pr.head;
  assert.ok(completePickup(f.pickup, independent, "passed", accepted.reference));
  assert.equal(currentAcceptance(f.pickup)?.reference, accepted.reference);
  const retained = () => acceptanceHistory(f.cfg, updated.observation.change.origin,
    publicationStore(f.cfg,second.execution).read()!.value, "owner", () => true);
  const attempts = retained()!;
  assert.deepEqual(attempts.map(a => [a.actor,a.result,a.head,a.rework]), [
    ["builder","built",first.pr.head,0], ["assessor","rework",first.pr.head,0],
    ["builder","built",updated.pr.head,1], ["assessor","accepted",updated.pr.head,1],
  ]);
  assert.equal(new Set(attempts.map(a => a.session)).size,4);
  assert.deepEqual(attempts[1].references,rejected.observations.map(fingerprint));
  assert.deepEqual(attempts[3].references,accepted.observations.map(fingerprint));
  assert.doesNotMatch(JSON.stringify(attempts), /PRIVATE_|Count two loops|Two components/);
  // Continue the same PR through the external decisions. These recorded
  // API reads must never change the publication or the runner's timeline.
  const change = updated.observation.change, scope = fingerprint([change,attempts[3].references]);
  const formal = reviewFixture(change);
  const firstReview = await readReviews(change,formal.roster,undefined,formal.get,scope);
  assert.equal(firstReview.decisions[0].head,attempts[3].head);
  formal.dismiss(formal.reviews[0]);
  const dismissed = await readReviews(change,formal.roster,firstReview,formal.get,scope);
  assert.equal(dismissed.renewals[0].reason,"dismissed");
  formal.reviews.push(formal.review(2,"APPROVED"));
  const merged = mergeFixture(change);
  formal.responses.set(formal.path,merged.pull);
  const finalReview = await readReviews(change,formal.roster,dismissed,formal.get,scope);
  assert.deepEqual(finalReview.decisions.map(d => d.state),["dismissed","current"]);
  const landed = await observeMerge(change,updated.baseRef,merged.get);
  assert.equal(landed.state,"merged");
  assert.equal(landed.head,finalReview.decisions[1].head);
  assert.equal(landed.commit,merged.commit);
  const source = recordingPrSource(f.pickup, {
    inventory: () => ({ requirements: fingerprint("pending CI"), ci: [], rows: [] }),
    permitted: () => true, visible: () => true, decide: () => undefined,
  });
  const targetPR = { ...updated.pr, pr: updated.pr.number };
  const evidence = () => readPrEvidence(source, "owner", targetPR);
  const observed = evidence()!;
  assert.equal(observed.route, "recording");
  assert.equal(observed.tested, false);
  assert.equal(observed.head, updated.pr.head);
  assert.equal(observed.delivery?.id, f.delivery.id);
  assert.deepEqual(observed.checks.map(c => c.kind), ["effect", "secret-scan", "test", "acceptance"]);
  assert.ok(observed.checks.every(c => c.result === "success"));
  assert.doesNotMatch(JSON.stringify(observed), /PRIVATE|two loops|Two components/);
  assert.equal(pickupView(f.pickup, "owner")?.acceptance?.stage, "accepted");

  // #212 Product, Delivery, Domain correctness. Follow the agreed AC-1
  // through rework to the assessor's comparison on the exact second head.
  assert.equal(scenario.criterion, "AC-1");
  assert.deepEqual(scenario.probe, { path: code, edges: [[1, 2], [2, 3], [3, 1], [4, 5], [5, 6], [6, 4]], expected: 2 });
  for (const [lease, pr, decision, raw] of [
    [acceptance, first, rejected, "mismatch"], [independent, updated, accepted, "matched"],
  ] as const) {
    const record = acceptanceStore(f.cfg, lease.execution).read()!.value;
    assert.equal(record.publication, pr.reference);
    assert.deepEqual(record.examples, [
      { criterion: "AC-1", scenario: fingerprint(scenario), observation: decision.observations[0] },
    ]);
    assert.equal(record.examples[0].observation.raw, raw);
  }
  assert.deepEqual(f.starts, [f.lease, build, acceptance, second, independent].map(l => l.execution));
  const ci = recordRoadCI(f.pickup, updated.pr, independent.execution);
  const history = ci.history();
  assert.deepEqual(f.events, [{ request: updated.observation.change.origin.handover,
    payload: fingerprint(f.publication), issue: f.issue }]);
  assert.ok(history.every(row => row.route === "recording" && row.handover === f.events[0].request &&
    row.specification === links[0].pin));
  for (const original of [first.observation, rejected.observations[0], updated.observation, accepted.observations[0]]) {
    const row = history.find(r => r.reference === fingerprint(original))!;
    assert.equal(row.head, original.check.revision);
    assert.equal(row.attempt, fingerprint(original.check.execution.attempt));
    assert.equal(row.state, row.head === updated.pr.head ? "success" : "stale");
  }
  assert.deepEqual(history.filter(r => r.kind === "check" && r.state === "success").map(r => r.head), [updated.pr.head]);
  await journey.inspect(f.cfg, ci.source, f.issue.number, updated.pr);

  // The model stores no raw prompt. Compare the entire received byte
  // string by size and digest against the permitted brief, then inspect
  // every recorded issue, push, PR and report (including failed attempts).
  assert.deepEqual(f.receiver.receipts().map(({ bytes, digest }) => ({ bytes, digest })),
    [{ bytes: Buffer.byteLength(brief), digest: digest(brief) }]);
  const reports = [recording, feedback, built, verified].map(r => r.state.writes);
  assert.ok(reports.every(writes => writes.length > 0));
  assert.ok(!JSON.stringify([brief, f.received, state.writes, state.pulls, reports, ci.evidence(), history]).includes(canary));
  assert.equal(state.pulls[0].open, true);
  state.head = first.pr.head;
  assert.equal(ci.evidence(), undefined);
  assert.deepEqual(ci.history(), []);
  assert.equal(currentAcceptance(f.pickup), undefined);
  assert.equal(evidence(), undefined);
  assert.equal(pickupView(f.pickup, "owner")?.acceptance?.stage, "held");
  assert.equal(pickupView(f.pickup, "owner")?.reason, "stale");
  state.head = updated.pr.head;
  f.pickup.handover.resolve()!.head = "f".repeat(40);
  assert.equal(currentAcceptance(f.pickup), undefined);
  f.pickup.handover.resolve()!.head = f.profile.commit;
  f.review("off-portal", "failed");
  assert.equal(retained(),undefined);
  assert.equal(currentAcceptance(f.pickup), undefined);
  assert.equal(evidence(), undefined);
  assert.equal(ci.evidence(), undefined);
  assert.equal(git("remote"), "");
  assert.doesNotMatch(JSON.stringify([state, first, updated, store.read()]), /PRIVATE_|Count two loops|Two components/);
});

test("#249 pause for a human answer and stop at unresolved when rework is exhausted", docker, async t => {
  const f = await fixture(t, checkoutTestImage());
  const { checkout, pickup, build, host } = f;
  f.cfg.maxReworks = 0;
  const edits = [{ ...edit, content: incomplete }];
  assert.equal((await buildCandidate(checkout, build, () => edits.shift())).status, "verified");
  const first = await publishCandidate(host, build);
  assert.equal(first.status, "pending", JSON.stringify(first));
  assert.equal(f.reporter(build, first.pr).send().status, "published");
  assert.ok(completePickup(pickup, build, "passed", first.reference));
  const owner = f.accept(build, first.reference);
  const { state, service, report } = f.reporter(owner, first.pr);
  const question = { ...report, stage: "question", summary: "Confirm the required connectivity.",
    question: "Should disconnected roads count separately?" };
  const request = { target: state.target, plan: question };
  const event = reportFixtureEvent(question);
  service.resolve = () => request;
  assert.equal(publishReport(service, owner, event).status, "published");
  assert.equal(pickupView(pickup, "owner")?.next, "owner");
  assert.deepEqual(await verifyImplementation(checkout, owner), { status: "held", reason: "question", next: "owner" });
  assert.equal(acceptanceStore(f.cfg, owner.execution).read(), undefined);
  const answer = { question: state.writes[0].reference, reference: "answer-1", login: "owner", body: "Yes" };
  state.answers.push(answer);
  service.reviewedAnswer = () => fingerprint([request, answer]);
  assert.equal(continueReport(service, owner, event).status, "answered");
  const outcome = await verifyImplementation(checkout, owner);
  assert.equal(outcome.status, "unresolved", JSON.stringify(outcome));
  assert.equal(outcome.next, "reviewer");
  assert.equal(outcome.remaining, 0);
  const feedback = acceptanceFeedback(acceptanceStore(f.cfg, owner.execution).read()!.value, "en")!;
  const final = { ...report, sequence: 2, stage: "unresolved", ...feedback };
  service.resolve = () => ({ target: state.target, plan: final });
  assert.equal(publishReport(service, owner, reportFixtureEvent(final)).status, "published");
  assert.ok(!completePickup(pickup, owner, "passed", outcome.reference));
  assert.ok(completePickup(pickup, owner, "failed", outcome.reference));
  assert.equal(currentAcceptance(pickup)?.stage, "unresolved");
  assert.equal(pickupView(pickup, "owner")?.acceptance?.remaining, 0);
  assert.equal(pickupView(pickup, "partial"), undefined);
  Object.assign(f.planPickup.decision, { previous: owner.execution.attempt, rework: true, phase: "build" });
  assert.equal(signalPickup(pickup, "retry"), "stale");
  assert.equal(f.state.pulls.length, 1);
  assert.doesNotMatch(JSON.stringify(state.writes), /PRIVATE_|Count two loops|Two components/);
});
