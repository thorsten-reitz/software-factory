import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ROUTE_JS } from "../admin/workspace-route-view.ts";
import { legacyGate, legacyIssueGate, requireLegacy } from "./agent-gate.ts";
import { loadConfig } from "./config.ts";
import { fundedModels } from "./inference-funding.ts";
import { ionosLoopbackKey, ionosModel } from "./ionos-model.ts";
import { launch } from "./jobs.ts";
import { checkLegacyLogin, ConfigError } from "./main.ts";
import { deploymentRegistry } from "./model-deployments.ts";
import { a, adoptionFixture, ra } from "./security-adoption-fixture.ts";
import { readAssistant, readDeployments } from "./workbench-bridge.ts";
import { engineeringStatus } from "./workbench-routing.ts";
import { assistantService, serveAssistant } from "./workbench-service.ts";

const host = { deployment: "staging", target: "off-east" } as const;
function installation(t: TestContext) {
  const { cfg, root, revision } = adoptionFixture(t);
  const file = join(root, "config.json");
  const save = (legacyEngineering?: unknown) => writeFileSync(file, JSON.stringify({
    ...cfg, policySources: {}, securityProfiles: { mode: "foss" }, legacyEngineering,
    agentExecution: { ...host, mandates: [] },
    workbenchAssistant: { ...host, enabled: true, provider: "ionos",
      projects: [{ id: a, generation: revision, members: ["owner"] }] },
  }));
  return { root, save, load: () => loadConfig(file) };
}

test("#301 the opt-in assistant unit replaces the Anthropic binding without sharing secrets with jobs", () => {
  const read = (name: string) => readFileSync(name, "utf8");
  const dropIn = read("deploy/workbench-ionos.conf");
  assert.deepEqual(dropIn.match(/^LoadCredentialEncrypted=.*$/gm),
    ["LoadCredentialEncrypted=", "LoadCredentialEncrypted=workbench-ionos-key"]);
  assert.doesNotMatch(dropIn, /^(EnvironmentFile|Environment|ExecStart|LoadCredential)=/m);
  assert.match(read("setup.sh"), /\.legacyEngineering == false/);
  for (const name of ["software-factory", "software-factory-admin", "software-factory-backup"])
    assert.doesNotMatch(read("deploy/" + name + ".service"), /workbench-ionos-key/);
  for (const path of ["setup.sh", "ops/rollout.sh", "runner/main.ts", "admin/main.ts", "runner/jobs.ts"])
    assert.doesNotMatch(read(path), /workbench-ionos-key/);
});

test("#301 installed assistant starts with just the IONOS binding and no qualified model", async t => {
  const { root, save, load } = installation(t);
  save(false);
  const credentials = join(root, "credentials");
  mkdirSync(credentials, { mode: 0o700 });
  writeFileSync(join(credentials, "workbench-ionos-key"), ionosLoopbackKey, { mode: 0o600 });
  const file = join(root, "models.json"), profiles = join(root, "profiles.json");
  for (const path of [file, profiles]) writeFileSync(path, "[]", { mode: 0o600 });
  writeFileSync(join(root, "model-presets.json"), JSON.stringify([{
    id: "ionos", providerName: ionosModel, operator: "ionos", modelRevision: "2025-06-25",
    locations: ["DE"], expiresAt: Date.now() + 3600000,
    template: { ...host, provider: "ionos", protocol: "chat-completions", runtime: "direct",
      audience: "engine-team", account: "pilot", accountLabel: "Pilot account", members: ["owner", "author"],
      credentialRef: "workbench-ionos-key", credentialVersion: "v1", model: "mistral-small-24b",
      settings: { maxOutputTokens: 2048 } },
  }]), { mode: 0o600 });
  const registry = deploymentRegistry({ file, credentials, receivers: new Map([["ionos", 24100]]), load });
  const models = fundedModels(load, registry.models);
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\sf-ionos-" + randomUUID() : join(root, "ionos.sock");
  const stop = await serveAssistant(assistantService({ load, registry, models, profiles }), socket, 600000);
  try {
    const view = await readDeployments({ kind: "deployments", actor: "operator" }, socket);
    assert.deepEqual(view?.presets.map(p => p.provider), ["ionos"]);
    assert.deepEqual(view?.deployments, []);
    const status = await readAssistant({ kind: "status" }, socket);
    assert.ok(status && "enabled" in status && !status.enabled);
    assert.doesNotMatch(JSON.stringify([view, status]), /workbench-ionos-key|synthetic-ionos-loopback-only/);
  } finally { stop(); }
});

test("#301 only an explicit opt-out permits startup without Claude and holds engineering until restart", async t => {
  const { save, load } = installation(t);
  save();
  const initial = load();
  assert.equal(legacyGate(initial, ra).allowed, true);
  assert.throws(() => checkLegacyLogin(initial, {}), ConfigError);
  assert.throws(() => checkLegacyLogin(initial, { ANTHROPIC_API_KEY: " " }), ConfigError);
  checkLegacyLogin(initial, { ANTHROPIC_API_KEY: "example" });
  checkLegacyLogin(initial, { CLAUDE_CODE_OAUTH_TOKEN: "example" });
  for (const value of [null, "false", 0, {}]) {
    save(value);
    assert.throws(load, /legacyEngineering/);
    assert.equal(legacyGate(initial, ra).allowed, false);
  }
  save(false);
  const decision = engineeringStatus(initial, ra);
  assert.deepEqual(decision, { mode: "unavailable", reason: "engineering-off" });
  const render = new Function(ROUTE_JS + "\nreturn routeText;")();
  assert.match(render("en", "engineering", decision), /disabled/);
  assert.match(render("de", "engineering", decision), /deaktiviert/);
  checkLegacyLogin(load(), {});
  assert.equal(legacyIssueGate(initial, ra, 42).allowed, false);
  assert.throws(() => requireLegacy(initial, ra), /engineering-off/);
  await assert.rejects(launch(initial, ra, { number: 42 } as any, "check", "new"), /per-call/);
  save(true);
  assert.equal(legacyIssueGate(initial, ra, 42, randomUUID(), "resume").reason, "engineering-off");
  await assert.rejects(launch(initial, ra, { number: 42 } as any, "check", "resume"), /per-call/);
  assert.throws(() => checkLegacyLogin(load(), {}), ConfigError);
});
