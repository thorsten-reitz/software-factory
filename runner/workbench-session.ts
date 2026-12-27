// Trusted host only. The client can refer to a registered objective, never
// submit a plan, replacement input, action result or provider credential.
import { sessionKey } from "./agent-limits.ts";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { currentConfig } from "./config.ts";
import { supervisedStep } from "./execution-runner.ts";
import { executionHeld } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { actionService, type ActionFacts, type ActionHost } from "./security-actions.ts";
import { sessionStore } from "./workbench-session-store.ts";
import {
  failure, initialState, requireStep, transcript,
  type Prepared, type Reason, type SessionAnswer, type SessionHost, type SessionProgress, type SessionTask, type State, type Step,
} from "./workbench-session-plan.ts";

export type { SessionAnswer, SessionHost, SessionProgress, SessionTask } from "./workbench-session-plan.ts";
type Progress = { operation: Step["intent"]["operation"]; evidence: string };
export type SessionView = {
  reference: string; status: State["status"]; reason: Reason; steps: Progress[]; last?: Progress;
  next?: "reviewer" | "operator" | "owner";
  answer?: SessionAnswer;
  passages?: { path: string; revision: string; start: number; end: number; text: string }[];
};
type Transcript = ReturnType<typeof transcript>;

export function workbenchSession(host: SessionHost) {
  const { authority, adapter } = host;
  const cfg = authority.load(), key = sessionKey(host.session().session);
  const store = sessionStore<State>(cfg, key);
  const active = new Set<string>();

  function access(state: State, reference: string) {
    const target = host.source.target, s = state.session;
    const actor = workspacePrincipal(currentConfig(authority.load()), target.actor);
    return (!host.current || host.current()) && state.reference === reference &&
      target.actor === s.actor && target.project === s.item.project &&
      actor?.revision === s.binding && actor.repositories.some(r => r.repo === s.item.repo && r.answer) &&
      target.binding === s.binding && authority.load().dataDir === cfg.dataDir &&
      sessionKey(host.session().session) === key && fingerprint(target.resolve()) === fingerprint(s.item);
  }
  function project(state: State, context?: Transcript): SessionView {
    const { reference } = state;
    const steps = state.steps.map(s => ({ operation: s.intent.operation, evidence: s.evidence }));
    const view: SessionView = { reference, steps, last: steps.at(-1), status: state.status, reason: state.reason };
    if (state.status === "running" && !active.has(reference)) {
      // A different process cannot infer where the previous worker stopped.
      view.status = "held";
      view.reason = "uncertain";
    }
    if (view.status === "held") view.next = view.reason === "uncertain" ? "operator" : "owner";
    if (view.status === "review") view.next = "reviewer";
    if (view.status === "confirmed") {
      const answer = context?.answer(), verified = answer && context?.sources.answer(answer.id);
      requireStep(answer && verified, "permission");
      view.answer = { ...answer.value, citations: verified.citations };
      if (host.includePassages) view.passages = verified.citations.map(token => {
        const passage = context?.sources.open(answer.id, token);
        requireStep(passage, "permission");
        return passage;
      });
    }
    return view;
  }

  function view(reference: string): SessionView | undefined {
    try {
      const state = store.read()?.value;
      if (!state || !access(state, reference)) return;
      try {
        const context = transcript(host, state);
        return project(state, context);
      } catch (error) {
        // A stale grant never discloses cached text, paths or private reasons.
        const reason = failure(error);
        if (state.status === "stopped" && state.reason === reason) return project(state);
        return project({ ...state, status: "held", reason: reason === "unavailable" ? "permission" : reason });
      }
    } catch { return; }
  }
  function open(reference: string, token: string) {
    try {
      const state = store.read()?.value;
      if (!state || state.status !== "confirmed" || !access(state, reference)) return;
      const context = transcript(host, state), answer = context.answer();
      if (answer) return context.sources.open(answer.id, token);
    } catch { return; }
  }

  function register(input: SessionTask) {
    try {
      const state = initialState(host, structuredClone(input));
      const existing = store.read();
      if (existing) return view(state.reference);
      requireStep(access(state, state.reference) && !executionHeld(cfg, state.session.session), "permission");
      const context = transcript(host, state);
      // Resolve releases, actual prompt, inventory and adopted authority
      // before accepting work. Inspection makes no claim and sends nothing.
      const first = context.next();
      const preview = operation(state, context, first, () => true).inspect();
      requireStep(preview.status !== "deny", "permission");
      if (!store.append(0, state, authority.now())) return view(state.reference);
      return project(state);
    } catch { return; }
  }

  function operation(state: State, context: Transcript, step: Prepared, live: () => boolean) {
    const { pending, record, root, input } = step;
    const { request, effect, binding, intent } = pending;
    const guard = supervisedStep(authority, request, {
      run: state.reference, attempt: fingerprint(record.attempt), effect, binding,
    }, () => live() && context.current(step));
    const lookup = (k: string): ActionFacts => {
      requireStep(k === request, "changed");
      const policy = host.policy(structuredClone(record));
      return { ...structuredClone(policy), record: structuredClone(record), root: structuredClone(root),
        expiresAt: state.expires, phase: "workbench" };
    };
    host.screen(lookup(request));
    const common = {
      load: () => authority.load(), now: () => authority.now(), execution: guard, lookup,
      get review() { return authority.review; },
      get assistance() { return authority.assistance && { ...authority.assistance, catalogue: adapter.catalogue }; },
      visible: (reader: string, ref: ActionFacts["root"]) => authority.visible(reader, ref),
    };
    if (input) {
      const call = adapter.call({ ...common, sources: context.sources, input: () => input }, request);
      return {
        inspect: call.inspect, reviews: call.reviews,
        async dispatch(signal: AbortSignal) {
          const event = await call.dispatch({ signal });
          if (event.type === "completed") return event;
          if (event.uncertain) requireStep(false, "uncertain");
          if (event.type === "error") {
            const reason = event.reason;
            requireStep(false, reason === "review" ? "approval" : reason === "denied" ? "permission" :
              reason === "limit" ? "budget" : reason === "claimed" ? "uncertain" : reason);
          }
          requireStep(false, event.type);
        },
      };
    }
    let result: Step["result"] | undefined;
    const read: ActionHost = {
      ...common, lineage: () => context.sources.lineage(),
      // Search remains local to the host. Its literal argument and the
      // exact descriptor, grant evidence and prefix are part of the claim.
      control: () => ({ binding }),
      async receive(actual) {
        requireStep(intent.operation !== "model" && actual.operation === "source-read" &&
          actual.request === request && live(), "changed");
        result = context.sources.fetch(intent.id, intent.query);
        requireStep(result, "incomplete");
        return { resultRef: fingerprint([request, result]) };
      },
    };
    const service = actionService(read);
    return {
      inspect: () => service.inspect(request), reviews: service.reviews([request]),
      async dispatch(_signal: AbortSignal) {
        const decision = await service.dispatch(request);
        requireStep(decision.status !== "review", "approval");
        requireStep(!decision.reasons.some(r => r === "claimed" || r === "unknown"), "uncertain");
        requireStep(result && "outcome" in decision && decision.outcome === "observed", "permission");
        return result;
      },
    };
  }

  function reviews(reference: string) {
    try {
      const state = store.read()?.value;
      if (!state || state.status !== "review" || !access(state, reference)) return;
      const context = transcript(host, state), step = context.next();
      requireStep(state.pending && fingerprint(state.pending) === fingerprint(step.pending), "changed");
      return operation(state, context, step, () => store.read()?.value.status === "review").reviews;
    } catch { return; }
  }

  async function advance(reference: string, resume: boolean, signal?: AbortSignal) {
    try {
      const saved = store.read();
      if (!saved || !access(saved.value, reference)) return;
      const state = saved.value;
      if (active.has(reference) || (resume ? !["interrupted", "review"].includes(state.status) : state.status !== "ready"))
        return view(reference);
      let version = saved.version, published = state.steps.length;
      const remaining = state.expires - authority.now();
      const timeout = AbortSignal.timeout(Math.max(0, Math.min(remaining, state.task.limits.durationMs)));
      const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
      // Never stream raw provider deltas, tool arguments or partial edits.
      const emit = (event: SessionProgress) => {
        if (!host.onProgress || stop.aborted || !access(state, reference)) return;
        try { host.onProgress(event); } catch { /* detached observer */ }
      };
      const commit = (status: State["status"], reason: Reason) => {
        state.status = status;
        state.reason = reason;
        if (!store.append(version, state, authority.now())) return false;
        version++;
        if (status === "running" && state.pending)
          emit({ reference, type: "proposed", operation: state.pending.intent.operation });
        if (state.steps.length > published) {
          const { intent, evidence } = state.steps[published++];
          emit({ reference, type: "confirmed", operation: intent.operation, evidence });
        }
        return true;
      };
      active.add(reference);
      try {
        const context = transcript(host, state);
        for (;;) {
          requireStep(!timeout.aborted && authority.now() < state.expires, "expired");
          requireStep(!stop.aborted, "cancelled");
          const step = context.next();
          if (state.pending) requireStep(fingerprint(state.pending) === fingerprint(step.pending), "changed");
          state.pending = step.pending;
          if (!commit("running", "waiting")) return view(reference);
          const live = () => !stop.aborted && store.read()?.version === version && access(state, reference);
          const action = operation(state, context, step, live);
          const result = await action.dispatch(stop);
          const confirmed = context.confirm(step, result);
          state.steps.push(confirmed);
          delete state.pending;
          context.accept(step, result);
          requireStep(authority.now() < state.expires && !timeout.aborted, "expired");
          if (context.answer()) {
            if (!commit("confirmed", "received")) return view(reference);
            if (!access(state, reference)) return;
            const result = project(state, context);
            if (result.answer) emit({ reference, type: "answer", text: result.answer.text });
            return result;
          }
          // The next operation does not exist until this prefix is durable.
          // After process loss only explicit continuation can advance it.
          if (!commit("interrupted", "checkpoint")) return view(reference);
        }
      } catch (error) {
        const reason = failure(error);
        const status = reason === "approval" ? "review" : reason === "cancelled" && !state.pending ? "interrupted" :
          ["budget", "expired", "repeated", "refused", "timeout", "cancelled"].includes(reason) ? "stopped" : "held";
        if (!commit(status, reason)) return view(reference);
        if (access(state, reference)) return project(state);
      } finally { active.delete(reference); }
    } catch { return; }
  }

  return { register, view, open, reviews,
    run: (reference: string, signal?: AbortSignal) => advance(reference, false, signal),
    resume: (reference: string, signal?: AbortSignal) => advance(reference, true, signal) };
}
