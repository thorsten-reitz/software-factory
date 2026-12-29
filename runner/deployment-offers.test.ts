// Exercise the request-only boundary with an in-memory service projection.
// The test never runs a worker or resolves a credential.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import type { Installed } from "../admin/workspace-installed.ts";
import { installedAnthropic, loopbackKey } from "./anthropic-model.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { conversationInbox } from "./workbench-conversation.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationWorker } from "./workbench-conversation-worker.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { installedHost } from "./workbench-installed-host.ts";
import { registeredModels } from "./workbench-registration.ts";
import { loopbackRegistration } from "./workbench-registration-fixture.ts";

function fixture(t: TestContext) {
  const deployment = loopbackRegistration(23456);
  const provider = installedAnthropic(deployment, loopbackKey, 23456)!;
  provider.send = async () => assert.fail("Unexpected network request");
  const model = registeredModels(() => ({ rows: [{ deployment, provider }], reason: "ready", rejected: 0 }))().models[0];
  const x = installedExample(t, model);
  const { cfg, subject, actor, profile, repo, row, text } = x;
  const load = () => cfg;
  const host = installedHost({ load, actor, model, profile: () => profile, refreshIssue: async () => false });
  const original = conversationWorker(host).catalogue(subject)!;
  assert.ok(original);
  const offer = { ...original, actions: ["ask"] as ("ask" | "edit")[], privateEvidence: "PRIVATE_REVIEW" };
  const installed: Installed = {
    reason: "ready", choices: () => [{ account: model.accountLabel, catalogue: model.catalogue, offer }],
    refresh: async () => ({ installed }),
  };
  const handler = createHandler(load, undefined, async () => [], { installed,
    assistance: model.adapter.catalogue, read: async () => [],
    contributions: async (_, name) => ({ sources: name === repo ? [row] : [], incomplete: false }),
    historical: async () => null, clarification: async () => null,
  }, localPolicy(cfg));
  const headers = new Headers();
  const client = conversationClient({ ...x, handler: () => (req: Request) => {
    headers.forEach((v, k) => req.headers.set(k, v));
    return handler(req);
  } });
  const inbox = () => conversationInbox(cfg, subject, offer);
  return { client, headers, offer, installed, inbox, text };
}

test("#302 AC-3 an action is bound to the exact offer, with no stale or forged fallback", async t => {
  const { client, headers, offer, inbox, text } = fixture(t);
  const page = await client.page(), [choice] = page.live.offers;
  assert.deepEqual(page.live.actions, ["ask"]);
  assert.deepEqual(choice.actions, ["ask"]);
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE_REVIEW/);
  const question = client.message(page, "What is checked?", "ask", text);
  headers.set("x-workbench-offer", fingerprint("forged"));
  await client.submit(page, question, 412);
  headers.set("x-workbench-offer", choice.id);
  await client.submit(page, { ...question, action: "edit" }, 412);
  assert.equal(inbox().current, undefined);
  offer.actions = ["edit"];
  const changed = await client.submit(page, question, 412);
  assert.notEqual(changed.live.offers[0].id, choice.id);
  assert.deepEqual(changed.live.offers[0].actions, ["edit"]);
  assert.equal(inbox().current, undefined);
  headers.set("x-workbench-offer", changed.live.offers[0].id);
  // The rejected request did not reserve its ID or queue either action.
  await client.submit(changed, { ...question, action: "edit" });
  assert.equal(inbox().current?.change.action, "edit");
});

test("#302 AC-3 empty or malformed grants expose no deployment details and retain local editing", async t => {
  const { client, headers, installed, offer, inbox, text } = fixture(t);
  const page = await client.page();
  headers.set("x-workbench-offer", page.live.offers[0].id);
  for (const actions of [[], ["ask", "ask"], ["ask", "unknown"], null, "ask"]) {
    Object.assign(offer, { actions });
    const response = await client.submit(page, client.message(page, "Check", "ask", text), 412);
    assert.deepEqual(response.live, { mode: "unavailable", reason: "eligibility" });
    assert.deepEqual(response.routes.assistance, response.live);
    assert.ok(response.routes.local && response.editable);
    assert.doesNotMatch(JSON.stringify(response), /PRIVATE_REVIEW|Pilot account|anthropic|claude-haiku|engine-team/);
  }
  installed.reason = "eligibility";
  installed.choices = () => [];
  const empty = await client.page();
  assert.deepEqual(empty.live, { mode: "unavailable", reason: "eligibility" });
  installed.reason = "PRIVATE_REVIEW";
  assert.doesNotMatch(JSON.stringify(await client.page()), /PRIVATE_REVIEW/);
  assert.equal(inbox().current, undefined);
});

test("#302 AC-3 retry settings cannot transfer or submit a disallowed action", async t => {
  const { client, headers, offer, inbox, text } = fixture(t);
  const page = await client.page();
  headers.set("x-workbench-offer", page.live.offers[0].id);
  await client.submit(page, client.message(page, "What is checked?", "ask", text));
  headers.delete("x-workbench-offer");
  const { journal } = inbox().current!;
  assert.ok(journal.append(0, { status: "interrupted", session: fingerprint("session"),
    reference: fingerprint("receipt"), checkpoint: fingerprint("checkpoint"), steps: [] }, Date.now()));
  // Even if the service exposes an old checkpoint or a handover preview,
  // a newly restricted action cannot be submitted through those controls.
  offer.recovery.release = () => true;
  offer.recovery.verify = () => true;
  offer.actions = ["edit"];
  const current = await client.page();
  const [retry] = current.live.pending.retry;
  assert.deepEqual(retry.actions, ["edit"]);
  assert.equal(retry.context, undefined);
  assert.equal(current.live.pending.canResume, false);
  await client.control(current, "resume", {}, 412);
  const settings = { settings: retry.id, reference: retry.reference };
  await client.control(current, "retry", { ...settings, transfer: true }, 412);
  const fresh = await client.control(current, "retry", { ...settings, transfer: false });
  assert.deepEqual(fresh.live.actions, ["edit"]);
  const request = client.message(fresh, "Review selection", "ask", text);
  await client.submit(fresh, request, 412);
  assert.equal(inbox().current, undefined);
  await client.submit(fresh, { ...request, action: "edit" });
  assert.equal(inbox().current?.change.action, "edit");
});

test("#302 AC-3 a withdrawn action cannot expose or collect a saved reply", async t => {
  const { client, headers, offer, inbox, text } = fixture(t);
  const page = await client.page();
  headers.set("x-workbench-offer", page.live.offers[0].id);
  await client.submit(page, client.message(page, "What is checked?", "ask", text));
  headers.delete("x-workbench-offer");
  const { journal } = inbox().current!, session = fingerprint("session");
  assert.ok(journal.append(0, { status: "ready", session, steps: [], reply: {
    provider: offer.provider, model: offer.model, mode: offer.mode, authority: offer.authority,
    text: "PRIVATE_REPLY", session, steps: [], citations: [],
  } }, Date.now()));
  const ready = await client.page();
  assert.equal(ready.live.pending.text, "PRIVATE_REPLY");
  offer.actions = ["edit"];
  const withdrawn = await client.page();
  assert.deepEqual(withdrawn.live, { mode: "unavailable", reason: "eligibility" });
  assert.deepEqual(withdrawn.routes.assistance, withdrawn.live);
  const rejected = await client.collect(ready, 412);
  assert.deepEqual(rejected.turns, []);
  assert.doesNotMatch(JSON.stringify(rejected), /PRIVATE_REPLY/);
});
