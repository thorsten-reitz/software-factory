// Owner intents share the private, rollback-detecting session journal. Only
// the runner can act on them. A choice never supplies settings or prompt bytes.
import { randomUUID } from "node:crypto";
import { uuid } from "../admin/workspace-contribution-store.ts";
import type { Config } from "./config.ts";
import type { ContinuationSettings } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Change, Offer, Update } from "./workbench-conversation.ts";
import type { SessionOperation } from "./workbench-session.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Kind = "source" | "model" | "provider" | "tool" | "destination";
type Limit = { kind: Kind; label: string; id: string };
export type Route = {
  id: string; settings: ContinuationSettings; authority: string; destination: string; audience: string;
  // A peer is a separate registration. Only display facts and its pickup
  // generation cross the read-only bridge, never an account grant.
  pickup?: string; billing?: Offer["billing"]; actions?: Offer["actions"];
};
export type Recovery = {
  pickup?: string;
  resources: { id: string; label: string; identity: string }[]; tools: string[];
  routes: Route[];
  verify: (key: string, row: Update, cuts: string[]) => boolean;
  release: (change: Change, route: Route, from: Route) => boolean;
  now: () => number;
};
export type Control = { requestId: string; reference: string } & (
  { action: "stop" | "resume" } | { action: "restrict"; limit: string } |
  { action: "retry"; settings: string; transfer: boolean });
export type Retry = {
  pickup?: string; targetPickup?: string;
  route: string; parent: string; requestId: string; transfer: boolean; material?: string; sources: string[];
};
type Intent = {
  actor: string; at: number; stopped?: boolean; cuts: string[]; last: string;
  resume?: { checkpoint: string; version: number }; retry?: Retry;
};
const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function controlCommand(raw: unknown): raw is Control {
  const c = raw as Control;
  if (!c || typeof c !== "object" || !uuid(c.requestId) || !digest(c.reference)) return false;
  const n = Object.keys(c).length;
  if (c.action === "restrict") return n === 4 && digest(c.limit);
  if (c.action === "retry") return n === 5 && digest(c.settings) && typeof c.transfer === "boolean";
  return n === 3 && (c.action === "stop" || c.action === "resume");
}

const cut = (kind: Kind, key: unknown) => fingerprint(["workbench-cut/v1", kind, key]);
export function options(recovery: Recovery, route: Route) {
  const { provider, model } = route.settings;
  const result: Limit[] = [];
  const add = (kind: Kind, key: unknown, label: string) => result.push({ kind, id: cut(kind, key), label });
  for (const resource of recovery.resources) add("source", resource.identity, resource.label);
  for (const tool of recovery.tools) add("tool", tool, tool);
  add("model", [provider, model], provider + "/" + model);
  add("provider", provider, provider);
  add("destination", route.destination, route.destination);
  return result;
}

export function restricted(recovery: Recovery, cuts: string[], operation: SessionOperation) {
  const excluded = (kind: Kind, key: unknown) => cuts.includes(cut(kind, key));
  for (const id of operation.sources) {
    const source = recovery.resources.find(resource => resource.id === id);
    if (!source || excluded("source", source.identity)) return true;
  }
  return operation.operation === "model" ?
    excluded("provider", operation.provider) || excluded("model", [operation.provider, operation.model]) ||
      excluded("destination", operation.destination) : excluded("tool", operation.operation);
}

// Fresh retries have an independent registration and no implicit inputs.
// Rebuild the only transferable material from the approved saved selection.
export function handover(change: Change) {
  const de = change.lang === "de";
  const prompt = change.action === "ask" ?
    de ? "Erkläre die Auswahl mit Quellen." : "Explain the selection with citations." :
    de ? "Schlage Änderungen für die Auswahl mit Quellen vor." : "Suggest changes to the selection with citations.";
  return { ...change, prompt };
}
const preview = (change: Change) => change.prompt + "\n\n" + change.selection;
export const controls = (cfg: Config, id: string) =>
  sessionStore<Intent>(cfg, fingerprint(["conversation-controls/v1", id]));

export type Objective = {
  id: string; key: string; change: Change; route: Route; retry?: Retry; depth: number;
  from?: Route;
  ancestors: string[];
  saved?: { version: number; value: Update };
};
export function ownerControls(cfg: Config, actor: string, recovery: Recovery, current: Objective) {
  const { id, key, change, route, saved, depth } = current;
  const journal = controls(cfg, id), entry = journal.read(), intent = entry?.value;
  const binding = fingerprint(actor.toLowerCase());
  if (intent && intent.actor !== binding) throw Error("Control owner changed");
  const value = saved?.value;
  const cuts = [...current.retry?.sources ?? [], ...intent?.cuts ?? []];
  const available = options(recovery, route);
  const restrictions = available.filter(row => cuts.includes(row.id));
  const stopped = !!intent?.stopped;
  const resuming = intent?.resume && intent.resume.version === saved?.version &&
    intent.resume.checkpoint === value?.checkpoint && value?.status === "interrupted";
  const active = !value || value.status === "running";
  const paused = value?.status === "review" || value?.status === "interrupted";
  const changed = !current.retry && route.id !== recovery.routes[0].id;
  const status = stopped && !value || value?.status === "stopped" && !value.reference ? "cancelled" :
    stopped && active ? "stopping" : stopped && (paused || value?.status === "ready") ? "stopped" :
    changed && active ? "stale" : resuming && !changed && !stopped ? "running" : value?.status ?? "running";
  // A stop follows an in-flight request across progress reports. Continuation
  // choices, in contrast, bind one precise journal version and checkpoint.
  const reference = fingerprint([id, route.id, entry?.version, active ? "active" : saved?.version, value?.checkpoint]);
  const canStop = !stopped && (active || paused);
  const limits = canStop ? available.filter(row => !cuts.includes(row.id)) : [];
  const intact = () => !!value?.reference && !!value.session && recovery.verify(key, value, cuts);

  function project() {
    const canResume = status === "interrupted" && !changed && !!value?.checkpoint && intact();
    const retryable = depth < 8 && value?.reference && ["interrupted", "restricted", "stopped"].includes(status);
    const retry = retryable ? recovery.routes.map(r => {
      const next = handover(change);
      const context = recovery.release(next, r, route) ? preview(next) : undefined;
      return { id: r.id, ...r.settings, context, reference: fingerprint([reference, r, context]) };
    }) : [];
    return { requestId: change.requestId, reference, status, canStop, canResume, limits, retry,
      restrictions: restrictions.map(row => row.label), attempt: value?.attempt ?? 0,
      parent: current.retry?.parent, settings: route.settings, receipt: value?.reference,
      checkpoint: value?.checkpoint, steps: value?.steps ?? [],
      reason: status === "stale" ? "changed" : stopped && status !== "uncertain" ? "cancelled" :
        status === "interrupted" ? canResume ? "checkpoint" : "changed" : value?.reason };
  }

  function request(command: Control) {
    if (command.requestId !== change.requestId) return false;
    const last = fingerprint(command);
    if (intent?.last === last) return true;
    if (intent?.retry) return false;
    const next: Intent = { cuts: [], ...intent, actor: binding, last, at: recovery.now() };
    if (command.action === "retry") {
      const option = project().retry.find(r => r.id === command.settings && r.reference === command.reference);
      if (!option || command.transfer && !option.context) return false;
      const target = recovery.routes.find(r => r.id === option.id)!;
      next.retry = { parent: value!.reference!, route: option.id, transfer: command.transfer,
        ...(recovery.pickup && { pickup: recovery.pickup }),
        ...(target.pickup && { targetPickup: target.pickup }),
        requestId: randomUUID(), sources: restrictions.filter(r => r.kind === "source").map(r => r.id),
        ...(command.transfer && { material: fingerprint(handover(change)) }) };
    } else {
      if (command.reference !== reference || !canStop) return false;
      if (command.action === "stop") next.stopped = true;
      else if (command.action === "restrict") {
        if (!limits.some(row => row.id === command.limit)) return false;
        next.cuts = [...next.cuts, command.limit];
      } else {
        if (!project().canResume) return false;
        next.resume = { version: saved!.version, checkpoint: value!.checkpoint! };
      }
    }
    return journal.append(entry?.version ?? 0, next, next.at);
  }
  return { project, request, stopped, cuts, resuming, changed };
}
