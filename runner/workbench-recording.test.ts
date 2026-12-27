import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { itemId } from "./action-reviews.ts";
import { projectExecutions, requestExecutionStop } from "./execution-scope.ts";
import { fingerprint } from "./security-action-events.ts";
import { a, ra } from "./security-adoption-fixture.ts";
import { recordingPlan, reviewTool } from "./workbench-recording.ts";

function receipts(f: Awaited<ReturnType<typeof recordingPlan>>) {
  const history = inspectHistory(f.cfg, itemId(f.facts.record));
  assert.equal(history.status, "verified");
  return history.rows;
}

async function pendingReview(t: TestContext) {
  const f = await recordingPlan(t);
  const { runner, key } = f;
  assert.ok(runner.queue(key));
  assert.equal((await runner.dispatch(key)).last?.operation, "source-read");
  assert.equal((await runner.dispatch(key)).reason, "approval");
  assert.equal(f.claims.length, 1);
  return f;
}

test("#207 the exact reviewed tool and model each follow one authorised OFF guide read", async t => {
  const f = await pendingReview(t);
  const { key, runner, claims, records } = f;
  const desk = runner.reviews(key)!.provider;
  const [review] = desk.list("author", ra);
  const detail = desk.detail("author", ra, 42, review.id)!;
  assert.equal(detail.kind, "exact");
  assert.equal(detail.status, "pending");
  assert.equal(detail.principal, "owner");
  assert.ok(detail.reference);
  assert.equal(desk.submit("owner", ra, 42, review.id, detail.reference, "approve"), false);
  assert.equal(desk.submit("author", ra, 43, review.id, detail.reference, "approve"), false);
  assert.ok(reviewTool(f, runner));
  assert.equal((await runner.dispatch(key)).last?.operation, "tool-read");
  assert.equal((await runner.dispatch(key)).status, "confirmed");
  assert.equal((await runner.dispatch(key)).status, "confirmed");
  assert.deepEqual(claims.map(c => c.request), records.map(r => fingerprint(r.record.request)));
  assert.deepEqual(f.received, []);
  const rows = receipts(f);
  assert.deepEqual(rows.filter(r => r.kind === "observed").map(r => r.operation), ["source-read", "tool-read", "model"]);
  assert.deepEqual(rows.filter(r => r.operation === "tool-read").map(r => r.kind),
    ["pending", "review", "approved", "allowed", "dispatch", "observed"]);
  assert.doesNotMatch(JSON.stringify(rows), /session-42|attempt-1|roads-42|road-guide|Check connectivity|read-current-issue/);
});

test("#207 missing source access prevents both preflight and delivery after queuing", async t => {
  const f = await recordingPlan(t);
  const { runner, key, records } = f;
  assert.equal(runner.queue("unregistered"), false);
  records[0].resourceAccess = false;
  assert.equal(runner.queue(key), false);
  records[0].resourceAccess = true;
  const guide = f.documents.live.get("road-guide")!;
  guide.access = false;
  assert.equal(runner.queue(key), false);
  guide.access = true;
  assert.ok(runner.queue(key));
  guide.access = false;
  assert.equal((await runner.dispatch(key)).reason, "permission");
  guide.access = true;
  assert.equal((await runner.dispatch(key)).status, "blocked");
  assert.deepEqual(receipts(f).map(r => r.kind), ["blocked"]);
  assert.deepEqual(f.claims, []);
});

for (const change of ["refusal", "arguments", "expiry", "destination"]) {
  test("#207 the reviewed plan blocks on " + change, async t => {
    const f = await pendingReview(t);
    const { runner, key, records } = f;
    assert.ok(reviewTool(f, runner, change === "refusal" ? "refuse" : "approve"));
    if (change === "arguments") records[1].record.args = Buffer.from(JSON.stringify({ number: 43 }));
    if (change === "expiry") f.clock.now += 16 * 60_000;
    if (change === "destination") {
      assert.equal((await runner.dispatch(key)).last?.operation, "tool-read");
      records[2].record.destination = "another-space";
    }
    assert.equal((await runner.dispatch(key)).status, "blocked");
    const rows = receipts(f);
    assert.ok(rows.some(r => r.operation === "tool-read" && r.kind === (change === "refusal" ? "refused" : "approved")));
    assert.equal(rows.at(-1)?.kind, "blocked");
    assert.equal(f.claims.length, change === "destination" ? 2 : 1);
  });
}

for (const interrupt of ["stop", "access loss"]) {
  test("#207 " + interrupt + " interrupts the reviewed tool without deciding an outstanding effect", async t => {
    const f = await pendingReview(t);
    const { runner, key, cfg, host, revision } = f;
    assert.ok(reviewTool(f, runner));
    const entered = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>();
    host.recorded = async (claim, signal) => {
      f.claims.push(claim);
      entered.resolve(signal);
      await finish.promise;
      throw Error("Reply lost");
    };
    const pending = runner.dispatch(key);
    const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("Tool did not start"))]);
    try {
      const [view] = projectExecutions(cfg, "owner", revision, ra, 42, a);
      assert.equal(view.status, "in-flight");
      if (interrupt === "stop") assert.ok(requestExecutionStop(cfg, "owner", revision, ra, 42, view.stop!, a, host.now));
      else {
        f.records[1].resourceAccess = false;
        runner.recheck();
      }
      assert.ok(signal.aborted);
    } finally { finish.resolve(); }
    assert.equal((await pending).status, "unknown");
    assert.equal((await runner.dispatch(key)).last?.operation, "source-read");
    assert.equal((await runner.investigate(key)).status, "unknown");
    host.observe = async ({ effect, attempt, binding }) => ({
      effect, attempt, binding, result: "observed", final: true, evidence: fingerprint("late-proof"), at: host.now(),
    });
    const reconciled = await runner.investigate(key);
    assert.equal(reconciled.status, interrupt === "stop" ? "stopped" : "blocked");
    assert.equal(reconciled.last?.operation, "tool-read");
    assert.equal((await runner.dispatch(key)).status, reconciled.status);
    assert.equal(f.claims.length, 2);
    assert.deepEqual(receipts(f).slice(-2).map(r => r.kind), ["unknown", "reconciled"]);
  });
}
