// Local recordings and confirmed live replies share the same immutable
// conversation. Only a human decision can advance the document version.
import { fingerprint } from "../runner/security-action-storage.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef } from "../runner/security-provenance.ts";
import { validNote, type Pin } from "./workspace-context-store.ts";
import { sourceKey, uuid } from "./workspace-contribution-store.ts";
import type { BoundProject, DocumentIdentity, DocumentState } from "./workspace-document-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Document = DocumentState["document"];
export type Message = {
  action: "ask" | "edit"; prompt: string; lang: "de" | "en"; selection: string; start: number; end: number;
};
type Decision = { action: "accept" | "reject" | "undo"; turn: string; hunk: number } |
  { action: "cancel"; turn: string } | { action: "answer"; turn: string; answer: string };
export type AssistantChange = { requestId: string; base: string; version: number } & (Message | Decision);
type Edit = { start: number; end: number; before: string; after: string };
type Response = { complete: boolean; answer: string; hunks: Edit[] };
export type LiveContent = { text: string; question?: string; uncertainties?: string[]; hunks?: Edit[] };
type LiveDetails = {
  mode: "live" | "test"; provider: string; model: string; authority: string; session: string;
  steps: { operation: string; evidence: string; source?: string; destination?: string }[];
  citations: { label: string; text: string }[];
} & Pick<LiveContent, "question" | "uncertainties">;
export type LiveReply = LiveDetails & LiveContent;

const hash = (x: unknown) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const offset = (n: number) => Number.isSafeInteger(n) && n >= 0;
const nonempty = (s: unknown): s is string => validNote(s) && !!s.trim();
const humanAnswer = (s: unknown) => nonempty(s) && s.length <= 1024;
export function assistantChange(value: unknown): value is AssistantChange {
  const c = value as AssistantChange;
  if (!c || typeof c !== "object" || Array.isArray(c) || !uuid(c.requestId) || !hash(c.base) ||
      !offset(c.version) || !c.version) return false;
  const count = Object.keys(c).length;
  if ("turn" in c) {
    if (!hash(c.turn)) return false;
    if (c.action === "answer") return count === 6 && humanAnswer(c.answer);
    return c.action === "cancel" ? count === 5 : count === 6 &&
      ["accept", "reject", "undo"].includes(c.action) && offset(c.hunk);
  }
  return count === 9 && (c.action === "ask" || c.action === "edit") &&
    (c.lang === "de" || c.lang === "en") && nonempty(c.prompt) &&
    offset(c.start) && offset(c.end) && c.end > c.start && typeof c.selection === "string" &&
    c.selection.length === c.end - c.start && c.selection.length <= 16000 &&
    c.selection.isWellFormed() && !!c.selection.trim();
}

export function decisionEvent(decision: Decision): Decision {
  const { action, turn } = decision;
  if (action === "answer") return { action, turn, answer: decision.answer };
  return action === "cancel" ? { action, turn } : { action, turn, hunk: decision.hunk };
}

export function recordingResponse({ action, selection, lang }: Message): Response {
  const de = lang === "de";
  if (action === "ask") return { complete: true, hunks: [],
    answer: (de ? "Ausgewählter Text" : "Selected text") + " · “" + selection + "”" };
  const words = [...selection.matchAll(/\S+/gu)];
  const ends = words.length > 1 ? [words[0], words.at(-1)!] : words;
  return {
    complete: true, answer: de ? "Markierte Wörter fett setzen." : "Emphasise the marked words in Markdown.",
    hunks: ends.map(({ index, 0: word }) => ({
      start: index, end: index + word.length, before: word, after: "**" + word + "**",
    })),
  };
}

// Provider positions are relative to the selection. Never publish a partial
// proposal, overlapping hunks, or a document operation in a question reply.
export function completeResponse(input: Message, output: Response) {
  if (output.complete !== true || typeof output.answer !== "string" || !output.answer.trim() ||
      !output.answer.isWellFormed() || output.answer.includes("\0") ||
      !Array.isArray(output.hunks) || output.hunks.length > 2 ||
      (input.action === "ask" ? output.hunks.length !== 0 : !output.hunks.length))
    throw new ScopeError("unavailable");
  let last = 0;
  for (const h of output.hunks) {
    if (!h || Object.getPrototypeOf(h) !== Object.prototype || Object.keys(h).length !== 4)
      throw new ScopeError("unavailable");
    const { start, end, before, after } = h;
    if (!offset(start) || !offset(end) || start < last || start >= end || end > input.selection.length ||
        input.selection.slice(start, end) !== before || !before.isWellFormed() ||
        typeof after !== "string" || !after.isWellFormed() || after === before || /[\0\r]/.test(after))
      throw new ScopeError("unavailable");
    last = end;
  }
  return output.hunks.map(h => ({ ...h, start: input.start + h.start, end: input.start + h.end }));
}

function localResponse(input: Message) {
  const output = recordingResponse(input);
  return { answer: output.answer, hunks: completeResponse(input, output) };
}

// Shared by the runner before reporting an answer and the document host
// before publishing it. Citation handles are resolved by the host.
export function completeLiveResponse(input: Message, reply: LiveContent & { citations: unknown[] }) {
  const { text, question, uncertainties, hunks, citations } = reply;
  if (!nonempty(text) || !Array.isArray(citations) || !citations.length || citations.length > 4 ||
      (question !== undefined && (input.action !== "ask" || !nonempty(question))) ||
      (uncertainties !== undefined && (!Array.isArray(uncertainties) || uncertainties.length > 4 ||
        !uncertainties.every(nonempty))) ||
      (input.action === "ask" ? hunks !== undefined :
        !Array.isArray(hunks) || !hunks.every(h => h && validNote(h.after))))
    throw new ScopeError("unavailable");
  return completeResponse(input, { complete: true, answer: text, hunks: hunks ?? [] });
}

// No provider payload or model-supplied decision is copied into the event.
function liveDetails(reply: LiveReply): LiveDetails {
  const { mode, provider, model, authority, session, steps, citations, question, uncertainties } = reply;
  if ((mode !== "live" && mode !== "test") || !nonempty(provider) || !nonempty(model) || !hash(authority) || !nonempty(session) ||
      !Array.isArray(steps) || !steps.length || steps.length > 24 ||
      !steps.every(s => s && nonempty(s.operation) && nonempty(s.evidence) &&
        (s.source === undefined || nonempty(s.source)) && (s.destination === undefined || nonempty(s.destination))) ||
      !citations.every(c => c && nonempty(c.label) && typeof c.text === "string" && c.text.trim() &&
        c.text.isWellFormed() && !c.text.includes("\0") && Buffer.byteLength(c.text) <= 8192))
    throw new ScopeError("unavailable");
  return { mode, provider, model, authority, session,
    steps: steps.map(({ operation, evidence, source, destination }) =>
      ({ operation, evidence, ...(source && { source }), ...(destination && { destination }) })),
    citations: citations.map(({ label, text }) => ({ label, text })),
    ...(question && { question }), ...(uncertainties && { uncertainties }) };
}

export function proposal(item: DocumentIdentity, pins: Pin[], doc: Document, input: Message, id: string, liveReply?: LiveReply) {
  const { start, end, selection, prompt, action } = input;
  if (end > doc.text.length || doc.text.slice(start, end) !== selection) throw new ScopeError("stale");
  const { answer, hunks } = liveReply ? { answer: liveReply.text, hunks: completeLiveResponse(input, liveReply) } :
    localResponse(input);
  const live = liveReply && liveDetails(liveReply);
  const version = String(doc.version);
  const meta = {
    authority: "workspace", scope: { repo: item.repo.toLowerCase(), issue: item.number, projects: [item.project] },
    handling: { categories: [], obligations: ["workspace-only", "review-required"], audiences: [], destinations: [] },
  };
  // The browser uses UTF-16 offsets. Capture the corresponding UTF-8 byte
  // range on the unnormalised saved document for the provenance record.
  // A pin can change without changing the Markdown version. Give the
  // combined input its own identity, separate from the original document.
  const snapshot = { ...meta, revision: version, content: doc.text,
    id: fingerprint(["selection-base/v1", item.project, item.generation, sourceKey(item), pins]) };
  const inputs = pins.flatMap(pin => pin.versions.map(sourceRef));
  const parent = inputs.length ? derivativeRecord({ ...snapshot, kind: "copy", inputs }) : sourceRecord(snapshot);
  const from = Buffer.byteLength(doc.text.slice(0, start));
  const excerpt = derivativeRecord({
    ...meta, kind: "excerpt", id: fingerprint([id, "excerpt"]), revision: version, inputs: [sourceRef(parent)],
    selection: { start: from, end: from + Buffer.byteLength(selection) }, parentContent: doc.text, content: selection,
  });
  const request = derivativeRecord({ ...meta, kind: "prompt", id: fingerprint([id, "prompt"]), revision: version,
    inputs: [sourceRef(excerpt)], content: canonicalJSON([action, prompt, input.lang]) });
  const reply = derivativeRecord({ ...meta, kind: "note", id: fingerprint([id, "reply"]), revision: version,
    inputs: [sourceRef(request)], content: canonicalJSON(live ? [answer, hunks, live] : [answer, hunks]) });
  const citations = live ? [] : pins.flatMap(({ origin, pinned }) => pinned ?
    [{ repo: origin.repo, number: origin.number, sourceRevision: pinned }] : []);
  return { start, end, action, prompt, lang: input.lang, answer, hunks, citations,
    ...(live && { live }), sourceRevision: doc.sourceRevision, provenance: { parent, excerpt, request, reply } };
}

type Turn = ReturnType<typeof proposal>;
export type AssistantEvent = {
  id: string; request: string; author: string; at: string; revision: string; policy: string; pins: string;
  version: number;
} & ({ message: Turn; projects: BoundProject[]; execution?: { run: string; plan: string; proposal: string } } | Decision);

// A turn has at most two hunks with one undo each, or a single bounded
// domain decision. Reserve space for all of them in the 512-event, 8 MiB store.
export const conversationFull = (turns: number, bytes: number) => turns >= 100 || bytes > 6 * 1024 * 1024;

type Hunk = Edit & { state: "pending" | "accepted" | "rejected" | "undone" | "cancelled";
  author?: string; at?: string; version?: number };
export type Review = Omit<Turn, "provenance" | "hunks" | "lang" | "live"> & {
  id: string; author: string; at: string; version: number; head: number; pins: string; policy: string;
  cancelled: boolean; hunks: Hunk[];
  live?: LiveDetails & { decision?: { answer: string; author: string; at: string; version: number } };
};

type DecisionReview = Pick<Review, "id" | "head" | "action" | "live" | "hunks">;
function pending(review: DecisionReview, decision: Decision) {
  if (decision.turn !== review.id) return false;
  if (decision.action === "answer")
    return review.action === "ask" && !!review.live?.question && !review.live.decision && humanAnswer(decision.answer);
  if (decision.action === "cancel") return review.hunks.some(h => h.state === "pending");
  const hunk = review.hunks[decision.hunk];
  return hunk?.state === (decision.action === "undo" ? "accepted" : "pending");
}

// Rebuild decisions from immutable receipts. Only versions produced by this
// exact proposal can advance its base. An unrelated save always makes it stale.
export function reviews(events: AssistantEvent[]) {
  const result = new Map<string, Review>();
  for (const event of events) {
    const { author, at, version } = event;
    if ("message" in event) {
      const { action, start, end, prompt, answer, citations, hunks, sourceRevision, live } = event.message;
      result.set(event.id, { id: event.id, author, at, version, head: version, pins: event.pins, policy: event.policy,
        action, start, end, prompt, answer, citations, sourceRevision, cancelled: false,
        ...(live && { live: { ...live } }),
        hunks: hunks.map(h => ({ ...h, state: "pending" })) });
      continue;
    }
    const review = result.get(event.turn);
    if (!review || review.head !== version || review.pins !== event.pins || review.policy !== event.policy ||
        !pending(review, event)) throw new ScopeError("unavailable");
    if (event.action === "answer") {
      review.live!.decision = { answer: event.answer, author, at, version };
    } else if (event.action === "cancel") {
      review.cancelled = true;
      for (const h of review.hunks)
        if (h.state === "pending") Object.assign(h, { state: "cancelled", author, at, version });
    } else {
      if (event.action !== "reject") review.head++;
      Object.assign(review.hunks[event.hunk], { author, at, version: review.head,
        state: event.action === "accept" ? "accepted" : event.action === "undo" ? "undone" : "rejected" });
    }
  }
  return result;
}

export function decide(doc: Pick<Document, "text" | "version">, review: DecisionReview, decision: Decision) {
  if (doc.version !== review.head || !pending(review, decision)) throw new ScopeError("stale");
  if (decision.action === "answer" || decision.action === "cancel" || decision.action === "reject") return doc.text;
  const h = review.hunks[decision.hunk];
  const shift = review.hunks.slice(0, decision.hunk).reduce((offset, earlier) =>
    earlier.state === "accepted" ? offset + earlier.after.length - earlier.before.length : offset, 0);
  const start = h.start + shift;
  const [before, after] = decision.action === "accept" ? [h.before, h.after] : [h.after, h.before];
  if (doc.text.slice(start, start + before.length) !== before) throw new ScopeError("stale");
  return doc.text.slice(0, start) + after + doc.text.slice(start + before.length);
}
