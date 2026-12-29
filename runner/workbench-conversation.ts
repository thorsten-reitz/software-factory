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
import { offerId } from "./workbench-choice.ts";
import type { SessionTask } from "./workbench-session.ts";
import {
  controls, handover, options, ownerControls, type Objective, type Recovery, type Retry,
} from "./workbench-recovery.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type Change = AssistantChange & Message;
export type Subject = { actor: string; binding: string; item: DocumentIdentity & { sourceRevision: string; revision: string } };
export type Offer = {
  id?: string;
  actions?: ("ask" | "edit")[];
  billing?: { ownerType: "personal" | "organisation" | "project"; projects: string[]; expiresAt: number };
  pickup?: string;
  recovery: Recovery;
  authority: string; projects: BoundProject[]; mode: "live" | "test"; provider: string; model: string;
  sources: string[]; excluded: string[]; audience: string[]; expires: number; limits: SessionTask["limits"];
};
export type ConversationCatalogue = (subject: Subject) => Offer | undefined;
export type Update = {
  remaining?: SessionTask["limits"];
  status: "running" | "refused" | "uncertain" | "review" | "ready" | "stale" | "stopped" | "interrupted" | "restricted";
  reason?: string; reference?: string; session?: string; checkpoint?: string; attempt?: number; settings?: string;
  steps: { operation: string; evidence?: string; state?: string; source?: string; destination?: string; reference?: string }[];
  reply?: LiveReply;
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

export function conversationInbox(cfg: Config, subject: Subject, offer: Offer, decision?: string) {
  const { authority, recovery } = offer;
  const key = fingerprint(["workbench-conversation/v1", subject, authority, decision]);
  const slot = (index: number) => conversationSlot(cfg, fingerprint([key, index]));
  const seen = new Map<string, string>();
  // The offer authority pins the account, credential version and source plan.
  // Consent belongs to one exact message, including its new request id on retry.
  const primary = recovery.routes[0];
  const billing = (route?: Objective["route"]) =>
    !route || route.id === primary.id ? offer.billing : route.billing;
  const personal = (route?: Objective["route"]) => billing(route)?.ownerType === "personal";
  const consent = (change: Change, retry?: Retry, route?: Objective["route"]) =>
    fingerprint(["personal-inference/v1", key, change, billing(route), offer.limits, retry]);
  let index = 0;
  let waiting: { retry: Retry; id: string } | undefined;
  function resolve(change: Change, id: string, original: Objective["route"], retry?: Retry, ancestors: string[] = [],
      from?: Objective["route"]): (Objective & {
    journal: ReturnType<typeof sessionStore<Update>>;
  }) | undefined {
    const depth = ancestors.length;
    if (depth > 8 || change.base !== subject.item.revision) throw Error("Invalid retry lineage");
    const route = retry ? recovery.routes.find(r => r.id === retry.route) : original;
    if (!route) throw Error("Retry settings changed");
    const journal = sessionStore<Update>(cfg, id), saved = journal.read();
    const link = controls(cfg, id).read()?.value.retry;
    if (link) {
      if (!saved || saved.value.reference !== link.parent || !saved.value.session || !currentObjective(cfg, saved.value.session) ||
          !["interrupted", "stopped", "restricted", "review", "ready"].includes(saved.value.status))
        throw Error("Invalid retry parent");
      const next = fingerprint(["retry/v1", id, link]);
      const lineage = [...ancestors, saved.value.session];
      const selected = recovery.routes.find(r => r.id === link.route);
      if (!selected) throw Error("Retry settings changed");
      if (link.transfer) {
        const task = handover(change);
        if (personal(route) || personal(selected) || fingerprint(task) !== link.material ||
            !recovery.release(task, selected, route))
          throw Error("Transfer unavailable");
        return resolve({ ...task, requestId: link.requestId }, next, original, link, lineage, route);
      }
      const raw = conversationSlot(cfg, next).read();
      if (!raw) { waiting = { retry: link, id: next }; return; }
      const entry = JSON.parse(raw);
      const fresh = personal(selected) ? entry.change : entry;
      if (personal(selected) && entry.consent !== consent(fresh, link, selected)) throw Error("Missing personal approval");
      if (!assistantChange(fresh) || "turn" in fresh) throw Error("Invalid retry input");
      return resolve(fresh, next, original, link, lineage, route);
    }
    if (retry) seen.set(change.requestId, fingerprint(change));
    const request = retry ? fingerprint([subject, authority, id, change, route.id]) :
      fingerprint([subject, authority, change, decision]);
    return { id, key: request, route, retry, from, depth, ancestors, change, journal, saved };
  }
  function latest() {
    for (; index < 16; index++) {
      const raw = slot(index).read();
      if (!raw) return;
      // Bind the reviewed driver and effort even before the first pickup.
      // Drain old, unbound requests with the version that accepted them.
      const { change, route, pickup, consent: approval, offerId: enrolled } = JSON.parse(raw);
      // Verified resumes reopen the original pickup generation. Only the
      // first claim also requires that generation to be current at dispatch.
      if (enrolled !== undefined && enrolled !== offerId(subject, { ...offer, pickup }, decision))
        throw Error("Stale model choice");
      if (personal() && approval !== consent(change)) throw Error("Missing personal approval");
      if (!route || route.authority !== authority || route.id !== fingerprint([route.settings, authority]))
        throw Error("Unbound conversation");
      if (!assistantChange(change) || "turn" in change || change.base !== subject.item.revision)
        throw Error("Invalid conversation request");
      const digest = fingerprint(change);
      seen.set(change.requestId, digest);
      const row = resolve(change, fingerprint([key, index, digest, route.id]), route);
      if (row && closed(row) && index < 15 && slot(index + 1).read()) continue;
      return row && { ...row, pickup, enrolled };
    }
  }
  function closed(row: Objective) {
    const value = row.saved?.value;
    return value?.status === "refused" || value?.status === "stopped" && !value.reference ||
      (!value && !!controls(cfg, row.id).read()?.value.stopped);
  }
  const current = latest();
  const route = waiting ? recovery.routes.find(r => r.id === waiting!.retry.route) : current?.route;
  if (waiting && !route) throw Error("Retry settings changed");
  const owner = current && ownerControls(cfg, subject.actor, recovery, current);
  function submit(change: Change, optIn?: string | null) {
    const target = waiting ? route : undefined;
    const actions = target && target.id !== primary.id ? target.actions : offer.actions;
    if (actions && !actions.includes(change.action)) return false;
    if (personal(target) ? optIn !== change.requestId : optIn != null) return false;
    if (seen.has(change.requestId)) return seen.get(change.requestId) === fingerprint(change);
    const approval = personal(target) ? { consent: consent(change, waiting?.retry, target) } : {};
    if (waiting) return conversationSlot(cfg, waiting.id).submit(canonicalJSON(personal(target) ? { change, ...approval } : change));
    if (current && !closed(current)) return false;
    if (offer.id !== undefined && offer.id !== offerId(subject, offer, decision)) return false;
    const next = current ? index + 1 : index;
    return next < 16 && slot(next).submit(canonicalJSON({ change, route: primary, pickup: offer.pickup,
      ...(offer.id && { offerId: offer.id }), ...approval }));
  }
  function pending(offset?: number) {
    if (waiting) return { status: "retry", requestId: waiting.retry.requestId, parent: waiting.retry.parent,
      attempt: 0, settings: route!.settings, steps: [], restrictions: options(recovery, route!)
        .filter(resource => waiting!.retry.sources.includes(resource.id)).map(resource => resource.label) };
    if (!current || !owner) return;
    const session = current.saved?.value.session;
    if (session && !currentObjective(cfg, session))
      return { requestId: current.change.requestId, status: "stale", steps: [], reason: "permission" };
    const view = owner.project(), reply = current.saved?.value.reply;
    return { ...view, ...(reply && view.status === "ready" && answerWindow(reply.text, offset)) };
  }
  const newQuestion = current && closed(current);
  return { current, submit, pending, owner, route: newQuestion ? recovery.routes[0] : route,
    retry: newQuestion ? undefined : current?.retry ?? waiting?.retry, newQuestion };
}
