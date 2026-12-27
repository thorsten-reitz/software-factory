import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { executionFixture } from "./execution-fixture.ts";
import { executionRunner, recheckExecutions } from "./execution-runner.ts";
import { currentEffects, loadRun, runKey } from "./execution-scope.ts";
import { registerSession, projectCalls, requestLimit } from "./agent-limits.ts";
import { recordingAgent } from "./agent-calls.ts";
import { actionJournal, fingerprint } from "./security-action-events.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { adoption } from "./security-adoption.ts";
import { a, ra } from "./security-adoption-fixture.ts";

type Fixture = Awaited<ReturnType<typeof executionFixture>>;
const item = policyWorkItem(ra, "issue", 42);
function nextAttempt(f: Fixture, mode: "restore" | "retry" | "child") {
  const { spec, key, facts } = f, r = facts.record;
  if (mode !== "restore") {
    registerSession(f.cfg, { session: mode, repo: ra, issue: 42, owner: "owner",
      ...(mode === "child" && { parent: r.session }) });
    r.session = mode;
  }
  r.attempt = "next";
  spec.mode = mode;
  spec.previous = key;
  spec.steps.forEach(s => {
    s.key += "-new";
    if (mode === "child") s.step += "-child";
  });
}

test("#182 only the host can continue the exact checkpoint, skipping the confirmed prefix", async t => {
  const f = await executionFixture(t);
  const { key, runner, host, spec } = f;
  nextAttempt(f, "restore");
  const good = structuredClone(spec);
  for (const field of ["runtime", "model", "role", "task", "head", "checkpoint"] as const) {
    spec[field] = "different";
    assert.equal(runner.queue("restored"), false, field);
    spec[field] = good[field];
  }
  spec.verified = false;
  assert.equal(runner.queue("restored"), false);
  spec.verified = true;
  spec.steps[0].step = "other-effect";
  assert.equal(runner.queue("restored"), false);
  spec.steps = good.steps;
  assert.ok(runner.queue("restored"));
  assert.equal((await runner.dispatch(key)).status, "blocked");
  assert.equal(recordingAgent(host, spec.steps).ready, false);
  assert.equal((await f.service.dispatch("example-model")).status, "deny");
  assert.equal((await executionRunner(host).dispatch("restored")).status, "confirmed");
  assert.deepEqual(actionJournal(f.cfg.dataDir).records(fingerprint(item)).filter(e => e.type === "attempt")
    .map(e => e.request).sort(), ["model-1", "model-2-new"].map(fingerprint).sort());
});

test("#182 a fresh retry drops temporary owner limits and still checks the source", async t => {
  const f = await executionFixture(t);
  const calls = projectCalls(f.host, "owner", { repo: ra, workItem: item, revision: f.revision },
    new Map(["example-assistant", "example-model"].map(id => [id, id])));
  const choice = calls!.flatMap(c => c.options).find(o => o.field === "model")!;
  assert.ok(requestLimit(f.cfg, "owner", f.revision, ra, 42, choice.review));
  assert.equal((await f.runner.dispatch(f.key)).status, "blocked");
  nextAttempt(f, "retry");
  const source = f.documents.live.get("road-guide")!;
  source.access = false;
  assert.equal(f.runner.queue("retry"), false);
  source.access = true;
  assert.ok(f.runner.queue("retry"));
  assert.equal((await f.runner.dispatch("retry")).status, "confirmed");
});

test("#182 child restrictions survive the removal of the original host limit", async t => {
  const f = await executionFixture(t, false);
  f.facts.limits.push({ operations: ["model"], tools: [], models: ["example-assistant/example-model"],
    destinations: ["example-review-space"], audiences: ["engine-team"] });
  assert.ok(f.runner.queue(f.key));
  f.facts.limits = [];
  nextAttempt(f, "child");
  const { record } = f.facts;
  record.initiator = { user: "contributor" };
  assert.equal(f.runner.queue("child"), false);
  record.initiator = { user: "owner" };
  record.model = f.spec.model = "review-model";
  f.facts.evidence[0].inputs.model = f.spec.model;
  assert.equal(f.runner.queue("child"), false);
  record.model = f.spec.model = "example-model";
  f.facts.evidence[0].inputs.model = f.spec.model;
  assert.ok(f.runner.queue("child"));
  f.runner.revoke(f.key);
  assert.equal((await f.runner.dispatch("child")).reason, "revoked");
});

test("#182 a fenced absence needs a new attempt and fresh authority before any send", async t => {
  const f = await executionFixture(t);
  const { runner, key, cfg, host } = f;
  const run = loadRun(cfg, runKey(key))!, step = run.steps[1];
  const ledger = currentEffects(cfg);
  const claim = { effect: step.effect, request: step.request, binding: step.basis, attempt: run.attempt, at: f.now() };
  assert.ok(ledger.claim(claim));
  assert.ok(ledger.finish(claim, "unknown", f.now()));
  nextAttempt(f, "retry");
  assert.equal(runner.queue("retry"), false);
  let fenced = false;
  host.observe = async ({ effect, attempt, binding }) => ({ effect, attempt, binding, result: "absent",
    final: fenced, evidence: fingerprint("destination-proof"), at: f.now() });
  assert.equal((await runner.investigate(key)).status, "unknown");
  fenced = true;
  assert.equal((await runner.investigate(key)).status, "blocked");
  f.facts.resourceAccess = false;
  assert.equal(runner.queue("retry"), false);
  f.facts.resourceAccess = true;
  assert.ok(runner.queue("retry"));
  assert.equal((await runner.dispatch("retry")).status, "confirmed");
  for (const dir of ["execution-runs", "execution-effects"]) {
    const root = join(cfg.dataDir, dir);
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) if (file.endsWith("entry.json"))
      assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /session-42|roads-42|road-guide|OFF_CUSTOMER|example-model|example-review-space/);
  }
});

test("#182 changing the grant under the claim stops the receiver and seals the attempt", async t => {
  const f = await executionFixture(t);
  const { key, host, runner, cfg } = f, lookup = host.lookup;
  const step = loadRun(cfg, runKey(key))!.steps[1];
  let calls = 0;
  host.recorded = async () => { calls++; };
  host.lookup = k => {
    const facts = lookup(k);
    if (currentEffects(cfg).read(step.effect)) facts.resourceAccess = false;
    return facts;
  };
  assert.equal((await runner.dispatch(key)).status, "blocked");
  host.lookup = lookup;
  assert.equal((await runner.dispatch(key)).status, "blocked");
  assert.equal(calls, 0);
});

test("#182 a missed adoption notice, stale checkpoint or expired decision never restores queued authority", async t => {
  for (const change of ["adopt", "head", "expiry", "permission", "target"]) {
    const f = await executionFixture(t);
    const { key, host, runner } = f;
    const current = adoption(host.load, { now: host.now });
    assert.deepEqual(current.rechecks(a), []);
    if (change === "adopt") {
      await f.stage({ automatic: true, baselineRevision: 2 });
      assert.ok(current.apply().activated);
    }
    if (change === "head") f.spec.head = "new";
    if (change === "expiry") f.clock.now = f.facts.expiresAt;
    if (change === "permission") f.facts.workflow = false;
    if (change === "target") f.cfg.agentExecution!.target = "off-west";
    recheckExecutions(f.cfg.dataDir, () => assert.fail("Unexpected queue failure"));
    assert.equal(runner.status(key).status, "blocked", change);
    f.spec.head = "head-1";
    f.facts.workflow = true;
    f.cfg.agentExecution!.target = "off-east";
    assert.equal((await executionRunner(host).dispatch(key)).status, "blocked", change);
  }
});

test("#182 actor loss during a child call interrupts work and still requires destination evidence", async t => {
  const f = await executionFixture(t);
  nextAttempt(f, "child");
  f.host.queued = () => ["child"];
  assert.ok(f.runner.queue("child"));
  const sent = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>();
  f.host.recorded = async (_, signal) => {
    sent.resolve(signal);
    await finish.promise;
    throw Error("Lost reply");
  };
  const pending = f.runner.dispatch("child");
  try {
    const signal = await Promise.race([sent.promise, pending.then(() => assert.fail("expected child to start"))]);
    f.facts.resourceAccess = false;
    f.runner.recheck();
    assert.ok(signal.aborted);
    assert.equal(f.runner.status("child").status, "in-flight");
  } finally { finish.resolve(); }
  assert.equal((await pending).status, "unknown");
  f.host.observe = async ({ effect, attempt, binding }) => ({ effect, attempt, binding, result: "observed",
    final: true, evidence: fingerprint("late reply"), at: f.now() });
  const view = await f.runner.investigate("child");
  assert.equal(view.status, "blocked");
  assert.equal(view.last?.result, "observed");
  f.facts.resourceAccess = true;
  assert.equal((await f.runner.dispatch("child")).status, "blocked");
});

test("#182 a real adoption reference prompts inspection without starting work", async t => {
  const f = await executionFixture(t);
  const samples = () => [{ repo: ra, action: "send" as const, workItem: item, queued: f.key,
    inputs: { ...f.facts.evidence[0].inputs } }];
  const current = adoption(f.host.load, { now: f.now, samples });
  await f.stage({ automatic: true, workItem: item });
  assert.equal(current.apply().activated, 2);
  assert.ok(current.rechecks(a).some(hint => hint.queueRef === fingerprint(f.key)));
  f.runner.recheck();
  assert.equal(f.runner.status(f.key).status, "blocked");
  assert.equal(actionJournal(f.cfg.dataDir).records(fingerprint(item)).filter(e => e.type === "attempt").length, 1);
});
