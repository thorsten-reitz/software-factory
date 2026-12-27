// One trusted host, local disk. No payload, source text, argument values,
// reviewer names, provider errors or raw account/session keys in this journal.
import { actionEvents, recordAction } from "./action-history.ts";
import type { Config } from "./config.ts";
import { effectLedger } from "./execution-effects.ts";
import type { CallContext } from "./agent-limits.ts";

export { fingerprint, syncDirectory } from "./security-action-storage.ts";
export type Result = "observed" | "changed" | "unknown" | "stopped";
export type ModelRejection = "refused" | "invalid" | "provider" | "limit";
export type ActionEvent = {
  execution?: { effect: string; binding: string; attempt: string; run: string; parent?: string };
  detail: { attempt: string; projects: string[]; payload: string; audience?: string; target?: string; rule?: string; mandate?: string };
  exact?: boolean;
  call?: CallContext; approval?: string; grant?: string;
  format: "factory-action-event/v1"; at: number; request: string; decision: string;
  actor: string; service: string; item: string; scope: string; policy: string; evidence: string;
  descriptor: string; correlation: string; sources: string[];
} & (
  | { type: "decision"; status: "allow" | "review" | "deny"; reasons: string[] }
  | { type: "review"; status: "required" }
  | { type: "attempt" }
  | { type: "outcome"; result: Result; resultRef?: string; response?: ModelRejection }
);

// All readers use the same reviewed installation settings.
export function actionJournal(cfg: Config, clock: () => number = Date.now) {
  const root = cfg.dataDir;
  const append = (event: ActionEvent) => recordAction(cfg, event);
  const records = (item: string) => actionEvents(cfg, item, clock());

  // Preserve the original audit trail. Project a later destination receipt
  // only for the claimed attempt and exact request, including after a retry.
  function resolved(item: string, readable?: ReadonlySet<string>) {
    const rows = records(item);
    // A repository can leave a project. Check the original audience before
    // deriving even aggregate counts or labels for a workspace reader.
    if (readable && rows.some(e => !e.detail.projects.length || e.detail.projects.some(p => !readable.has(p))))
      throw Error("Activity unavailable");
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
  function activity(item: string, readable?: ReadonlySet<string>) {
    try {
      const claims = new Set<string>();
      const outcomes = new Map<string, Result>();
      for (const row of resolved(item, readable)) {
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
