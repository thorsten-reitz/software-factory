import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { documentStore } from "../admin/workspace-document-store.ts";
import { ownerCommand } from "../scripts/workbench-owner.ts";
import { historyStatus, inspectHistory } from "./action-history.ts";
import { syntheticFacts } from "./deployment-facts-fixture.ts";
import { workbenchTargets, EligibilityHold } from "./workbench-eligibility.ts";
import { workbenchSession } from "./workbench-session.ts";
import { installedAssistanceRevision } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { b, repo as shared } from "./security-adoption-fixture.ts";
import { localPolicy } from "./security-local.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { conversationInbox } from "./workbench-conversation.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationWorker } from "./workbench-conversation-worker.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { credentialFree, decideInstalledProfile, installedHost } from "./workbench-installed-host.ts";
import { modelAdapter, type ModelProvider } from "./workbench-model.ts";
import { registeredSummary, type RegisteredModel } from "./workbench-registration.ts";

function setup(t: TestContext, options: Parameters<typeof installedExample>[3] = {}) {
  const sends: string[] = [], usage = { input: 24, output: 10 };
  const provider: ModelProvider = {
    registration: { version: 1, deployment: "staging", target: "off-east", provider: "anthropic",
      model: "claude-haiku-5-5", revision: fingerprint("synthetic only"), routes: {
        model: { destination: "anthropic-messages", audience: "engine-team" },
        source: { destination: "host", audience: "engine-team" },
      } },
    limits: { maxRequestBytes: 65536, maxResponseBytes: 16384, maxOutputTokens: 2048, timeoutMs: 30000 },
    tools: ["read", "search"], encode: (messages, _, response) => JSON.stringify({ messages, response }),
    async send(bytes) {
      const text = Buffer.from(bytes).toString();
      sends.push(text);
      const { passages } = JSON.parse(JSON.parse(text).messages.at(-1).content);
      if (!passages.length) return { result: { text: "", usage, proposal: { name: "read", resource: "coverage" } } };
      const additions = JSON.parse(text).response.action === "edit" ? { hunks: [
        { start: 0, end: 16, before: "Match endpoints.", after: "Match endpoints within one metre." },
        { start: 17, end: 36, before: "Check connectivity.", after: "Require a connected network." },
      ] } : { question: "Require connectivity?" };
      return { result: { text: JSON.stringify({ text: "Two disconnected loops.", citations: [passages[0].key], ...additions }), usage } };
    },
  };
  const model: RegisteredModel = {
    catalogue: provider.registration, adapter: modelAdapter(() => provider),
    accountRevision: fingerprint("synthetic credential version"),
    deploymentId: "test-haiku", account: "off-account", accountLabel: "OFF pilot", members: ["owner", "author", "contributor"],
    parameters: { maxOutputTokens: 2048, thinking: "disabled", effort: "low" }, tools: provider.tools,
    settings: { model: provider.registration.model, driver: "messages", effort: "low", provider: "anthropic" },
  };
  const x = installedExample(t, model, [], options);
  const { cfg, actor, profile, subject } = x;
  const args = { load: () => cfg, actor, profile: () => profile, model,
    refreshIssue: async ({ item }: { item: typeof x.item }) => fingerprint(item) === fingerprint(x.item) };
  const register = (overrides: Partial<Parameters<typeof installedHost>[0]> = {}) => installedHost({ ...args, ...overrides });
  function queue(prompt = "Why might these two tests differ?", reg = register()) {
    const worker = conversationWorker(reg);
    const offer = worker.catalogue(subject);
    assert.ok(offer);
    const inbox = () => conversationInbox(cfg, subject, offer);
    assert.ok(inbox().submit({
      action: "ask", requestId: randomUUID(), version: 1, base: subject.item.revision, lang: "en", prompt,
      start: 0, end: x.text.length, selection: x.text,
    }));
    return { worker, reg, inbox };
  }
  return { ...x, sends, register, queue, provider, model };
}

function restrictedExample(t: TestContext) {
  const x = setup(t, { adopt: false });
  const pin = x.profile.resources[0].pin;
  pin.handling.deploymentRules = ["private-source-restriction"];
  x.approve("pass-access");
  x.approve("adopt");
  const file = join(x.workspace.root, "private-eligibility.json");
  x.cfg.deploymentEligibility = { version: 1, file };
  const facts = workbenchTargets(x.model).map(target => syntheticFacts(target, Date.now()));
  const rules = [
    { level: "project", id: x.project, profiles: ["strict-eu/v1"] },
    { level: "source", id: pin.handling.deploymentRules[0], profiles: ["self-hosted/v1"], selfOperator: "factory-ops" },
  ];
  // Only Ask has a self-operated runtime.
  facts[1].services[1].hosting.value = "hosted";
  const save = () => writeFileSync(file, JSON.stringify({ version: 1, facts, rules }), { mode: 0o600 });
  save();
  const task = { action: "ask" as const, lang: "en" as const, limits: x.profile.limits, tools: x.model.tools,
    input: { selection: x.text, start: 0, end: x.text.length, instruction: "Why might these tests differ?" } };
  function start() {
    const reg = x.register(), key = fingerprint(randomUUID());
    const host = reg.prepare(x.subject, key, task, reg.settings);
    assert.ok(!("reason" in host));
    return { host, key };
  }
  return { ...x, task, start, facts, save };
}

test("#302 AC-2/3 only the exact operation is offered, submitted and dispatched, even with a forged task", async t => {
  const x = restrictedExample(t);
  const reg = x.register(), offer = conversationWorker(reg).catalogue(x.subject)!;
  assert.deepEqual(offer.actions, ["ask"]);
  assert.equal(offer.recovery.routes.length, 1);
  assert.doesNotMatch(JSON.stringify(offer), /private-source-restriction|factory-ops|strict-eu|reviewer/);
  assert.equal(conversationInbox(x.cfg, x.subject, offer).submit({
    action: "edit", requestId: randomUUID(), version: 1, base: x.subject.item.revision, lang: "en",
    prompt: "Edit", start: 0, end: x.text.length, selection: x.text,
  }), false);
  const forged = { ...x.task, action: "edit" as const };
  assert.deepEqual(reg.prepare(x.subject, fingerprint("forged"), forged, reg.settings), { reason: "permission" });
  assert.equal(workbenchSession(x.start().host).register(forged), undefined);
  assert.deepEqual(x.sends, []);
  const { worker, inbox } = x.queue();
  await worker.tick();
  assert.equal(inbox().current?.saved?.value.status, "ready");
  assert.equal(x.sends.length, 2);
  const key = inbox().current!.key;
  assert.equal(x.register().lookup(key)?.session().eligibleAction, "ask");
  x.facts[0].services[0].retentionDays.revision++;
  x.save();
  assert.equal(x.register().lookup(key), undefined);
  assert.notEqual(conversationWorker(x.register()).catalogue(x.subject)?.authority, offer.authority);
  x.facts[0].services[0].operator.value.country = "US";
  x.save();
  assert.throws(() => x.register(), EligibilityHold);
});

test("#302 AC-3 even a valid replacement review after the durable claim stops delivery", async t => {
  const x = restrictedExample(t);
  const { host } = x.start();
  const item = fingerprint(policyWorkItem(x.repo, "issue", x.item.number));
  const history = () => inspectHistory(x.cfg, item).rows;
  const policy = host.policy;
  let replaced = false;
  host.policy = record => {
    if (!replaced && history().some(r => r.kind === "dispatch")) {
      x.facts[0].services[0].processing.revision++;
      x.save();
      replaced = true;
    }
    return policy(record);
  };
  const loop = workbenchSession(host);
  await loop.run(loop.register(x.task)!.reference);
  assert.ok(replaced);
  assert.deepEqual(x.sends, []);
  assert.equal(history().some(r => r.kind === "observed"), false);
});

test("#302 AC-3 interrupted sessions require unchanged evidence, including after worker restart", async t => {
  const x = restrictedExample(t);
  const { host, key } = x.start();
  host.guard = () => "interrupt";
  const loop = workbenchSession(host), { reference } = loop.register(x.task)!;
  const partial = await loop.run(reference);
  assert.ok(partial?.checkpoint);
  host.guard = () => "allow";
  assert.ok(loop.canResume(reference, partial.checkpoint));
  assert.ok(x.register().lookup(key));
  x.facts[0].services[1].access.revision++;
  x.save();
  assert.equal(loop.canResume(reference, partial.checkpoint), false);
  assert.equal(await loop.resume(reference, undefined, partial.checkpoint), undefined);
  assert.equal(x.register().lookup(key), undefined);
  assert.deepEqual(x.sends, []);
});

test("#302 AC-5 eligible evidence cannot approve internal, customer or unclassified sources", t => {
  const x = restrictedExample(t);
  assert.ok(x.register());
  for (const category of ["internal", "customer", undefined] as const) {
    x.profile.resources[0].pin.handling.categories = category ? [category] : [];
    assert.throws(() => x.approve("adopt"));
    assert.throws(() => x.register());
  }
  assert.deepEqual(x.sends, []);
});

test("#292 AC-4/5 authenticated adoption, free question and claimed source read survive worker replacement", async t => {
  const x = setup(t, { adopt: false });
  assert.throws(() => x.register());
  const { pin } = x.profile.resources[0], blob = pin.sourceId;
  pin.sourceId = "0".repeat(40);
  assert.throws(() => x.approve("adopt"), "operator text must match the exact reviewed Git blob");
  pin.sourceId = blob;
  for (const actor of ["contributor", "outsider", "auditor"]) assert.throws(() => x.approve("adopt", actor));
  x.approve("adopt");
  assert.equal(conversationWorker(x.register()).catalogue(x.subject), undefined, "missing ACL review");
  x.approve("pass-access");
  const { worker, inbox } = x.queue();
  await worker.tick();
  const result = inbox().current!;
  assert.equal(result.saved?.value.status, "ready", JSON.stringify(result.saved?.value));
  assert.equal(result.saved?.value.reply?.citations[0].text, x.profile.resources[0].text);
  assert.equal(x.sends.length, 2);
  const before = historyStatus(x.cfg);
  const reopened = x.register().lookup(result.key)!;
  assert.equal(reopened.session().revision, installedAssistanceRevision);
  assert.equal(reopened.session().actor, x.actor);
  assert.equal(reopened.session().registration, x.model.catalogue.revision);
  assert.equal(reopened.session().approval, x.register().approval);
  const { rows } = inspectHistory(x.cfg, fingerprint(policyWorkItem(x.repo, "issue", x.item.number)));
  assert.ok(rows.some(row => row.kind === "approved" && row.reviewer === fingerprint("author") &&
    row.policy === fingerprint(installedAssistanceRevision)));
  await conversationWorker(x.register()).tick();
  assert.deepEqual(historyStatus(x.cfg), before);
  assert.equal(x.sends.length, 2);
});

test("#292 AC-4/7 restricted owner CLI binds the OS identity and reviewed bytes, independently of ACL review", t => {
  const x = setup(t, { adopt: false });
  const caller = { uid: 1001, unix: "project-owner" };
  const mapping = [{ ...caller, github: "author" }];
  const run = (...args: string[]) => ownerCommand(x.cfg, caller, mapping, [x.profile], args);
  assert.throws(() => run("inspect", "0", x.project, "author"));
  assert.throws(() => run("adopt", "0", x.project));
  assert.throws(() => run("inspect", "../0", x.project));
  assert.throws(() => run("inspect", "0", "unrelated"));
  const review = run("inspect", "0", x.project);
  assert.equal(review.reviewer, "author");
  assert.ok(!JSON.stringify(review).includes(x.profile.resources[0].text));
  const decide = (choice: string) => run(choice, "0", x.project, review.revision);
  caller.uid++;
  assert.throws(() => decide("adopt"));
  caller.uid--;
  x.profile.limits.turns++;
  assert.throws(() => decide("adopt"));
  x.profile.limits.turns--;
  x.cfg.securityProfiles = { mode: "foss", publicDestinations: ["anthropic-messages"] };
  assert.notEqual(run("inspect", "0", x.project).revision, review.revision);
  assert.throws(() => decide("adopt"));
  x.cfg.securityProfiles = { mode: "foss" };
  decide("pass-access");
  assert.throws(() => x.register());
  decide("adopt");
  assert.ok(conversationWorker(x.register()).catalogue(x.subject));
  decide("revoke");
  assert.throws(() => x.register());
});

test("#292 AC-4 every project sharing a repository must approve the same deployment and current grants", t => {
  const { profile, cfg, actor, binding, project, register, approve } = setup(t, { adopt: false });
  profile.item.repo = shared;
  profile.resources[0].pin.repo = shared;
  profile.grantRevision = fingerprint([shared, binding]);
  const scope = [project, b].map(id => ({ id, generation: binding }));
  documentStore(cfg.dataDir, profile.item).save(actor, binding, scope, {
    base: 0, requestId: randomUUID(), text: "What do our projects share?",
    sourceRevision: profile.item.sourceRevision, repin: false,
  }, () => {});
  approve("pass-access");
  approve("adopt");
  assert.throws(() => register());
  decideInstalledProfile(cfg, "owner", b, profile, "adopt");
  const host = register();
  assert.equal(conversationWorker(host).catalogue(host.subject), undefined);
  decideInstalledProfile(cfg, "owner", b, profile, "pass-access");
  assert.equal(conversationWorker(host).catalogue(host.subject)?.projects.length, 2);
  decideInstalledProfile(cfg, "owner", b, profile, "revoke");
  assert.equal(conversationWorker(host).catalogue(host.subject), undefined);
});

test("#292 AC-3/5 two accounts see only their eligible models and saved drafts in one project", t => {
  const x = setup(t, { adopt: false });
  const { cfg, model, profile, project, binding } = x;
  const second = { ...model, members: ["owner"], deploymentId: "second", catalogue: { ...model.catalogue,
    model: "claude-haiku-4-5-20251001", revision: fingerprint("second") } };
  second.settings = { ...second.settings, model: second.catalogue.model };
  second.adapter = modelAdapter(() => ({ ...x.provider, registration: second.catalogue }));
  profile.registrations.push(registeredSummary(second));
  x.approve("pass-access");
  x.approve("adopt");
  const other = structuredClone(profile);
  other.item.number++;
  other.item.sourceId = "issue-43";
  documentStore(cfg.dataDir, other.item).save("author", binding, [{ id: project, generation: binding }], {
    base: 0, requestId: randomUUID(), text: "A different author's selection",
    sourceRevision: other.item.sourceRevision, repin: false,
  }, () => {});
  decideInstalledProfile(cfg, "author", project, other, "adopt");
  for (const m of [model, second]) {
    const reg = x.register({ model: m });
    assert.ok(conversationWorker(reg).catalogue(reg.subject));
  }
  const actor = "author";
  const reg = x.register({ actor, profile: () => other });
  assert.ok(conversationWorker(reg).catalogue(reg.subject));
  assert.equal(conversationWorker(reg).catalogue(x.subject), undefined);
  assert.throws(() => x.register({ actor, model: second, profile: () => other }));
  assert.throws(() => x.register({ actor }));
});

test("#292 AC-5 normal workspace saves, follow-up and hunk decisions stay inside the adopted scope", async t => {
  const x = setup(t, { actor: "contributor" });
  const { cfg, f, row, model, actor, register } = x;
  const worker = () => conversationWorker(register());
  const handler = () => createHandler(() => cfg, undefined, async () => [], {
    assistance: model.adapter.catalogue,
    conversation: subject => worker().catalogue(subject),
    read: async (_, name) => name !== x.repo ? [] : [{ ...row, stage: "review", assignment: [actor], since: row.sourceRevision }],
    contributions: async (_, name) => ({ sources: name === x.repo ? [row] : [], incomplete: false }),
    historical: async () => null, clarification: async () => null,
  }, localPolicy(cfg));
  const client = conversationClient({ f, handler, row }, actor);
  const draft = x.text + "\nOnly on the host";
  await client.save(draft);
  await client.submit(await client.page());
  await worker().tick();
  const answer = await client.collect(await client.page());
  assert.equal(answer.turns[0].live.citations[0].text, x.profile.resources[0].text);
  assert.deepEqual((await client.call("assistant", undefined, "", 200, "author")).turns, []);
  const decision = await client.decide(answer, { action: "answer", answer: "Require connectivity", turn: answer.turns[0].id });
  await client.submit(decision, client.message(decision, "Suggest both corrections.", "edit"));
  await worker().tick();
  const proposed = await client.collect(await client.page());
  assert.equal((await client.call("document")).document.text, draft);
  assert.ok(x.sends.at(-1)?.includes("Require connectivity"));
  assert.ok(x.sends.every(body => !body.includes("Only on the host")));
  const turn = proposed.turns[1].id;
  const accepted = await client.decide(proposed, { action: "accept", turn, hunk: 0 });
  assert.equal((await client.call("document")).document.text, draft.replace("endpoints.", "endpoints within one metre."));
  const rejected = await client.decide(accepted, { action: "reject", turn, hunk: 1 });
  await client.decide(rejected, { action: "undo", turn, hunk: 0 });
  assert.equal((await client.call("document")).document.text, draft);
  assert.equal((await client.page()).live.mode, "live");
});

test("#292 AC-4/6 a changed owner, grant, target, expiry, document or disabled host prevents pickup", async t => {
  const x = setup(t);
  const { worker } = x.queue();
  const { profile, cfg, model } = x;
  const original = structuredClone(profile);
  for (const mutate of [
    () => { profile.grantRevision = fingerprint("different grant"); },
    () => { profile.registrations[0].account = "another-account"; },
    () => { profile.resources[0].text += "Unreviewed material"; },
    () => { profile.resources[0].pin.handling.categories = ["customer"]; },
    () => { profile.limits.tokens++; },
    () => { profile.expiresAt = 1; },
    () => { profile.item.sourceRevision = new Date().toISOString(); },
  ]) {
    mutate();
    assert.throws(() => x.register());
    await worker.tick();
    Object.assign(profile, structuredClone(original));
  }
  assert.throws(() => x.register({ refreshIssue: undefined }));
  assert.throws(() => x.register({ current: () => false }));
  assert.throws(() => x.register({ actor: "contributor" }));
  assert.throws(() => x.register({ actor: "author" }), "another contributor cannot release this author's words");
  const added = registeredSummary(model);
  added.catalogue.revision = fingerprint("different approved revision");
  const prior = x.register().approval;
  profile.registrations.push(added);
  x.approve("adopt");
  assert.equal(x.register().approval, prior, "an independent registration cannot invalidate or replace this session");
  profile.registrations.pop();
  const before = cfg.workbenchAssistant;
  cfg.workbenchAssistant = { enabled: false };
  await worker.tick();
  cfg.workbenchAssistant = before;
  documentStore(cfg.dataDir, x.item).save(x.actor, x.binding, [{ id: x.project, generation: x.binding }], {
    base: 1, requestId: randomUUID(), text: "Changed between queue and pickup", sourceRevision: x.item.sourceRevision,
    repin: false,
  }, () => {});
  await worker.tick();
  x.approve("revoke");
  assert.throws(() => x.register());
  assert.throws(() => x.approve("adopt"));
  assert.deepEqual(x.sends, []);
});

test("#292 AC-4/6 lost grants or owner withdrawal between inspection and dispatch hold the exact request", async t => {
  for (const choice of ["fail-access", "revoke"] as const) {
    const x = setup(t);
    let held = false;
    const reg = x.register({ scanner(bytes) {
      if (!held && Buffer.from(bytes).includes('"messages"')) { held = true; x.approve(choice); }
      return true;
    } });
    await x.queue(undefined, reg).worker.tick();
    assert.ok(held);
    assert.deepEqual(x.sends, []);
    if (choice === "revoke") assert.throws(() => x.register());
    else assert.equal(conversationWorker(x.register()).catalogue(x.subject), undefined);
  }
});

test("#292 AC-4/6 credentials in questions, selections and sources, failed scanners and dirty envelopes hold before sending", async t => {
  const credential = "ghp_" + "z".repeat(28);
  for (const where of ["question", "selection", "source", "unavailable", "envelope"]) {
    const x = setup(t, { text: where === "selection" ? credential : undefined, content: where === "source" ? credential : undefined });
    const reg = x.register({ scanner(bytes) {
      if (where === "unavailable") throw Error("No credential scanner");
      if (where === "envelope" && Buffer.from(bytes).includes('"messages"')) return false;
      return credentialFree(bytes);
    } });
    const { worker, inbox } = x.queue(where === "question" ? credential : undefined, reg);
    await worker.tick();
    const result = inbox().current!.saved?.value;
    assert.equal(result?.status, "refused", where);
    assert.equal(result.reason, where === "unavailable" ? "scanner" : where === "envelope" ? "permission" : "credential-content");
    assert.deepEqual(x.sends, []);
    assert.ok(!JSON.stringify(result).includes(credential));
    assert.equal(documentStore(x.cfg.dataDir, x.item).read()?.document.text, x.text);
  }
});

test("#292 AC-2/4 exact review remains independent and survives a restart without issuing new authority", async t => {
  const x = setup(t, { review: "exact" });
  const { worker, inbox } = x.queue();
  await worker.tick();
  assert.equal(inbox().current?.saved?.value.status, "review", JSON.stringify(inbox().current?.saved?.value));
  const other = conversationWorker(x.register());
  assert.deepEqual(other.reviews.list("owner", x.repo), []);
  assert.deepEqual(other.reviews.list("contributor", x.repo), []);
  const [task] = other.reviews.list("author", x.repo);
  assert.ok(task);
  const detail = other.reviews.detail("author", x.repo, 42, task.id)!;
  assert.equal(detail.kind, "exact");
  assert.ok(other.reviews.submit("author", x.repo, 42, task.id, detail.reference!, "refuse"));
  await other.processReview();
  assert.equal(inbox().current?.saved?.value.status, "refused");
  assert.deepEqual(x.sends, []);
});
