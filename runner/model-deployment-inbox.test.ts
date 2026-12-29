import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { adminSecret, createHandler, csrfToken } from "../admin/main.ts";
import { deploymentRequest } from "../admin/model-deployments-api.ts";
import { serveIssueChecks } from "../admin/workspace-issue-check.ts";
import { loopbackKey } from "./anthropic-model.ts";
import type { Config } from "./config.ts";
import type { DeploymentRequest, DeploymentView } from "./model-deployment-contract.ts";
import { deploymentInbox, enqueueDeployment } from "./model-deployment-inbox.ts";
import { deploymentRegistry, type DeploymentRegistry } from "./model-deployments.ts";
import { readDeployments } from "./workbench-bridge.ts";
import { conversationInbox } from "./workbench-conversation.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { modelAdapter } from "./workbench-model.ts";
import { installedModels, legacySnapshot } from "./workbench-registration.ts";
import { loopbackRegistration } from "./workbench-registration-fixture.ts";
import { assistantService, serveAssistant } from "./workbench-service.ts";

const expected = "a".repeat(64), deploymentId = "public-pilot";
const save = (): DeploymentRequest => ({ action: "save", requestId: randomUUID(), deploymentId, expected: "new",
  selection: { preset: "approved", maxOutputTokens: 1024 } });
const measure = (): DeploymentRequest => ({ action: "test", requestId: randomUUID(), deploymentId, expected,
  consent: "b".repeat(64) });

function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-299-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir, admin: { domain: "factory.example.org", users: ["Operator"] },
    allowedUsers: ["contributor"] } as Config;
  const load = () => cfg;
  const url = "https://" + cfg.admin!.domain + "/api/model-deployments";
  const request = (body?: unknown, actor = "Operator", extra = {}, suffix = "") =>
    new Request(url + suffix, { headers: { "x-forwarded-user": actor, origin: "https://" + cfg.admin!.domain,
      "x-csrf-token": csrfToken(adminSecret(cfg), actor), "content-type": "application/json", ...extra },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
  const calls: { actor: string; request: DeploymentRequest; expired: boolean }[] = [];
  const registry: DeploymentRegistry = {
    models: () => ({ models: [], rejected: 0, reason: "registration" }),
    drain() {},
    view(_, requestId): DeploymentView {
      const match = calls.find(c => c.request.requestId === requestId);
      return { presets: [], deployments: [], rejected: 0, preview: [],
        ...(match ? { result: { requestId: match.request.requestId, status: match.expired ? "stale" : "saved" } } : {}) };
    },
    async apply(actor, request, expired = false) { calls.push({ actor, request, expired }); },
  };
  const file = (id: string) => join(dataDir, "model-deployment-requests", id, "request.json");
  const handler = createHandler(load);
  return { cfg, load, request, calls, registry, file, handler };
}

test("#299 only an operator can queue an exact request with current CSRF and origin", async t => {
  const { cfg, load, request, handler, registry, file, calls } = fixture(t);
  const cmd = save();
  for (const body of [undefined, cmd])
    assert.equal((await handler(request(body, "contributor"))).status, 403);
  for (const extra of [{ "x-csrf-token": "bad" }, { origin: "https://other.example.org" }])
    assert.equal((await handler(request(cmd, "Operator", extra))).status, 403);
  for (const body of [{ ...cmd, actor: "operator" }, { ...cmd, url: "https://wrong.example.org" },
      { ...cmd, deploymentId: "sk-ant-" + "x".repeat(36) }, { ...cmd, requestId: "../private" }, { ...measure(), consent: undefined },
      { ...cmd, huge: "x".repeat(5000) }])
    assert.equal((await handler(request(body))).status, 400);
  assert.equal((await handler(request(cmd, undefined, { "content-type": "text/plain" }))).status, 400);
  assert.equal((await handler(request(undefined, undefined, {}, "?requestId=invalid"))).status, 400);
  assert.equal((await handler(request(cmd, undefined, {}, "?test=true"))).status, 400);
  const unavailable = createHandler(strict => { if (strict) throw Error(); return cfg; });
  assert.equal((await unavailable(request(cmd))).status, 503);
  assert.equal(existsSync(file(cmd.requestId)), false);
  for (let i = 0; i < 2; i++) {
    const res = await handler(request(cmd));
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { requestId: cmd.requestId });
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal((await handler(request({ ...cmd, deploymentId: "another" }))).status, 409);
  assert.equal(calls.length, 0);
  const queue = deploymentInbox(load, registry);
  queue.tick();
  queue.tick();
  assert.deepEqual(calls, [{ actor: "operator", request: cmd, expired: false }]);
  assert.equal(existsSync(file(cmd.requestId)), false);
  assert.equal((await handler(request({ ...cmd, deploymentId: "changed-after-pickup" }))).status, 409);
});

test("#299 abandoned writes and unreadable entries cannot starve new decisions", t => {
  const { cfg, load, registry, calls } = fixture(t);
  adminSecret(cfg);
  const dir = join(cfg.dataDir, "model-deployment-requests");
  mkdirSync(dir, { mode: 0o700 });
  for (let i = 0; i < 65; i++) {
    const id = "00000000-0000-0000-0000-" + String(i).padStart(12, "0");
    mkdirSync(join(dir, id), { mode: 0o700 });
  }
  const cmd = save();
  assert.ok(enqueueDeployment(cfg, "operator", cmd));
  deploymentInbox(load, registry).tick();
  assert.deepEqual(calls.map(c => c.request), [cmd]);
});

test("#299 the service rechecks operator membership, request authenticity, scope and test freshness", t => {
  const { cfg, load, registry, file, calls } = fixture(t);
  adminSecret(cfg);
  const inbox = deploymentInbox(load, registry);
  assert.equal(inbox.view("contributor"), undefined);
  assert.equal(enqueueDeployment(cfg, "contributor", save()), false);
  const enqueue = (cmd: DeploymentRequest) => assert.ok(enqueueDeployment(cfg, "operator", cmd));
  enqueue(save());
  cfg.admin!.users = [];
  assert.equal(inbox.view("operator"), undefined);
  inbox.tick();
  cfg.admin!.users = ["operator"];
  const forged = save();
  enqueue(forged);
  const target = file(forged.requestId);
  writeFileSync(target, readFileSync(target, "utf8").replace("public-pilot", "swapped"));
  inbox.tick();
  assert.equal(calls.length, 0);
  const changed = save();
  enqueue(changed);
  cfg.admin!.domain = "replaced.example.org";
  inbox.tick();
  assert.deepEqual(calls, [{ actor: "operator", request: changed, expired: true }]);
  const testRequest = measure();
  enqueue(testRequest);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 1000);
  deploymentInbox(load, registry).tick();
  assert.deepEqual(calls.at(-1), { actor: "operator", request: testRequest, expired: true });
});

test("#299 read-only socket works with no offers, and a pending test cannot delay withdrawal", async t => {
  const { cfg, load, request, handler, registry, calls } = fixture(t);
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\sf-299-" + randomUUID() : join(cfg.dataDir, "a.sock");
  const done = Promise.withResolvers<void>();
  const apply = registry.apply;
  registry.apply = async (...args) => { await apply(...args); if (args[1].action === "test") await done.promise; };
  const service = assistantService({ load, registry, models: registry.models, profiles: "unused" });
  const drained = t.mock.method(registry, "drain");
  const stop = await serveAssistant(service, socket, 600000);
  t.after(() => { done.resolve(); stop(); assert.equal(drained.mock.callCount(), 1); });
  const get = (id: string) => deploymentRequest(request(undefined, undefined, {}, "?requestId=" + id),
    "Operator", load, socket);
  const cmd = save();
  assert.equal((await handler(request(cmd))).status, 202);
  const before = await get(cmd.requestId);
  assert.equal(before.status, 200);
  assert.deepEqual(before.body, registry.view("operator"));
  assert.equal(await readDeployments({ kind: "deployments", actor: "contributor" }, socket), undefined);
  assert.equal(service.response({ kind: "deployments", actor: "operator", action: "test" } as any), undefined);
  assert.equal(calls.length, 0);
  await service.tick();
  assert.deepEqual((await get(cmd.requestId)).body, registry.view("operator", cmd.requestId));
  assert.equal((await handler(request(measure()))).status, 202);
  await service.tick();
  const withdraw = { action: "deactivate", deploymentId, requestId: randomUUID(), expected };
  assert.equal((await handler(request(withdraw))).status, 202);
  await service.tick();
  assert.deepEqual(calls.map(c => c.request.action), ["save", "test", "deactivate"]);
  cfg.admin!.users = [];
  assert.equal((await get(cmd.requestId)).status, 503);
});

test("#299 withdraw during an installed conversation before its next model call", async t => {
  const { cfg: { dataDir: credentials } } = fixture(t);
  const file = join(credentials, "models.json"), profiles = join(credentials, "profiles.json");
  const options = { credentials, file, port: 12345 };
  writeFileSync(file, JSON.stringify([loopbackRegistration(options.port, { deploymentId })]), { mode: 0o600 });
  writeFileSync(join(credentials, "workbench-api-key"), loopbackKey, { mode: 0o600 });
  const { cfg, actor, profile, row, subject, text } = installedExample(t, installedModels(options)().models[0]);
  writeFileSync(profiles, JSON.stringify([profile]), { mode: 0o600 });
  const load = () => cfg;
  const registry = deploymentRegistry({ load, ...options });
  const reader = process.platform === "win32" ? "\\\\.\\pipe\\sf-299-" + randomUUID() : join(credentials, "r.sock");
  const server = await serveIssueChecks(load, reader, async () => ({ sources: [row], incomplete: false }));
  t.after(() => { server.close(); });

  // Pause the first response. It asks to read an approved passage, which
  // would normally result in a second model request in the same poll.
  const received = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let sends = 0;
  const models = () => {
    const snapshot = registry.models();
    for (const model of snapshot.models) {
      const { catalogue } = model.adapter;
      const { provider } = legacySnapshot(options).rows[0];
      model.adapter = modelAdapter(() => catalogue() && { ...provider, async send() {
        sends++;
        received.resolve();
        await release.promise;
        return { result: { text: "", usage: { input: 51, output: 12 }, proposal: { name: "read", resource: "coverage" } } };
      } });
    }
    return snapshot;
  };
  const service = assistantService({ load, models, registry, profiles, reader });
  const status = service.response({ kind: "status" });
  assert.ok(status && "enabled" in status && status.enabled);
  assert.equal(status.models?.[0].deploymentId, deploymentId);
  assert.equal(status.models?.[0].revision, registry.view("operator")!.deployments[0].active!.revision);
  const view = service.response({ kind: "offers", actor });
  assert.ok(view && "choices" in view && view.choices.length === 1);
  const { offer } = view.choices[0];
  const recovery = { ...offer.recovery, now: Date.now, release: () => false, verify: () => false };
  assert.ok(conversationInbox(cfg, subject, { ...offer, recovery }).submit({ action: "ask", requestId: randomUUID(),
    version: 1, base: subject.item.revision, lang: "en", prompt: "Check the network", selection: text, start: 0, end: text.length }));
  const conversation = service.tick();
  try {
    await Promise.race([received.promise, conversation.then(() => assert.fail("No model request"))]);
    const { expected } = registry.view("operator")!.deployments[0];
    adminSecret(cfg);
    const requestId = randomUUID();
    assert.ok(enqueueDeployment(cfg, "operator", { requestId, deploymentId, expected, action: "deactivate" }));
    await service.tick();
    assert.equal(registry.view("operator", requestId)?.result?.status, "deactivated");
    assert.equal(registry.models().models.length, 0);
  } finally { release.resolve(); await conversation; }
  assert.equal(sends, 1);
});
