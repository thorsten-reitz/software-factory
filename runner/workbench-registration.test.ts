import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type RequestOptions } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { sessionKey } from "./agent-limits.ts";
import { installedAnthropic, loopbackKey } from "./anthropic-model.ts";
import { digest } from "./security-manifest.ts";
import { syntheticModelCall } from "./workbench-model-fixture.ts";
import { installedModels, measurementProof, registeredSummary } from "./workbench-registration.ts";
import { loopbackRegistration, syntheticMessages } from "./workbench-registration-fixture.ts";
import { workbenchSession } from "./workbench-session.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";
import type { State } from "./workbench-session-plan.ts";
import { installedUsage, sessionStore } from "./workbench-session-store.ts";

const port = 20319;
function registry(t: TestContext) {
  const credentials = mkdtempSync(join(tmpdir(), "installed-model-"));
  t.after(() => rmSync(credentials, { recursive: true, force: true }));
  const file = join(credentials, "models.json");
  const replace = (...entries: unknown[]) => writeFileSync(file, JSON.stringify(entries), { mode: 0o600 });
  const key = (value: string) => writeFileSync(join(credentials, "workbench-api-key"), value, { mode: 0o600 });
  const options = { file, credentials, port, now: () => 100 };
  const first = loopbackRegistration(port);
  const second = loopbackRegistration(port, { model: "claude-haiku-4-5-20251001",
    deploymentId: "haiku-45", settings: { maxOutputTokens: 256 }, members: ["owner"] });
  const load = installedModels(options);
  return { replace, key, options, first, second, load };
}

test("#292 off without reviewed private credentials, exact settings, host and measured capabilities", t => {
  const { first, second, key, replace, load, options } = registry(t);
  assert.equal(load().reason, "registration");
  replace(first);
  assert.equal(load().reason, "credential");
  key("wrong");
  assert.deepEqual(load().models, []);
  key(loopbackKey + "\n");
  const { models: [model] } = load();
  assert.deepEqual(model.members, ["owner", "author"]);
  assert.deepEqual(model.adapter.catalogue(), model.catalogue);
  assert.equal(installedModels({ ...options, port: undefined })().models.length, 0);
  assert.equal(installedModels({ ...options, port: port + 1 })().models.length, 0);
  assert.equal(installedModels({ ...options, now: () => first.qualification.expiresAt })().reason, "qualification");
  const summary = JSON.stringify(registeredSummary(model));
  assert.ok(!summary.includes(loopbackKey) && !summary.includes(digest(loopbackKey)));
  assert.doesNotMatch(summary, /credential|members|qualification|adapter/);
  for (const bad of [
    { model: "latest" }, { deployment: "test" }, { deployment: "production" }, { account: "other" },
    { runtime: "cli" }, { protocol: "openai" }, { target: "different" }, { endpoint: "https://example.invalid" },
    { destination: "other" }, { members: ["owner"] }, { audience: "other" }, { credentialVersion: "next" },
    { credentialRef: "ANTHROPIC_API_KEY" }, { settings: { ...first.settings, temperature: 0.8 } },
    { settings: { ...first.settings, effort: "xhigh" } }, { settings: { ...first.settings, maxOutputTokens: 1024 } },
    { qualification: undefined }, { qualification: { ...first.qualification, ask: first.qualification.edit } },
    { qualification: { ...first.qualification, testedAt: 101 } },
    { qualification: { ...first.qualification, ask: { ...first.qualification.ask, output: 0 } } },
  ]) {
    replace({ ...first, ...bad }, second);
    assert.equal(load().rejected, 1);
    assert.deepEqual(load().models.map(m => m.deploymentId), [second.deploymentId]);
    assert.equal(model.adapter.catalogue(), undefined);
  }
  replace(first, { ...first, model: "invalid" });
  assert.equal(load().models.length, 1);
  replace(first, first);
  assert.equal(load().models.length, 0);
  replace(first, second);
  assert.equal(load().models.length, 2);
  assert.deepEqual(model.adapter.catalogue(), model.catalogue);
  key("rotated");
  assert.equal(model.adapter.catalogue(), undefined);
});

test("#292 settings belong to the Messages adapter, a real credential cannot reach loopback", t => {
  const { first, second } = registry(t);
  const { qualification: _, ...candidate } = first;
  const rejected = (patch: object) => installedAnthropic({ ...candidate, ...patch }, loopbackKey, port);
  assert.equal(rejected({ settings: { ...candidate.settings, thinking: "adaptive" } }), undefined);
  assert.equal(rejected({ settings: { ...candidate.settings, effort: "max" } }), undefined);
  assert.equal(rejected({ model: second.model }), undefined);
  assert.equal(rejected({ settings: { ...candidate.settings, maxOutputTokens: 4097 } }), undefined);
  const synthetic = "sk-ant-" + "x".repeat(24);
  assert.equal(installedAnthropic(candidate, synthetic, port), undefined);
  assert.equal(installedAnthropic(candidate, loopbackKey), undefined);
  assert.equal(installedAnthropic(candidate, "sk-ant-oat01-" + "x".repeat(24)), undefined);
  const a = installedAnthropic(candidate, synthetic)!.registration;
  const b = installedAnthropic(candidate, synthetic + "y")!.registration;
  assert.notEqual(a.revision, b.revision);
  assert.equal(a.routes.model?.destination, "anthropic-messages");
  const old = installedAnthropic(second, loopbackKey, port)!;
  const body = JSON.parse(old.encode([{ role: "user", content: "{}" }], [], { action: "ask", lang: "en" }));
  assert.equal(body.thinking, undefined);
  assert.equal(body.output_config.effort, undefined);
});

// Controlled stream for protocol tests, including on air-gapped hosts.
// Separate-process integration also exercises the socket and HTTP stack.
function receiver(t: TestContext, answer: (body: Buffer) => [number, string]) {
  const request = http.request, posts: Buffer[] = [];
  http.request = ((url: string, options: RequestOptions, receive: (value: IncomingMessage) => void) => {
    assert.equal(url, "http://127.0.0.1:" + port + "/v1/messages");
    assert.equal(options.headers?.["x-api-key"], loopbackKey);
    return new Writable({ write(body, _, done) {
      posts.push(Buffer.from(body));
      const [statusCode, data] = answer(body);
      const res = Object.assign(new PassThrough(), { statusCode, complete: true,
        headers: { "content-type": statusCode === 200 ? "text/event-stream" : "application/json" } });
      receive(res as unknown as IncomingMessage);
      res.end(data);
      done();
    } });
  }) as unknown as typeof request;
  syncBuiltinESMExports();
  t.after(() => { http.request = request; syncBuiltinESMExports(); });
  return posts;
}

test("#292 a removed, changed or superseded deployment cannot dispatch a prepared call", async t => {
  const { first, second, key, replace, load } = registry(t);
  key(loopbackKey);
  replace(first);
  const posts = receiver(t, body => [200, syntheticMessages(body)]);
  const { adapter } = load().models[0];
  const { call } = syntheticModelCall(adapter, t);
  assert.equal(call.inspect().status, "allow");
  for (const next of [second, { ...first, protocol: "unsupported" }, loopbackRegistration(port, { account: "new" }),
    loopbackRegistration(port, { credentialVersion: "v2" }),
    loopbackRegistration(port, { settings: { ...first.settings, effort: "medium" } })]) {
    replace(next);
    assert.equal((await call.dispatch()).type, "error");
    assert.equal(adapter.catalogue(), undefined);
  }
  assert.deepEqual(posts, []);
});

function installed(t: TestContext) {
  const r = registry(t);
  r.key(loopbackKey);
  r.replace(r.first);
  const [model] = r.load().models;
  const x = sessionFixture(t, { pilot: { adapter: model.adapter, provision() {} } });
  x.host.guard = () => "allow";
  const ref = x.loop.register({ ...x.task, action: "ask", lang: "en" })!.reference;
  return { ...x, ...r, ref, model };
}

test("#292 witnessed usage survives hot removal and includes only the confirmed model steps", async t => {
  const { ref, loop, f, task, model, replace, second, history } = installed(t);
  const posts = receiver(t, body => [200, syntheticMessages(body)]);
  const result = await loop.run(ref);
  assert.equal(result?.status, "confirmed", JSON.stringify(result));
  assert.ok(result.remaining);
  assert.equal(result.remaining.tokens, task.limits.tokens - 126);
  assert.equal(result.remaining.tools, task.limits.tools - 1);
  assert.equal(result.remaining.turns, task.limits.turns - 2);
  assert.deepEqual(posts.map(digest), history().filter(r => r.kind === "dispatch" && r.operation === "model").map(r => r.payload));
  for (const post of posts) {
    const body = JSON.parse(post.toString());
    assert.equal(body.model, "claude-haiku-5-5");
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.equal(body.output_config.effort, "low");
    assert.equal(body.output_config.format.type, "json_schema");
    assert.equal(body.max_tokens, model.parameters.maxOutputTokens);
  }
  replace(second);
  const record = sessionStore<State>(f.cfg, sessionKey(f.session.session)).read()!.value;
  assert.deepEqual(record.attribution, { deploymentId: model.deploymentId, account: model.account });
  assert.equal(record.session.actor, f.session.actor);
  assert.equal(record.session.registration, model.catalogue.revision);
  assert.deepEqual(installedUsage(f.cfg), [{ model: model.catalogue.model, input: 102, output: 24, unknown: 0 }]);
  assert.ok(!JSON.stringify(record).includes(loopbackKey));
});

test("#305 witnessed cache counts survive restart without raising token use or operator totals", async t => {
  const { ref, loop, f, host, task, model } = installed(t);
  const posts = receiver(t, body => [200, syntheticMessages(body, { cache: true })]);
  assert.equal((await loop.run(ref))?.status, "confirmed");
  assert.equal((await workbenchSession(host).run(ref))?.remaining?.tokens, task.limits.tokens - 126);
  assert.equal(posts.length, 2);
  const state = sessionStore<State>(f.cfg, sessionKey(f.session.session)).read()!.value;
  const counts = state.steps.flatMap(({ result }) => "id" in result ? [] : [result.result.usage]);
  assert.deepEqual(counts, Array(2).fill({ input: 51, output: 12, cacheRead: 8, cacheWrite: 3 }));
  assert.deepEqual(installedUsage(f.cfg), [{ model: model.catalogue.model, input: 102, output: 24, unknown: 0 }]);
});

test("#292 a hot replacement after handoff cannot take over a session or send the next model turn", async t => {
  const { ref, loop, replace, first, second, host, load } = installed(t);
  replace(first, second);
  const posts = receiver(t, body => {
    replace(second, loopbackRegistration(port, { account: "another-payer" }));
    return [200, syntheticMessages(body)];
  });
  const result = await loop.run(ref);
  assert.equal(result?.answer, undefined);
  assert.equal(load().models.length, 2);
  assert.equal(host.adapter.catalogue(), undefined);
  assert.equal((await workbenchSession(host).run(ref))?.answer, undefined);
  assert.equal(posts.length, 1);
});

test("#292 a lost usage report is held, does not count as a free success and is never repeated", async t => {
  const { loop, ref, f, host } = installed(t);
  const posts = receiver(t, body => [200, syntheticMessages(body, { missingUsage: true })]);
  assert.equal((await loop.run(ref))?.reason, "incomplete");
  assert.equal((await workbenchSession(host).run(ref))?.answer, undefined);
  assert.equal(posts.length, 1);
  assert.equal(installedUsage(f.cfg)[0].unknown, 1);
});

for (const [status, message, code, reason] of [
  [400, "You have reached your specified workspace API usage limits: PRIVATE", undefined, "spending"],
  [400, "You have reached your specified API usage limits: PRIVATE", undefined, "spending"],
  [429, "PRIVATE", "enforced_spend_limit_reached", "spending"],
  [429, "PRIVATE", "contract_spend_limit_reached", "spending"],
  [429, "PRIVATE", "rate_limit_exceeded", "provider"],
  [400, "Invalid model setting: PRIVATE", undefined, "provider"],
] as const) {
  const scope = message.includes("workspace") ? "workspace" : message.includes("specified") ? "organisation" : "invalid";
  test("#292 " + status + " " + (code ?? scope) + " stays terminal across restart", async t => {
    const { loop, ref, host, history } = installed(t);
    const posts = receiver(t, () => [status, JSON.stringify({ type: "error", error: {
      type: status === 429 ? "rate_limit_error" : "invalid_request_error", message, details: { error_code: code } } })]);
    const result = await loop.run(ref);
    assert.equal(result?.reason, reason);
    assert.equal((await workbenchSession(host).run(ref))?.reason, reason);
    assert.equal(posts.length, 1);
    assert.doesNotMatch(JSON.stringify([result, history()]), /PRIVATE|enforced_spend_limit_reached/);
  });
}

test("#292 offline operator preflight, approval, hot edit and key rotation never dispatch a live test", t => {
  const { first, replace, key, options } = registry(t);
  const { credentials, file } = options;
  const path = join(credentials, "candidate.json"), config = join(credentials, "config.json");
  const marker = join(credentials, "measurement.json");
  const { qualification, ...deployment } = first;
  const synthetic = "sk-ant-" + "x".repeat(24);
  key(synthetic);
  const save = (data: object) => writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
  save(deployment);
  writeFileSync(config, JSON.stringify({ agentExecution: { deployment: "test", target: deployment.target, mandates: [] } }));
  const command = (...args: string[]) => {
    const child = spawnSync(process.execPath, ["scripts/workbench-candidate.ts", ...args],
      { encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        FACTORY_CONFIG: config, CREDENTIALS_DIRECTORY: credentials } });
    assert.ok(!child.error && !existsSync(marker));
    const logs = child.stdout + child.stderr;
    assert.ok(!logs.includes(synthetic) && !logs.includes(digest(synthetic)));
    return child;
  };
  assert.equal(command().status, 1);
  const { candidate } = JSON.parse(command("--fingerprint", path).stdout);
  assert.equal(candidate, installedAnthropic(deployment, synthetic)!.registration.revision);
  // A matching fingerprint is insufficient. Test installations cannot measure.
  assert.equal(command("--measure-staging", path, candidate, marker).status, 1);
  replace({ ...deployment, qualification: { ...qualification, candidate } });
  assert.equal(command("--check", file).status, 1);
  const q = { ...qualification, candidate };
  replace({ ...deployment, qualification: { ...q, proof: measurementProof(q, synthetic) } });
  const result = JSON.parse(command("--check", file).stdout);
  assert.equal(result.reason, "ready");
  assert.equal(result.registrations[0].deploymentId, first.deploymentId);
  key(synthetic + "y");
  assert.equal(command("--check", file).status, 1);
  key(synthetic);
  for (const accountLabel of [synthetic, digest(synthetic), "ghp_" + "z".repeat(24)]) {
    save({ ...deployment, accountLabel });
    assert.equal(command("--fingerprint", path).status, 1);
  }
});
