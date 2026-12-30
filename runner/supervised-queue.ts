// Repository modes and pickup attempts share the same witnessed compare-and-append.
// A claim racing a drain cannot commit using an earlier admission decision.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { Execution } from "./engineering-contract.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import type { LocalAction } from "./local-contract.ts";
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
export type LocalClaim = {
  handover: string; repo: string; issue: number; actor: string; claim: string; previous?: string;
  review: string; digest: string; policy: string; route: string; expires: number; revision: string;
  changes: { requestId: string; action: LocalAction; command: string; at: number }[];
  revoked?: { at: number; reason: "stop" | "withdrawn" | "expired" };
  abandoned?: { at: number; operator?: string; evidence?: string };
  returned?: { at: number; commit: string; tree: string; proof: string; ref: string; evidence?: string };
};
export const outstanding = (c: LocalClaim) => !c.returned && !c.abandoned;
type Queue = { jobs: Job[]; routes: Activation[] } & (
  { format: "factory-supervised-queue/v2" } | { format: "factory-supervised-queue/v3"; local: LocalClaim[] });

export function queue(cfg: Config) {
  const store = sessionStore<Job[] | Queue>(cfg, queueKey), before = store.read();
  const saved = before?.value, version = before?.version ?? 0;
  // Older attempts stay protected. A pre-activation worker registration
  // alone cannot start or take ownership of a restored session.
  const data: Queue = !saved || Array.isArray(saved)
    ? { format: "factory-supervised-queue/v2", jobs: saved ?? [], routes: [] } : saved;
  if (data.format !== "factory-supervised-queue/v2" && data.format !== "factory-supervised-queue/v3")
    throw Error("Unsupported pickup queue");
  // First local claim upgrades this queue. An older worker must hold the
  // queue rather than silently ignore a contributor's exclusive ownership.
  const local: LocalClaim[] = data.format === "factory-supervised-queue/v3" ? data.local : [];
  if (!Array.isArray(local)) throw Error("Invalid local claims");
  const claimed = (handover: string) => local.some(c => c.handover === handover && outstanding(c));
  const { jobs, routes } = data;
  const route = (repo: string) => routes.find(r => r.repo === repo);
  const latest = (handover: string) => jobs.findLast(j => j.origin.handover === handover);
  const unsettled = () => local.reduce((n, c) => n + (!outstanding(c) ? 0 : c.revoked ? 1 : 2), 0);
  const reserved = () => jobs.reduce((n, j) => n + (j.stopped || j.confirmed ? 0 :
    j.started ? 1 : j.owner ? 2 : 3), 0);
  // One contributor cannot consume the entire shared checkpoint journal
  // by resuming or repeatedly abandoning. Count even an offline closure.
  function localCapacity(action: "claim" | "resume") {
    const used = local.reduce((n, c) => n + c.changes.length + Number(!!c.revoked) +
      Number(!!c.abandoned?.operator), 0);
    const needed = unsettled() + (action === "claim" ? 3 : 1);
    return used + needed <= store.slots / 4 && version + reserved() + needed <= store.slots &&
      Buffer.byteLength(JSON.stringify({ jobs, routes, local })) + reserved() * 512 + needed * 1024 + 512 <= store.limit;
  }
  function save() {
    if (lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return false;
    // Keep enough space for outstanding starts and outcomes. A running
    // attempt keeps its capacity slot even if its owner is lost.
    const slots = reserved();
    const next: Queue = local.length ? { format: "factory-supervised-queue/v3", jobs, routes, local } : data;
    // Even at capacity a local owner can be revoked and acknowledge stop.
    const pending = unsettled();
    return version + 1 + slots + pending <= store.slots &&
      Buffer.byteLength(JSON.stringify(next)) + slots * 512 + pending * 1024 + 256 <= store.limit &&
      store.append(version, next, Date.now());
  }
  return { jobs, latest, save, version, route, routes, local, claimed, localCapacity };
}
