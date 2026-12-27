// Host-only queue. Keys locate trusted records, never executable plans from
// the browser, a repository, a restored transcript or a model response.
import { resolve } from "node:path";
import { linkedProjects, observationReceipt, witnessedHold } from "./action-lifecycle.ts";
import { recordingAgent } from "./agent-calls.ts";
import { registration, sessionKey } from "./agent-limits.ts";
import { resolveMandate, type AgentJob } from "./agent-mandates.ts";
import type { AgentRoute } from "./agent-routes.ts";
import type { EffectClaim, EffectProof } from "./execution-effects.ts";
import {
  blockRun, currentEffects, executionHeld, executionItem, hasReviewed, interruption, lineage, loadRun,
  markReviewed, recordHolds, runKey, saveRun, viewRun, watchRun, type Hold, type Restrictions, type Run,
} from "./execution-scope.ts";
import { fingerprint } from "./security-action-events.ts";
import type { ActionFacts, ActionHost, ActionRecord } from "./security-actions.ts";
import { adoption } from "./security-adoption.ts";

export type ExecutionSpec = {
  mode: Run["mode"]; previous?: string; job?: AgentJob;
  runtime: string; role: string; task: string; head: string; checkpoint: string; model: string;
  // The host verifies the checkpoint and restore disposition using current
  // session metadata. These values must be rebuilt on every work() lookup.
  verified: boolean; notBefore?: number;
  steps: { key: string; route: AgentRoute; step: string }[];
};
export type ExecutionHost = Omit<ActionHost, "control" | "receive" | "execution"> & {
  work: (key: string) => ExecutionSpec;
  queued: () => string[];
  // Only synthetic, destination-side recording and observation adapters.
  recorded?: (claim: EffectClaim, signal: AbortSignal) => Promise<void>;
  observe?: (claim: EffectClaim) => Promise<EffectProof | undefined>;
};
type Guard = NonNullable<ActionHost["execution"]>;

// A live session registers one immutable step at a time. Use the same
// receiver ledger as fixed runs without giving the recorder a live route.
export function supervisedStep(host: Pick<ActionHost, "load" | "now">, key: string,
    ref: NonNullable<Guard["reference"]>, current: () => boolean): Guard {
  const cfg = host.load(), ledger = currentEffects(cfg);
  let claim: EffectClaim | undefined;
  return {
    reference: ref,
    check(k, fresh, facts) {
      const r = facts.record;
      if (k !== key || r.request !== key || fingerprint(r.attempt) !== ref.attempt ||
          fresh.dataDir !== cfg.dataDir || executionHeld(fresh, r.session, true) || !current()) return false;
      const entry = ledger.read(ref.effect);
      return claim ? entry?.state === "in-flight" && fingerprint(entry.claim) === fingerprint(claim) : !entry;
    },
    claim(k, request) {
      if (claim || k !== key || request !== fingerprint(key) || !current()) return false;
      const { effect, binding, attempt } = ref;
      const next = { effect, binding, attempt, request, at: host.now() };
      if (!ledger.claim(next)) return false;
      claim = next;
      return true;
    },
    settled(result) {
      requireState(claim && ledger.finish(claim, result, host.now()));
    },
    async recorded() { throw Error("Recording unavailable"); },
  };
}

function requireState(ok: unknown): asserts ok {
  if (!ok) throw Error("Execution held");
}
const valid = (s: string) => typeof s === "string" && !!s.trim();
const finished = (s?: string) => s === "observed" || s === "changed";
const uncertain = (s?: string) => s === "unknown" || s === "in-flight";
const pin = (limit: ActionFacts["limits"][number]): Restrictions => ({
  operations: limit.operations.map(fingerprint), models: limit.models.map(fingerprint),
  audiences: limit.audiences.map(fingerprint), destinations: limit.destinations.map(fingerprint),
  tools: limit.tools.map(fingerprint),
});
function within(limits: Restrictions[], r: ActionRecord) {
  return limits.every(l => l.operations.includes(fingerprint(r.operation)) &&
    (!r.model || l.models.includes(fingerprint(r.provider + "/" + r.model))) &&
    (!r.tool || l.tools.includes(fingerprint(r.tool))) &&
    (!r.destination || l.destinations.includes(fingerprint(r.destination))) &&
    (!r.audience || l.audiences.includes(fingerprint(r.audience))));
}
const holdReason = (reason: string): Hold => reason === "mandate" ? "revoked" :
  reason === "authority" || reason === "session-limit" ? "permission" :
  reason === "unavailable" ? "unavailable" : "policy";

// The protected adapter owns its trusted catalogue for the lifetime of
// the host. The scheduler does not retain the adapter or its source graph.
const adapters = new Set<WeakRef<{ root: string; recheck: () => void }>>();
export function recheckExecutions(dataDir: string, unavailable: () => void) {
  for (const ref of adapters) {
    const adapter = ref.deref();
    if (!adapter) { adapters.delete(ref); continue; }
    if (adapter.root !== resolve(dataDir)) continue;
    try { adapter.recheck(); } catch { unavailable(); }
  }
}

export function executionRunner(host: ExecutionHost) {
  const cfg = { ...host.load() }, ledger = currentEffects(cfg);
  const load = () => {
    const fresh = host.load();
    requireState(fresh.dataDir === cfg.dataDir);
    return fresh;
  };
  function find(key: string) {
    const run = loadRun(cfg, runKey(key));
    requireState(run);
    return run;
  }
  function specFor(key: string, run: Run) {
    const spec = structuredClone(host.work(key));
    requireState(spec.verified === true && fingerprint(spec) === run.plan);
    return spec;
  }
  function queue(key: string) {
    try {
      const installation = structuredClone(load().agentExecution);
      requireState(installation);
      const spec = structuredClone(host.work(key));
      const { mode, previous, steps, model, role, runtime, task, head, checkpoint, notBefore } = spec;
      requireState([key, model, role, runtime, task, head, checkpoint].every(valid) && spec.verified === true &&
        ["initial", "child", "resume", "restore", "retry"].includes(mode) &&
        (mode === "initial" ? previous === undefined : valid(previous!)) &&
        (notBefore === undefined || Number.isSafeInteger(notBefore) && notBefore >= 0) &&
        steps.length && steps.length <= 128 && steps.every(s => valid(s.step) && valid(s.key)) &&
        new Set(steps.map(s => s.step)).size === steps.length && new Set(steps.map(s => s.key)).size === steps.length);
      const id = runKey(key), existing = loadRun(cfg, id);
      if (existing) return existing.plan === fingerprint(spec) && !interruption(cfg, existing);
      const prior = previous && find(previous);
      const facts = steps.map(s => structuredClone(host.lookup(s.key))), r = facts[0].record;
      const session = sessionKey(r.session), grant = registration(cfg, session);
      requireState(grant && (!r.initiator.user || grant.owner.toLowerCase() === r.initiator.user.toLowerCase()));
      // A replacement mandate may start its own work. It cannot take
      // ownership of an old job, even for the same service and trigger.
      const mandate = spec.job && resolveMandate(installation.mandates, spec.job, host.now());
      requireState(!spec.job || mandate);
      const run: Run = {
        id, mode, session, at: host.now(), attempt: fingerprint(r.attempt),
        item: executionItem(r.repo, r.issue), repo: fingerprint(r.repo), project: fingerprint(r.project),
        principal: fingerprint([r.initiator, r.service, r.project, installation.deployment, installation.target, mandate ?? null]),
        registration: fingerprint(grant), correlation: fingerprint(r.correlation),
        authority: { actor: fingerprint(r.initiator), service: fingerprint(r.service),
          projects: linkedProjects(cfg, r.repo, r.project), ...(mandate && { mandate: fingerprint(mandate) }) },
        plan: fingerprint(spec), checkpoint: fingerprint({ role, runtime, model, task, head, checkpoint }),
        ...(prior && { previous: prior.id }), limits: facts.flatMap(f => f.limits.map(pin)), steps: [],
      };
      if (prior) {
        requireState(prior.principal === run.principal && prior.item === run.item &&
          prior.correlation === run.correlation && prior.attempt !== run.attempt &&
          !prior.steps.some(s => uncertain(ledger.read(s.effect)?.state)));
        if (mode === "retry") {
          requireState(!grant.parent && prior.session !== session &&
            !lineage(cfg, prior).some(r => r.mode === "child"));
        } else {
          requireState(!interruption(cfg, prior));
          if (mode === "child") requireState(session !== prior.session && grant.parent === prior.session);
          else requireState(session === prior.session && prior.checkpoint === run.checkpoint);
        }
      } else requireState(!grant.parent);
      const inherited = lineage(cfg, run).flatMap(row => row.limits);
      for (const [i, s] of steps.entries()) {
        const original = facts[i].record;
        requireState(original.session === r.session && original.attempt === r.attempt &&
          original.correlation === r.correlation && original.repo === r.repo && original.issue === r.issue &&
          original.project === r.project && original.service === r.service &&
          fingerprint(original.initiator) === fingerprint(r.initiator) && (!original.model || original.model === model) &&
          within(inherited, original));
        const effect = fingerprint(["effect/v1", run.item, run.correlation, s.step]);
        const old = prior && prior.steps[i];
        if (prior && mode !== "child") requireState(old && old.effect === effect && old.route === s.route);
        // A confirmed prefix is already at the receiver. Never ask for fresh
        // authority to repeat it or consume another review for that step.
        const entry = ledger.read(effect);
        if (finished(entry?.state)) {
          requireState(old && old.effect === effect && mode !== "child");
          run.steps.push(old);
          continue;
        }
        requireState(!entry || old && old.effect === effect && mode !== "child" && !uncertain(entry.state));
        const request = fingerprint(original.request);
        requireState(!prior || !prior.steps.some(p => p.request === request));
        const execution: Guard = {
          check(k, current, f, basis, approval) {
            if (s.key !== k || current.dataDir !== cfg.dataDir || fingerprint(structuredClone(f)) !== fingerprint(facts[i])) return false;
            run.steps.push({ effect, request, route: s.route, operation: original.operation, basis, ...(approval && { approval }) });
            return true;
          },
          claim: () => false, recorded: async () => { throw Error("Inspection only"); },
        };
        const agent = recordingAgent({ ...host, load, execution }, [s], spec.job);
        requireState(agent.ready && run.steps.length === i + 1);
      }
      requireState(new Set(run.steps.map(s => s.request)).size === steps.length &&
        (!prior || mode === "child" || prior.steps.length === steps.length));
      specFor(key, run);
      saveRun(cfg, run);
      return !interruption(cfg, run);
    } catch { return false; }
  }

  function prepare(key: string, run: Run, index: number, mode: "preview" | "recheck" | "dispatch" = "preview") {
    const spec = specFor(key, run), s = spec.steps[index], step = run.steps[index];
    let claim: EffectClaim | undefined, sent = false;
    const execution: Guard = {
      reference: { run: run.id, effect: step.effect, binding: step.basis, attempt: run.attempt,
        ...(run.previous && { parent: run.previous }) },
      check(k, fresh, f, basis, approval, grant) {
        specFor(key, run);
        if (k !== s.key || step.basis !== basis || approval !== step.approval ||
            fresh.dataDir !== cfg.dataDir || interruption(fresh, run) ||
            !within(lineage(fresh, run).flatMap(row => row.limits), f.record)) return false;
        if (approval) {
          if (!grant && hasReviewed(cfg, approval)) return false;
          if (grant && mode !== "preview") markReviewed(cfg, step);
        }
        if (claim) {
          const entry = ledger.read(step.effect);
          if (entry?.state !== "in-flight" || fingerprint(entry.claim) !== fingerprint(claim)) return false;
        }
        return true;
      },
      claim(k, request) {
        const at = host.now();
        if (mode !== "dispatch" || claim || s.key !== k || step.request !== request || interruption(load(), run) ||
            at < (specFor(key, run).notBefore ?? 0)) return false;
        const candidate = { effect: step.effect, request, attempt: run.attempt, binding: step.basis, at };
        if (!ledger.claim(candidate)) return false;
        claim = candidate;
        return true;
      },
      async recorded(k) {
        requireState(claim && k === s.key);
        sent = true;
        const watch = watchRun(cfg, run);
        try {
          if (interruption(cfg, run)) throw Error("Interrupted");
          await host.recorded?.({ ...claim }, watch.signal);
        } finally { watch.release(); }
      },
    };
    const agent = recordingAgent({ ...host, load, execution }, [s], spec.job);
    if (!agent.ready) {
      if (mode !== "preview") blockRun(cfg, run, holdReason(agent.reason), host.now());
      return;
    }
    return {
      reviews: agent.reviews,
      async dispatch() {
        const result = await agent.dispatch(s.key);
        if (claim) {
          const outcome = "outcome" in result && (result.outcome === "changed" || result.outcome === "observed")
            ? result.outcome : sent ? "unknown" : "stopped";
          ledger.finish(claim, outcome, host.now());
        }
        if (result.status === "deny" && !sent && !result.reasons.includes("claimed"))
          blockRun(cfg, run, holdReason(result.reasons[0]), host.now());
      },
    };
  }
  function pending(run: Run) {
    return run.steps.findIndex(s => !finished(ledger.read(s.effect)?.state));
  }
  function inspect(key: string) {
    const run = find(key);
    if (interruption(cfg, run)) return recordHolds(cfg, run);
    try {
      specFor(key, run);
      for (const [index, step] of run.steps.entries()) {
        if (finished(ledger.read(step.effect)?.state)) continue;
        if (!prepare(key, run, index, "recheck")) break;
      }
    } catch { blockRun(cfg, run, "checkpoint", host.now()); }
  }
  // Run on adoption, expiry, withdrawal and each scheduler sweep. The feed
  // changes the order only. Missed notifications cannot extend authority.
  function recheck() {
    const keys = [...new Set(host.queued())], priority = new Set<string>();
    const current = adoption(load, { now: host.now });
    const hints = new Map<string, ReturnType<typeof current.rechecks>>();
    for (const key of keys) {
      try {
        const { project, repo } = host.lookup(host.work(key).steps[0].key).record;
        if (!hints.has(project)) hints.set(project, current.rechecks(project));
        if (hints.get(project)!.some(h => h.repo === repo && h.queueRef === fingerprint(key))) priority.add(key);
      } catch { /* Missing hints never suppress the full scan. */ }
    }
    for (const key of new Set([...priority, ...keys])) {
      try { inspect(key); } catch { /* A missing or unreadable run cannot dispatch. */ }
    }
  }
  function status(key: string) { return viewRun(cfg, find(key), ledger); }
  function reviews(key: string) {
    const run = find(key), index = pending(run);
    if (index >= 0 && !interruption(cfg, run) && !uncertain(status(key).status)) return prepare(key, run, index)?.reviews;
  }
  async function dispatch(key: string) {
    const run = find(key);
    try {
      const index = pending(run);
      if (index < 0 || interruption(cfg, run) || uncertain(status(key).status)) return status(key);
      // Restoring only local run files cannot erase an independently
      // witnessed cancellation or revocation, even after receipt deletion.
      if (lineage(cfg, run).some(r => witnessedHold(cfg, r))) {
        blockRun(cfg, run, "unavailable", host.now());
        return status(key);
      }
      const spec = specFor(key, run);
      const agent = prepare(key, run, index, "dispatch");
      if (agent && host.now() >= (spec.notBefore ?? 0)) await agent.dispatch();
    } catch { blockRun(cfg, run, "checkpoint", host.now()); }
    return status(key);
  }
  // Operator-only read of the destination. No caller-supplied result, grant,
  // reset or send. Credentials, claims and raw history never reach My Work.
  async function investigate(key: string) {
    const run = find(key);
    for (const step of run.steps) {
      const entry = ledger.read(step.effect);
      if (entry?.state !== "unknown" || entry.claim.binding !== step.basis) continue;
      try {
        const proof = await host.observe?.({ ...entry.claim });
        const at = host.now();
        if (proof && proof.at <= at) ledger.observe(entry.claim, proof,
          () => observationReceipt(load(), run, step, entry.claim, proof, at));
      } catch { /* No trustworthy resolution. Leave the claim closed. */ }
    }
    return status(key);
  }
  function revoke(key: string) { blockRun(cfg, find(key), "revoked", host.now()); }
  const adapter = { root: resolve(cfg.dataDir), queue, recheck, status, dispatch, reviews, revoke, investigate };
  adapters.add(new WeakRef(adapter));
  return adapter;
}
