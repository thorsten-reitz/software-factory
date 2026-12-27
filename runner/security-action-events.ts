// One trusted host, local disk. No payload, source text, argument values,
// reviewer names, provider errors or raw account/session keys in this journal.
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import type { CallContext } from "./agent-limits.ts";

export const fingerprint = (value: unknown) => digest(canonicalJSON(value));
export type Result = "observed" | "changed" | "unknown" | "stopped";
export type ActionEvent = {
  call?: CallContext; approval?: string; grant?: string;
  format: "factory-action-event/v1"; at: number; request: string; decision: string;
  actor: string; service: string; item: string; scope: string; policy: string; evidence: string;
  descriptor: string; correlation: string; sources: string[];
} & (
  | { type: "decision"; status: "allow" | "review" | "deny"; reasons: string[] }
  | { type: "review"; status: "required" }
  | { type: "attempt" }
  | { type: "outcome"; result: Result }
);

export function syncDirectory(path: string) {
  if (process.platform === "win32") return; // Node cannot open a directory for fsync on Windows.
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Attempt filenames are exclusive per logical request across workers and
// restarts. Even an incomplete write consumes the claim. Never auto-retry.
export function actionJournal(root: string) {
  const dir = join(root, "action-events");
  function append(event: ActionEvent) {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077))) throw Error("Unsafe journal");
    syncDirectory(root);
    const id = event.type === "attempt" ? event.request : randomUUID();
    writeFileSync(join(dir, event.type + "-" + id + ".json"), canonicalJSON(event),
      { flag: "wx", mode: 0o600, flush: true });
    syncDirectory(dir);
  }

  function records(item: string) {
    const rows: ActionEvent[] = [];
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) return rows;
    if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077))) throw Error("Unsafe journal");
    for (const name of readdirSync(dir)) {
      if (!/^(decision|review|attempt|outcome)-[a-f0-9-]+\.json$/.test(name)) continue;
      const path = join(dir, name);
      if (!lstatSync(path).isFile()) throw Error("Unsafe journal entry");
      const row: ActionEvent = JSON.parse(readFileSync(path, "utf8"));
      if (row.format !== "factory-action-event/v1" || !name.startsWith(row.type + "-"))
        throw Error("Unknown journal entry");
      if (row.item === item) rows.push(row);
    }
    return rows;
  }

  // A missing, corrupt or incomplete record cannot prove zero activity.
  function activity(item: string) {
    try {
      const claims = new Set<string>();
      const outcomes = new Map<string, Result>();
      for (const row of records(item)) {
        if (row.type === "decision" || row.type === "review") continue;
        if (row.type === "attempt" && !claims.has(row.decision)) claims.add(row.decision);
        else if (row.type === "outcome" && !outcomes.has(row.decision)) outcomes.set(row.decision, row.result);
        else return;
      }
      if (!claims.size || claims.size !== outcomes.size) return;
      let observed = 0, changes = 0;
      for (const id of claims) {
        const result = outcomes.get(id);
        if (result === "stopped") continue;
        if (result !== "observed" && result !== "changed") return;
        observed++;
        if (result === "changed") changes++;
      }
      return { observed, changes };
    } catch { return; }
  }
  return { append, activity, records };
}
