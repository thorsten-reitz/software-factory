// Local inbox shared with the request-only workspace. A request never carries
// a provider, tool, path, grant or response. Only a runner can publish progress
// and a complete answer under a witnessed checkpoint.
import { assistantChange, reviews, type AssistantChange, type AssistantEvent, type LiveReply,
  type Message } from "../admin/workspace-assistant.ts";
import { contextStore } from "../admin/workspace-context-store.ts";
import { documentStore, type BoundProject, type DocumentIdentity } from "../admin/workspace-document-store.ts";
import type { Config } from "./config.ts";
import { sessionLimited } from "./agent-limits.ts";
import { fossSessionRevoked } from "./foss-assistance.ts";
import { conversationSlot } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import type { SessionTask } from "./workbench-session.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type Change = AssistantChange & Message;
export type Subject = { actor: string; binding: string; item: DocumentIdentity & { sourceRevision: string; revision: string } };
export type Offer = {
  authority: string; projects: BoundProject[]; mode: "live" | "test"; provider: string; model: string;
  sources: string[]; excluded: string[]; audience: string[]; expires: number; limits: SessionTask["limits"];
};
export type ConversationCatalogue = (subject: Subject) => Offer | undefined;
export type Update = {
  status: "running" | "refused" | "uncertain" | "review" | "ready" | "stale";
  reason?: string; reference?: string; session?: string; steps: { operation: string; evidence?: string }[]; reply?: LiveReply;
};

export const conversationBase = (snapshot: string, context: string, policy: string, revision: string) =>
  fingerprint([snapshot, context, policy, revision]);

// Reopen the exact saved document on the runner. The private experiment
// store and unconfirmed browser buffers are never consulted.
export function savedConversation(cfg: Config, item: DocumentIdentity, policy: string) {
  const context = contextStore(cfg.dataDir, item), snapshot = context.read();
  const state = documentStore(cfg.dataDir, item).conversation(() => {});
  const { document } = state;
  const base = conversationBase(state.snapshot, context.version(snapshot), policy, document.sourceRevision);
  const events = state.events as AssistantEvent[];
  return { document, base, pins: snapshot.pins, events, turns: reviews(events) };
}

export function currentObjective(cfg: Config, session: string) {
  try { return !sessionLimited(cfg, session) && !fossSessionRevoked(cfg, session); }
  catch { return false; }
}

// Pull only from a completely verified answer. Each subsequent prefix is
// a separately authorised read. No raw provider delta or hunk crosses it.
export function answerWindow(text: string, offset?: number) {
  if (offset === undefined || offset + 512 >= text.length) return { text };
  let end = offset + 512;
  if (/^[\udc00-\udfff]$/.test(text[end])) end--;
  return { text: text.slice(0, end), cursor: end, status: "running" };
}

// Include at most the last explicitly recorded, still applicable decision.
// It is visible before sending and part of the independently released input.
export function followUp(events: AssistantEvent[], turns: ReturnType<typeof reviews>, authority: string, version: number) {
  // Questions need not be answered in creation order. Use journal order,
  // including when two decisions have the same wall-clock timestamp.
  for (const event of events.slice().reverse()) {
    if ("message" in event || event.action !== "answer" || event.version !== version) continue;
    const live = turns.get(event.turn)?.live;
    if (live?.authority === authority) return { answer: event.answer, session: live.session };
  }
}

export function conversationInbox(cfg: Config, subject: Subject, authority: string, decision?: string) {
  const key = fingerprint(["workbench-conversation/v1", subject, authority, decision]);
  const slot = (index: number) => conversationSlot(cfg, fingerprint([key, index]));
  const seen = new Map<string, string>();
  let index = 0;
  function latest() {
    for (; index < 16; index++) {
      const raw = slot(index).read();
      if (!raw) return;
      const change = JSON.parse(raw);
      if (!assistantChange(change) || "turn" in change || change.base !== subject.item.revision)
        throw Error("Invalid conversation request");
      const digest = fingerprint(change);
      seen.set(change.requestId, digest);
      const journal = sessionStore<Update>(cfg, fingerprint([key, index, digest]));
      const saved = journal.read();
      // Only a conclusive refusal permits an independent new request on
      // this same version. No response loss or review can trigger a resend.
      if (saved?.value.status === "refused" && index < 15 && slot(index + 1).read()) continue;
      return { change, journal, saved };
    }
  }
  const current = latest();
  function submit(change: Change) {
    if (seen.has(change.requestId)) return seen.get(change.requestId) === fingerprint(change);
    if (current && current.saved?.value.status !== "refused") return false;
    const next = current ? index + 1 : index;
    return next < 16 && slot(next).submit(canonicalJSON(change));
  }
  function pending(offset?: number) {
    if (!current) return;
    const session = current.saved?.value.session;
    if (session && !currentObjective(cfg, session))
      return { requestId: current.change.requestId, status: "stale", steps: [], reason: "permission" };
    const { status, reason, steps, reply } = current.saved?.value ?? { status: "running", steps: [] };
    return { requestId: current.change.requestId, status, reason, steps,
      ...(reply && status === "ready" && answerWindow(reply.text, offset)) };
  }
  return { current, submit, pending };
}
