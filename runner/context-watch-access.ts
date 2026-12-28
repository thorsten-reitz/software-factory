// Common Context authority is independent of runner enrolment. Resolve
// project restrictions from the complete map, including projects hidden
// from this login. Never rely on a previously projected list.
import { createHmac, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { membershipsFor, permittedRepositories, repositoryProjects } from "../admin/workspace-map.ts";
import { activeWorkspace, contextGenerations } from "../admin/workspace-store.ts";
import { currentConfig, type Config } from "./config.ts";
import { checkContextSources, listed, validWatchTarget, type WatchReader, type WatchTarget } from "./context-watch.ts";
import { githubWatchReader } from "./context-watch-github.ts";
import type { WatchRequest, WatchState } from "./context-watch-store.ts";
import { tickWatches, type WatchHost } from "./context-watch-worker.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";

export function watchScope(cfg: Config, id: string, login?: string) {
  if (!cfg.admin?.workspace?.enabled || !cfg.contextSources || !Object.hasOwn(cfg.contextSources, id) ||
      lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
  checkContextSources(cfg);
  const source = cfg.contextSources[id];
  const { map, revision } = activeWorkspace(cfg);
  if (map.organisation.id !== source.organisation) return;
  const scope = source.offering ? map.offerings.find(o => o.id === source.offering) : map.organisation;
  if (!scope) return;
  const generation = contextGenerations(cfg, revision).get(scope.id);
  if (!generation) return;
  const shared = cfg.repos.some(r => r.toLowerCase() === source.repo.toLowerCase());
  const projects = repositoryProjects(map, source.repo);
  if (shared && !projects.length) return;
  const admin = !!login && listed(source.maintainers, login);
  const read = !!login && listed(source.readers, login);
  const grant = login && shared ? permittedRepositories(map, login, cfg.repos)
    .find(r => r.repo.toLowerCase() === source.repo.toLowerCase()) : undefined;
  if (login !== undefined && ((!admin && !read) || shared && !grant)) return;
  const propose = !!login && read && listed(source.proposers, login) && (!shared || !!grant?.answer);
  const catalogue = fingerprint([id, source, generation]);
  return { source, scope, revision, generation, admin, read, propose, catalogue, shared,
    binding: (target: WatchTarget, instance: string) => fingerprint([catalogue, target, instance]),
    links: login ? membershipsFor(map, login).filter(p => source.offering ?
      p.offerings.some(o => o.id === scope.id) : true).map(p => p.name) : [] };
}
export type WatchScope = NonNullable<ReturnType<typeof watchScope>>;

export function boundWatch(scope: WatchScope, state: WatchState) {
  return !state.removed && validWatchTarget(scope.source, state.target) &&
    scope.binding(state.target, state.instance) === state.binding;
}

export function watchSignature(secret: string, purpose: string, fields: unknown) {
  return createHmac("sha256", secret).update(canonicalJSON(["context-watch/v1", purpose, fields])).digest("hex");
}

export function matchesSignature(actual: string, expected: string) {
  return typeof actual === "string" && /^[0-9a-f]{64}$/.test(actual) &&
    timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

function watchSecret(cfg: Config) {
  const secret = readFileSync(join(cfg.dataDir, "admin", "secret"), "utf8").trim();
  if (secret.length < 32) throw Error("Unavailable");
  return secret;
}

export function signedReview(cfg: Config, scope: WatchScope, request: Omit<WatchRequest, "confirmation">) {
  return watchSignature(watchSecret(cfg), "request", [scope.catalogue, request]);
}

export function applicable(scope: WatchScope, state: WatchState | undefined, request: Omit<WatchRequest, "confirmation">) {
  const { action, base, binding, target, revision, id } = request;
  if (!scope.admin || scope.revision !== revision || base !== (state?.version ?? 0)) return false;
  if (action === "add" || action === "change") {
    if ((action === "add") !== (!state || state.removed)) return false;
    if (state && boundWatch(scope, state) && fingerprint(target) === fingerprint(state.target)) return false;
    return validWatchTarget(scope.source, target) && binding === scope.binding(target, id);
  }
  if (!state || state.removed || state.binding !== binding || fingerprint(state.target) !== fingerprint(target)) return false;
  return action === "remove" || (boundWatch(scope, state) &&
    (state.paused ? action === "resume" : action === "pause" || action === "refresh"));
}

// Reopen the map and catalogue after asynchronous reads. An OAuth identity
// or an App installation is never by itself a grant to this source.
export function stillCurrent(cfg: Config, id: string, scope: WatchScope, actor?: string) {
  const next = watchScope(currentConfig(cfg), id, actor);
  return next?.revision === scope.revision && next.catalogue === scope.catalogue;
}

export function watchHost(cfg: Config, reader: WatchReader): WatchHost {
  return {
    async authorise(req, state) {
      const { confirmation, ...fields } = req;
      const { sourceId, actor, target, action } = req;
      const live = currentConfig(cfg), scope = watchScope(live, sourceId, actor);
      if (!scope || !applicable(scope, state, fields) || !matchesSignature(confirmation, signedReview(live, scope, fields))) return;
      const permission = await reader.permission(scope.source, actor);
      if (permission !== "read" && permission !== "write" || !stillCurrent(cfg, sourceId, scope, actor)) return;
      if (action === "pause" || action === "remove") return { status: "ok", commit: state!.commit! };
      const observed = await reader.observe(scope.source, target);
      const final = await reader.permission(scope.source, actor);
      if ((final === "read" || final === "write") && stillCurrent(cfg, sourceId, scope, actor)) return observed;
    },
    async poll(id, state) {
      const scope = watchScope(currentConfig(cfg), id);
      if (!scope || !boundWatch(scope, state)) return;
      const outcome = await reader.observe(scope.source, state.target);
      if (stillCurrent(cfg, id, scope)) return outcome;
    },
  };
}

export async function pollContextSources(snapshot: Config) {
  const cfg = currentConfig(snapshot);
  if (!cfg.admin?.workspace?.enabled || !cfg.contextSources || cfg.agentExecution?.deployment === "test") return;
  checkContextSources(cfg);
  await tickWatches(cfg, watchHost(cfg, githubWatchReader(cfg)));
}
