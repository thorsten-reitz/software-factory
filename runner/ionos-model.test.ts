// A recording Node receiver captures the exact posted bytes. These tests do
// not open a socket, resolve a provider hostname or read an API credential.
import assert from "node:assert/strict";
import http, { type IncomingMessage, type RequestOptions } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough, Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import {
  installedIonos, ionosEndpoint, ionosLoopbackKey, ionosModel, isLiveIonos, validIonosKey, type IonosProfile,
} from "./ionos-model.ts";
import { digest } from "./security-manifest.ts";
import type { Message, ModelTool } from "./workbench-model.ts";

const profile: IonosProfile = { model: "mistral-small-24b", deployment: "staging", target: "off-east",
  audience: "engine-team", settings: { maxOutputTokens: 512 } };
const port = 18293, tools: ModelTool[] = ["read", "search"];
const ask = { action: "ask", lang: "en" } as const;
const user = (passages: string[]): Message => ({ role: "user", content: JSON.stringify({
  instruction: "Check the example", selection: "Match endpoints", coverage: "partial",
  passages: passages.map(key => ({ key, text: "A reviewed excerpt" })),
}) });
const answer = { text: "Check the whole graph.", citations: ["A"] };
const proposal = { id: "toolId012", type: "function", function: { name: "read", arguments: '{"resource":"guide"}' } };
const usage = { prompt_tokens: 44, completion_tokens: 14, total_tokens: 58 };
const reply = (content: string | null = JSON.stringify(answer), extra = {}, reason = "stop") => ({
  id: "example-response", object: "chat.completion", model: ionosModel, usage,
  choices: [{ index: 0, finish_reason: reason, message: { role: "assistant", content, ...extra } }],
});
const call = (tool: object = proposal) => reply(null, { tool_calls: [tool] }, "tool_calls");

function recording(t: TestContext) {
  const request = http.request;
  const posts: { url: string; options: RequestOptions; body: Buffer }[] = [];
  const response = { status: 200, type: "application/json; charset=utf-8", complete: true, body: Buffer.from(""), loss: false };
  http.request = ((url: string, options: RequestOptions, receive: (value: IncomingMessage) => void) =>
    new Writable({ write(chunk, _, done) {
      posts.push({ url, options, body: Buffer.from(chunk) });
      if (response.loss) return done(Error("Receiver lost reply"));
      const res = Object.assign(new PassThrough(), { statusCode: response.status, complete: response.complete,
        headers: { "content-type": response.type } });
      receive(res as unknown as IncomingMessage);
      res.end(response.body);
      done();
    } })) as unknown as typeof request;
  syncBuiltinESMExports();
  t.after(() => { http.request = request; syncBuiltinESMExports(); });
  const model = installedIonos(profile, ionosLoopbackKey, port)!;
  const sentText: string[] = [];
  const send = (body: Buffer, requested = tools, signal = new AbortController().signal) =>
    model.send(body, requested, signal, text => sentText.push(text));
  const encode = (messages = [user(["A"])], requested = tools) => Buffer.from(model.encode(messages, requested, ask));
  async function post(data: unknown, requested = tools) {
    response.body = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
    return send(encode(undefined, requested), requested);
  }
  return { response, model, posts, send, post, encode, sentText };
}

test("#301 AC-1/2 the bound credential cannot enter model input or a returned answer", async t => {
  const { send, encode, posts, post } = recording(t);
  assert.deepEqual(await send(encode([user([ionosLoopbackKey])])), { error: "invalid" });
  assert.equal(posts.length, 0);
  assert.deepEqual(await post(reply(JSON.stringify({ ...answer, text: ionosLoopbackKey }))), { error: "invalid" });
  assert.equal(posts.length, 1);
});

test("#301 AC-1/5 registration binds one model, operator endpoint, key, limits and receiver type", () => {
  const p = installedIonos(profile, ionosLoopbackKey, port)!;
  assert.equal(ionosEndpoint, "https://openai.inference.de-txl.ionos.com/v1/chat/completions");
  assert.equal(ionosModel, "mistralai/Mistral-Small-24B-Instruct");
  assert.equal(p.registration.provider, "ionos");
  assert.equal(p.registration.routes.model!.destination, "ionos-chat");
  assert.equal(isLiveIonos(p), false);
  assert.equal(installedIonos(profile, ionosLoopbackKey), undefined);
  assert.equal(installedIonos({ ...profile, deployment: "production" }, ionosLoopbackKey, port), undefined);
  for (const bad of [0, 65536, 1.5, NaN]) assert.equal(installedIonos(profile, ionosLoopbackKey, bad), undefined);
  for (const bad of ["", "short", "sk-ant-api03-" + "t".repeat(64), ionosLoopbackKey, "a".repeat(30) + "\n"])
    assert.ok(!validIonosKey(bad));
  for (const maxOutputTokens of [255, 4097, 512.5, NaN])
    assert.equal(installedIonos({ ...profile, settings: { maxOutputTokens } }, ionosLoopbackKey, port), undefined);
  // Only construct the HTTPS adapter to test its identity. Never call it.
  const key = "fixture-opaque-placeholder";
  assert.equal(installedIonos(profile, key, port), undefined);
  const pinned = installedIonos(profile, key)!;
  assert.ok(isLiveIonos(pinned));
  assert.ok(!isLiveIonos({ ...pinned }));
  assert.ok(!JSON.stringify(pinned).includes(key));
  for (const other of [p, installedIonos(profile, key + "v2")!, installedIonos({ ...profile, target: "off-west" }, key)!,
    installedIonos({ ...profile, audience: "other" }, key)!, installedIonos({ ...profile, settings: { maxOutputTokens: 256 } }, key)!])
    assert.notEqual(other.registration.revision, pinned.registration.revision);
  assert.notEqual(installedIonos(profile, ionosLoopbackKey, port + 1)!.registration.revision, p.registration.revision);
  pinned.registration.revision = p.registration.revision;
  assert.equal(isLiveIonos(pinned), false);
});

test("#301 AC-1 native tool history is deterministic and the receiver gets only the reviewed body", async t => {
  const { model, posts, encode, send, response, sentText } = recording(t);
  const messages: Message[] = [user([]), { role: "assistant", correction: "empty",
    content: JSON.stringify({ text: "", proposal: { name: "read", resource: "guide" } }) }, user(["A"])];
  const body = encode(messages);
  assert.deepEqual(body, encode(structuredClone(messages)));
  const wire = JSON.parse(body.toString());
  assert.equal(wire.stream, false);
  assert.equal(wire.parallel_tool_calls, false);
  assert.equal(wire.model, ionosModel);
  assert.equal(wire.max_tokens, 512);
  assert.deepEqual(wire.messages.map((m: Message) => m.role), ["system", "user", "assistant", "tool"]);
  const [tool] = wire.messages[2].tool_calls;
  assert.match(tool.id, /^[A-Za-z0-9]{9}$/);
  assert.deepEqual(tool.function, proposal.function);
  assert.equal(wire.messages[3].tool_call_id, tool.id);
  assert.ok(JSON.parse(wire.messages[3].content).correction);
  assert.throws(() => model.encode(messages, tools, { ...ask, action: "edit" }));
  assert.throws(() => model.encode(messages, ["search"], ask));
  response.body = Buffer.from(JSON.stringify(reply()));
  assert.deepEqual(await send(body), { result: { text: JSON.stringify(answer), usage: { input: 44, output: 14 } },
    providerRef: digest("example-response") });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "http://127.0.0.1:" + port + "/v1/chat/completions");
  assert.equal(posts[0].options.method, "POST");
  assert.equal(posts[0].options.agent, false);
  assert.equal(posts[0].options.headers!["authorization"], "Bearer " + ionosLoopbackKey);
  assert.deepEqual(posts[0].body, body);
  assert.ok(!body.includes(ionosLoopbackKey));
  assert.deepEqual(sentText, []);
  await send(Buffer.from(JSON.stringify({ ...wire, model: "other" })));
  await send(Buffer.alloc(65537));
  await send(body, [], AbortSignal.abort());
  await send(body, ["search"]);
  assert.equal(posts.length, 1);
});

test("#305 Chat Completions reports measured cache reads within prompt tokens and omits unrelated details", async t => {
  const { post } = recording(t);
  const measured = (cached_tokens: unknown) => post({ ...reply(), usage: { ...usage,
    prompt_tokens_details: { cached_tokens, private: "OMIT" } } });
  for (const cacheRead of [0, 12, usage.prompt_tokens]) {
    const response = await measured(cacheRead);
    assert.ok("result" in response);
    assert.deepEqual(response.result.usage, { input: 44, output: 14, cacheRead });
  }
  for (const invalid of [-1, 3.5, 45, "12"])
    assert.deepEqual(await measured(invalid), { error: "invalid" });
});

test("#301 AC-2 exactly one proposed tool, no unrecognised, parallel, duplicate or ambiguous calls", async t => {
  const { post } = recording(t);
  for (const [name, args] of [["read", { resource: "guide" }], ["search", { query: "case study" }]] as const) {
    const row = { ...proposal, function: { name, arguments: JSON.stringify(args) } };
    assert.deepEqual(await post(call(row)), { result: { text: "", proposal: { name, ...args }, usage: { input: 44, output: 14 } },
      providerRef: digest("example-response") });
    assert.deepEqual(await post(call(row), []), { error: "invalid" });
  }
  for (const data of [
    reply(null, { tool_calls: [proposal, proposal] }, "tool_calls"),
    reply(JSON.stringify(answer), { tool_calls: [proposal] }, "tool_calls"), reply(null, { tool_calls: [proposal] }),
    call({ ...proposal, type: "shell" }), call({ ...proposal, id: " " }), call({ ...proposal, extra: true }),
    reply(undefined, { tool_call: proposal }), reply(undefined, { hunks: [] }),
    call({ ...proposal, function: { ...proposal.function, name: "edit" } }),
    JSON.stringify(call()).replace('"tool_calls":', '"tool_calls":[],"tool_calls":'),
    ...['{"resource":"unreviewed","resour\\u0063e":"guide"}', '{"resource":"../private"}',
      '{"resource":"guide","url":"http://example.invalid"}', '{', '[]'].map(args =>
      call({ ...proposal, function: { ...proposal.function, arguments: args } })),
  ]) assert.deepEqual(await post(data), { error: "invalid" });
});

test("#301 AC-2 invalid citations, edit proposals, mismatched identity, usage, partial or refused answers never reach the UI", async t => {
  const { post, response, sentText } = recording(t);
  for (const data of [
    { ...reply(), model: "other" }, { ...reply(), object: "chat.completion.chunk" },
    { ...reply(), choices: [...reply().choices, ...reply().choices] }, reply(undefined, { function_call: {} }),
    { ...reply(), usage: undefined }, { ...reply(), usage: { ...usage, total_tokens: 59 } },
    { ...reply(), usage: { ...usage, completion_tokens: 0, total_tokens: 44 } },
    reply('{"text":"x","citations":["forged"],"citations":["A"]}'), reply("not JSON"),
    ...[{ hunks: [] }, { citations: [] }, { citations: ["unknown"] }, { citations: ["A", "A"] },
      { edits: [] }, { text: "" }].map(fields => reply(JSON.stringify({ ...answer, ...fields }))),
    Buffer.from([0xff, 0xfe]),
  ]) assert.deepEqual(await post(data), { error: "invalid" });
  assert.deepEqual(await post(reply(null, { refusal: "not sent to UI" })), { error: "refused" });
  assert.deepEqual(await post(reply(null, {}, "content_filter")), { error: "refused" });
  assert.deepEqual(await post(reply(null, {}, "length")), { error: "limit" });
  assert.deepEqual(await post({ ...reply(), usage: { ...usage, completion_tokens: 513, total_tokens: 557 } }), { error: "limit" });
  assert.deepEqual(await post(Buffer.alloc(65537)), { error: "limit" });
  response.complete = false;
  assert.deepEqual(await post(reply()), { error: "incomplete" });
  response.type = "text/event-stream";
  assert.deepEqual(await post("data: [DONE]"), { error: "invalid" });
  assert.deepEqual(sentText, []);
});

test("#301 AC-1/3 no redirect, fallback or automatic resend after refusal or uncertain delivery", async t => {
  const { post, posts, response } = recording(t);
  for (const status of [307, 400, 429, 503]) {
    response.status = status;
    assert.deepEqual(await post("private rejection"), { error: "provider" });
  }
  response.loss = true;
  assert.deepEqual(await post(reply()), { error: "incomplete" });
  assert.equal(posts.length, 5);
});
