import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAnthropicStream } from "./anthropic-stream.ts";

type Options = Parameters<typeof parseAnthropicStream>[1];
const options: Options = { model: "pilot", maxResponseBytes: 8192, maxOutputTokens: 32,
  tools: ["search", "read"], onText() {} };
const event = (type: string, fields = {}) => "event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n";
const start = event("message_start", { message: { model: "pilot", role: "assistant", content: [],
  usage: { input_tokens: 5, cache_read_input_tokens: 2, output_tokens: 1 } } });
const block = (content_block: object) => event("content_block_start", { index: 0, content_block });
const delta = (delta: object) => event("content_block_delta", { index: 0, delta });
const close = event("content_block_stop", { index: 0 });
const text = block({ type: "text", text: "" }) + delta({ type: "text_delta", text: "Réseau " }) +
  event("ping") + delta({ type: "text_delta", text: "🚲" }) + close;
const stop = event("message_stop");
const finish = (stop_reason = "end_turn", output_tokens = 12) =>
  event("message_delta", { delta: { stop_reason }, usage: { output_tokens } }) + stop;
const reply = start + text + finish();
const call = (name: string, raw: string) => block({ type: "tool_use", id: "toolu_123", name, input: {} }) +
  [raw.slice(0, 3), raw.slice(3)].map(partial_json => delta({ type: "input_json_delta", partial_json })).join("") + close;
const usage = { input: 7, cacheRead: 2, output: 12 };
async function* chunks(s: string) { yield Buffer.from(s); }
const parse = (s: string, patch: Partial<Options> = {}) => parseAnthropicStream(chunks(s), { ...options, ...patch });

test("#229 split UTF-8, CRLF, comments and multiline SSE preserve incremental text and cumulative usage", async () => {
  const seen: string[] = [];
  async function* fragmented() {
    const body = (": comment\n" + start + text).replace(',"message":', ',\ndata: "message":').replaceAll("\n", "\r\n");
    for (const byte of Buffer.from(body)) yield Uint8Array.of(byte);
    assert.deepEqual(seen, ["Réseau ", "🚲"]);
    yield Buffer.from(finish());
  }
  assert.deepEqual(await parseAnthropicStream(fragmented(), { ...options, onText: t => seen.push(t) }),
    { text: "Réseau 🚲", usage });
  assert.deepEqual(await parse(reply, { maxResponseBytes: Buffer.byteLength(reply) }), { text: "Réseau 🚲", usage });
  const interim = event("message_delta", { delta: {}, usage: { output_tokens: 5 } });
  assert.deepEqual(await parse(start + text + interim + finish()), { text: "Réseau 🚲", usage });
  assert.deepEqual(await parse(start + text + interim + finish("end_turn", 4)), { error: "invalid" });
  assert.deepEqual(await parse(reply, { maxResponseBytes: Buffer.byteLength(reply) - 1 }), { error: "limit" });
  assert.deepEqual(await parse(reply, { maxOutputTokens: 11 }), { error: "limit" });
  assert.deepEqual(await parse(start + text + finish("end_turn", -1)), { error: "invalid" });
});

test("#305 Messages retains cumulative cache reads and writes within the enforced input total", async () => {
  const update = (usage: object) => event("message_delta", { delta: {}, usage });
  const observed = async (...rows: object[]) => parse(start + text + rows.map(update).join("") + finish());
  const extra = { cache_creation_input_tokens: 3, cache_read_input_tokens: 2, private: "OMIT" };
  const result = await observed(extra, extra, { input_tokens: 5 });
  assert.ok("usage" in result);
  assert.deepEqual(result.usage, { input: 10, output: 12, cacheRead: 2, cacheWrite: 3 });
  const zero = await observed({ cache_creation_input_tokens: 0 });
  assert.ok("usage" in zero);
  assert.deepEqual(zero.usage, { ...usage, cacheWrite: 0 });
  for (const lowered of [{ input_tokens: 4 }, { cache_creation_input_tokens: 1 }, { cache_read_input_tokens: 0 }])
    assert.deepEqual(await observed(extra, lowered), { error: "invalid" });
  for (const field of ["cache_creation_input_tokens", "cache_read_input_tokens"]) {
    for (const value of [-1, 1.5, "7", Number.MAX_SAFE_INTEGER])
      assert.deepEqual(await observed({ [field]: value }), { error: "invalid" });
  }
});

test("#229 only a complete matching client tool request yields a typed proposal", async () => {
  const request = (name: string, args: string) => start + call(name, args) + finish("tool_use");
  const search = request("search", '{"query": "roads"}');
  assert.deepEqual(await parse(search), { text: "", proposal: { name: "search", query: "roads" }, usage });
  assert.deepEqual(await parse(request("read", '{"resource":"off:roads"}')),
    { text: "", proposal: { name: "read", resource: "off:roads" }, usage });
  assert.deepEqual(await parse(search, { tools: ["read"] }), { error: "invalid" });
  for (const invalid of [
    request("shell", '{"query":"roads"}'), request("read", '{"resource":"../x"}'),
    request("read", '{"resource":5}'), request("read", '{"query":"roads"}'),
    request("search", '{"query":"x","query":"roads"}'), request("search", '{"query":"roads","scope":"all"}'),
    request("search", '{"query":'), request("search", '{"query":"\\u0000"}'),
    request("search", JSON.stringify({ query: "é".repeat(65) })), search.replace("tool_use", "server_tool_use"),
    start + call("read", '{"resource":"roads"}') + finish(), start + text + finish("tool_use"),
    start + call("search", '{"query":"x"}') + call("search", '{"query":"y"}').replaceAll('"index":0', '"index":1') + finish("tool_use"),
  ]) assert.deepEqual(await parse(invalid), { error: "invalid" });
});

test("#229 event types added by the API later are skipped, but never in place of a known one", async () => {
  const later = event("content_block_note", { index: 0, note: "OFF_PRIVATE" });
  assert.deepEqual(await parse(later + start + later + text + later + finish() + later), { text: "Réseau 🚲", usage });
  assert.deepEqual(await parse(start + text + later), { error: "incomplete" });
  assert.deepEqual(await parse(reply.replace("event: message_stop", "event: later")), { error: "invalid" });
  assert.deepEqual(await parse(start + "event: later\ndata: {}\n\n" + text + finish()), { error: "invalid" });
});

test("#229 refusal, provider error and truncation discard provisional output and private details", async () => {
  assert.deepEqual(await parse(start + text + finish("refusal")), { error: "refused" });
  for (const reason of ["max_tokens", "model_context_window_exceeded"])
    assert.deepEqual(await parse(start + text + finish(reason)), { error: "limit" });
  assert.deepEqual(await parse(start + call("read", '{"resource":').replace(close, "") + finish("max_tokens")), { error: "limit" });
  assert.deepEqual(await parse(start + text + event("error", { error: { message: "OFF_PRIVATE" } })), { error: "provider" });
  assert.deepEqual(await parse(reply.slice(0, -stop.length)), { error: "incomplete" });
  async function* lost() { yield Buffer.from(start + text); throw Error("OFF_PRIVATE"); }
  assert.deepEqual(await parseAnthropicStream(lost(), options), { error: "incomplete" });
});

test("#229 malformed frames, substitution, out-of-order blocks and trailing messages cannot complete", async () => {
  for (const invalid of [
    reply.replace("pilot", "substitute"), reply.replace("assistant", "user"), reply.replace("event: message_start", "event: error"),
    reply.replace('"index":0', '"index":1'), reply.replace(close, ""), reply.replace("text_delta", "input_json_delta"),
    start + text + stop, start + finish(), start + text + finish("pause_turn"), reply + reply,
    start + text + finish("refusal").replace(stop, "") + finish(),
    reply.replace('"Réseau "', "OFF_PRIVATE"), reply.replace("Réseau ", "\\ud800"),
  ]) assert.deepEqual(await parse(invalid), { error: "invalid" });
  async function* corrupt() { yield Buffer.from(start); yield Uint8Array.of(0xff); }
  assert.deepEqual(await parseAnthropicStream(corrupt(), options), { error: "invalid" });
});
