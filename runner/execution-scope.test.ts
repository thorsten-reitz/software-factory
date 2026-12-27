import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { registerSession, registration, sessionKey } from "./agent-limits.ts";
import {
  currentEffects, executionItem, hasReviewed, interruption, markReviewed, projectExecutions,
  requestExecutionStop, runKey, saveRun, viewRun, watchRun, type Run,
} from "./execution-scope.ts";
import { fingerprint } from "./security-action-events.ts";
import { a, b, adoptionFixture, repo } from "./security-adoption-fixture.ts";

function example(t: TestContext) {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, allowedUsers: ["owner"] };
  function create(session: string, parent?: string, count = 1): Run {
    registerSession(cfg, { repo, issue: 42, session, owner: "owner", parent });
    const key = sessionKey(session);
    return {
      id: runKey(session), session: key, item: executionItem(repo, 42), repo: fingerprint(repo),
      project: fingerprint(a), at: f.now(), principal: fingerprint("owner"),
      registration: fingerprint(registration(cfg, key)), correlation: fingerprint("OFF-42"),
      attempt: fingerprint(["attempt", session]), checkpoint: fingerprint("checkpoint"), plan: fingerprint("plan"),
      mode: "initial", limits: [],
      steps: Array.from({ length: count }, (_, i) => ({
        route: "model", operation: "model", effect: fingerprint(["step", session, i]),
        basis: fingerprint(["basis", session, i]), request: fingerprint(["request", session, i]),
      })),
    };
  }
  const rows = (project = a) => projectExecutions(cfg, "owner", f.revision, repo, 42, project);
  const stop = (choice: string, project = a) => requestExecutionStop(cfg, "owner", f.revision, repo, 42, choice, project);
  return { cfg, create, rows, stop };
}

function claim(run: Run, i: number) {
  const { effect, request, basis } = run.steps[i];
  return { effect, request, attempt: run.attempt, binding: basis, at: run.at };
}

test("#182 the initial correlation, session, parent and continuation cannot be reassigned", t => {
  const { cfg, create, rows, stop } = example(t);
  const parent = create("initial"), other = create("new session");
  saveRun(cfg, parent);
  const [queued] = rows();
  assert.ok(queued.stop);
  assert.throws(() => saveRun(cfg, other)); // Same item and correlation, new step names.
  assert.throws(() => saveRun(cfg, { ...other, mode: "resume", previous: parent.id }));
  assert.throws(() => saveRun(cfg, { ...other, mode: "child", previous: parent.id }));
  assert.throws(() => saveRun(cfg, { ...other, correlation: fingerprint("another"),
    steps: [{ ...other.steps[0], operation: "arbitrary operation" }] }));
  const resume: Run = { ...parent, mode: "resume", id: runKey("resume"), previous: parent.id,
    attempt: fingerprint("new attempt") };
  saveRun(cfg, resume);
  assert.throws(() => saveRun(cfg, { ...resume, id: runKey("collision") }));
  assert.equal(interruption(cfg, parent)?.reason, "checkpoint");
  assert.equal(interruption(cfg, resume), undefined);
  assert.equal(stop(queued.stop), false);
  assert.deepEqual(rows().map(r => r.correlation), [viewRun(cfg, resume).correlation]);
});

test("#182 project-scoped parent stop interrupts the child and preserves its outstanding call", t => {
  const { cfg, create, rows, stop } = example(t);
  const parent = create("parent");
  saveRun(cfg, parent);
  const child: Run = { ...create("child", "parent"), mode: "child", previous: parent.id };
  saveRun(cfg, child);
  const watch = watchRun(cfg, child);
  t.after(watch.release);
  const ledger = currentEffects(cfg), pending = claim(child, 0);
  assert.ok(ledger.claim(pending));
  assert.equal(rows(b).length, 0); // Same owner and repository in both projects.
  const shown = rows();
  assert.equal(new Set(shown.map(r => r.correlation)).size, 2);
  const choice = shown.find(r => r.status === "queued")?.stop;
  assert.ok(choice);
  assert.equal(stop(choice, b), false);
  assert.equal(watch.signal.aborted, false);
  assert.equal(stop(choice), true);
  assert.equal(watch.signal.aborted, true);
  assert.equal(interruption(cfg, child)?.reason, "cancelled");
  const during = rows().find(r => r.status === "in-flight");
  assert.equal(during?.stopRequested, true);
  assert.equal(during?.stop, undefined);
  assert.ok(ledger.finish(pending, "unknown", child.at + 1));
  assert.equal(rows().find(r => r.status === "unknown")?.stopRequested, true);
  assert.ok(ledger.finish(pending, "observed", child.at + 2));
  assert.equal(viewRun(cfg, child).last?.result, "observed");
});

test("#182 use the first unresolved approval and keep unknown ahead of later in-flight or stopped steps", t => {
  const { cfg, create } = example(t);
  const run = create("initial", undefined, 4);
  const approval = fingerprint("approval");
  run.steps[0].approval = approval;
  saveRun(cfg, run);
  const ledger = currentEffects({ ...cfg });
  const [first, second, third, fourth] = run.steps.map((_, i) => claim(run, i));
  assert.ok(ledger.claim(second));
  assert.ok(ledger.finish(second, "changed", run.at + 1));
  assert.equal(viewRun(cfg, run).reason, "approval");
  markReviewed(cfg, run.steps[0]);
  assert.equal(hasReviewed(cfg, approval), true);
  assert.equal(viewRun(cfg, run).status, "queued");
  assert.ok(ledger.claim(first));
  assert.equal(viewRun(cfg, run).status, "in-flight");
  assert.ok(ledger.finish(first, "unknown", run.at + 2));
  assert.ok(ledger.claim(third));
  assert.ok(ledger.claim(fourth));
  assert.ok(ledger.finish(fourth, "stopped", run.at + 3));
  assert.equal(viewRun(cfg, run).status, "unknown");
  assert.equal(viewRun(cfg, run).last?.result, "changed");
});

test("#182 a colliding receipt or damaged run cannot confer credit or disable unrelated stops", t => {
  const { cfg, create, rows, stop } = example(t);
  const affected = create("affected"), other = { ...create("other"), correlation: fingerprint("unrelated") };
  saveRun(cfg, affected);
  saveRun(cfg, other);
  const unrelated = rows().find(r => r.correlation === viewRun(cfg, other).correlation);
  assert.ok(unrelated?.stop);
  const ledger = currentEffects(cfg);
  const receipt = { ...claim(affected, 0), request: fingerprint("different request") };
  assert.ok(ledger.claim(receipt));
  assert.equal(interruption(cfg, affected)?.reason, "checkpoint");
  assert.ok(ledger.finish(receipt, "changed", affected.at + 1));
  const held = rows().find(r => r.correlation === viewRun(cfg, affected).correlation);
  assert.equal(held?.status, "blocked");
  assert.equal(held?.last, undefined);
  assert.equal(held?.stop, undefined);
  writeFileSync(join(cfg.dataDir, "execution-runs", "run-" + affected.id, "entry.json"), "damaged");
  assert.equal(rows().filter(r => r.reason === "unavailable" && !r.stop).length, 1);
  assert.ok(stop(unrelated.stop));
  assert.equal(viewRun(cfg, other).status, "stopped");
});
