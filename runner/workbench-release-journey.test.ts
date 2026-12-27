// Offline release rehearsal. The adapter records the exact wire bodies. It
// cannot count as the separately authorised model or disposable PR exercise.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { legacyGate } from "./agent-gate.ts";
import { assistanceRevision } from "./foss-assistance.ts";
import { getState } from "./issues.ts";
import { markReady } from "./jobs.ts";
import { fingerprint } from "./security-action-storage.ts";
import { rb, rc } from "./security-adoption-fixture.ts";
import { checkedEffects } from "./shell.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import { workbenchInvestigation } from "./workbench-investigation.ts";
import { engineeringStatus } from "./workbench-routing.ts";

const withheld = "PRIVATE_CUSTOMER_CANARY";
const draft = roadDraft + "\n" + withheld;

type Recording = ReturnType<typeof conversationFixture> & ReturnType<typeof conversationClient> & { tick: () => Promise<void> };

function recording(name: string, run: (x: Recording) => Promise<void>) {
  test("#233 " + name, async t => {
    const host = conversationFixture(t, true);
    const client = conversationClient(host);
    const probes = t.mock.method(globalThis, "fetch", async () => { throw Error("No network in a recording"); });
    let effects = 0;
    await checkedEffects(() => {
      // The outer guard runs at entry. Any later invocation would reach
      // the GitHub command or a container boundary.
      if (++effects > 1) throw Error("Unexpected external effect");
    }, async () => {
      await client.save(draft);
      await run({ ...host, ...client, tick: async () => { await host.restart().tick(); } });
    });
    assert.equal(effects, 1);
    assert.equal(probes.mock.callCount(), 0);
    assert.deepEqual(host.f.received, []);
    assert.ok(host.sends.every(bytes => !bytes.includes(withheld)));
    assert.deepEqual(getState(host.f.cfg, host.f.repo, host.f.item.number), {});
  });
}

recording("a separate Legacy check can queue during an OFF model call and survives disable and restart", async x => {
  const { f, page, submit, control, collect, decide, call, tick, respond, sends, reads,
    example, history, observations, sessions } = x;
  const { cfg } = f;
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const send = respond.next;
  respond.next = async (...args) => {
    started.resolve();
    await release.promise;
    return send(...args);
  };

  const before = (await call("document")).document;
  const initial = await page();
  assert.equal(initial.live.mode, "test");
  await submit(initial);
  assert.equal(sends.length, 0);
  const run = tick();
  try {
    await Promise.race([started.promise, run]);
    assert.equal((await page()).live.pending.steps[0].state, "sent");
    assert.equal(engineeringStatus(cfg, rc).mode, "legacy");
    markReady(cfg, rc, 7, "check", "new", new Date(f.now()));
    assert.equal(legacyGate(cfg, f.repo, [...sessions.keys()][0], "retry").reason, "supervised");
  } finally {
    release.resolve();
    await run;
  }

  const interrupted = await page();
  assert.equal(interrupted.live.pending.status, "interrupted");
  await control(interrupted, "resume");
  await tick();
  const ready = await page(), pending = ready.live.pending;
  assert.equal(pending.status, "ready");
  assert.equal(pending.attempt, 2);
  assert.equal(pending.receipt, interrupted.live.pending.receipt);
  const reply = await collect(ready), turn = reply.turns[0];
  assert.equal(turn.live.mode, "test");
  const pin = example.live.get("coverage")!;
  assert.ok(pin.kind === "file");
  assert.deepEqual(reads, [pin]);
  const [citation] = turn.live.citations;
  assert.ok(citation.label.startsWith(pin.path + " @ " + pin.revision));
  assert.equal(citation.text, example.bodies.get(pin.id));
  await decide(reply, { action: "answer", turn: turn.id, answer: "Measure components" });

  // Compare the Workbench projection with both independent observations
  // (the recording receiver and the source reader) and the action witness.
  const receipts = history().filter(r => r.kind === "observed" && r.operation !== "control");
  assert.deepEqual(receipts.map(r => r.operation), ["model", "source-read", "model"]);
  assert.deepEqual(receipts.map(r => ({ operation: r.operation, payload: r.payload, claim: r.request })), observations);
  assert.ok(receipts.every(r => r.result && r.policy && r.run === pending.receipt));
  assert.deepEqual(turn.live.steps.map((s: any) => s.evidence), receipts.map(r => r.result));
  assert.equal(sessions.size, 1);
  const settings = cfg.workbenchAssistant;
  cfg.workbenchAssistant = { enabled: false };
  await tick();
  assert.equal((await page()).live.mode, "unavailable");
  assert.equal(engineeringStatus(cfg, rc).mode, "legacy");
  assert.deepEqual(getState(cfg, rc, 7), { ready: { phase: "check", mode: "new", at: new Date(f.now()).toISOString() } });
  cfg.workbenchAssistant = settings;
  x.restart().recover();
  await tick();
  assert.equal((await page()).turns[0].live.decision.answer, "Measure components");
  assert.deepEqual((await call("document")).document, before);
  assert.equal(sends.length, 2);
  assert.equal(reads.length, 1);
});

recording("customer bytes, unsupported writes and a changed grant cannot cross a receiver boundary", async x => {
  const { f, page, submit, message, call, tick, example, history, respond, sends, reads, sessions } = x;
  const first = await page();
  const forbidden = message(first, "Explain this", "ask", withheld, draft.indexOf(withheld));
  await submit(first, { ...forbidden, action: "write-note" }, 400);
  await submit(first, forbidden);
  await tick();
  assert.equal((await page()).live.pending.reason, "excluded");
  assert.equal(sends.length, 0);
  assert.equal(sessions.size, 0);

  // Only the initial question can reach the model. An unsupported write
  // proposed in the response cannot start another operation or job.
  await submit(first, message(first, "Check the local match."));
  respond.next = async () => ({ result: { text: "", usage: { input: 8, output: 8 },
    proposal: { name: "write-note", resource: "coverage" } as unknown as { name: "read"; resource: string } } });
  await tick();
  const refused = await page();
  assert.equal(refused.live.pending.status, "refused");
  assert.equal(refused.live.pending.reason, "scope");
  await tick();
  assert.equal(sends.length, 1);
  assert.equal(reads.length, 0);
  assert.deepEqual(history().filter(r => r.kind === "dispatch").map(r => r.operation), ["model"]);
  assert.equal(legacyGate(f.cfg, f.repo, [...sessions.keys()][0]).reason, "supervised");
  await submit(refused, message(refused, "Explain the network-wide check."));
  example.grants.set(rb, fingerprint("changed portal grant"));
  await tick();
  const stale = await page();
  assert.equal(stale.live.mode, "unavailable");
  assert.doesNotMatch(JSON.stringify(stale), /PRIVATE_|checks\/coverage/);
  await tick();
  assert.equal(sends.length, 1);
  assert.equal(reads.length, 0);
  assert.equal(sessions.size, 1);
  assert.deepEqual(getState(f.cfg, rc, 7), {});
  assert.equal((await call("document")).document.text, draft);
});

recording("disable and restart preserve witnessed restrictions, local context and evidence without replay", async x => {
  const { f, call, page, submit, control, tick, sends, reads, sessions, history, save } = x;
  const { cfg } = f;
  const context = await call("context");
  const notes = await call("context", { action: "notes", base: context.version, requestId: randomUUID(),
    decisions: withheld, question: "Check network coverage." }, context.token);
  await submit(await page());
  await tick();
  const interrupted = await page();
  const { receipt, checkpoint, limits } = interrupted.live.pending;
  const source = limits.find((l: any) => l.kind === "source" && l.label.includes("coverage"));
  const limited = await control(interrupted, "restrict", { limit: source.id });
  assert.equal(limited.live.pending.canResume, false);
  const session = [...sessions.keys()][0];
  const desk = workbenchInvestigation({ load: () => cfg, now: f.now, operator: () => "operator",
    lookup: ref => ref === receipt ? { repo: f.repo, issue: f.item.number } : undefined });
  const report = desk.inspect(receipt);
  assert.deepEqual(report?.steps.map(s => s.status), ["observed", "observed"]);
  const before = history();
  assert.ok(before.some(r => r.kind === "approved" && r.policy === fingerprint(assistanceRevision)));
  const settings = cfg.workbenchAssistant;
  cfg.workbenchAssistant = { enabled: false };
  await tick();
  const off = await page();
  assert.ok(off.editable && off.routes.local);
  assert.equal(off.live.mode, "unavailable");
  assert.equal(off.routes.engineering.mode, "legacy");
  assert.equal(legacyGate(cfg, f.repo, session, "retry").reason, "supervised");
  await control(interrupted, "resume", {}, 403);
  assert.equal((await call("context")).version, notes.version);
  assert.equal((await call("document")).document.text, draft);
  assert.deepEqual(desk.inspect(receipt), report);

  cfg.workbenchAssistant = settings;
  x.restart().recover();
  await tick();
  const restored = (await page()).live.pending;
  assert.equal(restored.receipt, receipt);
  assert.equal(restored.checkpoint, checkpoint);
  assert.deepEqual(restored.restrictions, [source.label]);
  assert.equal(restored.canResume, false);
  assert.deepEqual(history(), before);
  assert.equal(sends.length, 1);
  assert.equal(reads.length, 1);
  cfg.workbenchAssistant = { enabled: false };
  await save("Manual correction after disable");
  assert.equal((await call("document")).document.text, "Manual correction after disable");
  assert.equal((await call("context")).decisions, withheld);
  assert.deepEqual(desk.inspect(receipt), report);
});
