// Request-only Admin. Only the host can read the current handover, release
// approved bytes or confirm a candidate. Never accept a path or host from HTTP.
import type { Config } from "../runner/config.ts";
import { localId, localRequests, parseLocal, type LocalReader } from "../runner/local-inbox.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { uuid } from "./workspace-contribution-store.ts";

export async function localRequest(load: () => Config, req: Request, secret: (cfg: Config) => string, read?: LocalReader) {
  const denied = { status: 403, body: { error: "denied" } };
  const stale = { status: 409, body: { error: "stale" } };
  const invalid = { status: 400, body: { error: "invalid" } };
  const unavailable = { status: 503, body: { error: "unavailable" } };
  try {
    if (!read || !["GET", "POST"].includes(req.method)) return denied;
    const cfg = load(), member = workspaceAccess(cfg, req);
    if (!member?.repositories.some(r => r.answer)) return denied;
    const { revision, login } = member, actor = login.toLowerCase();
    const key = (config: Config) => secret(config) + "/workspace/local/" + revision;
    const params = new URL(req.url).searchParams;
    const requestId = params.get("requestId") ?? undefined;
    const id = params.get("id"), claim = params.get("claim");
    if (params.size && (req.method !== "GET" ||
      !(params.size === 1 && uuid(requestId) || params.size === 2 && localId(id) && localId(claim)))) return invalid;
    const writing = req.method === "POST";
    if (writing && !postAllowed(cfg, req, key(cfg), actor)) return denied;
    const command = writing ? parseLocal(await readWorkspaceJson(req, 2048).catch(() => null)) : undefined;
    if (writing && !command) return invalid;
    const view = read(cfg, actor, requestId ?? command?.requestId);
    const fresh = load(), access = workspaceAccess(fresh, req);
    if (fresh.dataDir !== cfg.dataDir || access?.revision !== revision || access.login !== login ||
        view?.items.some(i => !access.repositories.some(r => r.answer && r.repo === i.repo))) return denied;
    if (!view || view.login !== actor || view.revision !== revision) return unavailable;
    if (command) {
      if (!postAllowed(fresh, req, key(fresh), actor)) return denied;
      const item = view.items.find(i => i.id === command.id);
      if (!item) return denied;
      // An exact replay goes through the original immutable request binding.
      if (!view.result && (item.confirmation !== command.confirmation || item.claim !== command.claim ||
          (command.action === "claim" ? item.state !== "available" :
            command.action !== "abandon" && item.state !== "claimed"))) return stale;
      if (!localRequests.enqueue(fresh, actor, command)) return stale;
      return { status: 202, body: { requestId: command.requestId } };
    }
    if (id) {
      const latest = read(fresh, actor);
      if (latest?.login !== actor || latest.revision !== revision) return denied;
      const item = latest.items.find(i => i.id === id && i.claim === claim);
      if (item?.state !== "claimed" || !item.brief || !item.expires || Date.now() >= item.expires ||
          fingerprint(item.brief) !== item.digest) return stale;
      return { status: 200, body: { login, revision, digest: item.digest, content: canonicalJSON(item.brief) } };
    }
    return { status: 200, body: { ...view, login, token: csrfToken(key(fresh), actor) } };
  } catch { return unavailable; }
}
