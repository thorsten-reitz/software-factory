import assert from "node:assert/strict";
import { test } from "node:test";
import { installedAnthropic, loopbackKey } from "./anthropic-model.ts";
import { measurementPreview, measureDeployment } from "./model-deployment-measure.ts";
import { modelAdapter } from "./workbench-model.ts";
import { guides, prompts, roadDraft } from "./workbench-pilot-input.ts";
import { loopbackRegistration } from "./workbench-registration-fixture.ts";

// The real encoder feeds an in-memory receiver. No staging credential or
// network access, including on an interrupted or failed test.
function recording() {
  const port = 19071;
  const { qualification, ...deployment } = loopbackRegistration(port);
  const provider = installedAnthropic(deployment, loopbackKey, port)!;
  provider.attribution = { deploymentId: deployment.deploymentId, account: deployment.account };
  const posts: string[] = [];
  provider.send = async bytes => {
    const body = Buffer.from(bytes).toString();
    posts.push(body);
    const { messages } = JSON.parse(body);
    const { selection, instruction } = JSON.parse(messages[0].content);
    assert.equal(selection, roadDraft);
    const step = prompts.indexOf(instruction);
    assert.ok(step >= 0);
    const usage = { input: 35, output: 20 };
    if (messages.length === 1) return { result: { text: "", usage, proposal: step < 2 ?
      { name: "read", resource: step === 0 ? "ends" : "coverage" } : { name: "search", query: "match" } } };
    const { passages } = JSON.parse(messages.at(-1).content[0].content);
    const hunks = [{ start: 0, end: 16, before: "Match endpoints.", after: "Match within one metre." },
      { start: 17, end: 36, before: "Check connectivity.", after: "Check network components." }];
    const text = JSON.stringify({ text: "Local matches alone are insufficient.",
      citations: passages.map((p: { key: string }) => p.key), ...(step === 3 && { hunks }) });
    return { result: { text, usage } };
  };
  return { posts, provider, candidate: qualification.candidate, adapter: modelAdapter(() => provider) };
}

test("#299 preview is inert and matches the measured synthetic inputs and witnessed usage", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { posts, candidate, adapter } = recording();
  const preview = measurementPreview();
  assert.ok([...prompts, roadDraft, ...Object.values(guides)].every(input => preview.some(s => s.includes(input))));
  assert.ok(preview.some(s => s.includes("16") && s.includes("30 s")));
  preview.length = 0;
  assert.ok(measurementPreview().length > 0);
  assert.equal(posts.length, 0);
  const result = await measureDeployment(adapter, candidate, () => true);
  assert.equal(result.candidate, candidate);
  assert.equal(posts.length, 8);
  assert.deepEqual([result.ask.input, result.ask.output, result.edit.input, result.edit.output], [210, 120, 70, 40]);
  assert.notEqual(result.ask.receipt, result.edit.receipt);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|credential|proof|road|api-key/);
  assert.ok(posts.every(p => !p.includes("PRIVATE_") && !p.includes(loopbackKey)));
});

test("#299 stale review, wrong installation, missing attribution or revoked test cannot qualify", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { provider, candidate, adapter, posts } = recording();
  await assert.rejects(measureDeployment(adapter, candidate, () => false));
  await assert.rejects(measureDeployment(adapter, "f".repeat(64), () => true));
  provider.registration.deployment = "production";
  await assert.rejects(measureDeployment(adapter, candidate, () => true));
  provider.registration.deployment = "staging";
  const payer = provider.attribution;
  delete provider.attribution;
  await assert.rejects(measureDeployment(adapter, candidate, () => true));
  provider.attribution = payer;
  assert.equal(posts.length, 0);
  await assert.rejects(measureDeployment(adapter, candidate, () => !posts.length), /Incomplete pilot evidence/);
  assert.equal(posts.length, 1);
});
