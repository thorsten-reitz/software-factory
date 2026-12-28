// Scoped, request-only Common Context endpoint. Nothing here enrols a
// repository, writes content or advances a watch.
import { randomUUID } from "node:crypto";
import type { Config } from "../runner/config.ts";
import { checkContextSources, validWatchTarget, type WatchAction, type WatchReader } from "../runner/context-watch.ts";
import {
  applicable, boundWatch, matchesSignature, signedReview, watchScope, type WatchScope,
} from "../runner/context-watch-access.ts";
import { githubWatchReader } from "../runner/context-watch-github.ts";
import { watchedPassage } from "../runner/context-watch-passage.ts";
import { watchStore, type WatchRequest, type WatchState } from "../runner/context-watch-store.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceShellAccess } from "./workspace-access.ts";
import { activeWorkspace } from "./workspace-store.ts";

const fail = (status: number, error: string) => ({ status, body: { error } });
const invalid = fail(400, "invalid"), denied = fail(403, "denied"), hidden = fail(404, "not-found");
const stale = fail(412, "stale"), unavailable = fail(503, "unavailable");
const operations = ["add", "change", "pause", "resume", "remove", "refresh"];
const versionOf = (scope: WatchScope, state?: WatchState) =>
  fingerprint([scope.catalogue, state?.version, state?.binding, state?.commit]);
const fields = (v: unknown, keys: string[]): v is Record<string, string> =>
  !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
  Object.entries(v).every(([k, x]) => keys.includes(k) && typeof x === "string");

function status(cfg: Config, id: string, login: string, scope: WatchScope,
    permission: Awaited<ReturnType<WatchReader["permission"]>>) {
  const { admin, source } = scope;
  if (permission === "denied" || permission === "failed") {
    // A maintainer already knows there is a reviewed slot. Do not disclose
    // a repository, path, label, binding, revision or count to a former reader.
    if (!admin) return;
    return { repo: "", health: permission === "failed" ? "failed" : "revoked" };
  }
  const store = watchStore(cfg, id), state = store.read(), last = store.last();
  const pending = admin && !!store.pending();
  const base = { id, version: versionOf(scope, state), repo: source.repo,
    branches: admin ? source.branches : [], prefix: admin ? source.root ?? "" : "",
    admin, read: scope.read, propose: scope.propose && permission === "write", pending,
    rejected: admin && last?.actor === login && last.status === "rejected" && !pending };
  if (!state || state.removed) return admin ? { ...base, health: "unconfigured" } : undefined;
  if (!boundWatch(scope, state)) return admin ?
    { ...base, branch: source.branches[0], root: base.prefix, health: "revoked", read: false, propose: false } : undefined;
  const { binding, paused, health, checkedAt, commit, target, history } = state;
  return { ...base, binding, ...target, paused, health, checkedAt, commit, previous: history[0] };
}

export async function watchRequest(load: () => Config, req: Request, secret: (cfg: Config) => string, adapter?: WatchReader) {
  try {
    const post = req.method === "POST";
    if ((!post && req.method !== "GET") || new URL(req.url).search) return invalid;
    const body = post ? await readWorkspaceJson(req, 8192).catch(() => undefined) : undefined;
    const cfg = load(), member = workspaceShellAccess(cfg, req);
    if (!member) return denied;
    const { login, revision } = member;
    const key = secret(cfg), csrf = key + "/workspace/watches/v1/" + revision;
    if (post && !postAllowed(cfg, req, csrf, login)) return denied;
    checkContextSources(cfg);
    const snapshot = (c: Config) => fingerprint([c.contextSources, c.repos, c.policySources, c.githubApps,
      c.agentExecution?.deployment, c.admin?.domain, c.infisical]);
    const catalogue = snapshot(cfg);
    const reader = adapter ?? githubWatchReader(cfg);
    function current() {
      const next = load();
      return next.dataDir === cfg.dataDir && workspaceShellAccess(next, req)?.revision === revision &&
        snapshot(next) === catalogue;
    }
    const result = (data: object, status = 200) => current() ?
      { status, body: { login, revision, ...data } } : stale;
    if (!post) {
      const { map } = activeWorkspace(cfg);
      const visible = new Set(member.memberships.flatMap(m => m.offerings.map(o => o.id)));
      if (member.memberships.length) visible.add(map.organisation.id);
      const groups = [map.organisation, ...map.offerings].map(({ id, name }) => ({
        id, name, kind: id === map.organisation.id ? "organisation" : "offering", sources: [] as object[],
      }));
      const ids = Object.keys(cfg.contextSources ?? {});
      const visibleSources = new Map<string, { version: string; permission: string; scope: WatchScope }>();
      if (ids.length && !adapter && cfg.agentExecution?.deployment === "test") return unavailable;
      for (let i = 0; i < ids.length; i += 4) {
        const rows = await Promise.all(ids.slice(i, i + 4).map(async id => {
          const scope = watchScope(cfg, id, login);
          if (!scope || scope.revision !== revision) return;
          const permission = await reader.permission(scope.source, login);
          const view = status(cfg, id, login, scope, permission);
          if (view && "version" in view) visibleSources.set(id, { version: view.version, permission, scope });
          if (view) return { group: scope.scope.id, view };
        }));
        for (const row of rows) if (row) {
          const group = groups.find(g => g.id === row.group)!;
          // One generic warning per scope, regardless of the number of hidden slots.
          if (row.view.repo || !group.sources.some(s => !("id" in s))) group.sources.push(row.view);
        }
      }
      // An earlier permission can be withdrawn while a different source loads.
      if (ids.length > 1) {
        const verified = await Promise.all([...visibleSources.values()].map(async ({ scope, permission }) =>
          await reader.permission(scope.source, login) === permission));
        if (!verified.every(Boolean)) return stale;
      }
      for (const [id, { version }] of visibleSources) {
        const scope = watchScope(cfg, id, login);
        if (!scope || versionOf(scope, watchStore(cfg, id).read()) !== version) return stale;
      }
      return result({ token: csrfToken(csrf, login), scopes: groups.filter(g => g.sources.length || visible.has(g.id)) });
    }

    const common = ["revision", "id", "action"];
    if (!fields(body, [...common, "binding", "commit", "path", "root", "branch", "confirmation", "version"]) ||
        !body.id || !body.action) return invalid;
    const { id, action } = body;
    if (body.revision !== revision) return stale;
    const scope = watchScope(cfg, id, login);
    if (!scope || scope.revision !== revision) return hidden;
    if (!adapter && cfg.agentExecution?.deployment === "test") return unavailable;
    if (action === "read") {
      if (!fields(body, [...common, "binding", "commit", "path"]) || !body.binding || !body.path || !body.commit) return invalid;
      const passage = await watchedPassage(cfg, reader, key, login, { id, binding: body.binding, commit: body.commit, path: body.path });
      if (!passage) return hidden;
      const { text, path, commit, reference } = passage;
      return result({ text, path, commit, reference });
    }
    const editing = action === "add" || action === "change";
    if (!operations.includes(action) || !fields(body, [...common, "version", ...editing ? ["branch", "root"] : [],
        ...action === "refresh" ? [] : ["confirmation"]])) return invalid;
    if (!scope.admin) return hidden;
    const permission = await reader.permission(scope.source, login);
    if (permission === "failed") return unavailable;
    if (permission !== "read" && permission !== "write") return hidden;
    if (!current()) return stale;
    const store = watchStore(cfg, id), state = store.read();
    const target = editing ? { branch: body.branch, root: body.root ?? scope.source.root ?? "" } : state?.target;
    if (!target || editing && !validWatchTarget(scope.source, target)) return invalid;

    if (body.confirmation !== undefined) {
      if (!/^[A-Za-z0-9_-]{1,6000}$/.test(body.confirmation)) return stale;
      let proof: Pick<WatchRequest, "id" | "base" | "binding" | "expires" | "commit" | "confirmation">;
      try { proof = JSON.parse(Buffer.from(body.confirmation, "base64url").toString()); } catch { return stale; }
      if (!proof || typeof proof !== "object") return stale;
      const { confirmation, ...values } = proof;
      const review = { ...values, sourceId: id, actor: login, action: action as WatchAction, revision, target };
      if (!matchesSignature(confirmation, signedReview(cfg, scope, review))) return stale;
      const request = { ...review, confirmation };
      const last = store.last();
      if (last?.digest === fingerprint(request))
        return last.status === "applied" ? result({ status: "duplicate" }) : stale;
      if (body.version !== versionOf(scope, state) || review.expires <= Date.now() || !applicable(scope, state, review)) return stale;
      if (editing || action === "resume") {
        const observed = await reader.observe(scope.source, target);
        if (observed.status === "failed") return unavailable;
        if (observed.status !== "ok" || observed.commit !== review.commit) return stale;
        const final = await reader.permission(scope.source, login);
        if (final !== "read" && final !== "write") return hidden;
        if (review.expires <= Date.now() || !current()) return stale;
      }
      const status = store.enqueue(request);
      return status === "stale" ? stale : result({ status }, status === "queued" ? 202 : 200);
    }

    const instance = randomUUID();
    const review: Omit<WatchRequest, "confirmation"> = {
      id: instance, sourceId: id, actor: login, action: action as WatchAction, revision,
      base: state?.version ?? 0, target, expires: Date.now() + 10 * 60_000,
      binding: editing ? scope.binding(target, instance) : state?.binding ?? "",
    };
    if (body.version !== versionOf(scope, state) || store.pending() || !applicable(scope, state, review)) return stale;
    if (editing || action === "resume") {
      const observation = await reader.observe(scope.source, target);
      if (observation.status !== "ok") return observation.status === "failed" ? unavailable : hidden;
      const access = await reader.permission(scope.source, login);
      if (access !== "read" && access !== "write") return hidden;
      if (!current() || (store.read()?.version ?? 0) !== review.base) return stale;
      review.commit = observation.commit;
    }
    const request = { ...review, confirmation: signedReview(cfg, scope, review) };
    if (action === "refresh") {
      if (store.enqueue(request) !== "queued") return stale;
      return result({ status: "queued" }, 202);
    }
    const impacted = state && boundWatch(scope, state) ? [
      ...scope.links, ...[state.commit, ...state.history].map(sha => scope.source.repo + " @ " + sha +
        (state.target.root ? "/" + state.target.root : "")),
    ] : [];
    // Never echo the old repository path from a superseded catalogue.
    const { id: nonce, base, binding, expires, commit, confirmation } = request;
    const proof = { id: nonce, base, binding, expires, commit, confirmation };
    return result({ confirmation: Buffer.from(JSON.stringify(proof)).toString("base64url"),
      audience: scope.source.readers, impacted, commit: review.commit });
  } catch { return unavailable; }
}
