// Request adapter only. The plan, receiver and dispatch functions are never
// supplied by a client. An interrupted POST is reconciled by a read.
import { randomUUID } from "node:crypto";
import type { Config } from "../runner/config.ts";
import { requestExecutionStop, workbenchRequests } from "../runner/execution-scope.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { draftBinding, type WorkbenchCatalogue } from "../runner/workbench-execution.ts";
import { conversationFull, type AssistantChange, type AssistantEvent } from "./workspace-assistant.ts";
import type { DocumentIdentity, DocumentState } from "./workspace-document-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Command = { action: "start"; base: string; version: number; start: number; end: number; selection: string; lang: "en" | "de" }
  | { action: "stop"; stop: string } | { action: "propose"; base: string };
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function runCommand(raw: unknown): raw is Command {
  const c = raw as Command;
  if (!c || typeof c !== "object" || Array.isArray(c)) return false;
  const n = Object.keys(c).length;
  if (c.action === "stop") return n === 2 && hash(c.stop);
  if (c.action === "propose") return n === 2 && hash(c.base);
  return c.action === "start" && n === 7 && hash(c.base) && Number.isSafeInteger(c.version) && c.version > 0 &&
    Number.isSafeInteger(c.start) && Number.isSafeInteger(c.end) && c.start >= 0 && c.end > c.start &&
    typeof c.selection === "string" && c.selection.length === c.end - c.start && c.selection.length <= 16000 &&
    !!c.selection.trim() && c.selection.isWellFormed() && ["en", "de"].includes(c.lang);
}
type Scope = {
  cfg: Config; item: DocumentIdentity; revision: string; ref: string; login: string; token: string;
  context: string; policy: string; catalogue?: WorkbenchCatalogue;
};
type Thread = { state: DocumentState; writable: boolean; base: string; events: AssistantEvent[]; turns: { size: number } };

export function runRequest(scope: Scope, thread: Thread, command: Command | undefined, verify: () => void) {
  const { cfg, item, login, revision, ref, catalogue, token } = scope;
  const { state: { document: doc }, writable, events } = thread;
  const draft = draftBinding(item, doc, scope.context, scope.policy);
  const full = conversationFull(thread.turns.size, thread.state.bytes);
  const head = { login, ref, revision, project: item.project, version: doc.version };
  const read = () => catalogue?.(cfg, login, revision, item);
  const current = read();
  const unsupported = { status: 200, body: { ...head, status: "unsupported", steps: [], completed: 0 } };
  if (!current) {
    if (command) throw new ScopeError("denied");
    return { result: unsupported };
  }
  const { id } = current;
  const requests = workbenchRequests(cfg, id);
  function project(row: NonNullable<ReturnType<typeof read>>, log: AssistantEvent[]) {
    const { plan, valid, intent, completed, view, details, refused, withdrawn } = row;
    const base = fingerprint([id, plan, draft]);
    const stale = doc.sourceRevision !== row.sourceRevision || (intent && intent.draft !== draft);
    const ready = writable && valid && !stale && !full;
    const proposed = !!intent && log.some(e => e.id === fingerprint([item, login.toLowerCase(), intent.proposalId]));
    const status = view?.status ?? (withdrawn ? "stopped" : refused || !ready ? "blocked" : intent ? "requested" : "ready");
    const reason = view?.status === "confirmed" && !proposed && (!ready || completed !== details.steps.length)
      ? (full ? "full" : "stale") : view?.reason ?? (withdrawn ? "cancelled" : refused ?? (stale ? "stale" :
          full ? "full" : !ready ? "permission" : intent ? "waiting" : undefined));
    const stop = view ? view.stop : status === "requested" ? fingerprint(["withdraw", id, intent]) : undefined;
    const canPropose = ready && status === "confirmed" && completed === details.steps.length && !proposed;
    return { ...head, ...details, ...view, status, reason, completed, base, proposed, canPropose,
      ...(stop && { stop }), ...((status === "ready" || canPropose || stop) && { token }) };
  }
  const page = project(current, events);
  function respond(conflict = false, log = events) {
    const fresh = read();
    if (!fresh || fresh.id !== id) throw new ScopeError("not-found");
    const value = project(fresh, log);
    return { status: conflict ? 412 : 200, body: { ...value, ...(conflict && { conflict: true }) } };
  }
  const conflict = () => ({ result: respond(true) });
  if (!command) return { result: { status: 200, body: page } };
  if (command.action === "stop") {
    if (!page.stop || command.stop !== page.stop) return conflict();
    if (current.view) {
      if (!requestExecutionStop(cfg, login, revision, current.repo, item.number, command.stop, item.project))
        return conflict();
    } else if (!requests.withdraw(command.stop, login)) return conflict();
    return { result: respond() };
  }
  if (command.base !== page.base) return conflict();
  if (command.action === "start") {
    const { start, end, selection, version, lang } = command;
    if (doc.version !== version || end > doc.text.length || doc.text.slice(start, end) !== selection) return conflict();
    const { intent, plan } = current;
    if (intent) {
      const same = intent.plan === plan && intent.draft === draft && intent.start === start && intent.end === end && intent.lang === lang;
      return { result: respond(!same) };
    }
    if (!writable || page.status !== "ready" || !plan) throw new ScopeError("denied");
    verify();
    const ok = requests.start({ plan, draft, start, end, lang, at: Date.now(), proposalId: randomUUID() });
    return { result: respond(!ok) };
  }
  if (page.proposed) return { result: respond() };
  if (!page.canPropose || !current.intent) return conflict();
  const { start, end, lang, proposalId } = current.intent;
  // The synthetic model's entire result is the fixed Markdown transform.
  // Evaluate it locally against the original selection. File contents, model
  // input, approval details and execution state cannot enter the conversation.
  const change: AssistantChange = {
    action: "edit", base: thread.base, version: doc.version, requestId: proposalId, start, end, lang,
    prompt: lang === "de" ? "Vorschlag aus dem kontrollierten Lauf prüfen" : "Review the controlled run’s suggestion",
    selection: doc.text.slice(start, end),
  };
  return {
    change, evidence: { run: id, plan: current.intent.plan, proposal: fingerprint(change) },
    verify: () => {
      const refreshed = read();
      if (!refreshed || refreshed.id !== id || refreshed.intent?.proposalId !== proposalId ||
          !project(refreshed, events).canPropose) throw new ScopeError("denied");
    },
    respond,
  };
}
