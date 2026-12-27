import assert from "node:assert/strict";
import { test } from "node:test";
import { currentEffects } from "./execution-scope.ts";
import { workbenchSession, type SessionHost } from "./workbench-session.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";

type Event = Parameters<NonNullable<SessionHost["onOperation"]>>[0];

test("#232 an interruption before the first send requires the checked attempt and its controls", async t => {
  const { loop, task, host, sends, respond } = sessionFixture(t);
  host.guard = () => "interrupt";
  const { reference } = loop.register(task)!;
  const partial = await loop.run(reference);
  assert.equal(partial?.status, "interrupted");
  assert.ok(partial.checkpoint);
  assert.equal(partial.attempts, 1);
  assert.equal(partial.last, undefined);
  assert.equal(await workbenchSession({ ...host, guard: undefined }).resume(reference, undefined, partial.checkpoint), undefined);
  assert.equal(sends.length, 0);
  host.guard = () => "allow";
  respond.next = async () => ({ error: "refused" });
  const resumed = await workbenchSession(host).resume(reference, undefined, partial.checkpoint);
  assert.equal(resumed?.attempts, 2);
  assert.equal(resumed.pending?.sent, true);
  assert.equal(resumed.reason, "refused");
  assert.equal(sends.length, 1);
});

test("#232 a stop racing pickup cancels before sender handoff and survives restart", async t => {
  const { loop, task, host, sends, history } = sessionFixture(t);
  let stop = false;
  const events: Event[] = [];
  host.guard = () => stop ? "stop" : "allow";
  host.onOperation = event => { events.push(event); stop = true; };
  const { reference } = loop.register(task)!;
  const stopped = await loop.run(reference);
  assert.equal(stopped?.status, "stopped", JSON.stringify(stopped));
  assert.equal(stopped.reason, "cancelled");
  assert.equal(stopped.pending?.sent, false);
  assert.equal(stopped.checkpoint, undefined);
  assert.deepEqual(events.map(e => e.stage), ["proposed"]);
  assert.equal(history().some(row => row.kind === "dispatch"), false);
  stop = false; // A stale worker with no current stop still cannot resume it.
  const restart = workbenchSession(host);
  assert.equal((await restart.run(reference))?.status, "stopped");
  assert.equal((await restart.resume(reference))?.status, "stopped");
  assert.equal(sends.length, 0);
});

test("#232 a durable dispatch claim alone does not mean data was sent", async t => {
  const { loop, task, host, sends, history, f } = sessionFixture(t);
  const ledger = currentEffects(f.cfg);
  host.guard = step => ledger.read(step.effect) ? "stop" : "allow";
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.equal(result?.status, "stopped", JSON.stringify(result));
  assert.equal(result.reason, "cancelled");
  assert.equal(result.pending?.sent, false);
  assert.equal(ledger.read(result.pending!.effect)?.state, "stopped");
  assert.ok(history().some(r => r.kind === "dispatch" && r.request === result.pending?.request));
  assert.equal(sends.length, 0);
});

test("#232 handoff to the provider followed by cancellation stays unknown across restart", async t => {
  const { loop, task, host, sends, reads, respond, history, f } = sessionFixture(t);
  const abort = new AbortController(), events: Event[] = [];
  host.guard = () => abort.signal.aborted ? "stop" : "allow";
  host.onOperation = event => {
    events.push(event);
    if (event.stage === "sent") abort.abort();
  };
  respond.next = async (_body, _tools, signal, delta) => {
    delta("PRIVATE_PARTIAL");
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    throw Error("Transport lost");
  };
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference, abort.signal);
  assert.equal(result?.status, "held", JSON.stringify(result));
  assert.equal(result.reason, "uncertain");
  assert.equal(result.pending?.sent, true);
  assert.deepEqual(events.map(e => e.stage), ["proposed", "sent"]);
  const pending = result.pending!;
  assert.deepEqual(pending.sources, []);
  assert.equal(pending.destination, f.session.destination);
  assert.equal(pending.provider, f.session.provider);
  assert.equal(pending.audience, f.session.audience);
  assert.equal(currentEffects(f.cfg).read(pending.effect)?.state, "unknown");
  assert.ok(history().some(r => r.kind === "unknown" && r.request === pending.request &&
    r.attempt === pending.attempt && r.run === reference && r.effect === pending.effect));
  const restart = workbenchSession(host);
  assert.equal(restart.view(reference)?.pending?.sent, true);
  assert.equal((await restart.resume(reference))?.status, "held");
  assert.equal(sends.length, 1);
  assert.equal(reads.length, 0);
  assert.doesNotMatch(JSON.stringify([events, result]), /PRIVATE_|road network|session-42/);
});

test("#232 a verified checkpoint skips confirmed effects and distinguishes resumed attempts", async t => {
  const { loop, task, host, sends, reads, history } = sessionFixture(t);
  const events: Event[] = [];
  let pause = true;
  host.onOperation = event => { events.push(event); };
  host.guard = step => pause && step.operation === "model" && step.sources.length ? "interrupt" : "allow";
  const { reference } = loop.register(task)!;
  const partial = await loop.run(reference);
  assert.equal(partial?.status, "interrupted", JSON.stringify(partial));
  assert.ok(partial.checkpoint);
  assert.equal(partial.attempts, 1);
  assert.equal(partial.operations?.[1].source, "coverage");
  assert.equal(partial.last?.operation, "read");
  assert.deepEqual(events.map(e => e.stage), ["proposed", "sent", "confirmed", "proposed", "confirmed"]);
  pause = false;
  const restarted = workbenchSession(host);
  assert.equal(restarted.view(reference)?.checkpoint, partial.checkpoint);
  assert.equal(await restarted.resume(reference), undefined);
  assert.equal(await restarted.resume(reference, undefined, "wrong"), undefined);
  assert.equal((await restarted.run(reference))?.status, "interrupted");
  assert.equal(sends.length, 1);
  const result = await restarted.resume(reference, undefined, partial.checkpoint);
  assert.equal(result?.status, "confirmed", JSON.stringify(result));
  assert.equal(result.attempts, 2);
  assert.deepEqual(result.steps.slice(0, 2), partial.steps);
  assert.deepEqual(result.operations?.[2].sources, ["coverage"]);
  const observed = history().filter(r => r.kind === "observed" && r.operation !== "control");
  assert.deepEqual(observed.map(r => r.attempt), result.operations!.map(step => step.attempt));
  assert.equal(observed[0].attempt, observed[1].attempt);
  assert.notEqual(observed[0].attempt, observed[2].attempt);
  assert.ok(observed.every(r => r.run === reference));
  await restarted.resume(reference, undefined, partial.checkpoint);
  assert.equal(reads.length, 1);
  assert.equal(sends.length, 2);
});

test("#232 narrowing source use after a confirmed read blocks the next model send", async t => {
  const { loop, task, host, reads, sends } = sessionFixture(t);
  let excluded = "";
  host.guard = step => step.sources.includes(excluded) ? "restricted" : "allow";
  host.onOperation = event => {
    if (event.stage === "confirmed" && event.operation === "read") excluded = event.source!;
  };
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.equal(result?.status, "stopped");
  assert.equal(result.reason, "restricted");
  assert.equal(result.last?.operation, "read");
  assert.equal(result.answer, undefined);
  assert.equal((await workbenchSession(host).resume(reference))?.status, "stopped");
  assert.equal(reads.length, 1);
  assert.equal(sends.length, 1);
});

test("#232 a restriction on final confirmation also withholds delivery and future access", async t => {
  const { loop, task, host, sends } = sessionFixture(t);
  let excluded = false, answered = false;
  host.guard = step => excluded && step.sources.includes("coverage") ? "restricted" : "allow";
  host.onOperation = event => {
    if (event.stage === "confirmed" && event.operation === "model" && event.sources.length) excluded = true;
  };
  host.onProgress = event => { if (event.type === "answer") answered = true; };
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.equal(result?.status, "stopped");
  assert.equal(result.reason, "restricted");
  assert.equal(result.last?.operation, "model");
  assert.equal(result.answer, undefined);
  assert.equal(answered, false);
  assert.equal(sends.length, 2);
  assert.equal(workbenchSession(host).view(reference)?.answer, undefined);
});

test("#232 expired review cannot deliver an approved but unclaimed request", async t => {
  const { f, loop, task, host, sends } = sessionFixture(t);
  f.rule.require = "exact";
  f.rule.expiresAt = f.now() + 100;
  host.guard = () => "allow";
  const { reference } = loop.register(task)!;
  assert.equal((await loop.run(reference))?.status, "review");
  const { provider, process } = loop.reviews(reference)!;
  const [entry] = provider.list("author", f.repo);
  const review = provider.detail("author", f.repo, 42, entry.id)!;
  assert.ok(provider.submit("author", f.repo, 42, entry.id, review.reference!, "approve"));
  process();
  f.clock.now += 101;
  const result = await workbenchSession(host).resume(reference);
  assert.ok(result && result.status !== "confirmed");
  assert.equal(result.attempts, 1);
  assert.equal(sends.length, 0);
});
