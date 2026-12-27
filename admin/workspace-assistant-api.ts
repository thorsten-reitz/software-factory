// Nothing supplied by the browser is a hunk, a provider or an authority.
// Rebuild the current document, source set and decision on each request.
import type { Config } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import type { ProvenanceRecord } from "../runner/security-provenance.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { assistantPlan, assistanceStatus, itemEngineering } from "../runner/workbench-routing.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import {
  assistantChange, conversationFull, decide, proposal, reviews, type AssistantChange, type AssistantEvent, type Review,
} from "./workspace-assistant.ts";
import { contextSources } from "./workspace-context-sources.ts";
import { contextStore, contributors, derived } from "./workspace-context-store.ts";
import { continuationCommand, requestContinuation } from "./workspace-continuation-api.ts";
import { resolveContribution } from "./workspace-contribution-api.ts";
import { sourceKey } from "./workspace-contribution-store.ts";
import { documentAccess, documentSources, type Current } from "./workspace-document-api.ts";
import { documentStore, validDocumentText, type BoundProject } from "./workspace-document-store.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { runCommand, runRequest } from "./workspace-run-api.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import type { workspaceSecurity } from "./workspace-security.ts";

const invalid = { status: 400, body: { error: "invalid" } };
const hidden = (): never => { throw new ScopeError("not-found"); };
const denied = (): never => { throw new ScopeError("denied"); };

export async function assistantRequest(current: Current, req: Request, params: URLSearchParams,
    secret: (cfg: Config) => string, security: ReturnType<typeof workspaceSecurity>, sources: QueueSources = {}) {
  const write = req.method === "POST";
  if (!write && req.method !== "GET") return denied();
  const revision = params.get("revision"), ref = params.get("ref"), scope = params.get("scope");
  if (!revision || !ref || !scope || params.size !== 3) return invalid;
  const { cfg, member } = current(revision), { login } = member;
  if (scope !== historyScope(login, revision)) return hidden();
  const key = secret(cfg), target = workLinks(() => key).resolve(ref);
  if (!target?.binding || (target.type !== "issue" && target.type !== "pr") || !target.number) return hidden();
  const { project, repo, type, number } = target;
  const { access, generation, projects, check, grant } = documentAccess(current, cfg, member, secret, target, write);
  if (target.binding.generation !== generation) return hidden();
  const item = { project, generation, repo, type, number, repoId: target.binding.repoId, sourceId: target.id };
  const path = new URL(req.url).pathname;
  const running = path === "/workspace/run", continuing = path === "/workspace/continuation";
  const tokenKey = key + path + "/v1/" +
    JSON.stringify([revision, project, generation, sourceKey(item)]);
  let continuation: Parameters<typeof requestContinuation>[2];
  let input: AssistantChange | undefined;
  let command: Parameters<typeof runRequest>[2];
  let run: ReturnType<typeof runRequest> | undefined;
  if (write) {
    if (!access.answer || !postAllowed(cfg, req, tokenKey, login)) return denied();
    const value = await readWorkspaceJson(req, 128 * 1024).catch(() => undefined);
    if (continuing) {
      if (!continuationCommand(value)) return invalid;
      continuation = value;
    } else if (running) {
      if (!runCommand(value)) return invalid;
      command = value;
    } else {
      if (!assistantChange(value)) return invalid;
      input = value;
    }
  }

  const store = documentStore(cfg.dataDir, item), context = contextStore(cfg.dataDir, item);
  const verify = () => check(store.projects());
  verify();
  const root = await resolveContribution(cfg, access.repo, generation, target, verify, sources.contributions ?? documentSources);
  const snapshot = context.read(), { pins } = snapshot;
  const contextVersion = context.version(snapshot);
  check(snapshot.projects, pins);
  const { rows, requirePin } = await contextSources(cfg, sources, pins, grant, verify);
  // Missing and revoked sources withhold the conversation, even after a
  // reference has been detached. Their restrictions also follow an edit.
  const bindings = [...projects];
  for (const pin of pins) {
    requirePin(pin);
    bindings.push(...(grant(pin) ?? hidden()).projects);
  }
  const original = [...new Map(bindings.map(p => [p.id, p])).values()];
  const pinSet = fingerprint(pins);
  const changed = pins.some(pin => pin.pinned && rows.get(sourceKey(pin.origin))?.sourceRevision !== pin.pinned);
  const offline = () => security.resolve({ revision, project, repo: access.repo,
    workItem: policyWorkItem(access.repo, type, number), action: "edit-offline" });
  const allowed = (p: ReturnType<typeof offline>) => p.ready || (p.mode === "off" && !p.reasons.length);
  const decision = offline(), policy = decision.policyRevision;
  const recheck = (scope: BoundProject[], lineage?: ProvenanceRecord) => {
    if (context.version(context.read()) !== contextVersion) throw new ScopeError("unavailable");
    contributors(pins, lineage).forEach(requirePin);
    return check([...scope, ...snapshot.projects], pins);
  };
  const beforeCommit = (scope: BoundProject[], lineage?: ProvenanceRecord) => {
    recheck(scope, lineage);
    const fresh = offline();
    if (!allowed(fresh) || fresh.policyRevision !== policy) return denied();
    run?.verify?.();
    if (req.signal.aborted) throw new ScopeError("unavailable");
  };
  function read() {
    const state = store.conversation(recheck);
    const events = state.events as AssistantEvent[];
    const { version, sourceRevision } = state.document;
    const stale = changed || root.sourceRevision !== sourceRevision;
    const editable = !root.terminal && !stale && allowed(decision) && check([...snapshot.projects, ...state.projects], pins);
    // Check the union once, even if many turns cite the same pins.
    const inputs = events.flatMap(e => "message" in e ? e.message.provenance.parent.inputs : []);
    if (inputs.length) contributors(pins, { inputs }).forEach(requirePin);
    const scopes = events.flatMap(e => "message" in e ? e.projects : []);
    const inherited = [...new Map(scopes.map(p => [p.id + "/" + p.generation, p])).values()];
    const writable = check(inherited, pins) && editable;
    const base = fingerprint([state.snapshot, contextVersion, policy, root.sourceRevision]);
    const turns = reviews(events);
    const currentTurn = (turn: Review) =>
      !stale && allowed(decision) && turn.head === version && turn.pins === pinSet &&
      turn.policy === policy && turn.sourceRevision === sourceRevision;
    function response(conflict = false, replayed = false) {
      recheck(state.projects);
      const { cfg: fresh, member } = current(revision);
      // The local conversation remains local even when a live host is ready.
      // Resolve against this verified item, never against browser-supplied scope.
      const assistance = fresh.agentExecution?.deployment === "test" ? assistanceStatus(fresh) :
        !writable ? { mode: "held", reason: stale ? "stale" : !allowed(decision) ? "policy" : "access" } :
        assistantPlan({
          load: () => fresh, catalogue: sources.assistance, actor: login, project, binding: revision,
          resolve: () => ({ ...item, sourceRevision, revision: base }),
        }, "model").assistance;
      const engineering = itemEngineering(fresh, access.repo, item, member.memberships.map(p => p.id));
      const routes = { local: writable, assistance, engineering };
      return { status: conflict ? 412 : 200, body: {
        login, revision, project, ref, version, sourceRevision, base, stale, editable: writable, routes,
        full: conversationFull(turns.size, state.bytes),
        ...(writable && { token: csrfToken(tokenKey, login) }),
        ...(conflict && { conflict: true }), ...(replayed && { replayed: true }),
        turns: [...turns.values()].map(turn => {
          const stale = !currentTurn(turn);
          const { head, pins, policy, hunks, ...visible } = turn;
          return { ...visible, stale, hunks: stale ? hunks.map(({ before, after, ...summary }) => summary) : hunks };
        }),
      } };
    }
    return { state, events, turns, currentTurn, writable, stale, base, response };
  }

  const thread = read();
  if (continuing) return requestContinuation({ cfg, item, login, ref, revision, context: contextVersion, policy,
    token: csrfToken(tokenKey, login), catalogue: sources.continuation }, thread, continuation, () => beforeCommit(original));
  const { state, events, turns, currentTurn, writable, base, response } = thread;
  if (running) {
    run = runRequest({ cfg, item, login, ref, revision, context: contextVersion, policy,
      token: csrfToken(tokenKey, login), catalogue: sources.workbench }, thread, command, () => beforeCommit(original));
    if (run.result) return run.result;
    input = run.change;
  }
  if (!input) return response();
  if (!allowed(decision) || root.terminal) return denied();
  const id = fingerprint([item, login.toLowerCase(), input.requestId]), request = fingerprint(input);
  const previous = events.find(e => e.id === id);
  if (previous) return previous.request === request ? response(false, true) :
    { status: 422, body: { error: "replay" } };
  const doc = state.document;
  if (!writable || base !== input.base || input.version !== doc.version) return response(true);
  const receipt = { id, request, author: login, revision, at: new Date().toISOString(), policy,
    pins: pinSet, version: doc.version };
  let event: AssistantEvent, text = doc.text;
  try {
    if ("turn" in input) {
      const turn = turns.get(input.turn);
      if (!turn || !currentTurn(turn)) return response(true);
      text = decide(doc, turn, input);
      if (!validDocumentText(text)) return { status: 422, body: { error: "size" } };
      const { action, turn: target } = input;
      event = action === "cancel" ? { ...receipt, action, turn: target } :
        { ...receipt, action, turn: target, hunk: input.hunk };
    } else {
      if (conversationFull(turns.size, state.bytes)) return { status: 422, body: { error: "full" } };
      event = { ...receipt, projects: original, message: proposal(item, pins, doc, input, id),
        ...(run?.evidence && { execution: run.evidence }) };
    }
    const result = store.save(login, revision, original,
      { requestId: input.requestId, text, sourceRevision: doc.sourceRevision, base: doc.version, repin: false },
      beforeCommit, () => derived(item, pins, "document", String(doc.version + 1), text),
      { snapshot: state.snapshot, bytes: state.bytes, event, change: text !== doc.text });
    const latest = read();
    return run?.respond ? run.respond(!!result.conflict, latest.events) : latest.response(!!result.conflict);
  } catch (error) {
    if (error instanceof ScopeError && error.message === "stale")
      return run?.respond ? run.respond(true) : read().response(true);
    throw error;
  }
}
