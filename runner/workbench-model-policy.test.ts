import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { recordingAgent } from "./agent-calls.ts";
import { anthropicModel, loopbackModel } from "./anthropic-model.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { modelAdapter, verifiedModelResult, type ModelProvider } from "./workbench-model.ts";
import { fixtureKey, modelFixture, pilotSettings, syntheticModelCall } from "./workbench-model-fixture.ts";
import { assistanceStatus } from "./workbench-routing.ts";

// A second protocol exercises the same private interface without a network,
// any Anthropic encoding, credentials or a recording-agent dispatch path.
function controlled(t: TestContext, timeoutMs = 30000) {
  const sent: Buffer[] = [];
  const settings = pilotSettings("off-east", digest(fixtureKey));
  const provider: ModelProvider = {
    registration: { version: 1, deployment: "staging", target: settings.target, provider: "local", model: "literal",
      revision: "1", routes: { model: { destination: settings.destination, audience: settings.audience },
        source: { destination: "reader", audience: "host" } } },
    limits: { ...settings.limits, timeoutMs }, tools: settings.tools,
    encode: (messages, tools) => JSON.stringify({ system: "Fixed prompt", messages, tools }),
    async send(body) {
      sent.push(Buffer.from(body));
      return { result: { text: "Untrusted result" }, providerRef: digest("id") };
    },
  };
  const adapter = modelAdapter(() => provider);
  const x = syntheticModelCall(adapter, t);
  const history = () => inspectHistory(x.f.cfg, fingerprint(x.f.workItem), x.f.now()).rows.filter(r => r.operation === "model");
  return { ...x, history, sent, provider };
}

test("#229 missing, substituted or unsupported registration stays unavailable, including on test deployments", async t => {
  const { call, f, settings, adapter } = modelFixture(t, 1);
  assert.equal(anthropicModel(() => undefined).catalogue(), undefined);
  assert.equal(anthropicModel(() => { throw Error("PRIVATE"); }).catalogue(), undefined);
  assert.equal(anthropicModel(() => settings).catalogue(), undefined); // no fallback to the synthetic credential
  assert.equal(loopbackModel(() => settings, 0).catalogue(), undefined);
  for (const change of [
    { enabled: false }, { provider: "other" }, { model: "latest" }, { deployment: "test" }, { target: "" },
    { endpoint: "https://example.invalid/v1/messages" }, { destination: "other" }, { credentialRef: "ANTHROPIC_API_KEY" },
    { credentialDigest: digest("other") }, { operations: ["model", "tool-write"] }, { tools: ["shell"] },
    { limits: { ...settings.limits, timeoutMs: 0 } }, { limits: { ...settings.limits, maxOutputTokens: 100000 } },
    { extra: "unknown" },
  ]) assert.equal(loopbackModel(() => Object.assign(structuredClone(settings), change), 1).catalogue(), undefined);
  assert.equal(assistanceStatus(f.cfg, adapter.catalogue).mode, "live");
  f.cfg.agentExecution!.deployment = "test";
  assert.equal(assistanceStatus(f.cfg, adapter.catalogue).mode, "recording");
  assert.equal(call.inspect().status, "deny");
  assert.equal((await call.dispatch()).type, "error");
  assert.deepEqual(f.received, []);
});

test("#229 a new protocol reuses claims, ties one result to one request and never falls back to recording", async t => {
  const { f, history, sent, call, payload } = controlled(t);
  assert.equal(call.inspect().status, "allow");
  assert.equal(recordingAgent(f.host, [{ key: "first", route: "model" }]).ready, false);
  const [event, duplicate] = await Promise.all([call.dispatch(), call.dispatch()]);
  assert.equal(event.type, "completed", JSON.stringify(event));
  assert.equal(duplicate.type, "error");
  assert.deepEqual(sent, [payload]);
  assert.deepEqual(f.received, []);
  assert.equal(history().filter(r => r.kind === "observed").length, 1);
  assert.ok(verifiedModelResult(f.host, f.first.record, event));
  assert.equal(verifiedModelResult(f.host, { ...f.first.record, project: "unrelated" }, event), false);
  assert.equal(verifiedModelResult(f.host, f.first.record, { ...event, providerRef: digest("other") }), false);
  assert.doesNotMatch(JSON.stringify(history()), /Untrusted result|Fixed prompt|PRIVATE_DRAFT|network checks/);
});

test("#229 history must match its actual origin, and an exact independent approval covers the complete wire body", async t => {
  const { f, runtime, adapter, turn, call, sent } = controlled(t);
  const { sources } = runtime;
  const previous = sources.modelInput(turn.proposal)!;
  const answer = sources.derive("model-output", "Earlier answer", [previous.root])!;
  turn.history.push({ role: "user", content: previous.payload.toString(), ref: previous.root },
    { role: "assistant", content: "Earlier answer", ref: answer });
  const prepared = adapter.prepare(sources, turn)!;
  assert.ok(prepared.payload.includes("Earlier answer"));
  turn.history[1].content = "Private substitution";
  assert.equal(adapter.prepare(sources, turn), undefined);
  turn.history[1].content = "Earlier answer";
  assert.equal(call.inspect().status, "deny");
  f.first.root = prepared.root;
  f.first.record.payload = prepared.payload;
  f.rule.require = "exact";
  f.screen(f.first);
  assert.equal((await call.dispatch()).type, "error");
  const { provider, process } = call.reviews;
  const [task] = provider.list("author", f.repo);
  const review = provider.detail("author", f.repo, 42, task.id)!;
  assert.equal(review.digest, digest(prepared.payload));
  assert.ok(provider.submit("author", f.repo, 42, task.id, review.reference!, "approve"));
  process();
  assert.equal(call.inspect().status, "allow");
  turn.tools.pop();
  assert.equal(call.inspect().status, "deny");
  const next = adapter.prepare(sources, turn)!;
  f.first.root = next.root;
  f.first.record.payload = next.payload;
  f.screen(f.first);
  assert.equal(call.inspect().status, "review");
  assert.deepEqual(sent, []);
});

test("#229 denied destinations, wrong projects, unsupported tools and invalid screening cannot dispatch", async t => {
  const { f, turn, call, provider, sent } = controlled(t);
  const record = f.first.record;
  for (const patch of [{ destination: "another" }, { model: "another" }, { project: "off-portal" },
    { initiator: { user: "partial" } }, { payload: Buffer.from("unreviewed") }]) {
    f.first.record = { ...record, ...patch };
    f.screen(f.first);
    assert.equal(call.inspect().status, "deny");
  }
  f.first.record = record;
  assert.equal(call.inspect().status, "deny"); // wrong screening binding
  f.screen(f.first);
  turn.tools = ["shell" as "read"];
  assert.equal(call.inspect().status, "deny");
  turn.tools = ["read", "search"];
  assert.equal(call.inspect().status, "allow");
  provider.registration.revision = "another-account";
  assert.equal((await call.dispatch()).type, "error");
  assert.deepEqual(sent, []);
});

test("#229 reopens sources and rechecks the approved bytes and route after claiming", async t => {
  for (const changed of ["source", "body", "account", "tools", "deployment"]) {
    const { f, example, runtime, history, sent, call, turn, provider } = controlled(t);
    const lookup = runtime.lookup;
    runtime.lookup = key => {
      if (history().some(row => row.kind === "dispatch")) {
        if (changed === "source") example.live.delete("ends");
        if (changed === "body") f.first.record.payload = Buffer.from("changed");
        if (changed === "account") provider.registration.revision = "rotated";
        if (changed === "tools") turn.tools = [];
        if (changed === "deployment") f.cfg.agentExecution!.deployment = "test";
      }
      return lookup(key);
    };
    assert.equal((await call.dispatch()).type, "error");
    assert.deepEqual(history().map(r => r.kind), ["allowed", "dispatch", "stopped"]);
    assert.deepEqual(sent, []);
  }
});

test("#229 cancellation and deadline before transport send nothing", async t => {
  const { call, sent, history } = controlled(t, 1);
  assert.deepEqual(await call.dispatch({ signal: AbortSignal.abort("private") }), { type: "cancelled", uncertain: false });
  assert.deepEqual(history(), []);
  assert.deepEqual(await call.dispatch(), { type: "timeout", uncertain: false });
  assert.equal(history().at(-1)?.kind, "stopped");
  assert.deepEqual(sent, []);
});

test("#229 the separate staging command rejects a test installation before preparing a request", t => {
  const { f, settings } = modelFixture(t, 1);
  const config = join(f.root, "test-host.json"), pilot = join(f.root, "pilot.json"), marker = join(f.root, "run.json");
  writeFileSync(config, JSON.stringify({ agentExecution: { deployment: "test", target: settings.target, mandates: [] } }));
  writeFileSync(pilot, JSON.stringify(settings));
  const child = spawnSync(process.execPath, ["scripts/workspace-model-smoke.ts", "--send-synthetic", pilot, marker],
    { encoding: "utf8", env: { ...process.env, FACTORY_CONFIG: config, SF_WORKBENCH_ANTHROPIC_KEY: fixtureKey } });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Staging check unavailable/);
  assert.ok(!child.stdout && !child.stderr.includes(fixtureKey) && !existsSync(marker));
});
