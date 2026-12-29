// Only the credential service loads this handler. Its browser API has no path
// to dispatch, raw secrets, policy files, project selection or other owners.
import { randomBytes } from "node:crypto";
import { lstatSync, unlinkSync } from "node:fs";
import { credentialPage } from "../admin/inference-credentials-view.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "../admin/request-protection.ts";
import { workspaceAccess } from "../admin/workspace-access.ts";
import { loadConfig, type Config } from "./config.ts";
import { installedInferenceVault, keyRequestId, validKeyRequest, type InferenceVault, type KeyView } from "./inference-vault.ts";

type Management = Pick<InferenceVault, "status" | "manage">;
const limit = 1024;
const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const fail = (status: number) => new Response(null, { status, headers });

// Project explicitly. Even accidental extra fields from the storage client
// must never become browser data or diagnostics.
function reply(view: KeyView, requestId?: string) {
  const { status, version, result } = view;
  if (!["empty", "active", "revoked", "withdrawn", "exhausted", "held", "unavailable"].includes(status) ||
      (version !== undefined && (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)))) return fail(503);
  if (result && (!requestId || requestId !== result.requestId || ![
    "added", "rotated", "validated", "revoked", "pending", "invalid", "stale", "unavailable",
  ].includes(result.status))) return fail(503);
  return Response.json({ status, version, outcome: result?.status }, { headers });
}

export function credentialHandler(load: () => Config, vault: Management) {
  const session = randomBytes(32).toString("hex");
  function access(req: Request) {
    const cfg = load();
    if (cfg.admin?.inferenceCredentials !== true) return;
    const member = workspaceAccess(cfg, req);
    if (!member?.memberships.some(m => m.role !== "auditor")) return;
    const actor = member.login.toLowerCase();
    const secret = session + "/credentials/v1/" + member.revision;
    return { cfg, actor, secret };
  }
  return async (req: Request) => {
    try {
      const initial = access(req);
      if (!initial) return fail(403);
      const { cfg, actor, secret } = initial;
      const { pathname, searchParams: query } = new URL(req.url);
      if (pathname === "/credentials/" && req.method === "GET") {
        const lang = query.get("lang") ?? "en", theme = query.get("theme") ?? "light";
        if ([...query.keys()].some(k => !["lang", "theme"].includes(k) || query.getAll(k).length !== 1) ||
            (lang !== "en" && lang !== "de") || (theme !== "light" && theme !== "navy")) return fail(400);
        const nonce = randomBytes(18).toString("base64");
        return new Response(credentialPage({ actor, lang, theme, nonce, token: csrfToken(secret, actor) }), {
          headers: {
            ...headers, "content-type": "text/html; charset=utf-8",
            "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
              "connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
          },
        });
      }
      const read = pathname === "/credentials/status";
      if ((!read && pathname !== "/credentials/manage") || query.size) return fail(404);
      if (!postAllowed(cfg, req, secret, actor)) return fail(403);
      const body = await readWorkspaceJson(req, limit).catch(() => undefined);
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400);
      const requestId = "requestId" in body ? body.requestId : undefined;
      if (requestId !== undefined && !keyRequestId(requestId)) return fail(400);
      if (read ? Object.keys(body).some(k => k !== "requestId") : !validKeyRequest(body)) return fail(400);

      // Recheck both sides of I/O. A delayed body or changed membership
      // must not let an old page extend its authority or read the result.
      const current = () => {
        const fresh = access(req);
        return fresh?.actor === actor && fresh.secret === secret && fresh.cfg.admin?.domain === cfg.admin?.domain;
      };
      if (!current()) return fail(403);
      const view = read ? await vault.status(actor, requestId) : await vault.manage(actor, body, current);
      return current() ? reply(view, requestId) : fail(403);
    } catch {
      return fail(503);
    }
  };
}

// Caddy already has a read-only mount of sites.d. Keep only this socket in
// its private subdirectory. Neither a TCP listener nor the dispatch socket
// would provide the required trusted-forwarder boundary here.
if (import.meta.main) {
  let stopChannel: (() => void) | undefined;
  try {
    if (process.argv[2] || loadConfig().admin?.inferenceCredentials !== true) throw Error();
    const directory = "/etc/software-factory/sites.d/credentials";
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o077)) throw Error();
    const { serveInferenceChannel } = await import("./inference-channel.ts");
    const vault = installedInferenceVault();
    stopChannel = await serveInferenceChannel(loadConfig, vault);
    const unix = directory + "/web.sock";
    if (lstatSync(unix, { throwIfNoEntry: false })?.isSocket()) unlinkSync(unix);
    const http = Bun.serve({
      unix, fetch: credentialHandler(loadConfig, vault), error: () => fail(503),
      development: false, maxRequestBodySize: limit,
    });
    process.once("SIGTERM", () => { stopChannel?.(); void http.stop(true); });
  } catch {
    stopChannel?.();
    process.exitCode = 1;
  }
}
