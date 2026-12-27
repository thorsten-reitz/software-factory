// Opt-in staging rehearsal only. No runner startup hook, HTTP endpoint,
// production project, job credentials or model text in the report.
import { readFileSync, writeFileSync } from "node:fs";
import { anthropicModel, type AnthropicSettings } from "../runner/anthropic-model.ts";
import { loadConfig } from "../runner/config.ts";
import { syntheticModelCall } from "../runner/workbench-model-fixture.ts";

async function smoke() {
  const [flag, file, marker, ...rest] = process.argv.slice(2);
  if (flag !== "--send-synthetic" || !file || !marker || rest.length) throw Error();
  const model = anthropicModel(() => {
    const installation = loadConfig();
    const s: AnthropicSettings = JSON.parse(readFileSync(file, "utf8"));
    if (installation.agentExecution?.deployment !== "staging" || s.deployment !== "staging" ||
        installation.agentExecution.target !== s.target || s.audience !== "engine-team") return;
    return s;
  });
  const registration = model.catalogue();
  if (!registration) throw Error();
  const { f, call } = syntheticModelCall(model);
  if (call.inspect().status !== "allow") { f.cleanup(); throw Error(); }
  // Preserve the independent history and its location through failure or
  // process death. A repeated invocation cannot reuse this rehearsal slot.
  try {
    writeFileSync(marker, JSON.stringify({ dataDir: f.cfg.dataDir, registration: registration.revision }),
      { mode: 0o600, flag: "wx", flush: true });
  } catch { f.cleanup(); throw Error(); }
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const event = await call.dispatch({ signal: controller.signal });
  const { provider, model: name } = registration;
  const result = event.type === "completed" ?
    { type: event.type, receipt: event.receipt, providerRef: event.providerRef, usage: event.result.usage } : event;
  console.log(JSON.stringify({ provider, model: name, operation: "model", ...result }));
  if (event.type !== "completed") process.exitCode = 1;
}

smoke().catch(() => {
  console.error("Staging check unavailable. Check the installation, approved settings, credential and unused run marker.");
  process.exitCode = 1;
});
