import assert from "node:assert/strict";
import { usageEvidence } from "./usage-evidence.ts";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { installedQueue } from "../admin/workspace-installed.ts";
import { serveIssueChecks } from "../admin/workspace-issue-check.ts";
import { inspectHistory } from "./action-history.ts";
import { syntheticFacts } from "./deployment-facts-fixture.ts";
import type { InferenceAccount } from "./inference-accounts.ts";
import { fundedModels } from "./inference-funding.ts";
import { ionosLoopbackKey, ionosModel } from "./ionos-model.ts";
import { recording } from "./ionos-recording-fixture.ts";
import type { DeploymentRequest } from "./model-deployment-contract.ts";
import type { IonosReport, Report } from "./model-deployment-measure.ts";
import { deploymentRegistry } from "./model-deployments.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { conversationInbox, savedConversation } from "./workbench-conversation.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationWorker } from "./workbench-conversation-worker.ts";
import { EligibilityHold, workbenchTargets } from "./workbench-eligibility.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { installedHost } from "./workbench-installed-host.ts";
import { askPrompts } from "./workbench-pilot-input.ts";
import { registeredModels, registeredSummary, type IonosDeployment } from "./workbench-registration.ts";
import { assistantService, serveAssistant } from "./workbench-service.ts";

function setup(t: TestContext, simulate?: (report: IonosReport) => Report) {
  const { provider, posts, response, port } = recording(t);
  const deployment: IonosDeployment = { deploymentId: "pilot", target: "staging-probe", deployment: "staging",
    audience: "engine-team", provider: "ionos", protocol: "chat-completions", runtime: "direct",
    model: "mistral-small-24b", settings: { maxOutputTokens: 1024 }, account: "pilot-account",
    accountLabel: "Pilot", members: ["owner", "author"], credentialRef: "workbench-ionos-key", credentialVersion: "v1" };
  const seed = registeredModels(() => ({ rows: [{ provider, deployment }], reason: "ready", rejected: 0 }))().models[0];
  const x = installedExample(t, seed, [], { adopt: false });
  const { cfg, workspace: { root } } = x;
  const write = (name: string, data: unknown) =>
    writeFileSync(join(root, name), JSON.stringify(data), { mode: 0o600 });
  const key = (value: string) => writeFileSync(join(root, deployment.credentialRef), value, { mode: 0o600 });
  write("models.json", []);
  key(ionosLoopbackKey);
  const { deploymentId, ...template } = deployment;
  const preset = { id: "ionos", providerName: ionosModel, operator: "ionos", modelRevision: "reviewed-1",
    locations: ["DE"], expiresAt: Date.now() + 3600000, template };
  write("model-presets.json", [preset]);
  const options = { load: () => cfg, file: join(root, "models.json"), credentials: root, receivers: new Map([["ionos", port]]),
    ...(simulate && { measure: async (_: unknown, candidate: string) => simulate({ candidate, testedAt: Date.now(),
      suite: "ionos-ask/v1", mode: "test", model: deployment.model, provider: "ionos", destination: "ionos-chat",
      calls: 6, ask: { input: 150, output: 66, receipt: fingerprint(candidate) } }) }) };
  const registry = deploymentRegistry(options);
  const entry = () => registry.view("operator")!.deployments[0];
  function request(action: DeploymentRequest["action"]): DeploymentRequest {
    const identity = { deploymentId, requestId: randomUUID(), expected: entry()?.expected ?? "new" };
    if (action === "save") return { ...identity, action, selection: { preset: "ionos", maxOutputTokens: 1024 } };
    if (action === "test") return { ...identity, action, consent: entry().draft!.consent! };
    return { ...identity, action };
  }
  async function run(command: DeploymentRequest, status: string) {
    await registry.apply("operator", command);
    assert.equal(registry.view("operator", command.requestId)!.result?.status, status, command.action);
  }
  return { ...x, write, key, registry, options, request, run, entry, posts, response, preset };
}

async function activated(t: TestContext, measure = false) {
  const x = setup(t, measure ? undefined : r => r);
  const { run, request, entry, posts, options } = x;
  await run(request("save"), "saved");
  assert.equal(entry().draft!.edit, "unavailable");
  assert.deepEqual(entry().draft!.preview!.slice(1, 4), askPrompts);
  await run(request("activate"), "unavailable");
  const command = request("test");
  await run(command, "tested");
  await run(command, "tested");
  assert.equal(posts.length, measure ? 6 : 0);
  const draft = entry().draft!;
  assert.equal(draft.ask, "tested");
  assert.equal(draft.evidenceMode, "test");
  assert.deepEqual([draft.askUsage?.calls, draft.askUsage?.input, draft.askUsage?.output], [6, 150, 66]);
  assert.ok(draft.askUsage?.testedAt);
  assert.ok(draft.testRef);
  // The in-process synthetic receiver can exercise the remaining host flow.
  // A normal installed registry must never accept its test evidence.
  await run(request("activate"), "activated");
  assert.equal(entry().active!.edit, "unavailable");
  assert.equal(deploymentRegistry({ ...options, receivers: undefined }).models().models.length, 0);
  const registry = deploymentRegistry(options);
  const [base] = registry.models().models;
  assert.ok(base);
  return { ...x, registry, base };
}

test("#301 AC-3/5 reviewed Ask survives restart only for its measured receiver and unchanged preset", async t => {
  const { registry, preset, write, posts, key, options } = await activated(t, true);
  for (const change of [{ operator: "other" }, { modelRevision: "updated" }, { locations: ["US"] },
    { providerName: "other" }, { template: { ...preset.template, endpoint: "alternate" } }]) {
    write("model-presets.json", [{ ...preset, ...change }]);
    assert.equal(registry.models().models.length, 0);
  }
  write("model-presets.json", [preset]);
  key("offline-credential-marker-never-sent");
  const installed = deploymentRegistry({ ...options, receivers: undefined });
  assert.equal(installed.view("operator")!.presets.length, 1);
  assert.equal(installed.models().models.length, 0);
  assert.equal(posts.length, 6);
});

test("#301 AC-5 wrong mode, wrong model, missing usage or a Messages receipt cannot qualify Ask", async t => {
  const changes: ((r: IonosReport) => Report)[] = [
    r => ({ ...r, mode: "live" }), r => ({ ...r, model: "other" } as unknown as IonosReport),
    r => ({ ...r, ask: { ...r.ask, output: 0 } }),
    r => ({ suite: "workbench-live/v1", candidate: r.candidate, testedAt: r.testedAt, ask: r.ask,
      edit: { ...r.ask, receipt: fingerprint("edit") } }),
  ];
  let i = 0;
  const { run, request, entry, posts } = setup(t, report => changes[i](report));
  await run(request("save"), "saved");
  for (; i < changes.length; i++) {
    await run(request("test"), "failed");
    assert.equal(entry().draft!.ask, "failed");
    await run(request("activate"), "unavailable");
  }
  assert.equal(posts.length, 0);
});

async function funded(t: TestContext) {
  const x = await activated(t);
  const { profile, cfg, actor, project, repo, registry, options, base, subject, write } = x;
  const account: InferenceAccount = {
    id: base.account, label: base.accountLabel, version: base.accountRevision!, owner: { kind: "project", id: project },
    repo, projects: [project], members: [actor], mandates: [], validFrom: 1, expiresAt: profile.expiresAt - 100,
    revoked: false, exhausted: false, registration: base.catalogue.revision, deploymentId: base.deploymentId,
    deployment: "staging", target: base.catalogue.target, provider: "ionos", model: "mistral-small-24b",
    destination: "ionos-chat", audience: "engine-team",
  };
  const save = (overrides = {}) => write("accounts.json",
    { version: 1, accounts: [{ ...account, ...overrides }], personalKeysAllowed: [] });
  const models = fundedModels(options.load, registry.models, { file: join(x.workspace.root, "accounts.json"),
    channel() { throw Error("Unexpected Anthropic credential request"); } });
  assert.equal(models().models.length, 0);
  for (const change of [{ revoked: true }, { exhausted: true }, { version: fingerprint("other") },
    { owner: { kind: "personal", id: actor } }]) {
    save(change);
    assert.equal(models().models.length, 0);
  }
  save();
  const [model] = models().models;
  assert.ok(model);
  profile.registrations = [registeredSummary(model)];
  x.approve("pass-access");
  x.approve("adopt");
  const host = () => installedHost({ load: options.load, actor, model, profile: () => profile, refreshIssue: async () => true });
  const worker = () => conversationWorker(host());
  const offer = worker().catalogue(subject)!;
  assert.deepEqual(offer.actions, ["ask"]);
  const inbox = () => conversationInbox(cfg, subject, offer);
  const change = { action: "ask" as const, lang: "en" as const, requestId: randomUUID(), version: 1,
    base: subject.item.revision, start: 0, end: x.text.length, selection: x.text, prompt: askPrompts[1] };
  return { ...x, save, host, worker, inbox, model, models, change, offer };
}

test("#303 AC-1/2/4 an approved IONOS default is Ask-only and never survives a withdrawn payer as an offer", async t => {
  const x = await funded(t);
  const { options: { load }, project, models, row, profile, posts, change, write, workspace: { root } } = x;
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\sf-" + randomUUID() : join(root, "choice.sock");
  const reader = socket + ".reader";
  const contributions = async () => ({ sources: [row], incomplete: false });
  const issues = await serveIssueChecks(load, reader, contributions);
  t.after(() => { issues.close(); });
  write("profiles.json", [profile]);
  const worker = assistantService({ load, models, profiles: join(root, "profiles.json"), reader });
  const stop = await serveAssistant(worker, socket, 600000);
  t.after(stop);
  const client = conversationClient({ ...x, handler: () => async (req: Request) => {
    if (new URL(req.url).pathname === "/workspace/conversation") req.headers.set("x-workbench-offer", selected);
    const queue = await installedQueue(load, req, socket);
    return createHandler(load, undefined, async () => [], { ...queue, contributions })(req);
  } });
  const start = await client.page();
  const { owner } = start.projectChoice;
  await client.call("model-default", { project, requestId: randomUUID(), expected: owner.expected,
    choice: owner.options[0].id }, owner.token, 202);
  await worker.tick();
  const page = await client.page();
  const { selected, state } = page.projectChoice;
  const [offer] = page.live.offers;
  assert.equal(state, "available");
  assert.equal(selected, offer.id);
  assert.deepEqual([offer.operator, offer.locations, offer.actions], ["ionos", ["DE"], ["ask"]]);
  assert.equal(offer.billing.ownerType, "project");
  await client.submit(page, { ...change, action: "edit" }, 412);
  await worker.tick();
  assert.equal(posts.length, 0);
  await client.submit(page, change);
  x.save({ revoked: true });
  await worker.tick();
  const held = await client.page();
  assert.equal(held.projectChoice.state, "unavailable");
  assert.equal(held.projectChoice.selected, undefined);
  assert.equal(held.live.offers, undefined);
  assert.equal((await client.call("document")).document.text, x.text);
  assert.equal(posts.length, 0);
});

test("#301 AC-1/2/3 funded Ask posts only screened bytes and refuses forged edits without changing the draft", async t => {
  const x = await funded(t);
  const { change, inbox, posts, cfg, repo, item, worker, model } = x;
  assert.deepEqual(workbenchTargets(model).map(t => t.operation), ["ask"]);
  assert.equal(inbox().submit({ ...change, action: "edit" }), false);
  const host = x.host();
  const input = { instruction: change.prompt, start: change.start, end: change.end, selection: change.selection };
  assert.deepEqual(host.prepare(x.subject, fingerprint("forged"), {
    action: "edit", lang: "en", limits: host.limits, tools: host.tools, input,
  }, host.settings), { reason: "permission" });
  assert.equal(savedConversation(cfg, item, x.policy).document.text, x.text);
  assert.equal(inbox().current, undefined);
  assert.equal(posts.length, 0);
  assert.ok(inbox().submit(change));
  await worker().tick();
  assert.equal(inbox().current?.saved?.value.status, "ready");
  assert.equal(posts.length, 2);
  const { rows } = usageEvidence(cfg);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.operation === "ask" && r.payer === "project" &&
    r.revision === model.catalogue.revision && r.units && !r.charge));
  const history = inspectHistory(cfg, fingerprint(policyWorkItem(repo, "issue", item.number)), Date.now());
  assert.equal(history.status, "verified");
  assert.deepEqual(history.rows.filter(r => r.kind === "dispatch" && r.operation === "model").map(r => r.payload),
    posts.map(body => digest(body)));
  await worker().tick();
  assert.equal(posts.length, 2);
  assert.equal(savedConversation(cfg, item, x.policy).document.text, x.text);
});

test("#301 AC-3 #302 restricts the exact funded deployment, hosted operation and approved access", async t => {
  const { cfg, host, model, project, write, workspace, posts } = await funded(t);
  const facts = syntheticFacts(workbenchTargets(model)[0], Date.now());
  facts.services[0].hosting.value = "hosted";
  const save = (profiles: string[]) => write("eligibility.json", { version: 1, facts: [facts],
    rules: [{ level: "project", id: project, profiles, ...(profiles.includes("self-hosted/v1") && { selfOperator: "ionos" }) }] });
  cfg.deploymentEligibility = { version: 1, file: join(workspace.root, "eligibility.json") };
  save(["strict-eu/v1"]);
  assert.deepEqual(host().actions, ["ask"]);
  save(["strict-eu/v1", "self-hosted/v1"]);
  assert.throws(host, EligibilityHold);
  facts.services[0].hosting.value = "self";
  save(["self-hosted/v1"]);
  assert.throws(host, EligibilityHold);
  facts.services[0].hosting.value = "hosted";
  facts.services[0].access.value = ["US"];
  save(["strict-eu/v1"]);
  assert.throws(host, EligibilityHold);
  assert.equal(posts.length, 0);
});

for (const loss of ["lost reply", "withdrawn account"]) {
  test("#301 AC-3 " + loss + " after receipt prevents follow-up and replay after restart", async t => {
    const { response, save, change, inbox, worker, posts } = await funded(t);
    response.drop = loss === "lost reply";
    if (!response.drop) response.afterPost = () => save({ revoked: true });
    assert.ok(inbox().submit(change));
    await worker().tick();
    assert.equal(posts.length, 1);
    assert.notEqual(inbox().current?.saved?.value.status, "ready");
    if (!response.drop) save();
    await worker().tick();
    assert.equal(posts.length, 1);
  });
}
