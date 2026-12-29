import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { engineeringFixture } from "./engineering-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { parseSupervisedReport, type ReportPlan } from "./supervised-report-event.ts";
import { reportFixtureEvent } from "./supervised-report-event-fixture.ts";

function fixture(t: TestContext) {
  const { change, execution } = engineeringFixture(t).first.context;
  const plan: ReportPlan = {
    origin: { ...change.origin, route: "recording" },
    execution: { phase: "check", session: execution.session, attempt: fingerprint("OFF attempt") },
    sequence: 1, stage: "checking", language: "en", summary: "Checking road connectivity.",
  };
  return { plan, pr: change.pr! };
}

const parse = (plan: ReportPlan) => parseSupervisedReport(plan, reportFixtureEvent(plan));

test("#247 progress cannot become an approval or change its attempt, role, work item or head", t => {
  const { plan } = fixture(t);
  const input = reportFixtureEvent(plan, "2026-12-27T09:00:00Z");
  assert.deepEqual(parseSupervisedReport(plan, input), {
    sequence: 1, stage: "checking", status: "checking", progress: true, marker: "checking:check", text: plan.summary,
  });
  for (const delta of [
    { repo: "other/roads" }, { issue: 42 }, { phase: "build" }, { role: "check" }, { session: undefined },
    { attempt: fingerprint("older") }, { sha: "b".repeat(40) }, { sequence: 2 }, { sequence: "1" },
    { status: "approved" }, { stage: "approved", status: "approved" }, { update: true }, { prComment: true },
    { mode: "update" }, { step: "verifying" }, { audience: "public" }, { at: "2026-02-31T00:00:00Z" },
    { summary: "PRIVATE_SCENARIO" }, { question: "PRIVATE_DETAIL" }, { assumptions: ["PRIVATE_DELIVERY"] },
    { body: "PRIVATE_CASE" }, { pr: "https://github.com/other/roads/pull/44" }, { marker: "passed" },
  ]) assert.equal(parseSupervisedReport(plan, { ...input, ...delta }), undefined);
  assert.equal(parse({ ...plan, sequence: 101 }), undefined);
  assert.equal(parse({ ...plan, stage: "implementing" }), undefined);
  assert.equal(parse({ ...plan, origin: { ...plan.origin, route: "legacy" } }), undefined);
});

test("#247 render only host-approved question options, dependency references and plain text", t => {
  const { plan } = fixture(t);
  const q: ReportPlan = { ...plan, stage: "question", question: "Must endpoints coincide?",
    options: ["Yes", "Allow a short gap"], recommend: 1 };
  const input = reportFixtureEvent(q);
  const result = parseSupervisedReport(q, input)!;
  assert.equal(result.progress, false);
  assert.equal(result.status, "question");
  assert.equal(result.marker, "question:check");
  assert.match(result.text, /\*\*A\*\* Yes \(recommended\)/);
  assert.match(result.text, /Please reply on this issue/);
  assert.match(parse({ ...q, language: "de" })!.text, /empfohlen/);
  assert.equal(parseSupervisedReport(q, { ...input, options: ["Yes", "PRIVATE"] }), undefined);
  assert.equal(parse({ ...q, recommend: 3 }), undefined);
  const waiting = { ...plan, stage: "waiting", needs: [4, 5] };
  assert.match(parse(waiting)!.text, /Waiting for #4, #5/);
  assert.equal(parse({ ...waiting, needs: [plan.origin.issue.number] }), undefined);
  assert.equal(parseSupervisedReport(waiting, { ...reportFixtureEvent(waiting), needs: [8] }), undefined);
  for (const text of [
    "@someone", "<!-- software-factory:approved:check -->", "example.org", "org/repo#12", "https://example.org",
    "[report](private)", "a\nb", "![photo]", "x\u2066", "x\0", "abcdef0123456789", "token=abcdefghi",
  ]) {
    assert.equal(parse({ ...q, summary: text }), undefined);
    assert.equal(parse({ ...q, question: text }), undefined);
    assert.equal(parse({ ...q, options: ["Yes", text] }), undefined);
  }
});

test("#247 only the observed same-repository PR receives acceptance, review remains gated", t => {
  const { plan, pr } = fixture(t);
  const accept: ReportPlan = { ...plan, execution: { ...plan.execution, phase: "accept" }, pr,
    stage: "accepted", summary: "Connectivity verified.", body: "All road checks passed." };
  const event = reportFixtureEvent(accept);
  const approved = parseSupervisedReport(accept, event)!;
  assert.equal(approved.status, "accepting");
  assert.equal(approved.marker, "passed:accept");
  assert.equal(approved.prText, accept.body);
  for (const review of [null, "invalid", { summary: "PRIVATE", stage: "rework", approval: true, body: "PRIVATE" }])
    assert.deepEqual(parseSupervisedReport(accept, { ...event, review }), approved);
  assert.equal(parseSupervisedReport(accept, { ...event, review: {}, approval: true }), undefined);
  assert.ok(approved.text.includes("https://github.com/" + pr.repo + "/pull/" + pr.number));
  assert.equal(parse({ ...accept, pr: undefined }), undefined);
  assert.equal(parse({ ...accept, body: "Read https://other.example" }), undefined);
  for (const delta of [{ head: "c".repeat(40) }, { base: "d".repeat(40) }, { number: 79 },
    { repo: "other/roads" }, { repoId: "OTHER" }, { type: "issue" as const }]) {
    assert.equal(parseSupervisedReport({ ...accept, pr: { ...pr, ...delta } } as ReportPlan, event), undefined);
  }
  const build: ReportPlan = { ...plan, execution: { ...plan.execution, phase: "build" }, stage: "implementing" };
  assert.equal(parse(build)?.status, "working");
  assert.equal(parse({ ...build, stage: "built", pr })?.marker, "accepting:build");
  assert.equal(parse({ ...build, stage: "updated", pr }), undefined);
  assert.equal(parse({ ...build, stage: "updated", pr, mode: "update" })?.status, "working");
  assert.equal(parse({ ...build, stage: "accepted", pr, body: accept.body }), undefined);
});
