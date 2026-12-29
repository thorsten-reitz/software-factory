// Offline inspection by default. Only an expressly approved assistant
// credential unit may run the marker-bound synthetic measurement on staging.
import { writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Config } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { candidateRevision, installedModels, measuredCandidate, registeredSummary,
  type MeasurementReport } from "../runner/workbench-registration.ts";
import { installedUsage } from "../runner/workbench-session-store.ts";

async function main() {
  const [mode, file, candidate, marker, ...extra] = process.argv.slice(2);
  if (!file || !isAbsolute(file)) throw Error();
  if (mode === "--fingerprint" && candidate === undefined) {
    const revision = candidateRevision(file);
    if (!revision) throw Error();
    return { candidate: revision };
  }
  if (mode === "--check" && candidate === undefined) {
    const { models, reason, rejected } = installedModels({ file })();
    if (reason !== "ready" || rejected) process.exitCode = 1;
    return { reason, rejected, registrations: models.map(registeredSummary) };
  }
  if (mode !== "--measure-staging" || !marker || !isAbsolute(marker) || extra.length ||
      !/^[0-9a-f]{64}$/.test(candidate) || candidateRevision(file) !== candidate) throw Error();
  const { qualificationPilot } = await import("../runner/workbench-release-pilot.ts");
  const pilot = qualificationPilot(file, candidate);
  const { dataDir } = pilot;
  // Keep the history and witness after an interruption. Never retry a marker.
  try {
    writeFileSync(marker, JSON.stringify({ dataDir, candidate }), { mode: 0o600, flag: "wx", flush: true });
  } catch { pilot.cleanup(); throw Error(); }

  const usage = () => {
    const totals = installedUsage({ dataDir } as Config);
    if (totals.length !== 1 || totals[0].unknown) throw Error();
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
  if (!ask || result.mode !== "live" || result.registration !== candidate || runs.length !== 4) throw Error();
  const { input, output } = usage();
  const edit = { input: input - ask.input, output: output - ask.output, receipt: runs[3] };
  const report: MeasurementReport = { suite: "workbench-live/v1", candidate, testedAt: Date.now(), ask, edit };
  // The operator reviews the retained evidence and supplies reviewer and
  // expiry separately. This command has no activation or publication path.
  return { calls: result.calls.filter(call => call.operation === "model").length,
    measurement: measuredCandidate(file, report) };
}

main().then(value => console.log(JSON.stringify(value))).catch(() => {
  console.error("Candidate unavailable. Check the private files, credential, staging target and unused marker.");
  process.exitCode = 1;
});
