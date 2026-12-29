// Nothing supplied by the browser is a hunk, a provider or an authority.
// Rebuild the current document, source set and decision on each request.
import type { Config } from "../runner/config.ts";
import { conversationSlot } from "../runner/execution-scope.ts";
import { sameRevision } from "../runner/issue-revision.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import type { ProvenanceRecord } from "../runner/security-provenance.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { conversationBase, conversationInbox, currentObjective, followUp } from "../runner/workbench-conversation.ts";
import { offerId, type ProjectChoices } from "../runner/workbench-choice.ts";
import { controlCommand, controls, type Control } from "../runner/workbench-recovery.ts";
import { credentialFree } from "../runner/workbench-credential-check.ts";
import { assistantPlan, assistanceStatus, itemEngineering } from "../runner/workbench-routing.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import {
  assistantChange, conversationFull, decide, decisionEvent, proposal, reviews,
  type AssistantChange, type AssistantEvent, type LiveReply, type Review,
} from "./workspace-assistant.ts";
import { contextSources } from "./workspace-context-sources.ts";
import { contextStore, contributors, derived } from "./workspace-context-store.ts";
import { continuationCommand, requestContinuation } from "./workspace-continuation-api.ts";
import { resolveContribution } from "./workspace-contribution-api.ts";
import { sourceKey, uuid } from "./workspace-contribution-store.ts";
import { documentAccess, documentSources, type Current } from "./workspace-document-api.ts";
import { documentStore, validDocumentText, type BoundProject } from "./workspace-document-store.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import { defaultRequest, projectSelection } from "./workspace-model-default.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { runCommand, runRequest } from "./workspace-run-api.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import type { workspaceSecurity } from "./workspace-security.ts";

const invalid = { status: 400, body: { error: "invalid" } };
const hidden = (): never => { throw new ScopeError("not-found"); };
const denied = (): never => { throw new ScopeError("denied"); };
const serviceReasons = new Set(["access", "credential", "eligibility", "invalid", "off", "policy",
  "qualification", "registration", "service", "stale", "unsupported"]);

export async function assistantRequest(current: Current, req: Request, params: URLSearchParams,
    secret: (cfg: Config) => string, security: ReturnType<typeof workspaceSecurity>, sources: QueueSources = {}) {
  const write = req.method === "POST";
  if (!write && req.method !== "GET") return denied();
  const revision = params.get("revision"), ref = params.get("ref"), scope = params.get("scope");
  const path = new URL(req.url).pathname;
  const managing = path === "/workspace/model-default";
  const receiptId = managing && !write ? params.get("requestId") : null;
  const offset = params.get("progress");
  if (!revision || !ref || !scope || managing && !write && !uuid(receiptId) ||
      params.size !== (offset === null && receiptId === null ? 3 : 4) ||
      (offset !== null && (write || new URL(req.url).pathname !== "/workspace/assistant" ||
        !/^\d{1,4}$/.test(offset) || Number(offset) > 4000))) return invalid;
  const { cfg, member } = current(revision), { login } = member;
  if (scope !== historyScope(login, revision)) return hidden();
  const key = secret(cfg), target = workLinks(() => key).resolve(ref);
  if (!target?.binding || (target.type !== "issue" && target.type !== "pr") || !target.number) return hidden();
  const { project, repo, type, number } = target;
  const { access, generation, projects, check, grant } = documentAccess(current, cfg, member, secret, target, write);
  if (target.binding.generation !== generation) return hidden();
  const item = { project, generation, repo, type, number, repoId: target.binding.repoId, sourceId: target.id };
  const running = path === "/workspace/run", continuing = path === "/workspace/continuation";
  const conversation = path === "/workspace/conversation";
  const binding = "/v1/" + JSON.stringify([revision, project, generation, sourceKey(item)]);
  if (managing) {
    if (type !== "issue" || !access.answer) return denied();
    return defaultRequest(req, current, revision, project, login, binding, secret, sources.installed, receiptId ?? undefined);
  }
  let preference: ProjectChoices | undefined;
  async function refreshPreference() {
    const view = type === "issue" && sources.installed?.projectChoices
      ? await sources.installed.projectChoices(project).catch(() => undefined) : undefined;
    preference = view?.project === project ? view : undefined;
  }
  const tokenKey = key + path + binding;
  let collect: string | undefined, reply: LiveReply | undefined, verifyLive: (() => void) | undefined;
  let control: Control | undefined;
  let continuation: Parameters<typeof requestContinuation>[2];
  let input: AssistantChange | undefined;
  let command: Parameters<typeof runRequest>[2];
  let run: ReturnType<typeof runRequest> | undefined;
  if (write) {
    if (!access.answer || (conversation ? !req.headers.get("x-csrf-token") ||
        req.headers.get("origin") !== "https://" + cfg.admin?.domain : !postAllowed(cfg, req, tokenKey, login))) return denied();
    const value = await readWorkspaceJson(req, 128 * 1024).catch(() => undefined);
    if (continuing) {
      if (!continuationCommand(value)) return invalid;
      continuation = value;
    } else if (running) {
      if (!runCommand(value)) return invalid;
      command = value;
    } else if (conversation && controlCommand(value)) {
      control = value;
    } else if (conversation && value && typeof value === "object" && "action" in value && value.action === "collect") {
      if (Object.keys(value).length !== 2 || !("requestId" in value) || !uuid(value.requestId)) return invalid;
      collect = value.requestId;
    } else {
      if (!assistantChange(value) || (conversation && "turn" in value)) return invalid;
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
  const changed = pins.some(pin => pin.pinned &&
    !sameRevision(pin.origin.type, pin.pinned, rows.get(sourceKey(pin.origin))?.sourceRevision));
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
    verifyLive?.();
    if (req.signal.aborted) throw new ScopeError("unavailable");
  };
  function read() {
    const state = store.conversation(recheck);
    const events = state.events as AssistantEvent[];
    const { version, sourceRevision } = state.document;
    const known = sameRevision(type, sourceRevision, root.sourceRevision);
    // The pre-0.6.1 timestamp compatibility rule is for local editing only.
    const changedIssue = sources.installed && sourceRevision !== root.sourceRevision;
    const stale = changed || !known;
    const editable = !root.terminal && !stale && allowed(decision) && check([...snapshot.projects, ...state.projects], pins);
    // Check the union once, even if many turns cite the same pins.
    const inputs = events.flatMap(e => "message" in e ? e.message.provenance.parent.inputs : []);
    if (inputs.length) contributors(pins, { inputs }).forEach(requirePin);
    const scopes = events.flatMap(e => "message" in e ? e.projects : []);
    const inherited = [...new Map(scopes.map(p => [p.id + "/" + p.generation, p])).values()];
    const writable = check(inherited, pins) && editable;
    const base = conversationBase(state.snapshot, contextVersion, policy, known ? sourceRevision : root.sourceRevision);
    const turns = reviews(events);
    const subject = { actor: login.toLowerCase(), binding: revision, item: { ...item, sourceRevision, revision: base } };
    let eligibilityHeld = false;
    function capabilities() {
      if (!writable || type !== "issue" || changedIssue) return [];
      try {
        const installed = sources.installed;
        const ordinary = !installed && sources.conversation?.(subject);
        const available = installed ? installed.choices(subject) : ordinary ?
          [{ offer: ordinary, catalogue: sources.assistance?.(), account: undefined, activation: undefined, placement: undefined }] : [];
        return available.flatMap(({ offer, catalogue, account, activation, placement }) => {
          const { actions } = offer;
          if (offer.provider === "ionos" && (!Array.isArray(actions) || actions.length !== 1 || actions[0] !== "ask") ||
              actions !== undefined && (!Array.isArray(actions) || !actions.length ||
              new Set(actions).size !== actions.length || !actions.every(a => a === "ask" || a === "edit"))) {
            eligibilityHeld = true;
            return [];
          }
          const plan = assistantPlan({ load: () => current(revision).cfg, catalogue: () => catalogue,
            actor: login, project, binding: revision, resolve: () => subject.item }, "model").scope;
          if (!plan || offer.provider !== plan.provider || offer.model !== plan.model ||
              !check(offer.projects, pins) || installed && (offer.mode !== "live" || offer.expires <= Date.now())) return [];
          const prior = followUp(events, turns, offer.authority, version);
          const answer = prior && currentObjective(cfg, prior.session) ? prior.answer : undefined;
          const inbox = () => conversationInbox(cfg, subject, offer, answer);
          // The installed service issues the handle. Local recordings and
          // older unversioned integrations retain their original contract.
          if (offer.id !== undefined && offer.id !== offerId(subject, offer, answer) ||
              installed?.projectChoices && !offer.id) return [];
          const id = offer.id ?? fingerprint([subject, offer.authority, offer.pickup, offer.recovery.routes[0].id, answer,
            ...(actions ? [actions] : [])]);
          return [{ id, offer, inbox, answer, account, catalogue, activation, placement }];
        });
      } catch { /* A disconnected runner must not disable the editor. */ }
      return [];
    }
    const choices = capabilities();
    const routeChoice = (id: string) => choices.find(c => c.offer.recovery.routes[0].id === id);
    const requested = req.headers.get("x-workbench-offer");
    // A new question selects one opaque, actor- and base-bound option.
    // Once queued, the authoritative journal chooses the registration.
    // A poll has no selected offer. Show the latest witnessed refusal or
    // withdrawal across deployments, even if the operator reordered the list.
    let closed: typeof choices[number] | undefined, last = -1;
    const active = sources.installed && choices.find(choice => {
      try {
        const channel = choice.inbox();
        if (!channel.newQuestion) return !!(channel.current || channel.retry);
        const row = channel.current!;
        const at = row.saved ? row.journal.updatedAt() : controls(cfg, row.id).read()?.value.at;
        if (at !== undefined && at > last) { closed = choice; last = at; }
        return false;
      } catch { return false; }
    });
    const matches = (choice: typeof choices[number], authority: string | undefined) => sources.installed
      ? choice.offer.authority === authority : choice.offer.recovery.routes.some(r => r.authority === authority);
    const chosen = active ?? choices.find(c => c.id === requested) ??
      choices.find(c => matches(c, input && "turn" in input ? turns.get(input.turn)?.live?.authority : undefined)) ??
      closed ?? choices.find(c => preference?.choice && c.activation === preference.choice) ?? choices[0];
    const offer = chosen?.offer;
    const allowedAction = (action: "ask" | "edit" | undefined, routeId?: string) => {
      const selected = sources.installed && routeId ? routeChoice(routeId) : chosen;
      return !!selected && (!action || !selected.offer.actions || selected.offer.actions.includes(action));
    };
    const visible = (turn: Review) => !turn.live || (choices.some(c =>
      (!c.offer.actions || c.offer.actions.includes(turn.action)) &&
      matches(c, turn.live!.authority)) &&
      turn.author.toLowerCase() === subject.actor && currentObjective(cfg, turn.live.session));
    const currentTurn = (turn: Review) =>
      visible(turn) && !stale && allowed(decision) && turn.head === version && turn.pins === pinSet &&
      turn.policy === policy && turn.sourceRevision === sourceRevision;
    const answer = chosen?.answer;
    const inbox = () => chosen?.inbox();
    function liveKey() {
      const channel = inbox();
      const fresh = !channel?.retry && (!channel?.current || channel.newQuestion);
      return key + "/workspace/conversation" + binding + base +
        fingerprint([choices.map(c => c.id).sort(), channel?.retry,
          ...(fresh && sources.installed?.projectChoices ? [preference?.expected] : [])]);
    }
    const selectionValid = !sources.installed ? !requested :
      !conversation || !write ? true : collect || control || active?.inbox().retry ?
        !requested : !!requested && requested === chosen?.id;
    function projection(reason: string) {
      if (offer) try {
        const { mode, provider, model, audience, recovery } = offer;
        const channel = inbox()!, { route, retry } = channel;
        const selected = sources.installed && route ? routeChoice(route.id) : chosen;
        if (!selected) return { mode: "unavailable", reason: "changed" };
        const { limits, expires, excluded, billing } = selected.offer;
        const permitted = allowedAction(channel.current?.change.action, route?.id);
        if (!permitted && channel.current?.saved?.value.status === "ready")
          return { mode: "unavailable", reason: "eligibility" };
        const pending = channel.pending(offset === null ? undefined : Number(offset));
        const blocked = !channel.newQuestion && pending && "restrictions" in pending ? pending.restrictions : [];
        if (sources.installed && pending && "retry" in pending) {
          if (!permitted) pending.canResume = false;
          pending.retry = pending.retry.flatMap(option => {
            const next = routeChoice(option.id);
            return next ? [{ ...option, ...next.placement, account: next.account, actions: next.offer.actions,
              billing: next.offer.billing,
              context: allowedAction(channel.current?.change.action, option.id) ? option.context : undefined,
              destination: recovery.routes.find(r => r.id === option.id)?.destination }] : [];
          });
        }
        const installed = sources.installed && {
          ...selected.placement,
          account: selected.account, destination: route?.destination ?? offer.audience[1],
          remaining: channel.current?.saved?.value.remaining,
          ...((!pending || channel.newQuestion) && { offers: choices.map(({ id, offer: o, answer, account, placement }) => ({
            id, ...placement, actions: o.actions, provider: o.provider, model: o.model, destination: o.audience[1], audience: o.audience,
            limits: o.limits, expires: o.expires, sources: o.sources, decision: answer, account, billing: o.billing,
          })) }),
        };
        return { mode, provider, model, audience, limits, expires, excluded, billing, actions: selected.offer.actions,
          ...installed, private: true, token: csrfToken(liveKey(), login),
          ...(route && { provider: route.settings.provider, model: route.settings.model,
            audience: [route.audience, route.destination] }),
          sources: selected.offer.sources.filter(s => !blocked?.includes(s)),
          decision: retry ? undefined : answer, pending };
      } catch { return { mode: "unavailable", reason: "changed" }; }
      return { mode: "unavailable", reason: reason === "live" ? "unavailable" : reason };
    }
    function response(conflict = false, replayed = false) {
      recheck(state.projects);
      const { cfg: fresh, member } = current(revision);
      // Resolve against this verified item, never against browser-supplied scope.
      const assistance = fresh.agentExecution?.deployment === "test" ? assistanceStatus(fresh) :
        !writable || changedIssue ? { mode: "held", reason: stale || changedIssue ? "stale" : !allowed(decision) ? "policy" : "access" } :
        assistantPlan({
          load: () => fresh, catalogue: chosen ? () => chosen.catalogue : sources.assistance, actor: login, project, binding: revision,
          resolve: () => ({ ...item, sourceRevision, revision: base }),
        }, "model").assistance;
      const engineering = itemEngineering(fresh, access.repo, item, member.memberships.map(p => p.id));
      const unavailable = sources.installed && !offer && ["provider", "live"].includes(assistance.reason) ?
        { mode: "unavailable", reason: eligibilityHeld ? "eligibility" :
          serviceReasons.has(sources.installed.reason) ? sources.installed.reason : "policy" } : assistance;
      const live = projection(unavailable.reason);
      const membership = member.memberships.find(m => m.id === project);
      const projectChoice = type === "issue" && sources.installed?.projectChoices && membership && writable
        ? projectSelection(preference, choices, membership.name, login, key, binding, membership.role === "owner")
        : undefined;
      const routes = { local: writable, assistance: offer?.mode === "test" ?
        { mode: "recording", reason: "recording" } :
        "reason" in live && live.reason === "eligibility" ? live : unavailable, engineering };
      return { status: conflict ? 412 : 200, body: {
        login, revision, project, ref, version, sourceRevision: known ? root.sourceRevision : sourceRevision,
        base, stale, editable: writable, routes,
        full: conversationFull(turns.size, state.bytes),
        live, ...(projectChoice && { projectChoice }),
        ...(writable && { token: csrfToken(key + "/workspace/assistant" + binding, login) }),
        ...(conflict && { conflict: true }), ...(replayed && { replayed: true }),
        turns: [...turns.values()].filter(visible).map(turn => {
          const stale = !currentTurn(turn);
          const { head, pins, policy, hunks, live, ...summary } = turn;
          const { authority, session, ...details } = live ?? {};
          // A completed turn belongs to its original approved payer even
          // when the contributor selects a different account next time.
          const payer = live && choices.find(c => c.offer.authority === authority && c.offer.billing);
          return { ...summary, ...(live && { live: { ...details,
            ...(payer && { account: payer.account, ownerType: payer.offer.billing!.ownerType }) } }), stale,
            hunks: stale ? hunks.map(({ before, after, ...rest }) => rest) : hunks };
        }),
      } };
    }
    return { state, events, turns, currentTurn, writable, stale, base, response, offer, inbox, liveKey, selectionValid, allowedAction,
      personal: (id?: string) => (sources.installed && id ? routeChoice(id) : chosen)?.offer.billing?.ownerType === "personal",
      verify: (session?: string) => {
        const fresh = capabilities().find(c => c.id === chosen?.id)?.offer;
        if (!offer || fresh?.authority !== offer.authority ||
            fingerprint(fresh.recovery.routes) !== fingerprint(offer.recovery.routes) ||
            (session && !currentObjective(cfg, session))) throw new ScopeError("stale");
      } };
  }

  // The remote issue and context reads above may outlive a model or grant.
  // Resolve the projection again before using it to commit a local decision.
  if (write && sources.installed) sources = { ...sources, installed: undefined, ...await sources.installed.refresh() };
  await refreshPreference();
  const thread = read();
  if (continuing) return requestContinuation({ cfg, item, login, ref, revision, context: contextVersion, policy,
    token: csrfToken(tokenKey, login), catalogue: sources.continuation }, thread, continuation, () => beforeCommit(original));
  const { state, events, turns, currentTurn, writable, base, response } = thread;
  if (conversation && write) {
    if (!thread.offer) return root.terminal || sources.installed || req.headers.has("x-workbench-offer") ? response(true) : denied();
    if (!thread.selectionValid || !postAllowed(cfg, req, thread.liveKey(), login)) return response(true);
    verifyLive = thread.verify;
    if (control) {
      const channel = thread.inbox()!;
      const { owner, current } = channel;
      if (!owner || !current) return response(true);
      if (control.action === "retry" && !thread.allowedAction(control.transfer ? current.change.action : undefined, control.settings) ||
          control.action === "resume" && !thread.allowedAction(current.change.action, current.route.id)) return response(true);
      beforeCommit(original);
      if (current.saved?.value.session && !currentObjective(cfg, current.saved.value.session)) return denied();
      return response(!owner.request(control));
    }
    if (collect) {
      const pending = thread.inbox()?.current;
      if (!pending || !thread.allowedAction(pending.change.action, pending.route.id) ||
          pending.change.requestId !== collect || thread.inbox()?.pending()?.status !== "ready" ||
          pending.saved?.value.status !== "ready" ||
          pending.saved.value.reply?.authority !== pending.route.authority ||
          !currentObjective(cfg, pending.saved.value.reply.session)) return response(true);
      input = pending.change;
      reply = pending.saved.value.reply;
      verifyLive = () => thread.verify(reply!.session);
    }
  }
  if (running) {
    run = runRequest({ cfg, item, login, ref, revision, context: contextVersion, policy,
      token: csrfToken(tokenKey, login), catalogue: sources.workbench }, thread, command, () => beforeCommit(original));
    if (run.result) return run.result;
    input = run.change;
  }
  if (!input) return response();
  if (!allowed(decision)) return denied();
  // Avoid writing an apparent credential into the private inbox or a
  // follow-up decision. The service independently checks every actual send.
  if (sources.installed && !reply && (conversation || input.action === "answer" && thread.turns.get(input.turn)?.live)) {
    try {
      const fields = "turn" in input ? input.action === "answer" ? [input.answer] : [] : [input.prompt, input.selection];
      if (fields.some(field => !credentialFree(Buffer.from(field))))
        return { status: 422, body: { error: "credential-content" } };
    } catch { return { status: 422, body: { error: "scanner" } }; }
  }
  // Closed since the page was opened. A 403 would end the session and discard the prompt.
  if (root.terminal) return response(true);
  const id = fingerprint([item, login.toLowerCase(), input.requestId]);
  const request = fingerprint(conversation ? ["conversation", input] : input);
  const previous = events.find(e => e.id === id);
  if (previous) return previous.request === request ? response(false, true) :
    { status: 422, body: { error: "replay" } };
  const doc = state.document;
  if (!writable || base !== input.base || input.version !== doc.version) return response(true);
  const receipt = { id, request, author: login, revision, at: new Date().toISOString(), policy,
    pins: pinSet, version: doc.version };
  let event: AssistantEvent, text = doc.text;
  let restrictions = original;
  try {
    if ("turn" in input) {
      const turn = turns.get(input.turn);
      if (!turn || !currentTurn(turn)) return response(true);
      if (turn.live) {
        verifyLive = () => thread.verify(turn.live!.session);
        if (input.action === "accept") restrictions = [...original, ...thread.offer!.projects];
      }
      text = decide(doc, turn, input);
      if (!validDocumentText(text)) return { status: 422, body: { error: "size" } };
      event = { ...receipt, ...decisionEvent(input) };
    } else {
      if (conversationFull(turns.size, state.bytes)) return { status: 422, body: { error: "full" } };
      if (conversation && !reply) {
        if (doc.text.slice(input.start, input.end) !== input.selection) return response(true);
        beforeCommit(original);
        const channel = thread.inbox()!;
        if (!thread.allowedAction(input.action, channel.route?.id)) return response(true);
        const optIn = req.headers.get("x-workbench-personal");
        if (thread.personal(channel.route?.id) ? optIn !== input.requestId : optIn !== null)
          return denied();
        if (channel.current && !channel.newQuestion && channel.current.change.requestId !== input.requestId)
          return response(true);
        // Per-model inboxes cannot detect the same request ID used on another
        // deployment after a lost reply. Bind it once before queuing any text.
        if (sources.installed && !conversationSlot(cfg, fingerprint(["workbench-offer/v1", id]))
          .submit(fingerprint([request, thread.offer!.authority, channel.retry]))) return response(true);
        return response(!channel.submit(input, optIn));
      }
      event = { ...receipt, projects: original, message: proposal(item, pins, doc, input, id, reply),
        ...(run?.evidence && { execution: run.evidence }) };
    }
    const result = store.save(login, revision, restrictions,
      { requestId: input.requestId, text, sourceRevision: doc.sourceRevision, base: doc.version, repin: false },
      beforeCommit, () => derived(item, pins, "document", String(doc.version + 1), text),
      { snapshot: state.snapshot, bytes: state.bytes, event, change: text !== doc.text });
    if (sources.installed) sources = { ...sources, installed: undefined, ...await sources.installed.refresh() };
    await refreshPreference();
    const latest = read();
    return run?.respond ? run.respond(!!result.conflict, latest.events) : latest.response(!!result.conflict);
  } catch (error) {
    if (error instanceof ScopeError && error.message === "stale")
      return run?.respond ? run.respond(true) : read().response(true);
    throw error;
  }
}
