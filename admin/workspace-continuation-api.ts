// A choice is scoped to one preview. The host supplies every setting and
// derives the released material again at pickup. Never accept client text.
import type { Config } from "../runner/config.ts";
import { continuationRequest, type ContinuationIntent } from "../runner/execution-scope.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import type { ContinuationCatalogue } from "../runner/workbench-continuation.ts";
import { draftBinding } from "../runner/workbench-execution.ts";
import type { DocumentIdentity, DocumentState } from "./workspace-document-store.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Command = { action: "resume"; base: string } |
  { action: "retry"; base: string; option: string; transfer: boolean };

const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function continuationCommand(raw: unknown): raw is Command {
  const c = raw as Command;
  if (!c || typeof c !== "object" || Array.isArray(c) || !hash(c.base)) return false;
  const count = Object.keys(c).length;
  return c.action === "resume" ? count === 2 :
    c.action === "retry" && count === 4 && hash(c.option) && typeof c.transfer === "boolean";
}

type Scope = {
  cfg: Config; item: DocumentIdentity; login: string; revision: string; ref: string; token: string;
  context: string; policy: string; catalogue?: ContinuationCatalogue;
};
type Thread = { state: DocumentState; writable: boolean; stale: boolean };

export function requestContinuation(scope: Scope, thread: Thread, command: Command | undefined, verify: () => void) {
  const { cfg, item, login, revision, ref, token, catalogue } = scope;
  const doc = thread.state.document;
  const draft = draftBinding(item, doc, scope.context, scope.policy);
  const head = { login, revision, ref, project: item.project, version: doc.version };
  const read = () => catalogue?.(cfg, login, revision, item);
  const row = read();
  if (!row) {
    if (command) throw new ScopeError("denied");
    return { status: 200, body: { ...head, status: "unsupported", canResume: false, canRetry: false } };
  }
  const { id, intent, base, source } = row;
  const request = command && fingerprint([id, login.toLowerCase(), command]);

  function project(current: NonNullable<ReturnType<typeof read>>) {
    const { intent, reasons, declined, base, sessions, settings, checkpoint, observed, outstanding, statement } = current;
    const holds = new Set(reasons);
    if (thread.stale) holds.add("source");
    else if (!thread.writable) holds.add("permission");
    else if (current.draft && current.draft !== draft) holds.add("stale");
    if (declined && !holds.size) holds.add(intent?.draft !== draft ? "stale" : declined);
    const eligible = !intent && thread.writable && current.draft === draft;
    const canResume = eligible && current.canResume, canRetry = eligible && current.canRetry;
    const status = current.status ?? (canResume || canRetry ? "ready" : "blocked");
    return { ...head, base, status, canResume, canRetry, reasons: [...holds],
      sessions, settings, checkpoint, observed, outstanding, statement,
      options: canRetry ? current.options : [], ...(canRetry && { handover: current.handover }),
      ...((canResume || canRetry) && { token }),
      ...(intent && settings && { decision: { action: intent.action, settings: intent.settings, transfer: intent.transfer,
        at: intent.at, actor: login } }) };
  }

  function respond(conflict = false) {
    const fresh = read();
    if (!fresh || fresh.id !== id) throw new ScopeError("not-found");
    return { status: conflict ? 412 : 200, body: { ...project(fresh), ...(conflict && { conflict: true }) } };
  }

  const page = project(row);
  if (!command || !request) return { status: 200, body: page };
  if (intent) return respond(intent.request !== request);
  if (command.base !== base) return respond(true);
  if (command.action === "resume" ? !page.canResume : !page.canRetry) throw new ScopeError("denied");
  const choice = command.action === "resume" ? row.settings : row.options.find(o => o.id === command.option);
  if (!choice || command.action === "retry" && command.transfer && !row.handover) throw new ScopeError("denied");
  const { driver, provider, model, effort } = choice;
  const decision: ContinuationIntent = {
    action: command.action, base, request, source, draft, actor: fingerprint(login.toLowerCase()), at: Date.now(),
    settings: { driver, provider, model, effort }, policy: scope.policy,
    ...(command.action === "retry" && { transfer: command.transfer,
      ...(command.transfer && { material: fingerprint(row.handover) }) }),
  };
  verify();
  if (read()?.base !== base) return respond(true);
  const accepted = continuationRequest(cfg, id, decision);
  return respond(!accepted && read()?.intent?.request !== request);
}
