import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { verifiedModelResult } from "./workbench-model.ts";
import { fixtureKey, fixtureModel, modelFixture } from "./workbench-model-fixture.ts";

// Observe the wire independently of request preparation, screening and dispatch.
async function endpoint(t: TestContext, reply: (response: ServerResponse) => void) {
  const sends: { path?: string; method?: string; headers: IncomingHttpHeaders; payload: Buffer }[] = [];
  const server = createServer((req, res) => {
    const buffers: Buffer[] = [];
    req.on("data", chunk => buffers.push(chunk));
    req.on("end", () => {
      sends.push({ path: req.url, method: req.method, headers: req.headers, payload: Buffer.concat(buffers) });
      if (sends.length > 1) res.writeHead(409).end();
      else reply(res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port: (server.address() as { port: number }).port, sends };
}

const frame = (type: string, fields = {}) => "event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n";
const start = frame("message_start", { message: {
  id: "msg_fixture", model: fixtureModel, role: "assistant", content: [], usage: { input_tokens: 51, output_tokens: 1 },
} });
const text = frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
const delta = (value: string) => frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: value } });
const tool = (args: object) =>
  frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_fixture", name: "read", input: {} } }) +
  frame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(args) } });
const finish = (stop_reason: string) => frame("content_block_stop", { index: 0 }) +
  frame("message_delta", { delta: { stop_reason }, usage: { output_tokens: 12 } }) + frame("message_stop");
function streaming(res: ServerResponse) {
  return res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "request-id": "req_private_sentinel" });
}
type Fixture = ReturnType<typeof modelFixture>;
const history = (f: Fixture["f"]) => inspectHistory(f.cfg, fingerprint(f.workItem), f.now()).rows
  .filter(row => row.operation === "model");

test("#229 the controlled endpoint receives only the exact reviewed POST, once", async t => {
  const { port, sends } = await endpoint(t, res => {
    streaming(res).write(start + text + delta("Endpoint matches "));
    res.end(delta("do not guarantee connectivity.") + finish("end_turn"));
  });
  const { call, payload, f } = modelFixture(t, port);
  const deltas: string[] = [];
  const event = await call.dispatch({ onEvent(e) { if (e.type === "text") deltas.push(e.text); } });
  assert.equal(event.type, "completed", JSON.stringify(event));
  assert.deepEqual(deltas, ["Endpoint matches ", "do not guarantee connectivity."]);
  assert.equal(event.result.text, deltas.join(""));
  assert.deepEqual(event.result.usage, { input: 51, output: 12 });
  assert.ok(event.receipt);
  assert.equal(event.providerRef, digest("req_private_sentinel"));
  assert.equal(sends.length, 1);
  const [{ method, path, headers, payload: received }] = sends;
  assert.equal(method, "POST");
  assert.equal(path, "/v1/messages");
  assert.equal(headers["x-api-key"], fixtureKey);
  assert.equal(headers["anthropic-version"], "2023-06-01");
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers.accept, "text/event-stream");
  assert.equal(headers["content-length"], String(received.length));
  assert.equal(headers.authorization, undefined);
  assert.deepEqual(received, payload);
  const body = JSON.parse(received.toString());
  assert.equal(body.model, fixtureModel);
  assert.equal(body.max_tokens, 256);
  assert.equal(body.stream, true);
  assert.ok(body.system && body.messages.length);
  assert.deepEqual(body.tools.map((t: { name: string }) => t.name).sort(), ["read", "search"]);
  assert.deepEqual(body.tool_choice, { type: "auto", disable_parallel_tool_use: true });
  assert.ok(!received.includes(fixtureKey) && !received.includes("PRIVATE_DRAFT_SENTINEL"));
  const rows = history(f);
  assert.deepEqual(rows.map(row => row.kind), ["allowed", "dispatch", "observed"]);
  assert.ok(rows.every(row => row.payload === digest(received) && row.request === rows[0].request));
  assert.equal(rows[2].result, event.receipt);
  assert.equal(verifiedModelResult(f.host, f.first.record, event), true);
  const altered = { ...event, result: { ...event.result, text: "Different answer" } };
  assert.equal(verifiedModelResult(f.host, f.first.record, altered), false);
  const forgedUsage = { ...event, result: { ...event.result, usage: { ...event.result.usage, cacheRead: 5 } } };
  assert.equal(verifiedModelResult(f.host, f.first.record, forgedUsage), false);
  const metadata = JSON.stringify([event.receipt, rows]);
  assert.doesNotMatch(metadata, /req_private_sentinel|Endpoint matches|PRIVATE_DRAFT_SENTINEL/);
  assert.ok(!metadata.includes(fixtureKey));
  await call.dispatch();
  assert.equal(sends.length, 1);
});

test("#229 a tool request is a proposal, with no execution or follow-up send", async t => {
  const { port, sends } = await endpoint(t, res => streaming(res).end(start + tool({ resource: "ends" }) + finish("tool_use")));
  const { call } = modelFixture(t, port);
  const proposals: unknown[] = [];
  const event = await call.dispatch({ onEvent(e) { if (e.type === "proposal") proposals.push(e.proposal); } });
  assert.equal(event.type, "completed", JSON.stringify(event));
  assert.deepEqual(event.result.proposal, { name: "read", resource: "ends" });
  assert.deepEqual(proposals, [event.result.proposal]);
  assert.equal(sends.length, 1);
});

test("#229 cancelling on the first delta never completes a partial response or retries it", async t => {
  const { port, sends } = await endpoint(t, res => streaming(res).write(start + text + delta("partial")));
  const { call } = modelFixture(t, port);
  const controller = new AbortController();
  const event = await call.dispatch({ signal: controller.signal, onEvent(e) {
    if (e.type === "text") controller.abort("PRIVATE_ABORT_SENTINEL");
  } });
  assert.equal(event.type, "cancelled");
  assert.equal(event.uncertain, true);
  assert.ok(!("result" in event));
  assert.doesNotMatch(JSON.stringify(event), /partial|PRIVATE_ABORT_SENTINEL/);
  await call.dispatch();
  assert.equal(sends.length, 1);
});

test("#229 a dropped socket after the receiver reads the body leaves the claimed call uncertain", async t => {
  const { port, sends } = await endpoint(t, res => res.destroy());
  const { call, payload, f } = modelFixture(t, port);
  const event = await call.dispatch();
  assert.equal(event.type, "error");
  assert.equal(event.uncertain, true);
  assert.deepEqual(sends[0].payload, payload);
  assert.deepEqual(history(f).map(row => row.kind), ["allowed", "dispatch", "unknown"]);
  await call.dispatch();
  assert.equal(sends.length, 1);
});

test("#229 the deadline interrupts a stalled stream after send", { timeout: 30000 }, async t => {
  const { port, sends } = await endpoint(t, res => streaming(res).write(start));
  const { call, f } = modelFixture(t, port, { timeoutMs: 5000 });
  const event = await call.dispatch();
  assert.equal(event.type, "timeout");
  assert.equal(event.uncertain, true);
  assert.equal(history(f).at(-1)?.kind, "unknown");
  await call.dispatch();
  assert.equal(sends.length, 1);
});

for (const [name, reply, expected] of [
  ["truncated stream", (res: ServerResponse) => streaming(res).end(start + text + delta("PRIVATE_PARTIAL")), "incomplete"],
  ["refusal", (res: ServerResponse) => streaming(res).end(start + text + delta("PRIVATE_PARTIAL") + finish("refusal")), "refused"],
  ["invalid tool", (res: ServerResponse) => streaming(res).end(start + tool({ resource: "ends", command: "PRIVATE_TOOL" }) +
    finish("tool_use")), "invalid"],
  ["overflow", (res: ServerResponse) => streaming(res).end(start + text + delta("x".repeat(8192)) + finish("end_turn")), "limit"],
  ["wrong content type", (res: ServerResponse) => res.writeHead(200, { "content-type": "application/json" })
    .end(start + text + delta("PRIVATE_TEXT") + finish("end_turn")), "invalid"],
  ["redirect", (res: ServerResponse) => res.writeHead(307, { location: "/elsewhere" }).end("PRIVATE_LOCATION"), "provider"],
  ["provider error", (res: ServerResponse) => res.writeHead(503, { "retry-after": "0" }).end("PRIVATE_ERROR"), "provider"],
] as const) {
  test("#229 " + name + " never yields a result, leaks diagnostics or sends again", async t => {
    const { port, sends } = await endpoint(t, reply);
    const { call, f } = modelFixture(t, port, { maxResponseBytes: 4096 });
    const events: string[] = [];
    const event = await call.dispatch({ onEvent(e) { events.push(e.type); } });
    if (expected === "refused") assert.equal(event.type, "refused");
    else {
      assert.equal(event.type, "error", JSON.stringify(event));
      assert.equal(event.reason, expected);
      if (expected === "incomplete") assert.equal(event.uncertain, true);
    }
    assert.ok(!("result" in event) && !("receipt" in event));
    assert.ok(!events.includes("completed") && !events.includes("proposal"));
    const rows = history(f);
    assert.equal(rows.at(-1)?.kind, expected === "incomplete" ? "unknown" : "stopped");
    if (expected !== "incomplete") assert.equal(rows.at(-1)?.reason, "observed");
    const metadata = JSON.stringify([event, rows]);
    assert.doesNotMatch(metadata, /PRIVATE_|req_private_sentinel/);
    assert.ok(!metadata.includes(fixtureKey));
    await call.dispatch();
    assert.equal(sends.length, 1);
  });
}
