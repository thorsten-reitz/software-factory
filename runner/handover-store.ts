// Negative authority only. No record here starts a job. Until the producer
// can prove which new issue it created, only independently known older
// numbers in the target repository are safe for Legacy.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Handover } from "../admin/workspace-handover.ts";
import { witnessPath } from "./action-history.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Reservation = { repo: string; pin: string; request: string; path: string; existing: number[]; activation?: string };
type Entry = Omit<Reservation, "repo"> & {
  issue?: Handover["issue"];
  conflict?: true;
};
const hash = (v: string) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;

// Use a separate key space in the existing private, witnessed snapshot
// store. Exclusive slots fence concurrent writers. Missing suffixes, even a
// completely rolled-back data directory, are checked against the witness.
function journal(cfg: Config, repo: string) {
  if (!REPO_NAME.test(repo)) throw Error("Invalid handover target");
  return sessionStore<Entry[]>(cfg, fingerprint(["factory-handover-routes/v1", repo.toLowerCase()]));
}

export function reserveHandover(cfg: Config, input: Reservation) {
  const { repo, pin, request, path, existing } = input;
  if (!hash(request) || !hash(pin) || input.activation !== undefined && !hash(input.activation) ||
      !/^features\/[a-zA-Z0-9][a-zA-Z0-9._-]*\/spec\.md$/.test(path) ||
      !Array.isArray(existing) || !existing.every(valid)) return false;
  const store = journal(cfg, repo), before = store.read(), rows = before?.value ?? [];
  if (rows.some(r => r.request === request || r.pin === pin || r.path === fingerprint(path))) return false;
  const entry = { request, pin, path: fingerprint(path), existing: [...new Set(existing)], activation: input.activation };
  const next = [...rows, entry], version = before?.version ?? 0;
  // Leave a slot and space for each pending typed result (two bounded
  // node IDs plus repository, type and number) and the snapshot header.
  const pending = next.filter(r => !r.issue && !r.conflict).length;
  if (version + 1 + pending > store.slots ||
      Buffer.byteLength(JSON.stringify(next)) + 4096 * pending + 256 > store.limit) return false;
  return store.append(version, next, Date.now());
}

export function reservation(cfg: Config, repo: string, pin: string) {
  return journal(cfg, repo).read()?.value.find(row => row.pin === pin);
}

export function handoverInventory(cfg: Config, repo: string) {
  const snapshot = journal(cfg, repo).read(), entries = snapshot?.value ?? [];
  return { binding: fingerprint([snapshot]), reserved: entries.length,
    unresolved: entries.filter(e => !e.issue || e.conflict).length };
}

// Only the worker that just won the reservation may call this, and only
// before entering create(). A timeout or lost reply is never an abort.
export function abortUnsent(cfg: Config, repo: string, request: string) {
  const store = journal(cfg, repo), before = store.read();
  const row = before?.value.find(r => r.request === request);
  return !!before && !!row && !row.issue && !row.conflict &&
    store.append(before.version, before.value.filter(r => r !== row), Date.now());
}

// Called only after checking the trusted producer's observations. Conflicting
// identities never replace the original, even after a previously good reply.
export function settleHandover(cfg: Config, repo: string, request: string, issue?: Entry["issue"]) {
  const store = journal(cfg, repo), before = store.read();
  const row = before?.value.find(r => r.request === request);
  if (!before || !row || row.conflict) return false;
  if (!issue || issue.type !== "issue" || issue.repo !== repo || !valid(issue.number) || row.existing.includes(issue.number) ||
      (row.issue && fingerprint(row.issue) !== fingerprint(issue)) ||
      before.value.some(r => r !== row && r.issue &&
        (r.issue.number === issue.number || r.issue.sourceId === issue.sourceId))) {
    row.conflict = true;
  } else if (row.issue) return true;
  else row.issue = issue;
  return store.append(before.version, before.value, Date.now()) && !row.conflict;
}

function entries(cfg: Config, repo: string) {
  if (![witnessPath(cfg), join(cfg.dataDir, "action-position"), join(cfg.dataDir, "action-events"),
        join(cfg.dataDir, "workbench-sessions")].some(p => lstatSync(p, { throwIfNoEntry: false }))) return [];
  return journal(cfg, repo).read()?.value ?? [];
}

// One verified snapshot per synchronous list filter. Never reuse a snapshot
// across an await or for the final admission at a side effect.
function verifiedFilter(cfg: Config, repo: string) {
  const rows = entries(cfg, repo);
  return (issue: number) => rows.some(row => row.issue?.number === issue ||
    ((!row.issue || row.conflict) && !row.existing.includes(issue)));
}

export function handoverFilter(cfg: Config, repo: string) {
  try { return verifiedFilter(cfg, repo); }
  catch { return () => true; }
}

// An unreadable witness blocks starts and effects. Only an actual hold
// justifies interrupting a running job before its own timeout or stop.
export function handoverStatus(cfg: Config, repo: string, issue: number) {
  try { return verifiedFilter(cfg, repo)(issue) ? "held" : "clear"; }
  catch { return "unavailable"; }
}

export function handoverHeld(cfg: Config, repo: string, issue: number) {
  return handoverFilter(cfg, repo)(issue);
}

export function handoverSpecHeld(cfg: Config, repo: string, path: string) {
  const key = fingerprint(path);
  try { return entries(cfg, repo).some(row => row.path === key); }
  catch { return true; }
}
