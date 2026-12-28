import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { digest } from "./security-manifest.ts";
import { fixtureKey, fixtureModel, modelFixture } from "./workbench-model-fixture.ts";
import { corrections } from "./workbench-model.ts";
import { sessionFixture } from "./workbench-session-fixture.ts";
import { coverage, explanation } from "./workbench-sources-fixture.ts";

function response(key?: string) {
  const frame = (type: string, fields = {}) => "data: " + JSON.stringify({ type, ...fields }) + "\n\n";
  const content_block = key ? { type: "text", text: "" } :
    { type: "tool_use", id: "toolu_read", name: "read", input: {} };
  const delta = key ? { type: "text_delta", text: JSON.stringify({ text: explanation, citations: [key] }) } :
    { type: "input_json_delta", partial_json: JSON.stringify({ resource: "coverage" }) };
  return frame("message_start", { message: { role: "assistant", model: fixtureModel, content: [], usage: { input_tokens: 61 } } }) +
    frame("content_block_start", { index: 0, content_block }) +
    frame("content_block_delta", { index: 0, delta }) + frame("content_block_stop", { index: 0 }) +
    frame("message_delta", { delta: { stop_reason: key ? "end_turn" : "tool_use" }, usage: { output_tokens: 25 } }) +
    frame("message_stop");
}

test("#230 the Messages transport follows one approved tool proposal and cites the returned passage", async t => {
  const posts: Buffer[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    posts.push(body);
    if (req.method !== "POST" || req.url !== "/v1/messages" || req.headers["x-api-key"] !== fixtureKey || posts.length > 2)
      return res.writeHead(400).end();
    const { messages } = JSON.parse(body.toString());
    const { content } = messages.at(-1);
    const { passages } = JSON.parse(typeof content === "string" ? content : content[0].content);
    // The provider can cite only a handle it actually sees on the wire.
    const key = passages.find((p: { text: string }) => p.text.includes(coverage))?.key;
    res.writeHead(200, { "content-type": "text/event-stream" }).end(response(key));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as { port: number };
  const { loop, task, reads, history, observations } = sessionFixture(t, { port });
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.equal(result?.status, "confirmed", JSON.stringify(result));
  assert.equal(posts.length, 2);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].id, "coverage");
  assert.ok(!posts[0].includes(coverage) && posts[1].includes(coverage));
  const ordinary = JSON.parse(modelFixture(t, port).payload.toString());
  assert.doesNotMatch(ordinary.system, /return only JSON/);
  for (const body of posts) {
    assert.match(JSON.parse(body.toString()).system, /return only JSON.*"citations"/);
  assert.ok(posts.every(p => JSON.parse(p.toString()).output_config.format.type === "json_schema"));
    assert.ok(!body.includes(fixtureKey) && !body.includes("PRIVATE_DRAFT_SENTINEL"));
  }
  // The result answers the model's own request. The question is not asked twice.
  const [question, request, reply, ...rest] = JSON.parse(posts[1].toString()).messages;
  assert.deepEqual(rest, []);
  assert.deepEqual(question, JSON.parse(posts[0].toString()).messages[0]);
  assert.deepEqual(request, { role: "assistant",
    content: [{ type: "tool_use", id: "step_1", name: "read", input: { resource: "coverage" } }] });
  assert.deepEqual([reply.role, reply.content.length, reply.content[0].type, reply.content[0].tool_use_id],
    ["user", 1, "tool_result", "step_1"]);
  assert.deepEqual(Object.keys(JSON.parse(reply.content[0].content)), ["passages", "coverage"]);
  const confirmed = history().filter(r => r.kind === "observed" && r.operation !== "control");
  assert.deepEqual(confirmed.map(r => r.operation), ["model", "source-read", "model"]);
  assert.deepEqual(confirmed.map(r => r.payload), [digest(posts[0]), observations[0].payload, digest(posts[1])]);
  assert.equal(confirmed[1].request, observations[0].claim);
  assert.deepEqual(confirmed.map(r => r.result), result.steps.map(s => s.evidence));
  assert.equal(result.answer?.text, explanation);
  assert.equal(loop.open(reference, result.answer.citations[0])?.revision, reads[0].revision);
});

test("#233 every tool request keeps its own result, and the host corrects a repeated one", async t => {
  const frame = (type: string, fields = {}) => "data: " + JSON.stringify({ type, ...fields }) + "\n\n";
  const again = ["read", { resource: "coverage" }] as const;
  const proposals = [["search", { query: "match" }], again, again, again] as const;
  const posts: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const [name, input] = proposals[posts.length];
    posts.push(JSON.parse(Buffer.concat(chunks).toString()));
    const block = (index: number, content_block: object, delta: object) => frame("content_block_start", { index, content_block }) +
      frame("content_block_delta", { index, delta }) + frame("content_block_stop", { index });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(
      frame("message_start", { message: { role: "assistant", model: fixtureModel, content: [], usage: { input_tokens: 61 } } }) +
      block(0, { type: "text", text: "" }, { type: "text_delta", text: "I will use " + name + "." }) +
      block(1, { type: "tool_use", id: "toolu_" + posts.length, name, input: {} },
        { type: "input_json_delta", partial_json: JSON.stringify(input) }) +
      frame("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 25 } }) + frame("message_stop"));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { loop, task } = sessionFixture(t, { port: (server.address() as { port: number }).port });
  const { reference } = loop.register(task)!;
  const result = await loop.run(reference);
  assert.deepEqual([result?.status, result?.reason], ["stopped", "repeated"]);
  assert.equal(posts.length, 4);
  const { messages } = posts[2];
  assert.deepEqual(messages.map((m: any) => m.role), ["user", "assistant", "user", "assistant", "user"]);
  for (const [i, [name, input]] of proposals.slice(0, 2).entries()) {
    const id = "step_" + (2 * i + 1);
    assert.deepEqual(messages[2 * i + 1].content, [{ type: "text", text: "I will use " + name + "." },
      { type: "tool_use", id, name, input }]);
    assert.equal(messages[2 * i + 2].content[0].tool_use_id, id);
  }
  assert.equal(JSON.stringify(messages).split("instruction").length, 2);
  const results = posts[3].messages.filter((m: any) => Array.isArray(m.content) && m.content[0].type === "tool_result")
    .map((m: any) => JSON.parse(m.content[0].content));
  assert.deepEqual(results.map((r: any) => r.correction), [undefined, undefined, corrections.repeated]);
  assert.ok(results[2].passages.length);
});
