// Synthetic OFF issue. Both recording steps use an isolated host and clock.
import type { TestContext } from "node:test";
import type { Config } from "./config.ts";
import { executionRunner, type ExecutionHost, type ExecutionSpec } from "./execution-runner.ts";
import { actionFixture } from "./security-action-fixture.ts";

export async function executionFixture(t?: TestContext, start = true) {
  const f = await actionFixture(t);
  const cfg: Config = f.cfg;
  cfg.agentExecution = { deployment: "test", target: "off-east", mandates: [] };
  const spec: ExecutionSpec = {
    mode: "initial", runtime: "recording", role: "builder", model: "example-model",
    task: "roads", head: "head-1", checkpoint: "checkpoint-1", verified: true,
    steps: [{ key: "model-1", route: "model", step: "analyse" }, { key: "model-2", route: "model", step: "verify" }],
  };
  const key = "off-queue-42";
  const host: ExecutionHost = {
    ...f.host, queued: () => [key], work: () => spec,
    lookup(k) {
      const facts = structuredClone(f.facts);
      facts.record.request = k;
      return facts;
    },
  };
  const runner = executionRunner(host);
  if (start && (!runner.queue(key) || (await runner.dispatch(key)).status !== "queued"))
    throw Error("OFF host unavailable");
  return { ...f, cfg, host, runner, key, spec };
}
