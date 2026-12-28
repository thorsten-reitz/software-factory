// Repository modes and pickup attempts share the same witnessed compare-and-append.
// A claim racing a drain cannot commit using an earlier admission decision.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { Execution } from "./engineering-contract.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type Mode = "enabled" | "draining" | "disabled";
export type Activation = {
  repo: string; repoId: string; binding: string; mode: Mode;
  actor: string; at: number; review: string;
};
export type Outcome = "passed" | "failed" | "rework" | "clarification" | "waiting";
export type Job = {
  origin: EngineeringOrigin; execution: Execution; decision: string; previous?: string;
  requested: number; capacityWait?: true; owner?: { key: string; until: number; reattached: boolean }; started?: number;
  stopped?: number; confirmed?: { outcome: Outcome; reference: string; at: number };
};
export const queueKey = fingerprint("factory-supervised-pickup/v1");
type Queue = { format: "factory-supervised-queue/v2"; jobs: Job[]; routes: Activation[] };

export function queue(cfg: Config) {
  const store = sessionStore<Job[] | Queue>(cfg, queueKey), before = store.read();
  const saved = before?.value, version = before?.version ?? 0;
  // Older attempts stay protected. A pre-activation worker registration
  // alone cannot start or take ownership of a restored session.
  const data: Queue = !saved || Array.isArray(saved)
    ? { format: "factory-supervised-queue/v2", jobs: saved ?? [], routes: [] } : saved;
  if (data.format !== "factory-supervised-queue/v2") throw Error("Unsupported pickup queue");
  const { jobs, routes } = data;
  const route = (repo: string) => routes.find(r => r.repo === repo);
  const latest = (handover: string) => jobs.findLast(j => j.origin.handover === handover);
  function save() {
    if (lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return false;
    // Keep enough space for outstanding starts and outcomes. A running
    // attempt keeps its capacity slot even if its owner is lost.
    const reserved = jobs.reduce((n, j) => n + (j.stopped || j.confirmed ? 0 :
      j.started ? 1 : j.owner ? 2 : 3), 0);
    return version + 1 + reserved <= store.slots &&
      Buffer.byteLength(JSON.stringify(data)) + reserved * 512 + 256 <= store.limit &&
      store.append(version, data, Date.now());
  }
  return { jobs, latest, save, version, route, routes };
}
