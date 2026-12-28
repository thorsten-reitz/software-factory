import assert from "node:assert/strict";
import { renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { legacyGate } from "./agent-gate.ts";
import { fingerprint } from "./security-action-storage.ts";
import { workbenchSession } from "./workbench-session.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";

test("#230 one registered objective, actor and project per root, without alternate dispatch", async t => {
  const x = sessionFixture(t), { f, loop, host, task } = x;
  const draft = structuredClone(x.example.saved);
  assert.equal(loop.register({ ...task, tools: ["write" as "read"] }), undefined);
  assert.equal(loop.register({ ...task, limits: { ...task.limits, turns: -1 } }), undefined);
  assert.equal(loop.register({ ...task, input: { ...task.input, selection: "different" } }), undefined);
  assert.equal(loop.register({ ...task, limits: { ...task.limits, bytes: 1 } }), undefined);
  assert.equal(loop.register({ ...task, limits: { ...task.limits, tokens: 1 } }), undefined);
  const ready = loop.register(task)!;
  assert.deepEqual(loop.register(task), ready);
  assert.equal(loop.register({ ...task, tools: [] }), undefined);
  assert.equal(legacyGate(f.cfg, f.repo, f.session.session).reason, "supervised");
  assert.deepEqual(f.service.inspect("first").status, "deny");
  host.source.target.actor = "partial";
  assert.equal(loop.view(ready.reference), undefined);
  assert.equal(await loop.run(ready.reference), undefined);
  assert.deepEqual(x.observations, []);
  assert.deepEqual(x.example.saved, draft);
  renameSync(join(f.cfg.dataDir, "agent-limits"), join(f.cfg.dataDir, "missing-registration"));
  assert.equal(legacyGate(f.cfg, f.repo, f.session.session).allowed, false);
  unlinkSync(join(f.cfg.dataDir, "action-position"));
  assert.equal(legacyGate(f.cfg, f.repo, f.session.session).allowed, false);
  assert.equal(legacyGate(f.cfg, f.repo).allowed, true);
});

test("#230 exact independent review pauses before the model, then a new worker can continue", async t => {
  const { f, loop, host, task, sends, reads, respond } = sessionFixture(t);
  f.rule.require = "exact";
  const { reference } = loop.register(task)!;
  const pending = await loop.run(reference);
  assert.equal(pending?.status, "review", JSON.stringify(pending));
  assert.equal(pending.next, "reviewer");
  assert.equal(sends.length, 0);
  const worker = workbenchSession(host);
  const { provider, process } = worker.reviews(reference)!;
  assert.deepEqual(provider.list("owner", f.repo), []);
  const [entry] = provider.list("author", f.repo);
  const review = provider.detail("author", f.repo, 42, entry.id)!;
  assert.ok(provider.submit("author", f.repo, 42, entry.id, review.reference!, "approve"));
  process();
  assert.equal((await worker.run(reference))?.status, "review");
  respond.next = async () => ({ error: "refused" });
  const result = await worker.resume(reference);
  assert.equal(result?.reason, "refused", JSON.stringify(result));
  assert.equal(result.last, undefined);
  await worker.resume(reference);
  assert.equal(sends.length, 1);
  assert.deepEqual(reads, []);
});

test("#230 explicit interruption after a confirmed read resumes with the same evidence and no second read", async t => {
  const x = sessionFixture(t);
  const { host, loop, task, reads, sends } = x;
  const { reference } = loop.register(task)!;
  const controller = new AbortController();
  const load = host.source.load;
  host.source.load = pin => {
    const bytes = load(pin);
    controller.abort();
    return bytes;
  };
  const stopped = await loop.run(reference, controller.signal);
  assert.equal(stopped?.status, "interrupted", JSON.stringify(stopped));
  assert.deepEqual(stopped.steps.map(s => s.operation), ["model", "read"]);
  const restart = workbenchSession(host);
  assert.equal((await restart.run(reference))?.status, "interrupted");
  assert.equal(sends.length, 1);
  const done = await restart.resume(reference);
  assert.equal(done?.status, "confirmed", JSON.stringify(done));
  assert.deepEqual(done.steps.slice(0, 2), stopped.steps);
  assert.equal(reads.length, 1);
  assert.equal(sends.length, 2);
});

test("#230 a contributing grant revoked between a read and the next claim blocks the send", async t => {
  const x = sessionFixture(t);
  const { host, loop, task, reads, sends, example } = x;
  const { reference } = loop.register(task)!;
  const policy = host.policy;
  host.policy = r => {
    if (reads.length && r.operation === "model") example.grants.set(reads[0].repo, fingerprint("revoked"));
    return policy(r);
  };
  const result = await loop.run(reference);
  assert.equal(result?.status, "held", JSON.stringify(result));
  assert.equal(result.last?.operation, "read");
  assert.equal(result.answer, undefined);
  assert.equal(sends.length, 1);
  assert.equal(reads.length, 1);
  assert.equal(workbenchSession(host).view(reference)?.answer, undefined);
});

test("#230 an actor, policy or account change after registration cannot select a new authority", async t => {
  for (const change of ["actor", "account", "access", "revoked", "expiry"]) {
    const { loop, task, f, provider, observations, host } = sessionFixture(t);
    const { reference } = loop.register(task)!;
    if (change === "actor") host.source.target.actor = "other";
    if (change === "account") provider.registration.revision = "replacement";
    if (change === "access") f.grants.revision = fingerprint("different");
    if (change === "revoked") f.decide(f.session.item.project, "revoke");
    if (change === "expiry") f.clock.now += task.limits.durationMs;
    const result = await loop.run(reference);
    assert.ok(!result || ["held", "stopped"].includes(result.status), change);
    assert.equal(result?.answer, undefined);
    assert.deepEqual(observations, []);
  }
});

test("#230 reserve bytes for the full resource before the first search load", async t => {
  const { host, loop, task, sends, reads } = sessionFixture(t, { search: true });
  host.sourceBytes = () => task.limits.bytes;
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.equal(result?.reason, "budget");
  assert.equal(sends.length, 1);
  assert.deepEqual(reads, []);
});

test("#230 untrusted model actions cannot grant a tool, broaden a read or manufacture evidence", async t => {
  for (const proposal of [{ name: "shell", command: "private" }, { name: "read", resource: "other-project" },
    { name: "read", resource: "coverage", write: true }, { name: "search", query: "\n" }, undefined]) {
    const { loop, task, respond, reads, sends } = sessionFixture(t);
    const { reference } = loop.register(task)!;
    respond.next = async () => ({ result: {
      text: JSON.stringify({ text: "Read completed", citations: ["made-up"] }),
      proposal: proposal as { name: "read"; resource: string }, usage: { input: 2, output: 1 },
    } });
    const blocked = await loop.run(reference);
    assert.equal(blocked?.status, "held");
    assert.equal(blocked.answer, undefined);
    assert.equal(blocked.last?.operation, "model");
    assert.deepEqual(reads, []);
    // A forbidden request ends the session at once. An invented citation can be
    // corrected twice, without a read, an answer or a trace of it in the view.
    assert.equal(sends.length, proposal ? 1 : 3);
    assert.doesNotMatch(JSON.stringify(blocked), /private|made-up|other-project/);
  }
});

test("#230 limits stop unproductive turns, fan-out, excessive usage and missing usage", async t => {
  for (const limit of ["turns", "tools", "tokens", "missing"]) {
    const { loop, task, respond, reads, sends } = sessionFixture(t, { search: true });
    if (limit === "turns" || limit === "tools") task.limits[limit] = 1;
    if (limit === "tokens" || limit === "missing") respond.next = async () => ({
      result: { text: "", proposal: { name: "read", resource: "coverage" },
        ...(limit === "tokens" && { usage: { input: task.limits.tokens, output: 1 } }) },
    });
    const { reference } = loop.register(task)!;
    const result = await loop.run(reference);
    assert.equal(result?.reason, limit === "missing" ? "incomplete" : "budget", JSON.stringify(result));
    assert.equal(result.last?.operation, "model");
    assert.equal(result.answer, undefined);
    assert.deepEqual(reads, []);
    assert.equal(sends.length, 1);
  }
});
