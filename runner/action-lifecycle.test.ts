import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspectHistory, pruneHistory, witnessPath } from "./action-history.ts";
import { reviewFixture } from "./action-review-fixture.ts";
import { processLimits, projectCalls, registerSession, requestLimit, sessionKey, sessionLimited } from "./agent-limits.ts";
import type { Config } from "./config.ts";
import { executionFixture } from "./execution-fixture.ts";
import { projectExecutions, requestExecutionStop, runKey } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, ra } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";

const workItem = policyWorkItem(ra, "issue", 42);
const item = fingerprint(workItem);
function rows(f: { cfg: Config; now: () => number }) {
  const history = inspectHistory(f.cfg, item, f.now());
  assert.ok(["verified", "pruned"].includes(history.status));
  assert.doesNotMatch(JSON.stringify(history.rows),
    /session-42|OFF_CUSTOMER|network-result|network check complete|contributor|owner|off-demo|roads-42|engine-team/);
  return history.rows;
}
type Example = Awaited<ReturnType<typeof reviewFixture>>;
function submit(f: Example, choice: "approve" | "refuse") {
  const [{ id }] = f.provider.list("owner", ra);
  const view = f.provider.detail("owner", ra, 42, id)!;
  assert.ok(view.reference);
  assert.ok(f.provider.submit("owner", ra, 42, id, view.reference, choice));
  return { id, reference: view.reference };
}

test("#183 unused approvals, expiry and attempts have separate lifetimes even after a clock rollback", async t => {
  const f = await reviewFixture(t);
  const { id } = submit(f, "approve");
  const lock = join(f.cfg.dataDir, ".action-history-lock");
  mkdirSync(lock);
  try {
    assert.throws(f.process);
    assert.equal(f.provider.detail("owner", ra, 42, id)?.status, "submitted");
    assert.deepEqual(f.agent.receipts(), []);
  } finally { rmdirSync(lock); }
  f.process();
  f.process();
  const approved = rows(f);
  assert.deepEqual(approved.map(e => e.kind), ["pending", "review", "approved"]);
  const [, review, grant] = approved;
  assert.ok(grant.approval && grant.policy && grant.target && grant.audience && grant.rule);
  assert.equal(grant.approval, review.approval);
  assert.equal(grant.reviewer, fingerprint("owner"));
  assert.equal(grant.actor, fingerprint({ user: "contributor" }));
  assert.deepEqual(grant.projects, [fingerprint(a)]);
  const before = f.now();
  f.clock.now = f.rule.expiresAt;
  assert.equal(f.provider.detail("owner", ra, 42, id)?.status, "expired");
  assert.equal(rows(f).length, 3); // Reads never publish.
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  assert.equal(rows(f).filter(e => e.kind === "expired").length, 1);
  f.process();
  assert.equal(rows(f).filter(e => e.kind === "expired").length, 1);
  f.cfg.actionHistoryDays = 1;
  pruneHistory(f.cfg, f.now() + 86400000);
  f.clock.now = before;
  assert.equal(rows(f).length, 0);
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  assert.deepEqual(f.agent.receipts(), []);
});

test("#183 a restored pending review cannot replace a witnessed refusal after pruning", async t => {
  const f = await reviewFixture(t);
  const { id, reference } = submit(f, "refuse");
  f.process();
  f.process();
  assert.deepEqual(rows(f).map(e => e.kind), ["pending", "review", "refused"]);
  f.cfg.actionHistoryDays = 1;
  pruneHistory(f.cfg, f.now() + 86400000);
  // Simulate restoring the review directory to the pending request.
  for (const part of ["submission", "result"])
    renameSync(join(f.cfg.dataDir, "action-reviews", id + "." + part), join(f.cfg.dataDir, "later-" + part));
  assert.equal(f.provider.submit("owner", ra, 42, id, reference, "approve"), false);
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  assert.deepEqual(f.agent.receipts(), []);
  assert.ok(!rows(f).some(e => e.kind === "approved"));
});

test("#183 owner limits and cancellation remain operational when the receipts expire", async t => {
  const f = await executionFixture(t);
  const calls = projectCalls(f.host, "owner", { repo: ra, workItem, revision: f.revision },
    new Map(["example-assistant", "example-model"].map(id => [id, id])))!;
  const choice = calls.flatMap(c => c.options).find(o => o.field === "model")!;
  assert.ok(requestLimit(f.cfg, "owner", f.revision, ra, 42, choice.review, f.now));
  const [view] = projectExecutions(f.cfg, "owner", f.revision, ra, 42);
  assert.ok(requestExecutionStop(f.cfg, "owner", f.revision, ra, 42, view.stop!, a, f.now));
  const events = rows(f);
  assert.deepEqual(events.map(r => r.kind), ["allowed", "dispatch", "observed", "restricted", "cancelled"]);
  assert.ok(events.every(r => r.correlation === events[0].correlation && r.attempt === events[0].attempt));
  assert.equal(events.at(-1)?.reviewer, fingerprint("owner"));
  f.cfg.actionHistoryDays = 1;
  f.clock.now += 86400000;
  assert.equal(pruneHistory(f.cfg, f.now()), 5);
  processLimits(f.cfg, f.now);
  assert.ok(sessionLimited(f.cfg, f.facts.record.session));
  assert.equal((await f.runner.dispatch(f.key)).status, "stopped");
  assert.deepEqual(rows(f), []);
});

test("#183 a failed history write cannot prevent a stop and a stale local restore cannot lift it", async t => {
  const f = await executionFixture(t);
  const [view] = projectExecutions(f.cfg, "owner", f.revision, ra, 42);
  const lock = join(f.cfg.dataDir, ".action-history-lock");
  const at = f.now();
  mkdirSync(lock);
  try {
    assert.throws(() => requestExecutionStop(f.cfg, "owner", f.revision, ra, 42, view.stop!, a, f.now));
    assert.equal((await f.runner.dispatch(f.key)).status, "stopped");
  } finally { rmdirSync(lock); }
  f.clock.now++;
  assert.ok(rows(f).every(e => e.kind !== "cancelled"));
  f.runner.recheck();
  f.runner.recheck();
  assert.deepEqual(rows(f).filter(e => e.kind === "cancelled").map(e => e.at), [at]);
  f.cfg.actionHistoryDays = 1;
  pruneHistory(f.cfg, f.now() + 86400000);
  renameSync(join(f.cfg.dataDir, "execution-runs", "stop-" + sessionKey(f.facts.record.session)),
    join(f.cfg.dataDir, "later-stop"));
  let sends = 0;
  f.host.recorded = async () => { sends++; };
  assert.equal((await f.runner.dispatch(f.key)).status, "blocked");
  assert.equal(sends, 0);
});

test("#183 a missing witness blocks the next queued step before another call", async t => {
  const f = await executionFixture(t);
  let sends = 0;
  f.host.recorded = async () => { sends++; };
  const path = witnessPath(f.cfg);
  renameSync(path, path + ".offline");
  try {
    assert.equal((await f.runner.dispatch(f.key)).status, "blocked");
    assert.equal(sends, 0);
  } finally { renameSync(path + ".offline", path); }
  f.runner.recheck();
  assert.deepEqual(rows(f).map(e => e.kind), ["allowed", "dispatch", "observed", "blocked"]);
});

test("#183 child dispatch links the original run and records only a verified destination proof", async t => {
  const f = await executionFixture(t);
  const r = f.facts.record;
  registerSession(f.cfg, { parent: r.session, session: "private-child", repo: ra, issue: 42, owner: "owner" });
  Object.assign(r, { session: "private-child", attempt: "private-attempt" });
  f.spec.mode = "child";
  f.spec.previous = f.key;
  f.spec.steps = [{ key: "private-key", step: "private-step", route: "model" }];
  assert.ok(f.runner.queue("child"));
  f.host.recorded = async () => { throw Error("OFF_CUSTOMER private reply"); };
  assert.equal((await f.runner.dispatch("child")).status, "unknown");
  const dispatch = rows(f).find(e => e.kind === "dispatch" && e.parent);
  assert.equal(dispatch?.parent, runKey(f.key));
  assert.equal(dispatch?.run, runKey("child"));
  let valid = false;
  f.host.observe = async ({ effect, attempt, binding }) => ({
    effect, attempt, binding, result: "observed", final: valid, evidence: fingerprint("OFF_CUSTOMER"), at: f.now(),
  });
  assert.equal((await f.runner.investigate("child")).status, "unknown");
  valid = true;
  const lock = join(f.cfg.dataDir, ".action-history-lock");
  mkdirSync(lock);
  try { assert.equal((await f.runner.investigate("child")).status, "unknown"); }
  finally { rmdirSync(lock); }
  assert.ok(!rows(f).some(e => e.kind === "reconciled"));
  assert.equal((await f.runner.investigate("child")).status, "confirmed");
  f.runner.revoke(f.key);
  const events = rows(f);
  const verified = events.filter(e => e.kind === "reconciled");
  assert.equal(verified.length, 1);
  assert.equal(verified[0].effect, dispatch?.effect);
  assert.equal(verified[0].request, dispatch?.request);
  assert.equal(verified[0].attempt, dispatch?.attempt);
  assert.equal(verified[0].evidence, fingerprint("OFF_CUSTOMER"));
  assert.equal(events.at(-1)?.reason, "revoked");
  assert.doesNotMatch(JSON.stringify(events), /private-/);
});
