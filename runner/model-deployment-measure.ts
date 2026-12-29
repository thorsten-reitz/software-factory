// Assistant process only. The UI can read the fixed sample but cannot
// supply prompts, sources, transport settings or the result of a test.
import type { Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { modelAdapter } from "./workbench-model.ts";
import { guides, maxMeasurementCalls, prompts, roadDraft } from "./workbench-pilot-input.ts";
import type { MeasurementReport } from "./workbench-registration.ts";
import type { deploymentPilot } from "./workbench-release-pilot.ts";
import { installedUsage } from "./workbench-session-store.ts";

const timeoutMs = 30000, maxBytes = 65536;

export function measurementPreview(): string[] {
  return [roadDraft, ...prompts, ...Object.entries(guides).map(([id, text]) => id + "\n" + text),
    "≤ " + maxMeasurementCalls + " × (" + timeoutMs / 1000 + " s · ↑ " + maxBytes + " B · ↓ " + maxBytes + " B)"];
}

// Shared with the offline-by-default CLI, which retains its own witness.
// Only the completed pilot and verified, attributed receipts are counted.
export async function measurePilot(pilot: ReturnType<typeof deploymentPilot>, candidate: string) {
  const usage = () => {
    const totals = installedUsage({ dataDir: pilot.dataDir } as Config);
    if (totals.length !== 1 || totals[0].unknown) throw Error("Incomplete usage");
    return totals[0];
  };
  const runs: string[] = [];
  let ask: MeasurementReport["ask"] | undefined;
  const result = await pilot.exercise(async (step, turn) => {
    runs.push(turn.receipt);
    if (step === 2) {
      const { input, output } = usage();
      ask = { input, output, receipt: fingerprint(runs) };
    }
  });
  if (!ask || result.mode !== "live" || result.registration !== candidate || runs.length !== 4)
    throw Error("Incomplete measurement");
  const { input, output } = usage();
  const edit = { input: input - ask.input, output: output - ask.output, receipt: runs[3] };
  const report: MeasurementReport = { suite: "workbench-live/v1", candidate, testedAt: Date.now(), ask, edit };
  return { report, calls: result.calls.filter(call => call.operation === "model").length };
}

// Invoked only after the service has claimed the explicit, consent-bound
// request. The service retains the request and result across restarts.
export async function measureDeployment(adapter: ReturnType<typeof modelAdapter>, expected: string,
    current: () => boolean): Promise<MeasurementReport> {
  const limits = adapter.limits();
  if (!limits || limits.timeoutMs > timeoutMs || limits.maxRequestBytes > maxBytes ||
      limits.maxResponseBytes > maxBytes || !current()) throw Error("Measurement unavailable");
  const { deploymentPilot } = await import("./workbench-release-pilot.ts");
  const pilot = deploymentPilot(adapter, expected, current);
  try {
    const { report } = await measurePilot(pilot, expected);
    if (!current() || adapter.catalogue()?.revision !== expected) throw Error("Stale measurement");
    return report;
  } finally {
    pilot.cleanup();
  }
}
