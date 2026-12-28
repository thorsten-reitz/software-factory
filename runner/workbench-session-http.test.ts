import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { digest } from "./security-manifest.ts";
import { fixtureKey, fixtureModel, modelFixture } from "./workbench-model-fixture.ts";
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
    const { passages } = JSON.parse(messages.at(-1).content);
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
    assert.match(JSON.parse(body.toString()).system, /return only JSON.*"citations".*Do not use Markdown or a code block/);
    assert.ok(!body.includes(fixtureKey) && !body.includes("PRIVATE_DRAFT_SENTINEL"));
  }
  const confirmed = history().filter(r => r.kind === "observed" && r.operation !== "control");
  assert.deepEqual(confirmed.map(r => r.operation), ["model", "source-read", "model"]);
  assert.deepEqual(confirmed.map(r => r.payload), [digest(posts[0]), observations[0].payload, digest(posts[1])]);
  assert.equal(confirmed[1].request, observations[0].claim);
  assert.deepEqual(confirmed.map(r => r.result), result.steps.map(s => s.evidence));
  assert.equal(result.answer?.text, explanation);
  assert.equal(loop.open(reference, result.answer.citations[0])?.revision, reads[0].revision);
});
