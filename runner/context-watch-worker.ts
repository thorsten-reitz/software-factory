// Only the runner consumes confirmed requests and advances canonical heads.
// The host checks the current catalogue, map, GitHub identity and authority.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { WatchObservation } from "./context-watch.ts";
import { watchStore, type WatchRequest, type WatchState } from "./context-watch-store.ts";
import { fingerprint } from "./security-action-storage.ts";

export type WatchHost = {
  authorise(req: WatchRequest, state: WatchState | undefined): Promise<WatchObservation | undefined>;
  poll(sourceId: string, state: WatchState): Promise<WatchObservation | undefined>;
};

const interval = 5 * 60 * 1000;
const sha = (commit: string) => typeof commit === "string" && /^[a-f0-9]{40}$/.test(commit);

function eligible(r: WatchRequest, state: WatchState | undefined, now: number) {
  if (r.base !== (state?.version ?? 0) || !Number.isSafeInteger(r.expires) || r.expires <= now) return false;
  if (!state || state.removed) return r.action === "add" && state?.binding !== r.binding;
  if (r.action === "change") return state.binding !== r.binding;
  if (r.binding !== state.binding || fingerprint(r.target) !== fingerprint(state.target)) return false;
  return r.action === "remove" || (state.paused ? r.action === "resume" : r.action === "pause" || r.action === "refresh");
}

function observe(before: WatchState, observation: WatchObservation, at: number, automatic: boolean) {
  const next = { ...before, attemptedAt: at };
  if (observation.status !== "ok") next.health = observation.status;
  else if (!sha(observation.commit)) next.health = "failed";
  else {
    const { commit } = observation;
    const changed = before.commit !== commit;
    next.health = changed || (automatic && before.health === "updated") ? "updated" : "current";
    if (changed && before.commit)
      next.history = [before.commit, ...before.history.filter(c => c !== commit)].slice(0, 32);
    next.commit = commit;
    next.checkedAt = at;
  }
  // Routine heartbeats update the timestamp without staling an open preview.
  if (!automatic || next.commit !== before.commit || next.health !== before.health) next.version++;
  return next;
}

function apply(req: WatchRequest, before: WatchState | undefined, result: WatchObservation | undefined,
               at: number): Omit<WatchState, "last"> | undefined {
  if (!result || !eligible(req, before, at)) return;
  const { action, sourceId, target, binding, base } = req;
  if (action === "refresh" && before) return observe(before, result, at, false);
  if (result.status !== "ok" || !sha(result.commit)) return;
  if (action === "remove" && before)
    return { ...before, version: base + 1, removed: true, paused: true, history: [], commit: undefined, checkedAt: undefined };
  if (action === "pause" && before) return { ...before, version: base + 1, paused: true };
  if (result.commit !== req.commit) return;
  if (action === "resume" && before)
    return { ...observe(before, result, at, false), paused: false };
  return { sourceId, instance: req.id, target, binding, version: base + 1, paused: false, removed: false,
    commit: result.commit, checkedAt: at, attemptedAt: at, health: "current", history: [] };
}

async function tick(cfg: Config, id: string, host: WatchHost, now: () => number) {
  const store = watchStore(cfg, id), before = store.read(), req = store.pending();
  if (req) {
    let result;
    if (req.sourceId === id && eligible(req, before, now()))
      result = await host.authorise(structuredClone(req), structuredClone(before)).catch(() => undefined);
    const at = now(), next = apply(req, before, result, at);
    store.settle(before, req, next ?? before, {
      id: req.id, actor: req.actor, action: req.action, revision: req.revision, binding: req.binding,
      digest: fingerprint(req), at,
      status: next ? "applied" : "rejected",
    });
  } else if (before && !before.removed && !before.paused && now() >= before.attemptedAt + interval) {
    const poll = await host.poll(id, structuredClone(before)).catch(() => ({ status: "failed" as const }));
    store.settle(before, undefined, observe(before, poll ?? { status: "revoked" }, now(), true), before.last);
  }
}

export async function tickWatches(cfg: Config, host: WatchHost, now?: number) {
  const ids = Object.keys(cfg.contextSources ?? {});
  if (!ids.length || lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
  const clock = () => now ?? Date.now();
  for (let i = 0; i < ids.length; i += 4) {
    await Promise.all(ids.slice(i, i + 4).map(async id => {
      try { await tick(cfg, id, host, clock); }
      catch { /* A contended or unreadable watch cannot block unrelated sources or work. */ }
    }));
  }
}
