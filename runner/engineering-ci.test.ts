import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { evaluateGate, NO_CHECKS_GRACE_MS, runState, statusState } from "./ci.ts";
import { resolveCI, type ExpectedCI, type ObservedCI } from "./engineering-ci.ts";
import { engineeringFacts, importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import { engineeringDecision } from "./engineering-gates.ts";

function fixture(t: TestContext) {
  const { first: { context, host, originals } } = engineeringFixture(t);
  const { change } = context, { repo, repoId } = change.pr!;
  const check = context.checks.find(c => c.control === "ci")!;
  Object.assign(check, { producer: "github-actions", source: "app-123", run: "789", attempt: "2" });
  const expected: ExpectedCI = { check, name: "Road connectivity", type: "run", id: 42 };
  const now = Date.now();
  const row: ObservedCI = {
    repo, repoId, type: "run", name: expected.name, id: expected.id, revision: check.revision,
    producer: check.producer, source: check.source, run: check.run, attempt: check.attempt,
    status: "completed", conclusion: "success", startedAt: now - 3000, completedAt: now - 1000,
    expiresAt: now + 10000, url: "https://github.com/" + repo + "/actions/runs/789/job/42",
  };
  const read = (rows: Parameters<typeof resolveCI>[2]) => resolveCI(change, expected, rows);
  function importRow(data: ObservedCI) {
    originals.set("ci", read([data]).original);
    assert.equal(importEngineeringEvidence(host), "recorded");
    return engineeringFacts(host)!.facts.find(f => f.control === "ci")!;
  }
  return { change, check, expected, row, read, host, importRow };
}

test("#250 only the original successful run satisfies supervised CI, with Legacy behaviour intact", t => {
  const { row, check, read, host, importRow } = fixture(t);
  for (const [conclusion, result] of [
    ["skipped", "skipped"], ["neutral", "neutral"], ["cancelled", "cancelled"], ["timed_out", "failure"],
    ["failure", "failure"], ["stale", "stale"], ["unrecognised", "unknown"], ["success", "success"],
  ]) {
    check.attempt = row.attempt = String(Number(check.attempt) + 1);
    row.conclusion = conclusion;
    const { original } = read([row]);
    assert.ok(typeof original === "object");
    assert.equal(original.raw, conclusion);
    assert.equal(original.startedAt, row.startedAt);
    assert.equal(original.observedAt, row.completedAt);
    assert.equal(importRow(row).result, result);
    assert.equal(engineeringDecision(host, "tested")?.outcome, result === "success" ? "allow" : "hold");
  }
  for (const conclusion of ["skipped", "neutral", "success"]) assert.equal(runState("completed", conclusion), "success");
  assert.equal(runState("completed", null), "failure");
  assert.equal(runState("in_progress", "success"), "pending");
  assert.equal(statusState("error"), "failure");
  assert.equal(evaluateGate([], [], 1, 1 + NO_CHECKS_GRACE_MS).result, "none");
});

test("#250 a late delivery cannot replace a pending rerun, another producer or an ambiguous check", t => {
  const { change, check, row, read, importRow } = fixture(t);
  const previous = { ...row, attempt: "1", id: 33 };
  const earlierHead = { ...row, revision: change.pr!.head };
  const pending = { ...row, status: "in_progress", conclusion: null, completedAt: undefined };
  assert.deepEqual(read([earlierHead, pending, previous]), read([previous, pending, earlierHead]));
  assert.equal(importRow(pending).result, "pending");
  assert.equal(importRow(row).result, "success");
  assert.deepEqual(read([]), { check, original: "missing" });
  assert.equal(read("unavailable").original, "unavailable");
  assert.equal(read("withdrawn").original, "withdrawn");
  assert.equal(read([earlierHead, previous]).original, "withdrawn");
  assert.equal(read([{ ...row, repoId: "OTHER" }]).original, "missing");
  for (const mutation of [{ source: "app-999" }, { producer: "other" }, { name: "Other" },
      { run: "999" }, { attempt: "3" }, { id: 43 }, { type: "status" as const }]) {
    const conflict = { ...row, ...mutation };
    assert.equal(read([conflict]).original, "unavailable");
    assert.equal(read([row, conflict]).original, "unavailable");
    assert.equal(read([conflict, row]).original, "unavailable");
  }
  assert.equal(read([row, row]).original, "unavailable");
  change.pr!.head = "d".repeat(40);
  change.candidate!.commit = change.pr!.head;
  check.revision = change.pr!.head;
  assert.equal(read([row]).original, "withdrawn");
  change.candidate = { commit: "b".repeat(40) };
  assert.equal(read([{ ...row, revision: check.revision }]).original, "unavailable");
});

test("#250 missing completion, invalid time and expired originals cannot pass, including commit statuses", t => {
  const { row, read, expected, importRow } = fixture(t);
  for (const mutation of [
    { conclusion: null }, { completedAt: undefined }, { completedAt: row.startedAt - 1 },
    { completedAt: Date.now() + 3600000 }, { startedAt: NaN }, { status: "queued" }, { expiresAt: 0 },
  ]) assert.equal(read([{ ...row, ...mutation }]).original, "unavailable");
  expected.type = "status";
  const status = { ...row, type: "status" as const, status: "success", conclusion: null };
  assert.equal(read([{ ...status, completedAt: undefined }]).original, "unavailable");
  assert.equal(read([{ ...status, conclusion: "success" }]).original, "unavailable");
  assert.equal(importRow({ ...status, status: "pending", completedAt: undefined }).result, "pending");
  assert.equal(importRow({ ...status, expiresAt: status.completedAt! + 1 }).result, "stale");
});

test("#250 CI links are scoped to their canonical repository and run and never copied into evidence", t => {
  const { row, read } = fixture(t);
  assert.equal(read([row]).url, row.url);
  const root = "https://github.com/" + row.repo + "/actions/runs/789";
  for (const url of [root, root + "/attempts/2", "https://github.com/" + row.repo + "/runs/42"])
    assert.equal(read([{ ...row, url }]).url, url);
  for (const url of ["https://other.example/", root + "?token=PRIVATE", root + "#PRIVATE", root + "/job/43",
      root + "/attempts/1", root.replace(row.repo, "other/repo")]) {
    const result = read([{ ...row, url }]);
    assert.equal(result.url, undefined);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|other\.example/);
  }
});
