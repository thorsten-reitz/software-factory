import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { sessionKey } from "./agent-limits.ts";
import { syntheticFacts } from "./deployment-facts-fixture.ts";
import { EligibilityHold, workbenchTargets } from "./workbench-eligibility.ts";
import { accountSender, installedAnthropic, loopbackKey } from "./anthropic-model.ts";
import type { AccountPolicy, InferenceAccount } from "./inference-accounts.ts";
import { inferenceChannel, serveInferenceChannel, type DispatchGrant } from "./inference-channel.ts";
import { fundedModels } from "./inference-funding.ts";
import { usageEvidence } from "./usage-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { conversationInbox } from "./workbench-conversation.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationWorker } from "./workbench-conversation-worker.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { installedHost } from "./workbench-installed-host.ts";
import { registeredModels, registeredSummary } from "./workbench-registration.ts";
import { loopbackRegistration } from "./workbench-registration-fixture.ts";
import type { State } from "./workbench-session-plan.ts";
import { sessionStore } from "./workbench-session-store.ts";

const marker = "sk-ant-api03-isolatedMarkerNoLiveCalls";
async function fixture(t: TestContext, kind: "personal" | "project" = "personal", exact = false) {
  const credentials = mkdtempSync(join(tmpdir(), "sf-key-"));
  t.after(() => rmSync(credentials, { recursive: true, force: true }));
  const file = join(credentials, "accounts.json");
  const path = process.platform === "win32" ? "\\\\.\\pipe\\" + randomUUID() : join(credentials, "dispatch.sock");
  const options = { credentials, file, path };
  writeFileSync(join(credentials, "inference-channel"), randomBytes(32), { mode: 0o600 });
  const deployment = loopbackRegistration(23456);
  const provider = installedAnthropic(deployment, loopbackKey, 23456)!;
  let operatorCalls = 0;
  provider.send = async () => { operatorCalls++; throw Error("No operator fallback"); };
  const models = registeredModels(() => ({ rows: [{ deployment, provider }], reason: "ready", rejected: 0 }));
  const base = models().models[0];
  const x = installedExample(t, base, [], { adopt: false, ...(exact && { review: "exact" as const }) });
  const { cfg, profile, subject, repo, actor, project, row } = x;
  const load = () => cfg;
  const account: InferenceAccount = {
    id: "billing-alias", label: "Reviewed account", version: fingerprint("first"), owner: { kind, id: kind === "personal" ? actor : project },
    repo, projects: [project], members: [actor], mandates: [], validFrom: 1, expiresAt: profile.expiresAt - 1000,
    revoked: false, exhausted: false, registration: base.catalogue.revision, deploymentId: base.deploymentId,
    deployment: "staging", target: deployment.target, provider: "anthropic", model: deployment.model,
    destination: "anthropic-messages", audience: deployment.audience,
  };
  const policy: AccountPolicy = { version: 1, personalKeysAllowed: [project], accounts: [account] };
  const save = () => writeFileSync(file, JSON.stringify(policy), { mode: 0o600 });
  save();
  const sent: string[] = [], grants: DispatchGrant[] = [];
  const vault = {
    reads: 0, version: account.version, exhausted: false, spending: false, offline: false, afterRead() {},
    async resolve(owner: typeof account.owner, version: string) {
      this.reads++;
      assert.deepEqual(owner, account.owner);
      this.afterRead();
      if (version === this.version && !this.exhausted) return marker;
    },
    async exhaust(owner: typeof account.owner, version: string) {
      assert.deepEqual(owner, account.owner);
      if (version === this.version) this.exhausted = true;
    },
  };
  const stop = await serveInferenceChannel(load, vault, options);
  t.after(stop);
  const choices = fundedModels(load, models, { file,
    channel(grant, action, signal) {
      grants.push(grant);
      if (vault.offline && action === "exhaust") return Promise.resolve(undefined);
      return inferenceChannel(grant, action, signal, options);
    },
    sender(key, model) {
      assert.equal(key, marker);
      assert.equal(model, deployment.model);
      return async bytes => {
        const raw = Buffer.from(bytes).toString();
        sent.push(raw);
        if (vault.spending) return { error: "spending" };
        const { content } = JSON.parse(raw).messages.at(-1);
        const { passages } = JSON.parse(typeof content === "string" ? content : content[0].content);
        const usage = { input: 12, output: 20 };
        if (!passages.length) return { result: { text: "", usage, proposal: { name: "read", resource: "coverage" } } };
        return { result: { text: JSON.stringify({ text: "Two networks.", citations: [passages[0].key] }), usage } };
      };
    },
  });
  assert.equal(choices().models.length, 1);
  cfg.admin!.inferenceCredentials = true;
  const model = choices().models[1];
  assert.ok(model);
  assert.notEqual(model.catalogue.revision, base.catalogue.revision);
  const host = (who = actor) => installedHost({ load, actor: who, model, profile: () => profile, refreshIssue: async () => true });
  x.approve("pass-access");
  x.approve("adopt");
  assert.throws(() => host(), "operator approval cannot authorise a new payer");
  profile.registrations = [registeredSummary(model)];
  x.approve("adopt");
  assert.throws(() => host("author"));
  const worker = () => conversationWorker(host());
  const offer = worker().catalogue(subject)!;
  assert.ok(offer);
  const inbox = () => conversationInbox(cfg, subject, offer);
  function queue() {
    const change = { action: "ask" as const, requestId: randomUUID(), version: 1, base: subject.item.revision,
      lang: "en" as const, prompt: "What is verified?", start: 0, end: x.text.length, selection: x.text };
    assert.ok(inbox().submit(change, kind === "personal" ? change.requestId : undefined));
    return change;
  }
  const installed = {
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
  const scan = (...views: unknown[]) => {
    assert.equal(operatorCalls, 0);
    assert.ok(!JSON.stringify([views, grants, sent, profile]).includes(marker));
    for (const path of readdirSync(cfg.dataDir, { recursive: true, withFileTypes: true }))
      if (path.isFile()) assert.ok(!readFileSync(join(path.parentPath, path.name)).includes(marker));
  };
  return { ...x, choices, host, worker, grants, inbox, queue, stop, options, client, headers, scan, vault, sent, account, save };
}

test("#302 AC-2/3 approved payer evidence is rechecked after credential acquisition with no operator fallback", async t => {
  const x = await fixture(t);
  const [operator, personal] = x.choices().models;
  const file = join(x.workspace.root, "eligibility.json");
  const rules = [{ level: "project", id: x.project, profiles: ["strict-eu/v1"], allowedAccounts: [x.account.id] }];
  const [ask] = workbenchTargets(personal);
  assert.equal(ask.accountRevision, x.account.version);
  const facts = [syntheticFacts(workbenchTargets(operator)[0], Date.now())];
  const save = () => writeFileSync(file, JSON.stringify({ version: 1, rules, facts }), { mode: 0o600 });
  x.cfg.deploymentEligibility = { version: 1, file };
  save();
  assert.throws(() => x.host(), EligibilityHold);
  facts.push(syntheticFacts(ask, Date.now()));
  save();
  const worker = x.worker();
  const offer = worker.catalogue(x.subject)!;
  assert.deepEqual(offer.actions, ["ask"]);
  const requestId = randomUUID();
  assert.ok(conversationInbox(x.cfg, x.subject, offer).submit({
    action: "ask", requestId, version: 1, base: x.subject.item.revision, lang: "en",
    prompt: "Check this example", start: 0, end: x.text.length, selection: x.text,
  }, requestId));
  x.vault.afterRead = () => { facts[1].services[0].access.approved = false; save(); };
  await worker.tick();
  assert.equal(x.vault.reads, 1);
  assert.throws(() => x.host(), EligibilityHold);
  assert.deepEqual(x.sent, []);
  x.scan(offer);
});

test("#300 opt-in is specific to one authenticated request, survives review and pins the receipt on restart", async t => {
  const x = await fixture(t);
  const { client, headers, inbox, account, worker, vault, sent } = x;
  const page = await client.page();
  const [choice] = page.live.offers;
  assert.equal(choice.account, account.label);
  assert.deepEqual(choice.billing, { ownerType: "personal", projects: [x.project], expiresAt: account.expiresAt });
  assert.deepEqual(choice.limits, x.profile.limits);
  assert.ok(!JSON.stringify(page).includes(account.version));
  const message = client.message(page, "What is checked?", "ask", x.text);
  headers.set("x-workbench-offer", choice.id);
  await client.submit(page, message, 403);
  headers.set("x-workbench-personal", randomUUID());
  await client.submit(page, message, 403);
  assert.equal(inbox().current, undefined);
  headers.set("x-workbench-personal", message.requestId);
  await client.submit(page, message);
  await client.submit(page, message);
  assert.equal(vault.reads, 0);
  await worker().tick();
  const objective = inbox().current!;
  assert.equal(objective.saved?.value.status, "ready", JSON.stringify(objective.saved?.value));
  assert.equal(sent.length, 2);
  assert.equal(vault.reads, 2);
  const state = sessionStore<State>(x.cfg, sessionKey(objective.key)).read()!.value;
  const receipt = state.attribution!;
  assert.equal(receipt.account, account.id);
  assert.equal(receipt.funding?.version, account.version);
  assert.equal(receipt.funding?.consent, true);
  const { rows } = usageEvidence(x.cfg);
  assert.deepEqual(rows.map(r => r.payer), ["personal", "personal"]);
  assert.ok(rows.every(r => r.session === objective.key && !r.charge));
  assert.ok(!JSON.stringify(rows).includes(receipt.funding!.version));
  assert.ok(!JSON.stringify(rows).includes(receipt.funding!.reference));
  assert.match(receipt.funding!.reference, /^[a-f0-9]{64}$/);
  assert.deepEqual(x.host().lookup(objective.key)?.adapter.attribution(), receipt);
  await worker().tick();
  assert.equal(sent.length, 2);
  headers.delete("x-workbench-offer");
  headers.delete("x-workbench-personal");
  const next = await client.collect(await client.page());
  assert.equal(next.turns[0].live.account, account.label);
  assert.equal(next.turns[0].live.ownerType, "personal");
  headers.set("x-workbench-offer", next.live.offers[0].id);
  headers.set("x-workbench-personal", message.requestId);
  await client.submit(next, client.message(next, "Another question", "ask", x.text), 403);
  x.scan(page, next, state);
});

test("#300 a rotated key, a lost manager or a revoked grant never selects the operator", async t => {
  const x = await fixture(t);
  const first = x.queue();
  x.vault.version = fingerprint("rotated");
  await x.worker().tick();
  assert.equal(x.inbox().current?.saved?.value.status, "refused");
  assert.equal(x.vault.reads, 1);
  const grant = x.grants[0];
  const signal = AbortSignal.timeout(5000);
  const wrong = { ...grant, scope: { ...grant.scope, destination: "other" } };
  assert.equal(await inferenceChannel(wrong, "resolve", signal, x.options), undefined);
  writeFileSync(join(x.options.credentials, "inference-channel"), randomBytes(32), { mode: 0o600 });
  assert.equal(await inferenceChannel(grant, "resolve", signal, x.options), undefined);
  assert.equal(x.vault.reads, 1);
  assert.ok(!x.inbox().submit({ ...first, requestId: randomUUID() }, first.requestId));
  x.stop();
  x.queue();
  await x.worker().tick();
  assert.equal(x.inbox().current?.saved?.value.status, "refused");
  const worker = x.worker();
  x.queue();
  x.account.revoked = true;
  x.save();
  await worker.tick();
  assert.throws(() => x.host());
  assert.equal(x.choices().models.length, 1);
  assert.equal(x.sent.length, 0);
  x.scan();
});

test("#300 changing policy during credential resolution fences delivery and a subscription token is ineligible", async t => {
  const x = await fixture(t);
  x.queue();
  x.vault.afterRead = () => { x.account.version = fingerprint("other"); x.save(); };
  await x.worker().tick();
  assert.equal(x.vault.reads, 1);
  assert.equal(x.sent.length, 0);
  assert.equal(accountSender("sk-ant-oat01-no-subscription-sign-in", x.account.model, {} as never), undefined);
  x.scan();
});

test("#300 exact review and fresh retry cannot inherit personal billing or transfer the old question", async t => {
  const x = await fixture(t, "personal", true);
  const first = x.queue();
  await x.worker().tick();
  const inbox = x.inbox();
  assert.equal(inbox.current?.saved?.value.status, "review");
  assert.equal(x.vault.reads, 0);
  const { reference, requestId } = inbox.owner!.project();
  assert.ok(inbox.owner!.request({ action: "stop", reference, requestId }));
  const owner = x.inbox().owner!;
  const [option] = owner.project().retry;
  assert.equal(option.context, undefined);
  const retry = { action: "retry" as const, requestId, reference: option.reference, settings: option.id };
  assert.ok(!owner.request({ ...retry, transfer: true }));
  assert.ok(owner.request({ ...retry, transfer: false }));
  const next = { ...first, requestId: randomUUID() };
  assert.ok(!x.inbox().submit(next, first.requestId));
  assert.ok(x.inbox().submit(next, next.requestId));
  assert.notEqual(inbox.current?.key, x.inbox().current?.key);
  assert.equal(x.sent.length, 0);
  x.scan();
});

test("#300 the charged project version stays held after provider exhaustion", async t => {
  const x = await fixture(t, "project");
  x.vault.spending = true;
  x.queue();
  await x.worker().tick();
  assert.equal(x.inbox().current?.saved?.value.reason, "spending");
  assert.equal(x.vault.exhausted, true);
  x.queue();
  await x.worker().tick();
  assert.equal(x.sent.length, 1);
  x.scan();
});

test("#300 a missing exhaustion acknowledgement still fences subsequent calls on restart", async t => {
  const x = await fixture(t, "project");
  x.vault.offline = x.vault.spending = true;
  x.queue();
  await x.worker().tick();
  assert.equal(x.vault.exhausted, false);
  x.queue();
  await x.worker().tick();
  assert.equal(x.vault.reads, 1);
  assert.equal(x.sent.length, 1);
  x.scan();
});

test("#300 resume keeps the witnessed prefix but rechecks the key before the next call", async t => {
  const x = await fixture(t);
  x.queue();
  const first = x.host();
  first.draining = () => x.sent.length === 1;
  await conversationWorker(first).tick();
  const inbox = x.inbox();
  const { canResume, reference, requestId } = inbox.owner!.project();
  assert.equal(canResume, true);
  assert.equal(x.sent.length, 1);
  assert.ok(inbox.owner!.request({ action: "resume", reference, requestId }));
  x.vault.version = fingerprint("rotated");
  await x.worker().tick();
  assert.equal(x.vault.reads, 2);
  assert.equal(x.sent.length, 1);
  assert.equal(x.inbox().current?.saved?.value.status, "refused");
  x.scan();
});
