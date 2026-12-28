// Synthetic GitHub state for the supervised rehearsal. Only this module
// holds the transport. A supplied send method can never replace it.
import { randomUUID } from "node:crypto";
import type { ReportEffect, ReportTarget } from "./report-effects.ts";
import { fingerprint } from "./security-action-storage.ts";

export type ReportReceiver = Readonly<{ kind: "recording" }>;
type Remote = {
  target: ReportTarget; label: string; board: string; open: boolean; complete: boolean;
  writes: { reference: string; effect: ReportEffect }[];
  answers: { reference: string; question: string; login: string; body: string }[];
};
type Recording = Remote & { loseReply?: boolean; beforeAccept?(): void; afterAccept?(): void };
const recordings = new WeakMap<ReportReceiver, Recording>();

export function recordingReports(target: ReportTarget, initial: string) {
  const receiver = Object.freeze({ kind: "recording" as const });
  const state: Recording = { target: structuredClone(target), label: initial, board: initial,
    open: true, complete: true, writes: [], answers: [] };
  recordings.set(receiver, state);
  return { receiver, state };
}

export function readReport(receiver: ReportReceiver): Remote | undefined {
  const state = recordings.get(receiver);
  if (!state) return;
  const { target, label, board, open, complete, writes, answers } = state;
  return structuredClone({ target, label, board, open, complete, writes, answers });
}

function matches(state: Remote, effect: ReportEffect) {
  const { target, label, board, open, complete, writes } = state;
  const { key, execution, identity, kind, destination, from, status } = effect;
  if (open !== true || complete !== true || fingerprint(target) !== effect.target || effect.audience !== target.audience ||
      fingerprint([effect.issue, effect.pr]) !== fingerprint([target.issue, target.pr]) ||
      !identity || !Object.hasOwn(target.identities, execution.phase) || identity !== target.identities[execution.phase] ||
      !key || writes.some(w => w.effect.key === key) || !from || !status || (target.board && board !== from)) return false;
  // Never overwrite a human transition, including one between the label
  // and the project update.
  if (kind === "board") return destination === "github-board" && !!target.board && !!effect.boardTarget &&
    fingerprint(effect.boardTarget) === fingerprint(target.board) && label === status;
  if (label !== from) return false;
  if (kind === "pr-comment") return destination === "github-pulls" && !!target.pr;
  return ["comment", "question", "label"].includes(kind) && destination === "github-issues";
}

export function sendReport(receiver: ReportReceiver, request: ReportEffect, guard: () => boolean) {
  const state = recordings.get(receiver), effect = structuredClone(request);
  if (!state || !matches(state, effect)) throw Error("Report target unavailable");
  state.beforeAccept?.();
  if (guard() !== true || fingerprint(effect) !== fingerprint(request) || !matches(state, effect))
    throw Error("Report changed");
  state.writes.push({ reference: randomUUID().replaceAll("-", ""), effect });
  if (effect.kind === "label") state.label = effect.status;
  if (effect.kind === "board") state.board = effect.status;
  state.afterAccept?.();
  if (state.loseReply) throw Error("Recording reply unavailable");
}
