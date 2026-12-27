// The browser receives a projection and can append an intent. Only the host
// scheduler has the adapter, retained session identities and execution hooks.
import type { DocumentIdentity } from "../admin/workspace-document-store.ts";
import type { Config } from "./config.ts";
import type { ExecutionHost } from "./execution-runner.ts";
import { continuationSlots, type ContinuationIntent, type ContinuationSettings } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { workbenchScope, type Target } from "./workbench-execution.ts";

type Settings = ContinuationSettings;
type Choice = { action: "resume" | "retry"; settings: Settings };
type Inspection = {
  // The host binds current permissions, execution policy, retained state and
  // worktree. Only explicitly released text belongs in this read interface.
  binding: string; settings: Settings; options: Settings[]; reasons: string[];
  checkpoint: { state: string; at?: string };
  observed: { head?: string; dirty?: boolean; last?: string };
  outstanding: string; statement?: string; handover?: string;
  handoverSource?: { name: string; revision: string };
  sessions: {
    id: string; retryOf?: string; phase: string; status: string; settings: Settings;
    attempts: { sequence: number; outcome: string; startedAt: string; endedAt?: string }[];
  }[];
};
export type ContinuationAdapter = {
  inspect(): Inspection;
  apply(choice: Choice, request: string, handover: string | undefined, verify: () => void): Promise<void>;
  result(request: string): boolean;
};
export type ContinuationCatalogue = ReturnType<typeof workbenchContinuation>["catalogue"];

const settings = ({ driver, provider, model, effort }: Settings) => ({ driver, provider, model, effort });
const holds = new Set(["checkpoint", "worktree", "policy", "permission", "source", "settings", "outstanding", "unavailable"]);
const reason = (value: string) => holds.has(value) ? value : "unavailable";

export function workbenchContinuation(host: ExecutionHost, key: string, target: Target, adapter: ContinuationAdapter) {
  const cfg = host.load(), spec = structuredClone(host.work(key));
  if (spec.runtime !== "recording" || spec.job || !spec.steps.length) throw Error("Unsupported continuation");
  const { record: first, root } = structuredClone(host.lookup(spec.steps[0].key));
  const { actor, item, matches, currentDraft } = workbenchScope(host, first, target);
  const id = fingerprint(["workbench-continuation/v1", first.session, first.attempt]);
  const slots = continuationSlots(cfg, id);
  const actorKey = fingerprint(actor.toLowerCase());
  const original = fingerprint([first, root, spec, cfg.agentExecution, item]);
  let running = false;

  function inspect() {
    const fresh = host.load();
    if (!matches(fresh, actor, first.binding, item)) throw Error("Grant unavailable");
    const current = host.work(key);
    const reasons = new Set<string>();
    const input = host.lookup(current.steps[0].key);
    if (!current.verified || fingerprint([input.record, input.root, current, fresh.agentExecution, item]) !== original)
      reasons.add("settings");
    if (!host.visible(actor, root)) reasons.add("permission");
    if (!target.current()) reasons.add("source");
    let draft: string | undefined;
    if (!reasons.size) {
      try { draft = currentDraft(); }
      catch { reasons.add("permission"); }
    }
    const info = adapter.inspect();
    for (const r of info.reasons) reasons.add(reason(r));
    if (info.checkpoint.state !== "current") reasons.add("checkpoint");
    const visible = [...reasons].every(r => r === "checkpoint" || r === "worktree" || r === "settings");
    const source = fingerprint([item, first.binding, first.sourceRevision, info.handoverSource, info.binding]);
    const base = fingerprint([id, actorKey, original, draft, source, info]);
    const ready = !!draft && [...reasons].every(r => r === "checkpoint");
    const options = ready ? info.options.map(value => ({ ...settings(value), id: fingerprint([base, settings(value)]) })) : [];
    const handover = ready && info.handover && info.handoverSource && info.handover.length <= 4000
      ? { preview: info.handover, name: info.handoverSource.name, sourceRevision: info.handoverSource.revision } : undefined;

    // Never forward an adapter object, native identifiers, a hidden parent
    // link or arbitrary attempt fields to the workspace.
    const ids = new Map(info.sessions.map(s => [s.id, fingerprint([item, first.binding, actorKey, s.id])]));
    const sessions = visible ? info.sessions.map(s => ({
      id: ids.get(s.id), phase: s.phase, status: s.status, settings: settings(s.settings),
      ...(s.retryOf && ids.has(s.retryOf) && { retryOf: ids.get(s.retryOf) }),
      attempts: s.attempts.map(({ sequence, outcome, startedAt, endedAt }) => ({ sequence, outcome, startedAt, endedAt })),
    })) : [];
    const { state, at } = info.checkpoint, { head, dirty, last } = info.observed;
    return { draft, source, base, reasons: [...reasons], options, handover, sessions,
      canResume: ready && !reasons.size && state === "current" && !!at, canRetry: ready && !!options.length,
      ...(visible && { settings: settings(info.settings), checkpoint: { state, at }, observed: { head, dirty, last },
        statement: info.statement, outstanding: info.outstanding }) };
  }

  function catalogue(config: Config, reader: string, revision: string, identity: DocumentIdentity) {
    if (!matches(config, reader, revision, identity)) return;
    const intent = slots.read();
    if (intent && intent.actor !== actorKey) return;
    const row = inspect();
    const declined = slots.declined();
    let status: "blocked" | "unknown" | "requested" | "resumed" | "retried" | undefined;
    if (intent) {
      if (declined) status = "blocked";
      else if (slots.settled() === intent.request && row.settings && adapter.result(intent.request))
        status = intent.action === "resume" ? "resumed" : "retried";
      else status = slots.claimed() && !running ? "unknown" : "requested";
    }
    return { id, intent, status, declined: declined?.reason, ...row };
  }

  function verify(intent: ContinuationIntent) {
    const row = inspect();
    const allowed = intent.action === "resume"
      ? row.canResume && row.settings && fingerprint(row.settings) === fingerprint(intent.settings)
      : row.canRetry && row.options.some(opt => fingerprint(settings(opt)) === fingerprint(intent.settings));
    if (!allowed || intent.actor !== actorKey || intent.base !== row.base || intent.draft !== row.draft ||
        intent.source !== row.source || (intent.transfer && (!row.handover || intent.material !== fingerprint(row.handover))))
      throw Error("Continuation changed");
    return intent.transfer ? row.handover!.preview : undefined;
  }

  async function tick() {
    if (running) return;
    const intent = slots.read();
    if (!intent || slots.declined() || slots.settled()) return;
    running = true;
    try {
      if (!slots.claimed() && slots.claim()) {
        let handover: string | undefined;
        try { handover = verify(intent); }
        catch { slots.decline("checkpoint", host.now()); return; }
        const { action, settings } = intent;
        try {
          await adapter.apply({ action, settings }, intent.request, handover, () => { verify(intent); });
        } catch { /* A lost reply is not evidence that the attempt failed. */ }
      }
      // Never re-submit a picked-up request. A restarted host may reconcile
      // the exact attempt from durable evidence, even after a lost reply.
      if (adapter.result(intent.request)) slots.settle(intent.request);
    } finally { running = false; }
  }
  return { catalogue, tick };
}
