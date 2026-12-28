import assert from "node:assert/strict";
import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { checkoutAuthority } from "./checkout-scope.ts";
import type { Phase } from "./config.ts";
import { evidenceItem } from "./engineering-evidence.ts";
import { reportPolicyFixture } from "./report-authority-fixture.ts";
import type { ReportRequest, ReportTarget } from "./report-effects.ts";
import { recordingReports } from "./report-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { checkoutFixture } from "./supervised-checkout-fixture.ts";
import { claimPickup, completePickup, pickupView } from "./supervised-pickup.ts";
import { reportFixtureEvent } from "./supervised-report-event-fixture.ts";
import { reportStore } from "./supervised-report-store.ts";
import { continueReport, publishReport, type ReportHost } from "./supervised-reports.ts";

async function fixture(t: TestContext, phase: Phase = "check") {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await checkoutFixture(t, phase);
  const { lease, checkout, issue, profile, cfg, pickup } = f, { execution } = lease;
  const { origin } = checkoutAuthority(checkout, lease, false)!;
  const pr = phase === "accept" ? { ...issue, type: "pr" as const, number: 44, sourceId: "PR-44",
    base: profile.commit, head: "b".repeat(40) } : undefined;
  const { policy, controls } = reportPolicyFixture(checkout, lease, pr);
  const target: ReportTarget = {
    issue, pr, revision: fingerprint("original task"), audience: "public",
    identities: { check: "checker", build: "builder", accept: "assessor" },
    board: { project: "OFF", item: "work-43", field: "status" },
  };
  const { receiver, state } = recordingReports(target, { check: "checking", build: "working", accept: "accepting" }[phase]);
  const request: ReportRequest = { target, plan: { execution, origin, pr, sequence: 1, language: "en",
    stage: phase === "build" ? "implementing" : "checking", summary: "Checking road connectivity." } };
  let approved: string | undefined;
  const host: ReportHost = { checkout, receiver, policy, resolve: () => request, reviewedAnswer: () => approved };
  const journal = reportStore(cfg, execution);
  const view = (login = "owner") => pickupView(pickup, login);
  function question() {
    Object.assign(request.plan, { stage: "question", question: "Must the road endpoints coincide?",
      options: ["Yes", "No"], recommend: 1 });
    return reportFixtureEvent(request.plan);
  }
  const approve = () => { approved = fingerprint([request, state.answers[0]]); };
  return { ...f, host, state, controls, request, journal, view, question, approve, expire: () => { now += 61000; } };
}

test("#247 scoped progress uses the exact host attachment, identity, marker and session, never a new job", async t => {
  const { request, host, state, lease, journal, view, starts, controls } = await fixture(t, "build");
  request.attachment = { path: "docs/roads.md", commit: request.plan.origin.specification.commit,
    digest: digest(controls.attachmentContent) };
  const event = reportFixtureEvent(request.plan);
  for (const change of [{ attempt: "stale" }, { session: "other" }, { issue: 99 }, { phase: "accept" },
    { stage: "approved" }, { summary: "PRIVATE_SCENARIO" }, { sequence: 2 }, { audience: "other" }]) {
    assert.equal(publishReport(host, lease, { ...event, ...change }).status, "rejected");
  }
  assert.equal(publishReport(host, { ...lease, token: "old" }, event).status, "held");
  assert.equal(journal.read(), undefined);
  assert.equal(state.writes.length, 0);
  const sent = publishReport(host, lease, event);
  assert.equal(sent.status, "published");
  assert.equal(sent.next, "worker");
  assert.ok(!completePickup(host.checkout.pickup, lease, "passed", fingerprint(sent)));
  assert.equal(state.writes.length, 1);
  const [{ effect, reference }] = state.writes;
  assert.equal(effect.identity, "builder");
  assert.match(effect.body, /^<!-- software-factory:implementing:build -->/);
  assert.ok(effect.body.includes("https://github.com/off-demo/shared/blob/" + request.attachment.commit + "/docs/roads.md"));
  assert.ok(effect.body.includes("factory-publication:" + effect.key));
  assert.ok(effect.body.includes("factory-attempt:" + lease.execution.attempt));
  assert.equal(sent.effects[0].reference, reference);
  assert.equal(sent.effects[0].payload, fingerprint(effect));
  assert.equal(state.label, "working");
  const before = journal.read();
  const evidence = inspectHistory(host.checkout.pickup.handover.load(), evidenceItem({ origin: request.plan.origin }));
  const proof = before!.value.effects[0];
  assert.ok(evidence.rows.some(r => r.payload === fingerprint(proof) && r.kind === "observed"));
  assert.equal(proof.intent?.actor, request.plan.origin.actor);
  assert.equal(proof.intent?.payload, fingerprint(effect));
  assert.ok(proof.intent!.at <= proof.observed!.at);
  assert.deepEqual(publishReport(host, lease, event), sent);
  assert.equal(publishReport(host, lease, { ...event, at: "2026-01-01T00:00:00Z" }).status, "rejected");
  request.plan.sequence++;
  assert.equal(publishReport(host, lease, reportFixtureEvent(request.plan)).status, "rejected");
  assert.deepEqual(journal.read(), before);
  assert.equal(view("partial"), undefined);
  assert.equal(view("auditor")?.report?.next, "worker");
  assert.doesNotMatch(JSON.stringify([view(), before, sent, state.writes]), /PRIVATE_|token|secret/);
  assert.equal(starts.length, 2);
  assert.equal(state.writes.length, 1);
});

test("#247 lose every question, label and board reply, reattach, answer once and resume the same objective", async t => {
  const f = await fixture(t);
  const { host, state, journal, view, request, pickup, starts, controls } = f;
  const event = f.question();
  let lease = f.lease;
  const original = structuredClone(lease);
  state.loseReply = true;
  state.beforeAccept = () => {
    const pending = journal.read()!.value;
    assert.equal(pending.state, "uncertain");
    assert.ok(pending.effects[state.writes.length].intent);
  };
  const replay = () => publishReport({ ...host }, lease, event);
  for (let i = 0; i < 3; i++) {
    const attempt = replay();
    assert.equal(attempt.status, "uncertain", JSON.stringify(attempt));
    assert.equal(attempt.effects[i].status, "uncertain");
    assert.equal(state.writes.length, i + 1);
    assert.equal(view()?.next, "operator");
    if (i === 0) {
      f.expire();
      lease = claimPickup(pickup, 1)!;
      assert.deepEqual(lease.execution, original.execution);
      assert.equal(publishReport(host, original, event).status, "held");
    }
  }
  const question = replay();
  assert.equal(question.status, "published");
  assert.equal(view()?.next, "owner");
  assert.ok(!completePickup(pickup, lease, "passed", fingerprint(question)));
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["question", "label", "board"]);
  assert.deepEqual(state.writes.map(w => fingerprint(w.effect)), question.effects.map(e => e.payload));
  assert.deepEqual(state.writes.map(w => w.reference), question.effects.map(e => e.reference));
  assert.ok(state.writes.every(w => w.effect.identity === "checker"));
  assert.equal(state.board, "question");
  const resume = () => continueReport({ ...host }, lease, event);
  const reply = { question: state.writes[0].reference, reference: "answer-1", login: "auditor", body: "Yes" };
  state.answers.push(reply);
  for (const login of ["auditor", "partial", "operator"]) {
    reply.login = login;
    f.approve();
    assert.equal(resume().status, "held");
  }
  reply.login = "owner";
  assert.equal(resume().status, "held");
  f.approve();
  reply.body = "Edited answer";
  assert.equal(resume().status, "held");
  reply.body = "Yes";
  controls.expired = true;
  assert.equal(resume().status, "held");
  assert.equal(state.writes.length, 3);
  controls.expired = false;
  assert.equal(resume().status, "uncertain");
  assert.equal(resume().status, "uncertain");
  const resumed = resume();
  assert.equal(resumed.status, "answered");
  assert.deepEqual(resume(), resumed);
  assert.equal(view()?.next, "worker");
  assert.deepEqual([state.label, state.board], ["checking", "checking"]);
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["question", "label", "board", "label", "board"]);
  assert.equal(new Set(state.writes.map(w => w.effect.key)).size, 5);
  assert.equal(journal.read()!.value.answer, fingerprint([request, reply]));
  assert.doesNotMatch(JSON.stringify([journal.read(), view(), resumed]), /PRIVATE_|Yes|answer-1|Must the road/);
  delete state.beforeAccept;
  state.loseReply = false;
  request.plan = { ...request.plan, stage: "approved", sequence: 2, options: undefined, recommend: undefined,
    question: undefined, summary: "The road criterion is clear." };
  const approved = reportFixtureEvent(request.plan);
  assert.equal(publishReport(host, lease, approved).status, "published");
  assert.equal(publishReport(host, lease, event).status, "rejected");
  assert.equal(starts.length, 1);
  assert.equal(state.writes.length, 8);
  assert.equal(view()?.attempt, original.execution.attempt);
  assert.equal(view()?.next, "builder");
  assert.equal(view()?.last, undefined);
  assert.ok(!completePickup(pickup, lease, "waiting", fingerprint(request)));
  assert.ok(completePickup(pickup, lease, "passed", fingerprint("independent-result")));
  assert.equal(view()?.last?.outcome, "passed");
});

test("#247 deny changed targets, absent proof, stale disclosures and withdrawn shared access at the actual write", async t => {
  const f = await fixture(t);
  const { state, controls, lease, host, view, journal } = f;
  const event = f.question(), run = () => publishReport(host, lease, event);
  state.target.audience = "elsewhere";
  assert.equal(run().status, "held");
  assert.deepEqual(view()?.report, { state: "held", next: "operator" });
  state.target.audience = "public";
  for (const key of ["evidence", "disclosure", "allow", "source", "restricted", "expired", "stale"] as const) {
    controls[key] = !controls[key];
    assert.equal(run().status, "held", key);
    controls[key] = !controls[key];
  }
  assert.equal(state.writes.length, 0);
  assert.equal(journal.read()?.version, 1);
  f.review("off-portal", "failed");
  assert.equal(run().status, "held");
  // Replaying the original review cannot undo a later revocation.
  f.review("off-portal", "passed");
  assert.equal(run().status, "held");
  assert.equal(state.writes.length, 0);
});

test("#247 a source revoked after intent stops the receiver and remains uncertain on restart", async t => {
  const f = await fixture(t);
  const { state, controls, lease, host, view } = f;
  const event = f.question(), run = () => publishReport(host, lease, event);
  state.beforeAccept = () => { controls.source = false; };
  assert.equal(run().status, "uncertain");
  controls.source = true;
  delete state.beforeAccept;
  // Lack of a visible receipt following an intent never triggers a second send.
  assert.equal(run().status, "uncertain");
  assert.equal(state.writes.length, 0);
  assert.equal(state.board, "checking");
  assert.equal(view()?.next, "operator");
});

test("#247 ambiguous receipts, interrupted reads and human overrides cannot trigger another effect", async t => {
  const f = await fixture(t);
  const { state, lease, host, controls } = f, event = f.question();
  const run = () => publishReport(host, lease, event);
  state.loseReply = true;
  assert.equal(run().status, "uncertain");
  state.loseReply = false;
  const first = structuredClone(state.writes[0]);
  state.complete = false;
  assert.equal(run().status, "uncertain");
  state.complete = true;
  state.writes.push(structuredClone(first));
  assert.equal(run().status, "uncertain");
  state.writes.pop();
  state.writes[0].effect.body += "extra";
  assert.equal(run().status, "uncertain");
  state.writes[0] = first;
  state.label = "stopped";
  assert.equal(run().status, "uncertain");
  state.label = "checking";
  controls.expired = true;
  const held = run();
  assert.equal(held.status, "held");
  assert.equal(held.effects[0].reference, first.reference);
  assert.equal(state.writes.length, 1);
  controls.expired = false;
  state.afterAccept = () => { state.board = "paused"; };
  assert.equal(run().status, "uncertain");
  assert.equal(state.writes.length, 2);
  assert.equal(state.board, "paused");
  assert.equal(run().status, "uncertain");
  assert.equal(state.writes.length, 2);
});

test("#247 reconcile the exact PR receipt first, stop on a moved head and leave review gated", async t => {
  const { request, state, host, lease, view } = await fixture(t, "accept");
  assert.equal(publishReport(host, lease, reportFixtureEvent(request.plan)).status, "published");
  const original = request.plan.pr!.head;
  request.plan.sequence++;
  request.plan.pr!.head = state.target.pr!.head = "d".repeat(40);
  Object.assign(request.plan, { stage: "accepted", body: "The road tests passed." });
  assert.equal(publishReport(host, lease, reportFixtureEvent(request.plan)).status, "rejected");
  request.plan.pr!.head = state.target.pr!.head = original;
  const event = reportFixtureEvent(request.plan);
  const run = () => publishReport(host, lease, event);
  state.loseReply = true;
  assert.equal(run().status, "uncertain");
  assert.equal(state.writes[1].effect.kind, "pr-comment");
  assert.equal(state.writes[1].effect.identity, "assessor");
  state.target.pr!.head = "c".repeat(40);
  assert.equal(run().status, "uncertain");
  assert.equal(state.writes.length, 2);
  state.target.pr!.head = request.plan.pr!.head;
  assert.equal(run().status, "uncertain");
  assert.equal(state.writes.length, 3);
  assert.equal(run().status, "published");
  assert.equal(state.writes[2].effect.kind, "comment");
  assert.equal(state.writes[2].effect.identity, "assessor");
  assert.ok(state.writes[2].effect.body.includes("https://github.com/off-demo/shared/pull/44"));
  assert.equal(state.label, "accepting");
  assert.equal(view()?.state, "running");
  assert.doesNotMatch(JSON.stringify(state.writes), /PRIVATE_/);
});

test("#247 an interrupted journal cannot reset a sent comment or release a phase", async t => {
  const { request, cfg, lease, host, state, pickup } = await fixture(t);
  const event = reportFixtureEvent(request.plan);
  const root = join(cfg.dataDir, "workbench-sessions"), before = new Set(readdirSync(root));
  state.loseReply = true;
  assert.equal(publishReport(host, lease, event).status, "uncertain");
  const added = readdirSync(root).filter(name => !before.has(name));
  assert.equal(added.length, 1);
  unlinkSync(join(root, added[0], "2.json"));
  assert.equal(publishReport(host, lease, event).status, "held");
  assert.equal(completePickup(pickup, lease, "passed", fingerprint("untrusted")), false);
  assert.equal(state.writes.length, 1);
});

test("#247 a confirmed rework report still directs the next action to the builder", async t => {
  const { request, state, host, lease, pickup, view } = await fixture(t, "accept");
  Object.assign(request.plan, { stage: "rework", body: "One road component is missing." });
  const sent = publishReport(host, lease, reportFixtureEvent(request.plan));
  assert.equal(sent.status, "published");
  assert.equal(sent.next, "builder");
  assert.ok(completePickup(pickup, lease, "rework", fingerprint("recorded rework")));
  assert.equal(view()?.state, "confirmed");
  assert.equal(view()?.next, "builder");
  assert.deepEqual([state.label, state.board], ["working", "working"]);
});
