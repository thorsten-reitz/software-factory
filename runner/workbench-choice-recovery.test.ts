// Exercise a linked change of account on the same model, using synthetic
// grants and recording senders. No socket, API credential or live test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { sessionKey } from "./agent-limits.ts";
import { installedAnthropic, loopbackKey } from "./anthropic-model.ts";
import { syntheticFacts } from "./deployment-facts-fixture.ts";
import type { InferenceAccount } from "./inference-accounts.ts";
import type { DispatchGrant } from "./inference-channel.ts";
import { fundedModels } from "./inference-funding.ts";
import { fingerprint } from "./security-action-storage.ts";
import { offerId } from "./workbench-choice.ts";
import { conversationInbox } from "./workbench-conversation.ts";
import { conversationWorker } from "./workbench-conversation-worker.ts";
import { workbenchTargets } from "./workbench-eligibility.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { installedHost } from "./workbench-installed-host.ts";
import { registeredModels, registeredSummary } from "./workbench-registration.ts";
import { loopbackRegistration } from "./workbench-registration-fixture.ts";
import type { State } from "./workbench-session-plan.ts";
import { sessionStore } from "./workbench-session-store.ts";

function fixture(t: TestContext, personal = false) {
  const rows = ["east", "west"].map((id, index) => {
    const port = 23100 + index;
    const deployment = loopbackRegistration(port, { deploymentId: id });
    const provider = installedAnthropic(deployment, loopbackKey, port)!;
    provider.send = async () => assert.fail("No operator fallback");
    return { deployment, provider };
  });
  const registry = registeredModels(() => ({ rows, reason: "ready", rejected: 0 }));
  const bases = registry().models;
  const x = installedExample(t, bases[0], [], { adopt: false });
  const { actor, cfg, repo, project, profile, workspace, subject } = x;
  cfg.admin!.inferenceCredentials = true;
  const load = () => cfg;
  const accounts = bases.map(({ catalogue, deploymentId }, index): InferenceAccount => ({
    id: "billing-" + deploymentId, label: "Pilot " + deploymentId, version: fingerprint(["grant", deploymentId]),
    owner: personal && index ? { kind: "personal", id: actor } : { kind: "project", id: project },
    repo, projects: [project], members: [actor], mandates: [], validFrom: 1, expiresAt: profile.expiresAt - 1000,
    revoked: false, exhausted: false, registration: catalogue.revision, deploymentId,
    deployment: "staging", target: catalogue.target, provider: catalogue.provider, model: catalogue.model,
    destination: "anthropic-messages", audience: "engine-team",
  }));
  const file = join(workspace.root, "accounts.json");
  const save = () => writeFileSync(file, JSON.stringify({ version: 1, personalKeysAllowed: [project], accounts }),
    { mode: 0o600 });
  save();
  const grants: DispatchGrant[] = [], posts: string[] = [];
  const credential = { beforeReturn() {} };
  const choices = fundedModels(load, registry, { file,
    async channel(grant, action) {
      assert.equal(action, "resolve");
      grants.push(grant);
      credential.beforeReturn();
      return "synthetic-" + grant.id;
    },
    sender(marker) {
      assert.equal(marker, "synthetic-" + grants.at(-1)!.id);
      return async bytes => {
        const body = Buffer.from(bytes).toString();
        posts.push(body);
        const { content } = JSON.parse(body).messages.at(-1);
        const { passages } = JSON.parse(typeof content === "string" ? content : content[0].content);
        const usage = { input: 12, output: 15 };
        if (!passages.length) return { result: { text: "", usage, proposal: { name: "read", resource: "coverage" } } };
        return { result: { text: JSON.stringify({ text: "Evidence reviewed", citations: [passages[0].key] }), usage } };
      };
    },
  });
  const models = choices().models.filter(m => m.funding);
  assert.equal(models.length, 2);
  profile.registrations = models.map(registeredSummary);
  x.approve("pass-access");
  x.approve("adopt");
  const rules = [{ level: "project", id: project, profiles: ["strict-eu/v1"] }];
  const facts = models.flatMap((m, i) => workbenchTargets(m).filter(t => !i || t.operation === "ask")
    .map(target => syntheticFacts(target, Date.now())));
  const policy = join(workspace.root, "eligibility.json");
  writeFileSync(policy, JSON.stringify({ version: 1, rules, facts }), { mode: 0o600 });
  cfg.deploymentEligibility = { version: 1, file: policy };

  const hosts = models.map(model => installedHost({ load, actor, model, profile: () => profile, refreshIssue: async () => true }));
  const [first, second] = hosts;
  for (const host of hosts) {
    host.pickup = randomUUID();
    host.peers = () => hosts.filter(peer => peer !== host);
  }
  first.draining = () => posts.length === 1;
  const worker = () => conversationWorker(first);
  const open = () => {
    const offer = worker().catalogue(subject)!;
    assert.ok(offer);
    offer.id = offerId(subject, offer);
    return conversationInbox(cfg, subject, offer);
  };
  const change = { action: "ask" as const, lang: "en" as const, version: 1, base: subject.item.revision,
    requestId: randomUUID(), prompt: "PRIVATE_OLD_QUESTION", selection: x.text, start: 0, end: x.text.length };
  async function pause() {
    assert.ok(open().submit(change));
    await worker().tick();
    assert.equal(posts.length, 1);
    const parent = open().owner!.project();
    assert.ok(parent.canResume);
    const [old, next] = parent.retry;
    assert.equal(old.model, next.model);
    assert.notEqual(old.id, next.id);
    const command = { action: "retry" as const, requestId: change.requestId, reference: next.reference,
      settings: next.id, transfer: true };
    first.draining = () => false;
    return { command, parent, next };
  }
  return { ...x, first, second, worker, open, grants, posts, accounts, save, change, pause, credential };
}

test("#303 AC-4 a replaced offer during credential lookup cannot pass the final dispatch claim", async t => {
  const { open, worker, first, credential, change, grants, posts } = fixture(t);
  assert.ok(open().submit(change));
  // Ask itself remains allowed but the set of reviewed actions has changed.
  assert.ok(first.actions?.includes("edit"));
  credential.beforeReturn = () => { first.actions = ["ask"]; };
  await worker().tick();
  assert.equal(grants.length, 1);
  assert.equal(posts.length, 0);
  await worker().tick();
  assert.equal(grants.length, 1);
  assert.equal(posts.length, 0);
});

test("#303 AC-5 the approved handover starts an independent account session and resumes only there", async t => {
  const { pause, open, worker, first, second, cfg, posts, grants, text, accounts } = fixture(t);
  const { command, parent, next } = await pause();
  assert.equal(next.context, "Explain the selection with citations.\n\n" + text);
  assert.ok(!open().owner!.request({ ...command, settings: parent.retry[0].id }));
  assert.ok(open().owner!.request(command));
  first.draining = () => posts.length === 2;
  await worker().tick();
  const child = open().owner!.project();
  assert.equal(child.parent, parent.receipt);
  assert.notEqual(child.receipt, parent.receipt);
  assert.equal(child.attempt, 1);
  assert.equal(posts.length, 2);
  first.pickup = randomUUID();
  second.pickup = randomUUID();
  first.draining = () => false;
  const resumed = open().owner!;
  assert.ok(resumed.project().canResume);
  assert.ok(!resumed.request({ action: "resume", requestId: parent.requestId, reference: parent.reference }));
  assert.ok(resumed.request({ action: "resume", requestId: child.requestId, reference: child.reference }));
  await worker().tick();
  const done = open().owner!.project();
  assert.equal(done.status, "ready");
  assert.equal(done.attempt, 2);
  assert.equal(done.receipt, child.receipt);
  assert.equal(posts.length, 3);
  assert.deepEqual(grants.map(g => g.id), [accounts[0].id, accounts[1].id, accounts[1].id]);
  const [a, b, c] = grants.map(g => g.submission);
  assert.notEqual(a.session, b.session);
  assert.notEqual(a.revision, b.revision);
  assert.deepEqual(b, c);
  const record = (id: string) => sessionStore<State>(cfg, sessionKey(id)).read()!.value;
  assert.notEqual(record(a.session).session.approval, record(b.session).session.approval);
  assert.equal(record(b.session).attribution?.account, accounts[1].id);
  assert.equal(JSON.parse(posts[1]).messages.length, 1);
  assert.ok(posts.slice(1).every(body => body.includes("Explain the selection") &&
    !body.includes("PRIVATE_OLD_QUESTION") && !body.includes("synthetic-billing") && !body.includes(a.revision)));
});

test("#303 AC-4/5 a personal retry requires omission, fresh opt-in and the target action", async t => {
  const { pause, open, worker, posts, grants, change } = fixture(t, true);
  const { command, next } = await pause();
  assert.equal(next.context, undefined);
  assert.ok(!open().owner!.request(command));
  assert.ok(open().owner!.request({ ...command, transfer: false }));
  const fresh = { ...change, prompt: "New request", requestId: randomUUID() };
  assert.ok(!open().submit(fresh));
  assert.ok(!open().submit(fresh, change.requestId));
  assert.ok(!open().submit({ ...fresh, action: "edit" }, fresh.requestId));
  await worker().tick();
  assert.equal(posts.length, 1);
  assert.ok(open().submit(fresh, fresh.requestId));
  await worker().tick();
  assert.equal(open().owner!.project().status, "ready");
  assert.deepEqual(grants.map(g => g.submission.consent), [false, true, true]);
  assert.ok(posts.slice(1).every(body => body.includes("New request") && !body.includes(change.prompt)));
});

test("#303 AC-4/5 stale or forged choices and a withdrawn target never trigger a replacement", async t => {
  const { worker, open, cfg, subject, change, pause, posts, grants, accounts, save } = fixture(t);
  const offer = worker().catalogue(subject)!;
  assert.ok(!conversationInbox(cfg, subject, { ...offer, id: fingerprint("forgery") }).submit(change));
  const { command } = await pause();
  assert.ok(open().owner!.request(command));
  accounts[1].revoked = true;
  save();
  await worker().tick();
  assert.equal(posts.length, 1);
  assert.equal(grants.length, 1);
});

test("#303 AC-4 an unclaimed peer handover cannot outlive its target generation", async t => {
  const { pause, open, worker, second, posts, grants } = fixture(t);
  const { command } = await pause();
  assert.ok(open().owner!.request(command));
  second.pickup = randomUUID();
  await worker().tick();
  assert.equal(open().owner!.project().reason, "changed");
  assert.equal(posts.length, 1);
  assert.equal(grants.length, 1);
});
