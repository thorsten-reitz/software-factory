// Offline inspection by default. Only an expressly approved assistant
// credential unit may run the marker-bound synthetic measurement on staging.
import { writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { loadConfig } from "../runner/config.ts";
import { measurePilot } from "../runner/model-deployment-measure.ts";
import { candidateRevision, installedModels, measuredCandidate, registeredSummary } from "../runner/workbench-registration.ts";

function summaries({ models, reason, rejected }: ReturnType<ReturnType<typeof installedModels>>) {
  if (reason !== "ready" || rejected) process.exitCode = 1;
  return { reason, rejected, registrations: models.map(registeredSummary) };
}

async function main() {
  const [mode, file, candidate, marker, ...extra] = process.argv.slice(2);
  if (["--active", "--eligibility", "--account-targets"].includes(mode) && file === undefined) {
    // Owner review must see the service's actual active revisions, including
    // withdrawals. Never read a client-supplied path or export a draft.
    const { deploymentRegistry } = await import("../runner/model-deployments.ts");
    const { fundedModels } = await import("../runner/inference-funding.ts");
    const registry = deploymentRegistry({ load: loadConfig, file: "/etc/software-factory/assistant/models.json" });
    if (mode === "--account-targets") {
      const base = registry.models();
      const { reason, rejected } = summaries(base);
      const targets = base.models.filter(m => m.catalogue.provider === "ionos").map(m => {
        const { revision, deployment, target, provider, model, routes } = m.catalogue;
        return { id: m.account, label: m.accountLabel, version: m.accountRevision, deploymentId: m.deploymentId,
          registration: revision, deployment, target, provider, model, ...routes.model };
      });
      return { reason, rejected, targets };
    }
    const snapshot = fundedModels(loadConfig, registry.models)();
    if (mode === "--eligibility") {
      const { workbenchTargets } = await import("../runner/workbench-eligibility.ts");
      const { reason, rejected } = summaries(snapshot);
      return { reason, rejected, targets: snapshot.models.flatMap(workbenchTargets) };
    }
    return summaries(snapshot);
  }
  if (!file || !isAbsolute(file)) throw Error();
  if (mode === "--fingerprint" && candidate === undefined) {
    const revision = candidateRevision(file);
    if (!revision) throw Error();
    return { candidate: revision };
  }
  if (mode === "--check" && candidate === undefined) return summaries(installedModels({ file })());
  if (mode !== "--measure-staging" || !marker || !isAbsolute(marker) || extra.length ||
      !/^[0-9a-f]{64}$/.test(candidate) || candidateRevision(file) !== candidate) throw Error();
  const { qualificationPilot } = await import("../runner/workbench-release-pilot.ts");
  const pilot = qualificationPilot(file, candidate);
  const { dataDir } = pilot;
  // Keep the history and witness after an interruption. Never retry a marker.
  try {
    writeFileSync(marker, JSON.stringify({ dataDir, candidate }), { mode: 0o600, flag: "wx", flush: true });
  } catch { pilot.cleanup(); throw Error(); }

  const { report, calls } = await measurePilot(pilot, candidate);
  // The operator reviews the retained evidence and supplies reviewer and
  // expiry separately. This command has no activation or publication path.
  return { calls, measurement: measuredCandidate(file, report) };
}

main().then(value => console.log(JSON.stringify(value))).catch(() => {
  console.error("Candidate unavailable. Check the private files, credential, staging target and unused marker.");
  process.exitCode = 1;
});
