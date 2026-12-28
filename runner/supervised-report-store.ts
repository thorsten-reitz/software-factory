// Witnessed status on the existing pickup. Keep public content, answer
// text, credentials and receiver details out of the journal and its view.
import type { Config } from "./config.ts";
import type { Execution } from "./engineering-contract.ts";
import type { ReportEffect } from "./report-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type ReportRow = {
  key: string; kind: ReportEffect["kind"]; payload: string;
  unknown?: true;
  intent?: { at: number; actor: string; policy: string; scope: string; evidence: string; payload: string };
  observed?: { reference: string; at: number };
};
export type ReportRecord = {
  sequence: number; binding: string; stage: string; progress: boolean; recipient: string; pull?: string;
  preceding?: ReportRow[];
  state: "held" | "uncertain" | "published" | "answered"; effects: ReportRow[]; answer?: string;
};
export const reportStore = (cfg: Config, execution: Execution) =>
  sessionStore<ReportRecord>(cfg, fingerprint(["supervised-reports/v1", execution]));

export function reportStatus(record: ReportRecord) {
  const { state, stage, progress } = record;
  const next = state === "held" || state === "uncertain" ? "operator" :
    state === "answered" || progress ? "worker" : stage === "question" ? "owner" :
    stage === "waiting" ? "dependency" : stage === "rejected" ? "author" :
    stage === "failed" ? "operator" : stage === "approved" || stage === "rework" ? "builder" :
    stage === "built" ? "acceptance" : "reviewer";
  return { state, next };
}
