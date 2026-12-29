import assert from "node:assert/strict";
import http, { type IncomingMessage, type RequestOptions } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough, Writable } from "node:stream";
import { type TestContext } from "node:test";
import { installedIonos, ionosLoopbackKey, ionosModel } from "./ionos-model.ts";
import { measureDeployment } from "./model-deployment-measure.ts";
import { fingerprint } from "./security-action-storage.ts";
import { modelAdapter } from "./workbench-model.ts";
import { askPrompts, roadDraft } from "./workbench-pilot-input.ts";

// Intercept only the synthetic HTTP receiver. No external credential, API
// server or model is required for the complete three-question qualification.
export function recording(t: TestContext) {
  const port = 18427;
  const provider = installedIonos({ target: "staging-probe", deployment: "staging", audience: "engine-team",
    model: "mistral-small-24b", settings: { maxOutputTokens: 1024 } }, ionosLoopbackKey, port)!;
  provider.attribution = { deploymentId: "synthetic-ionos", account: "synthetic-payer" };
  const expected = fingerprint(["draft", provider.registration.revision]);
  const adapter = modelAdapter(() => ({ ...provider, registration: { ...provider.registration, revision: expected } }));
  const request = http.request, posts: Buffer[] = [];
  const response = { repeat: false, refused: false, drop: false, afterPost() {} };
  http.request = ((url: string, options: RequestOptions, receive: (value: IncomingMessage) => void) =>
    new Writable({ write(body: Buffer, _, done) {
      assert.equal(url, "http://127.0.0.1:" + port + "/v1/chat/completions");
      assert.equal(options.headers?.authorization, "Bearer " + ionosLoopbackKey);
      assert.ok(!body.includes("PRIVATE_") && !body.includes(ionosLoopbackKey));
      posts.push(body);
      response.afterPost();
      const { messages, model } = JSON.parse(body.toString());
      assert.equal(model, ionosModel);
      const { instruction, selection } = JSON.parse(messages[1].content);
      const index = askPrompts.indexOf(instruction);
      assert.equal(selection, roadDraft);
      assert.ok(index >= 0);
      const { passages } = JSON.parse(messages.at(-1).content);
      const tool = !passages.length || response.repeat;
      const args = index < 2 ? { resource: index ? "coverage" : "ends" } : { query: "match" };
      const message = tool ? { role: "assistant", content: null, tool_calls: [{
        id: "read" + posts.length, type: "function",
        function: { name: index < 2 ? "read" : "search", arguments: JSON.stringify(args) },
      }] } : { role: "assistant", content: JSON.stringify({ text: "Local checks have limits.",
        citations: passages.map((p: { key: string }) => p.key) }) };
      const res = Object.assign(new PassThrough(), { statusCode: 200, complete: !response.drop,
        headers: { "content-type": "application/json" } });
      receive(res as unknown as IncomingMessage);
      res.end(JSON.stringify({ id: "synthetic-" + posts.length, object: "chat.completion", model,
        choices: [{ index: 0, message, finish_reason: response.refused ? "content_filter" : tool ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 25, completion_tokens: 11, total_tokens: 36 } }));
      done();
    } })) as unknown as typeof request;
  syncBuiltinESMExports();
  t.after(() => { http.request = request; syncBuiltinESMExports(); });
  const measure = (current = () => true) => measureDeployment(adapter, expected, current, () => provider);
  return { adapter, expected, provider, measure, posts, response, port };
}
