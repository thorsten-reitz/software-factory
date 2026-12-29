// Separate controller process. No run, target, credential or operation from
// argv or an HTTP request. Inspect only the controller's witnessed inbox.
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "../runner/config.ts";
import { guidedCycle } from "../runner/guided-worker.ts";
import { rehearsalEnabled } from "../runner/rehearsal-record.ts";
import { stagingLocal } from "../runner/staging-local.ts";
import { stagingPool } from "../runner/staging-pool.ts";
import { stagingCycle } from "../runner/staging-worker.ts";

if (import.meta.main) {
  if (process.argv.length !== 2 || process.platform !== "linux")
    throw Error("Expected a dedicated Linux rehearsal controller");
  const load = () => loadConfig("/etc/software-factory/config.json");
  const initial = load();
  if (!rehearsalEnabled(initial) || initial.agentExecution?.deployment === "production" ||
      initial.dataDir !== "/var/lib/software-factory") throw Error("Staging controller unavailable");
  let stopping = false;
  let checking = false;
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,() => { stopping = true; });
  while (!stopping) {
    // A long model or build observation must never starve expiry or cleanup.
    if (!checking) {
      checking = true;
      guidedCycle(load).catch(() => console.error("Inspect the private rehearsal inbox."))
        .finally(() => { checking = false; });
    }
    try {
      await stagingCycle(load,p => p.provider === "local" ?
        stagingLocal("/var/lib/software-factory-staging") : stagingPool());
    } catch {
      // No broker responses, secrets, private paths or identifiers in logs.
      console.error("Staging unavailable. Inspect the controller and independent witness.");
    }
    if (!stopping) await delay(3000);
  }
}
