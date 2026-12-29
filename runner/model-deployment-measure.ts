// Assistant process only. The UI can read the fixed sample but cannot
// supply prompts, sources, transport settings or the result of a test.
import type { Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { modelAdapter, ModelProvider } from "./workbench-model.ts";
import { askPrompts, guides, maxAskCalls, maxMeasurementCalls, prompts, roadDraft } from "./workbench-pilot-input.ts";
import type { MeasurementReport } from "./workbench-registration.ts";
import type { deploymentPilot } from "./workbench-release-pilot.ts";
import { installedUsage } from "./workbench-session-store.ts";

const timeoutMs = 30000, maxBytes = 65536;

export type IonosReport = {
  suite: "ionos-ask/v1"; candidate: string; testedAt: number; calls: number; ask: MeasurementReport["ask"];
  mode: "test" | "live"; provider: "ionos"; model: "mistral-small-24b"; destination: "ionos-chat";
};
export type Report = MeasurementReport | IonosReport;

export function measurementPreview(askOnly = false): string[] {
  const tasks = askOnly ? askPrompts : prompts, calls = askOnly ? maxAskCalls : maxMeasurementCalls;
  return [roadDraft, ...tasks, ...Object.entries(guides).map(([id, text]) => id + "\n" + text),
    "≤ " + calls + " × (" + timeoutMs / 1000 + " s · ↑ " + maxBytes + " B · ↓ " + maxBytes + " B)"];
}

function usage(dataDir: string) {
  const totals = installedUsage({ dataDir } as Config);
  if (totals.length !== 1 || totals[0].unknown) throw Error("Incomplete usage");
  return totals[0];
}

// Shared with the offline-by-default CLI, which retains its own witness.
// Only the completed pilot and verified, attributed receipts are counted.
export async function measurePilot(pilot: ReturnType<typeof deploymentPilot>, candidate: string) {
  const runs: string[] = [];
  let ask: MeasurementReport["ask"] | undefined;
  const result = await pilot.exercise(async (step, turn) => {
    runs.push(turn.receipt);
    if (step === 2) {
      const { input, output } = usage(pilot.dataDir);
      ask = { input, output, receipt: fingerprint(runs) };
    }
  });
  if (!ask || result.provider !== "anthropic" || result.mode !== "live" || result.registration !== candidate || runs.length !== 4)
    throw Error("Incomplete measurement");
  const { input, output } = usage(pilot.dataDir);
  const edit = { input: input - ask.input, output: output - ask.output, receipt: runs[3] };
  const report: MeasurementReport = { suite: "workbench-live/v1", candidate, testedAt: Date.now(), ask, edit };
  return { report, calls: result.calls.filter(call => call.operation === "model").length };
}

async function measureAsk(pilot: ReturnType<typeof deploymentPilot>, candidate: string): Promise<IonosReport> {
  const runs: string[] = [];
  const result = await pilot.exercise(async (_, turn) => { runs.push(turn.receipt); });
  const { input, output, model } = usage(pilot.dataDir);
  if (result.provider !== "ionos" || result.model !== "mistral-small-24b" || result.model !== model ||
      result.registration !== candidate || runs.length !== askPrompts.length || result.accepted || result.rejected)
    throw Error("Incomplete measurement");
  const suite = "ionos-ask/v1", destination = "ionos-chat";
  // Bind all three witnessed turns and exact operations, including their
  // observed results. Keep the source text and provider replies private.
  const receipt = fingerprint([suite, destination, result.mode, candidate, model, runs, result.calls]);
  const calls = result.calls.filter(r => r.operation === "model").length;
  return { suite, destination, mode: result.mode, candidate, testedAt: Date.now(), provider: "ionos", model, calls,
    ask: { receipt, input, output } };
}

// Invoked only after the service has claimed the explicit, consent-bound
// request. The service retains the request and result across restarts.
export async function measureDeployment(adapter: ReturnType<typeof modelAdapter>, expected: string,
    current: () => boolean, resolve?: () => ModelProvider | undefined): Promise<Report> {
  const limits = adapter.limits();
  if (!limits || limits.timeoutMs > timeoutMs || limits.maxRequestBytes > maxBytes ||
      limits.maxResponseBytes > maxBytes || !current()) throw Error("Measurement unavailable");
  const { askPilot, deploymentPilot } = await import("./workbench-release-pilot.ts");
  const askOnly = adapter.catalogue()?.provider === "ionos";
  const pilot = askOnly ? await askPilot(adapter, expected, current, resolve) : deploymentPilot(adapter, expected, current);
  try {
    const report = askOnly ? await measureAsk(pilot, expected) : (await measurePilot(pilot, expected)).report;
    if (!current() || adapter.catalogue()?.revision !== expected) throw Error("Stale measurement");
    return report;
  } finally {
    pilot.cleanup();
  }
}
