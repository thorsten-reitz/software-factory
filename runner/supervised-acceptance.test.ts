import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptanceFeedback, acceptanceStage, acceptanceSummary, type Acceptance } from "./acceptance-store.ts";
import { checkoutFixture } from "./supervised-checkout-fixture.ts";
import { verifyImplementation } from "./supervised-acceptance.ts";
import { pickupView } from "./supervised-pickup.ts";
import { assessSpecification } from "./spec-assessment.ts";
import { review } from "./supervised-build-fixture.ts";

test("#249 the approved scenario binds the private example and expected result without changing the brief", () => {
  const spec = "## Acceptance Criteria\n- AC-1: Return the number of connected components.";
  const checked = assessSpecification(spec, review)!;
  assert.equal(checked.scenarios[0].probe?.expected, 2);
  assert.doesNotMatch(JSON.stringify(checked.brief), /PRIVATE|edges|expected|loops/);
  for (const patch of [{ extra: "unreviewed" }, { expected: null }, { edges: [] }, { edges: [[1, 2, 3]] }]) {
    assert.equal(assessSpecification(spec, input => {
      const data = review(input);
      Object.assign(data.scenarios[0].probe!, patch);
      return data;
    }), undefined);
  }
});

test("#249 every example must succeed, the final return is bounded and an interruption cannot pass", () => {
  assert.equal(acceptanceStage(["failure"], 0, 0), "unresolved");
  assert.equal(acceptanceStage(["success", "failure"], 1, 2), "rework");
  assert.equal(acceptanceStage(["success", "failure"], 2, 2), "unresolved");
  assert.equal(acceptanceStage(["success"], 2, 2), "accepted");
  for (const result of ["skipped", "neutral", "stale", "missing", "pending", "unknown", "cancelled"])
    assert.equal(acceptanceStage(["success", result], 0, 2), "failed");
  assert.equal(acceptanceStage([], 0, 2), "failed");
  const record = { returns: 2, limit: 2, stage: "unresolved", examples: [{ criterion: "AC-1",
    scenario: "PRIVATE_EXAMPLE", observation: { result: "failure", raw: "PRIVATE_LOG" } }] } as Acceptance;
  const view = acceptanceSummary(record);
  assert.equal(view.next, "reviewer");
  assert.equal(view.reason, "limit");
  assert.equal(view.remaining, 0);
  assert.equal(view.tested, false);
  const feedback = acceptanceFeedback(record, "en");
  assert.match(feedback!.summary, /unresolved/);
  assert.doesNotMatch(JSON.stringify([view, feedback, acceptanceFeedback(record, "de")]), /PRIVATE/);
  record.stage = "failed";
  assert.equal(acceptanceSummary(record).next, "operator");
  assert.equal(acceptanceSummary(record).reason, "interrupted");
});

test("#249 legacy claims and a missing publication cannot establish independent evidence", async t => {
  const f = await checkoutFixture(t, "accept");
  assert.equal((await verifyImplementation(f.checkout, f.lease)).status, "held");
  assert.equal(pickupView(f.pickup, "owner")?.acceptance, undefined);
  assert.equal(pickupView(f.pickup, "outsider"), undefined);
});
