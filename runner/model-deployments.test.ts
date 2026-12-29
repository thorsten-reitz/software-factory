import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type RequestOptions } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { initializeHistory, witnessPath } from "./action-history.ts";
import { loopbackKey } from "./anthropic-model.ts";
import type { Config } from "./config.ts";
import { validDeploymentTarget } from "./deployment-facts.ts";
import { workbenchTargets } from "./workbench-eligibility.ts";
import type { Definition } from "./model-deployment-catalogue.ts";
import type { DeploymentRequest } from "./model-deployment-contract.ts";
import { deploymentRegistry } from "./model-deployments.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { syntheticModelCall } from "./workbench-model-fixture.ts";
import { installedModels, registeredSummary } from "./workbench-registration.ts";
import { loopbackRegistration, syntheticMessages } from "./workbench-registration-fixture.ts";
import { installedUsage } from "./workbench-session-store.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "deploy-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dataDir = join(root, "data"), file = join(root, "models.json");
  mkdirSync(dataDir, { mode: 0o700 });
  const port = 18290, receivers = new Map([["east", 18291], ["west", 18292]]);
  const { deploymentId, qualification, ...template } = loopbackRegistration(port);
  const cfg = { dataDir, admin: { users: ["operator", "second"] },
    agentExecution: { deployment: "staging", target: template.target, mandates: [] },
    workbenchAssistant: { enabled: true, deployment: "staging", target: template.target, provider: "anthropic",
      projects: [{ id: "example", generation: randomUUID(), members: ["author"] }] } } as Config;
  initializeHistory(cfg);
  let clock = Date.now();
  const now = () => clock;
  const key = (s: string) => writeFileSync(join(root, "workbench-api-key"), s, { mode: 0o600 });
  const preset = (id: string): Definition => ({ id, template: { ...template, account: id, accountLabel: "Pilot " + id },
    providerName: "anthropic/messages", operator: "anthropic", modelRevision: "v1", locations: ["unspecified"],
    expiresAt: now() + 3600_000 });
  const presets = (...rows: unknown[]) =>
    writeFileSync(join(root, "model-presets.json"), JSON.stringify(rows), { mode: 0o600 });
  const legacy = (...rows: unknown[]) => writeFileSync(file, JSON.stringify(rows), { mode: 0o600 });
  const east = preset("east"), west = preset("west");
  key(loopbackKey);
  presets(east, west);
  legacy();

  const measurements: string[] = [];
  let fail = false, hold = Promise.resolve();
  const options = { file, port, load: () => cfg, credentials: root, receivers, now,
    async measure(adapter: any, candidate: string, current: () => boolean) {
      assert.ok(current());
      assert.equal(adapter.catalogue().revision, candidate);
      measurements.push(candidate);
      await hold;
      if (fail) throw Error("Controlled failure");
      const step = (action: string) => ({ input: 20, output: 14, receipt: fingerprint([candidate, action]) });
      return { suite: "workbench-live/v1" as const, candidate, testedAt: now(), ask: step("ask"), edit: step("edit") };
    } };
  let registry = deploymentRegistry(options);
  const view = (id?: string) => registry.view("operator", id)!;
  const row = (id: string) => view().deployments.find(d => d.deploymentId === id);
  const command = (deploymentId: string, action: DeploymentRequest["action"], preset = deploymentId, maxOutputTokens = 1024) => {
    const entry = row(deploymentId);
    return { deploymentId, requestId: randomUUID(), action, expected: entry?.expected ?? "new",
      ...(action === "save" && { selection: { preset, maxOutputTokens, effort: "low" } }),
      ...(action === "test" && { consent: entry?.draft?.consent ?? "0".repeat(64) }) } as DeploymentRequest;
  };
  const run = async (request: DeploymentRequest, expected: string) => {
    await registry.apply("operator", request);
    assert.equal(view(request.requestId).result?.status, expected, JSON.stringify(view(request.requestId)));
  };
  const activate = async (id: string) => {
    await run(command(id, "save"), "saved");
    await run(command(id, "test"), "tested");
    await run(command(id, "activate"), "activated");
  };
  const models = () => registry.models().models;
  return { root, cfg, options, measurements, command, run, activate, view, row, legacy, models, key, presets, east, west,
    restart() { registry = deploymentRegistry(options); }, registry: () => registry,
    time(at: number) { clock = at; }, failure(v: boolean) { fail = v; }, pause(p: Promise<void>) { hold = p; } };
}

test("#302 AC-1/2 the active preset pins operator, processing and credential revision on both targets", async t => {
  const x = fixture(t);
  x.presets({ ...x.east, operator: "example-ops", locations: ["DE", "FR"] }, x.west);
  await x.activate("east");
  await x.activate("west");
  const targets = x.models().flatMap(workbenchTargets);
  for (const target of targets) {
    const id = target.deploymentId;
    assert.equal(target.registration, x.row(id)?.active?.revision);
    assert.equal(target.accountRevision, fingerprint([id, "workbench-api-key", "v1"]));
    if (id === "east") {
      assert.equal(target.operator, "example-ops");
      assert.deepEqual(target.locations, ["DE", "FR"]);
    }
    assert.equal(validDeploymentTarget(target), id === "east", "unspecified location cannot qualify");
  }
  assert.equal(targets.length, 4);
});

test("#299 explicitly activate only the tested revision, reconcile an unacknowledged activation after restart", async t => {
  const x = fixture(t);
  const { registry, command, run, view, row, models, measurements } = x;
  assert.equal(view().presets.length, 2);
  assert.equal(registry().view("author"), undefined);
  const save = command("east", "save");
  await registry().apply("author", save);
  assert.deepEqual(view().deployments, []);
  await run(save, "saved");
  await run(command("east", "activate"), "unavailable");
  const exercise = command("east", "test");
  await run({ ...exercise, requestId: randomUUID(), consent: "b".repeat(64) } as DeploymentRequest, "stale");
  assert.equal(measurements.length, 0);
  await run(exercise, "tested");
  await run(exercise, "tested");
  assert.equal(measurements.length, 1);
  assert.equal(row("east")!.draft!.edit, "tested");
  assert.deepEqual(models(), []);
  const activate = command("east", "activate");
  await run(activate, "activated");
  const before = row("east")!.active!;
  const [model] = models();
  assert.equal(model.catalogue.revision, before.revision);
  assert.equal(before.tested?.actor, "operator");
  assert.ok(before.testRef && before.saved && before.activated);
  x.restart();
  await run(activate, "activated");
  assert.deepEqual(row("east")!.active, before);
  assert.equal(models().length, 1);
  assert.deepEqual(model.adapter.catalogue(), model.catalogue);
  assert.deepEqual(installedUsage(x.cfg), []);
  const publicData = JSON.stringify([view(), registeredSummary(model)]);
  for (const secret of [loopbackKey, digest(loopbackKey), "http:", "127.0.", "credential", "workbench-api-key",
      "anthropic/messages", "members", "proof", "adapter"]) assert.ok(!publicData.includes(secret), secret);
  for (const dir of [join(x.cfg.dataDir, "action-events"), witnessPath(x.cfg)])
    for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /Pilot east|operator|workbench-api-key/);
  await run(command("east", "save", "west"), "saved");
  x.failure(true);
  await run(command("east", "test"), "failed");
  assert.equal(row("east")!.draft!.ask, "failed");
  await run(command("east", "activate"), "unavailable");
  assert.deepEqual(row("east")!.active, before);
  assert.deepEqual(model.adapter.catalogue(), model.catalogue);
});

test("#299 concurrent edits, scope changes and credential rotation cannot reuse a result", async t => {
  const x = fixture(t);
  const { command, run, row, registry, models } = x;
  await run(command("east", "save"), "saved");
  await run(command("east", "test"), "tested");
  const stale = command("east", "activate");
  const concurrent = command("east", "save", "west");
  await run(command("east", "save", "east", 512), "saved");
  await run(stale, "stale");
  await run(concurrent, "stale");
  const latch = Promise.withResolvers<void>();
  x.pause(latch.promise);
  const measure = command("east", "test");
  const running = run(measure, "stale");
  assert.equal(row("east")?.draft?.status, "testing");
  await run(command("east", "save"), "saved");
  latch.resolve();
  await running;
  assert.equal(row("east")?.draft?.status, "declared");
  await run(command("east", "test"), "tested");
  const activation = command("east", "activate");
  x.key("rotated");
  await run(activation, "unavailable");
  x.key(loopbackKey);
  x.presets({ ...x.east, template: { ...x.east.template, credentialVersion: "v2" } });
  await run(command("east", "activate"), "unavailable");
  assert.equal(row("east")?.draft?.status, "unavailable");
  await run(command("east", "save"), "saved");
  await run(command("east", "test"), "tested");
  x.cfg.workbenchAssistant = { enabled: false };
  assert.equal(row("east")?.draft?.consent, undefined);
  await run(command("east", "activate"), "unavailable");
  x.cfg.admin!.users = [];
  assert.equal(registry().view("operator"), undefined);
  assert.deepEqual(models(), []);
});

test("#299 a claimed test cannot restart and an earlier page cannot undo withdrawal", async t => {
  const x = fixture(t);
  const { command, run, registry, measurements, view } = x;
  await x.activate("east");
  const [active] = x.models();
  const wait = Promise.withResolvers<void>();
  x.pause(wait.promise);
  await run(command("east", "save"), "saved");
  const testRequest = command("east", "test");
  const unfinished = registry().apply("operator", testRequest);
  registry().drain();
  x.restart();
  await registry().apply("operator", testRequest);
  assert.equal(view(testRequest.requestId).result?.status, "unavailable");
  assert.equal(measurements.length, 2);
  wait.resolve();
  await unfinished;
  assert.equal(view(testRequest.requestId).result?.status, "stale");
  for (let i = 0; i < 9; i++) await run(command("east", "save", "west", 512 + i), "saved");
  await run(command("east", "deactivate"), "deactivated");
  x.restart();
  assert.equal(active.adapter.catalogue(), undefined);
  assert.deepEqual(x.models(), []);
  assert.equal(view(testRequest.requestId).result?.status, "stale");
});

test("#299 malformed or ambiguous presets, unsupported settings and arbitrary destinations isolate the affected rows", async t => {
  const { east, west, presets, view, command, run, registry, measurements, models } = fixture(t);
  const wrong = (delta: object) => ({ ...east, template: { ...east.template, ...delta } });
  for (const bad of [null, wrong({ protocol: "other" }), wrong({ runtime: "shell" }), wrong({ model: "latest" }),
    wrong({ endpoint: "https://unreviewed.example" }), wrong({ settings: { ...east.template.settings, tools: ["write"] } }),
    { ...east, locations: [] }, { ...east, credentialRef: "x" }, { ...east, providerName: "../bad" },
    { ...east, operator: loopbackKey }, { ...east, modelRevision: digest(loopbackKey) }]) {
    presets(bad, west);
    assert.deepEqual(view().presets.map(p => p.id), ["west"]);
    assert.equal(view().rejected, 1);
  }
  presets(east, east, west);
  assert.equal(view().rejected, 2);
  await run(command("east", "save"), "unavailable");
  await run(command("west", "save", "west", 4096), "unavailable");
  const save = command("west", "save");
  await registry().apply("operator", { ...save, url: "http://localhost" } as any);
  assert.deepEqual(view().deployments, []);
  assert.deepEqual(models(), []);
  assert.equal(measurements.length, 0);
});

test("#299 imported #292 approvals retain their identity, reject ambiguous mappings, and never resurrect on withdrawal", async t => {
  const x = fixture(t);
  const first = loopbackRegistration(x.options.port);
  const peer = loopbackRegistration(x.options.port, { deploymentId: "peer" });
  x.legacy(first, peer);
  const legacy = installedModels(x.options)().models;
  assert.deepEqual(x.models().map(registeredSummary), legacy.map(registeredSummary));
  x.legacy(first, peer, first);
  assert.deepEqual(x.models().map(m => m.deploymentId), ["peer"]);
  await x.run(x.command(first.deploymentId, "save", "west"), "unavailable");
  x.legacy(first, peer);
  const [model] = x.models();
  await x.run(x.command(first.deploymentId, "deactivate"), "deactivated");
  x.restart();
  assert.equal(model.adapter.catalogue(), undefined);
  assert.deepEqual(x.models().map(m => m.deploymentId), ["peer"]);
  assert.ok(x.row(first.deploymentId)?.draft?.consent);
  await x.run(x.command(first.deploymentId, "activate"), "unavailable");
  await x.run(x.command(first.deploymentId, "test"), "tested");
  await x.run(x.command(first.deploymentId, "activate"), "activated");
  assert.notEqual(x.row(first.deploymentId)?.active?.revision, model.catalogue.revision);
  assert.equal(model.adapter.catalogue(), undefined);
  x.legacy(peer);
  assert.deepEqual(x.models().map(registeredSummary), [registeredSummary(legacy[1])]);
});

function receivers(t: TestContext) {
  const request = http.request, posts: number[] = [];
  http.request = ((url: string, options: RequestOptions, receive: (value: IncomingMessage) => void) =>
    new Writable({ write(body, _, done) {
      const port = Number(new URL(url).port);
      assert.ok([18291, 18292].includes(port));
      assert.equal(options.headers?.["x-api-key"], loopbackKey);
      posts.push(port);
      const res = Object.assign(new PassThrough(), { statusCode: 200, complete: true,
        headers: { "content-type": "text/event-stream" } });
      receive(res as unknown as IncomingMessage);
      res.end(syntheticMessages(body));
      done();
    } })) as unknown as typeof request;
  syncBuiltinESMExports();
  t.after(() => { http.request = request; syncBuiltinESMExports(); });
  return posts;
}

test("#299 same model at two receivers, no reroute during a session, at dispatch, after withdrawal or restart", async t => {
  const x = fixture(t);
  const posts = receivers(t);
  await x.activate("east");
  await x.activate("west");
  const [a,b] = x.models();
  assert.equal(a.catalogue.model, b.catalogue.model);
  assert.notEqual(a.catalogue.revision, b.catalogue.revision);
  assert.equal(a.adapter.attribution()?.account, "east");
  const queued = syntheticModelCall(a.adapter, t);
  assert.equal(queued.call.inspect().status, "allow");
  const send = async (model: typeof a) => {
    const { call } = syntheticModelCall(model.adapter, t);
    const event = await call.dispatch();
    assert.equal(event.type, "completed", JSON.stringify({ event, posts }));
  };
  await send(a);
  await send(b);
  assert.deepEqual(posts, [18291, 18292]);
  await x.run(x.command("east", "save", "west"), "saved");
  await x.run(x.command("east", "test"), "tested");
  assert.deepEqual(a.adapter.catalogue(), a.catalogue);
  await x.run(x.command("east", "activate"), "activated");
  assert.equal(a.adapter.catalogue(), undefined);
  assert.equal((await queued.call.dispatch()).type, "error");
  const [updated] = x.models();
  assert.equal(updated.account, "west");
  const next = syntheticModelCall(updated.adapter, t);
  await x.run(x.command("east", "deactivate"), "deactivated");
  x.restart();
  assert.equal((await next.call.dispatch()).type, "error");
  assert.equal(updated.adapter.catalogue(), undefined);
  assert.deepEqual(posts, [18291, 18292]);
  await send(b);
  assert.deepEqual(posts, [18291, 18292, 18292]);
  x.presets(x.east, { ...x.west, template: { ...x.west.template, account: "another" } });
  assert.equal(b.adapter.catalogue(), undefined);
  x.presets(x.east, x.west);
  x.time(x.west.expiresAt);
  assert.deepEqual(x.models(), []);
});
