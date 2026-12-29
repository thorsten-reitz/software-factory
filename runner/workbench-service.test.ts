import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { loopbackKey } from "./anthropic-model.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { installation } from "./workbench-service-fixture.ts";
import { syntheticMessages } from "./workbench-registration-fixture.ts";

test("#292 installed admin, assistant and Legacy runner: scoped offers, requests, receipts, usage and recovery", { timeout: 180000 }, async t => {
  const x = await installation(t);
  const { page, ask, request, control, chat, runner, sends, status, primary, other, setModels } = x;
  assert.equal((await runner.call()).reason, "legacy");
  const p = await page();
  assert.equal(p.live.mode, "live", JSON.stringify(p.live));
  assert.equal(p.live.offers.length, 2);
  assert.equal(p.live.offers[1].account, other.accountLabel);
  assert.ok(!(await page("contributor")).live.offers);
  await ask(p, "forged", 0, 412, "a".repeat(64));
  await ask(p, "What checks apply?", 1);
  assert.equal(sends.length, 0);
  await x.restartAdmin();
  await chat().call();
  const ready = await page();
  assert.equal(ready.live.pending?.status, "ready", JSON.stringify(ready.live));
  assert.equal(ready.live.account, other.accountLabel);
  assert.equal(ready.live.remaining.turns, x.profile.limits.turns - 2);
  assert.equal(sends.length, 2);
  assert.ok(sends.every(body => JSON.parse(body.toString()).model === other.model && !body.includes(loopbackKey)));
  const ledger = inspectHistory(x.cfg, fingerprint(policyWorkItem(x.repo, "issue", x.item.number)), Date.now());
  assert.deepEqual(ledger.rows.filter(r => r.kind === "observed" && r.operation === "model").map(r => r.payload),
    sends.map(bytes => digest(bytes)));
  const collected = await control(ready, "collect");
  assert.equal(collected.turns[0].live.citations[0].text, x.profile.resources[0].text);
  assert.equal((await request("document")).document.text, x.text);
  assert.equal((await page("contributor")).turns.length, 0);
  assert.deepEqual((await status()).usage, [{ model: other.model, input: 102, output: 24, unknown: 0 }]);
  setModels(primary);
  await ask(collected, "stale", 1, 412);
  assert.equal((await page()).live.offers.length, 1);
  setModels(primary, other);
  assert.equal((await ask(await page(), "Don't send me")).live.pending.status, "running");
  await chat().stop();
  assert.equal((await page()).live.reason, "service");
  assert.equal((await request("document")).document.text, x.text);
  assert.equal((await runner.call()).reason, "legacy");
  await x.restartAssistant();
  await chat().call();
  const expired = await page();
  assert.equal(expired.live.pending?.reason, "changed", JSON.stringify(expired.live));
  assert.equal(sends.length, 2);
  for (const path of readdirSync(x.cfg.dataDir, { recursive: true, withFileTypes: true })) {
    if (path.isFile()) assert.ok(!readFileSync(join(path.parentPath, path.name)).includes(loopbackKey));
  }
  assert.ok(!JSON.stringify(await status()).includes("What checks apply?"));
});

test("#292 invalid or absent activation and ineligible destinations never affect Legacy", { timeout: 120000 }, async t => {
  const x = await installation(t);
  const { page, runner, setModels, primary, other, key, configure, chat, ask, sends, status } = x;
  const verify = async (reason: string) => {
    const p = await page();
    assert.equal(p.live.reason, reason);
    assert.equal(p.live.offers, undefined);
    assert.ok(p.editable);
    assert.equal((await status()).enabled, false);
    if (reason !== "recording") assert.equal((await runner.call()).reason, "legacy");
    await chat().call();
    assert.equal(sends.length, 0);
  };
  configure({ workbenchAssistant: undefined });
  await verify("off");
  configure({ workbenchAssistant: { enabled: true, url: "https://invalid.example" } });
  await verify("invalid");
  configure({ agentExecution: { ...x.cfg.agentExecution, deployment: "test" } });
  await verify("recording");
  configure();
  const bad = { ...primary, protocol: "openai" };
  setModels(bad);
  await verify("registration");
  setModels({ ...primary, account: "other" });
  await verify("qualification");
  setModels({ ...primary, audience: "someone-else" });
  await verify("qualification");
  setModels({ ...primary, settings: { ...primary.settings, temperature: 1 } }, other);
  const one = await page();
  assert.deepEqual(one.live.offers.map((o: any) => o.model), [other.model]);
  await ask(one, "Do not change the model behind this question.");
  setModels(primary);
  await chat().call();
  assert.equal(sends.length, 0);
  setModels(primary, other);
  await chat().call();
  assert.equal(sends.length, 0);
  writeFileSync(key, "wrong-key");
  assert.ok(["registration", "credential", "qualification"].includes((await page()).live.reason));
  assert.equal(sends.length, 0);
});

test("#292 only one listening worker, stop, spending cap and lost response all fence subsequent polls", { timeout: 180000 }, async t => {
  const x = await installation(t);
  const { page, ask, control, sends, chat, status, request } = x;
  await x.start("assistant", true);
  const queued = await ask(await page(), "Stop this");
  await control(queued, "stop");
  await chat().call();
  assert.equal(sends.length, 0);
  const marker = "ghp_" + "1234567890abcdef".repeat(2);
  assert.equal((await ask(await page(), "This contains " + marker, 0, 422)).error, "credential-content");
  await chat().call();
  const blocked = await page();
  for (const entry of readdirSync(x.cfg.dataDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) assert.ok(!readFileSync(join(entry.parentPath, entry.name)).includes(marker));
  }
  assert.equal(sends.length, 0);
  x.respond((_, res) => res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({
    type: "error", error: { type: "rate_limit_error", details: { error_code: "enforced_spend_limit_reached" } },
  })));
  await ask(blocked, "What do the limits mean?");
  await chat().call();
  const capped = await page();
  assert.equal(capped.live.pending.reason, "spending", JSON.stringify(capped.live));
  assert.equal((await status()).lastError, "spending");
  assert.equal((await status()).held, 1);
  await chat().call();
  assert.equal(sends.length, 1);
  assert.equal((await request("document")).document.text, x.text);
  x.respond((_, res) => res.destroy());
  await ask(capped, "New independent question");
  await chat().call();
  assert.equal((await page()).live.pending.status, "uncertain");
  await chat().stop();
  await x.restartAssistant();
  await x.restartAdmin();
  await chat().call();
  const lost = await page();
  assert.equal(lost.live.pending.status, "uncertain");
  assert.deepEqual(lost.live.pending.retry, []);
  assert.equal(lost.live.pending.canResume, false);
  assert.equal(sends.length, 2);
});

test("#292 the issue must match exactly and a lost reply cannot move a request to a second registration", { timeout: 120000 }, async t => {
  const x = await installation(t);
  const { page, ask, control, chat, request, sends, row } = x;
  const start = await page();
  row.sourceRevision = "2026-12-01T00:00:00.000Z";
  const stale = await page();
  assert.ok(stale.editable, "older issue timestamps still allow local editing");
  assert.equal(stale.live.reason, "stale");
  await ask(start, "stale", 0, 412);
  row.sourceRevision = x.item.sourceRevision;
  Object.assign(row, { terminal: true });
  assert.equal((await page()).live.offers, undefined);
  await ask(start, "closed", 0, 412);
  Object.assign(row, { terminal: false });
  const command = { action: "ask", lang: "en", selection: x.text, start: 0, end: x.text.length,
    requestId: randomUUID(), version: start.version, base: start.base, prompt: "Check these endpoints" };
  const [first, second] = start.live.offers;
  const queued = await request("conversation", command, start.live.token, first.id);
  await control(queued, "stop");
  await x.restartAdmin();
  await request("conversation", command, start.live.token, second.id, 412);
  await chat().call();
  assert.equal(sends.length, 0);

  x.respond((_, res) => res.writeHead(400).end(JSON.stringify({
    type: "error", error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." },
  })));
  const next = await ask(await page(), "A separate question", 1);
  await chat().call();
  for (const entries of [[x.primary, x.other], [x.other, x.primary]]) {
    x.setModels(...entries);
    const current = await page();
    assert.equal(current.live.pending.requestId, next.live.pending.requestId);
    assert.equal(current.live.pending.reason, "spending");
  }
  assert.equal(sends.length, 1);
});

test("#292 disable or revoke access between submission and claim across service restarts", { timeout: 120000 }, async t => {
  const x = await installation(t);
  const { page, ask, chat, configure, sends, runner } = x;
  await ask(await page(), "Check before sending");
  configure({ workbenchAssistant: { enabled: false } });
  await chat().call();
  await chat().stop();
  await x.restartAssistant();
  assert.equal((await page()).live.reason, "off");
  configure();
  await chat().call();
  assert.equal(sends.length, 0);
  await ask(await page(), "Recheck my access");
  x.approve("fail-access");
  await chat().call();
  assert.ok(!(await page()).live.offers);
  await chat().stop();
  await x.restartAssistant();
  assert.equal(sends.length, 0);
  assert.equal((await runner.call()).reason, "legacy");
});

test("#292 only the independent project reviewer can submit a review across the socket boundary", { timeout: 120000 }, async t => {
  const x = await installation(t, true);
  const { page, ask, chat, sends, review } = x;
  await ask(await page(), "Needs a human decision");
  await chat().call();
  assert.equal((await page()).live.pending.status, "review");
  assert.equal(await review("owner"), null);
  assert.equal(await review("contributor"), null);
  assert.equal((await review("author")).status, "pending");
  await x.restartAdmin();
  await chat().stop();
  await x.restartAssistant();
  assert.equal(await review("author", true), true);
  await chat().call();
  assert.equal((await page()).live.pending.status, "refused");
  assert.equal(sends.length, 0);
});

test("#292 drain, restart and explicitly resume a verified checkpoint without repeating the first send", { timeout: 120000 }, async t => {
  const x = await installation(t);
  const { page, ask, chat, sends, control } = x;
  x.respond(async (body, res) => {
    if (sends.length === 1) await chat().drain();
    res.writeHead(200, { "content-type": "text/event-stream" }).end(syntheticMessages(body));
  });
  await ask(await page(), "Can a disconnected network pass?");
  await chat().call();
  const partial = await page();
  assert.equal(partial.live.pending?.status, "interrupted", JSON.stringify(partial.live));
  await chat().stop();
  await x.restartAssistant();
  await x.restartAdmin();
  const resumed = await page();
  assert.equal(resumed.live.pending.canResume, true, JSON.stringify(resumed.live));
  assert.equal(resumed.live.pending.checkpoint, partial.live.pending.checkpoint);
  assert.equal(resumed.live.pending.retry[1].account, x.other.accountLabel);
  assert.equal(sends.length, 1);
  await control(resumed, "resume");
  await chat().call();
  const ready = await page();
  assert.equal(ready.live.pending?.status, "ready", JSON.stringify(ready.live));
  assert.equal(sends.length, 2);
  assert.ok(!sends[0].equals(sends[1]));
  assert.equal(ready.live.pending.attempt, 2);
});

test("#292 a fresh registration can take only the explicitly selected retry context", { timeout: 120000 }, async t => {
  const x = await installation(t);
  const { page, ask, chat, sends, request } = x;
  x.respond(async (body, res) => {
    if (sends.length === 1) await chat().drain();
    res.writeHead(200, { "content-type": "text/event-stream" }).end(syntheticMessages(body));
  });
  await ask(await page(), "PRIVATE_OLD_INSTRUCTION");
  await chat().call();
  await chat().stop();
  await x.restartAssistant();
  const paused = await page(), { requestId, retry } = paused.live.pending;
  const next = retry[1];
  assert.ok(next.context.includes(x.text) && !next.context.includes("PRIVATE_OLD_INSTRUCTION"));
  const command = { action: "retry", requestId, reference: next.reference, settings: next.id, transfer: true };
  const queued = await request("conversation", command, paused.live.token);
  assert.equal(queued.live.account, x.other.accountLabel);
  await chat().call();
  const ready = await page();
  assert.equal(ready.live.pending?.status, "ready", JSON.stringify(ready.live));
  assert.equal(ready.live.pending.parent, paused.live.pending.receipt);
  assert.notEqual(ready.live.pending.receipt, paused.live.pending.receipt);
  assert.equal(sends.length, 3);
  assert.ok(sends.slice(1).every(body => JSON.parse(body.toString()).model === x.other.model &&
    !body.includes("PRIVATE_OLD_INSTRUCTION")));
});
