import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportEffect, ReportTarget } from "./report-effects.ts";
import { readReport, recordingReports, sendReport } from "./report-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";

function setup() {
  const target: ReportTarget = {
    issue: { repo: "off-demo/shared", repoId: "OFF-SHARED", type: "issue", number: 43, sourceId: "ISSUE-43" },
    revision: fingerprint("task"), identities: { check: "checker", build: "builder", accept: "assessor" },
    board: { project: "roads", field: "stage", item: "43" }, audience: "public",
  };
  const question: ReportEffect = {
    key: fingerprint("question"), kind: "question", identity: target.identities.check,
    execution: { phase: "check", session: "example", attempt: fingerprint("check") },
    audience: target.audience, destination: "github-issues", issue: target.issue, target: fingerprint(target),
    from: "checking", status: "question", body: "Should the roads be connected?",
  };
  return { ...recordingReports(target, question.from), question, target };
}

test("#247 only the registered recorder observes original bytes, including after a lost reply", () => {
  const { receiver, state, question } = setup();
  const fake = { ...receiver, send: () => assert.fail("Unexpected transport") };
  const permit = () => true;
  assert.equal(readReport(fake), undefined);
  assert.throws(() => sendReport(fake, question, permit));
  state.loseReply = true;
  assert.throws(() => sendReport(receiver, question, permit));
  const observed = readReport(receiver)!;
  assert.equal(observed.writes.length, 1);
  assert.deepEqual(observed.writes[0].effect, question);
  assert.match(observed.writes[0].reference, /^[a-f0-9]{32}$/);
  observed.writes[0].effect.body = question.body = "Substitution";
  assert.throws(() => sendReport(receiver, question, permit));
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].effect.body, "Should the roads be connected?");
});

test("#247 enforce role, destination and current grant at acceptance and preserve human board edits", () => {
  const { receiver, state, question, target } = setup();
  let granted = true;
  const permit = () => granted;
  for (const replacement of [{ identity: target.identities.build }, { destination: "github-pulls" },
    { audience: "organisation" }, { issue: { ...target.issue, number: 44 } }, { target: fingerprint("new") }])
    assert.throws(() => sendReport(receiver, { ...question, ...replacement }, permit));
  state.beforeAccept = () => { granted = false; };
  assert.throws(() => sendReport(receiver, question, permit));
  assert.equal(state.writes.length, 0);
  delete state.beforeAccept;
  granted = true;
  const { from, status } = question;
  const label: ReportEffect = { ...question, key: fingerprint("label"), kind: "label",
    body: canonicalJSON({ replace: "factory:" + from, with: "factory:" + status }) };
  const board: ReportEffect = { ...question, key: fingerprint("board"), kind: "board", destination: "github-board",
    boardTarget: target.board, body: canonicalJSON({ ...target.board, from, status }) };
  assert.throws(() => sendReport(receiver, board, permit));
  sendReport(receiver, label, permit);
  assert.equal(state.label, status);
  state.beforeAccept = () => { state.board = "paused"; };
  assert.throws(() => sendReport(receiver, board, permit));
  assert.equal(state.board, "paused");
  assert.deepEqual(state.writes.map(w => w.effect.kind), ["label"]);
});
