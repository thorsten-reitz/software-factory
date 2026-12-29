import assert from "node:assert/strict";
import { test } from "node:test";
import { recording } from "./ionos-recording-fixture.ts";
import { measureDeployment, measurementPreview } from "./model-deployment-measure.ts";
import { corrections } from "./workbench-model.ts";
import { guides, prompts, roadDraft } from "./workbench-pilot-input.ts";
import { deploymentPilot } from "./workbench-release-pilot.ts";

test("#301 AC-3/5 Ask exercises both guides, verifies citations and counts only its own witnessed usage", async t => {
  const { adapter, expected, measure, posts } = recording(t);
  const preview = measurementPreview(true);
  assert.deepEqual(preview.slice(0, 4), [roadDraft, ...prompts.slice(0, 3)]);
  assert.ok(!preview.includes(prompts[3]) && preview.at(-1)?.includes("12"));
  assert.ok(Object.values(guides).every(text => preview.some(s => s.includes(text))));
  assert.throws(() => deploymentPilot(adapter, expected, () => true), "cannot use the Anthropic qualification");
  assert.equal(posts.length, 0);
  const result = await measure();
  assert.equal(result.suite, "ionos-ask/v1");
  assert.equal(result.mode, "test");
  assert.equal(result.provider, "ionos");
  assert.equal(result.model, "mistral-small-24b");
  assert.equal(result.destination, "ionos-chat");
  assert.equal(result.candidate, expected);
  assert.ok(!("edit" in result));
  assert.equal(posts.length, 6);
  assert.equal(result.calls, posts.length);
  assert.deepEqual([result.ask.input, result.ask.output], [150, 66]);
  assert.match(result.ask.receipt, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(result), /Bearer|road|passages|PRIVATE_|synthetic-payer/);
});

test("#301 AC-3/5 cancellation, withdrawal and refusal never create qualification or trigger a retry", async t => {
  const { adapter, expected, measure, posts, provider, response } = recording(t);
  await assert.rejects(measure(() => false));
  await assert.rejects(measureDeployment(adapter, expected, () => true, () => undefined));
  provider.registration.routes.model!.destination = "anthropic-messages";
  await assert.rejects(measure());
  provider.registration.routes.model!.destination = "ionos-chat";
  assert.equal(posts.length, 0);
  await assert.rejects(measure(() => !posts.length));
  assert.equal(posts.length, 1);
  response.refused = true;
  await assert.rejects(measure());
  assert.equal(posts.length, 2);
});

test("#301 AC-3 repeated tool proposals stop after the two permitted correction prompts", async t => {
  const { measure, posts, response } = recording(t);
  response.repeat = true;
  await assert.rejects(measure());
  assert.equal(posts.length, 4);
  for (const body of posts.slice(-2)) {
    const { messages } = JSON.parse(body.toString());
    assert.equal(JSON.parse(messages.at(-1).content).correction, corrections.repeated);
  }
});
