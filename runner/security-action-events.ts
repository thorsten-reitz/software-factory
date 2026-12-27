// One trusted host, local disk. No payload, source text, argument values,
// reviewer names, provider errors or raw account/session keys in this journal.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJSON } from "./security-catalogue.ts";
import { effectLedger } from "./execution-effects.ts";
import { syncDirectory } from "./security-action-storage.ts";
import type { CallContext } from "./agent-limits.ts";

export { fingerprint, syncDirectory } from "./security-action-storage.ts";
export type Result = "observed" | "changed" | "unknown" | "stopped";
export type ActionEvent = {
  execution?: { effect: string; binding: string; attempt: string; run: string };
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

  // Preserve the original audit trail. Project a later destination receipt
  // only for the claimed attempt and exact request, including after a retry.
  function resolved(item: string) {
    const rows = records(item);
    const ledger = effectLedger(root);
    const outcomes = new Map(rows.filter(e => e.type === "outcome").map(e => [e.decision, e]));
    for (const e of rows) {
      if (e.type !== "attempt" || !e.execution) continue;
      const { effect, binding, attempt } = e.execution;
      const receipt = ledger.read(effect, e.request);
      const outcome = outcomes.get(e.decision);
      if (!receipt || receipt.claim.binding !== binding || receipt.claim.attempt !== attempt ||
          receipt.state === "unknown" || receipt.state === "in-flight") {
        if (outcome) outcome.result = "unknown";
        continue;
      }
      const result = receipt.state === "absent" ? "stopped" : receipt.state;
      if (outcome && outcome.result !== "unknown" && outcome.result !== result) throw Error("Conflicting receipt");
      if (!receipt.evidence) continue;
      if (outcome) Object.assign(outcome, { result, at: receipt.at });
      else rows.push({ ...e, type: "outcome", result, at: receipt.at });
    }
    return rows;
  }

  // A missing, corrupt or incomplete record cannot prove zero activity.
  function activity(item: string) {
    try {
      const claims = new Set<string>();
      const outcomes = new Map<string, Result>();
      for (const row of resolved(item)) {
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
  return { append, activity, records, resolved };
}
