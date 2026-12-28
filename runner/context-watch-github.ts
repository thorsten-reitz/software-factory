// Host only. Never fall back to the runner's App, gh login or policy reader.
// The store supplies the watched target and previously observed revisions.
// A service read and a person's effective GitHub permission are separate checks.
import { isDeepStrictEqual } from "node:util";
import { blobOf } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import {
  checkContextSources, listed, validWatchTarget, watchPath, type ContextSource, type WatchReader,
} from "./context-watch.ts";
import { AppAccessError, appTokenIssuer, revokeInstallationToken } from "./github-app.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { sourceContent, underRoot } from "./workbench-source-content.ts";

class Revoked extends Error {}
class Missing extends Error {}
function requireRead(ok: unknown): asserts ok {
  if (!ok) throw Error("Context unavailable");
}
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);

// Bound both the decoded response size and the whole operation, including
// credential resolution. Keep redirects disabled even for public repositories.
function bounded(fetcher: typeof fetch) {
  const deadline = AbortSignal.timeout(20_000);
  let remaining = 8 * 1024 * 1024;
  return (async (url, init) => {
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    const response = await fetcher(url, { ...init, signal, redirect: "error", cache: "no-store" });
    requireRead(!response.redirected);
    if (!response.ok || !response.body) return response;
    const limit = String(url).includes("/git/trees/") ? remaining :
      String(url).includes("/git/blobs/") ? 256 * 1024 : 512 * 1024;
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      remaining -= value.byteLength;
      if (size > limit || remaining < 0) {
        await reader.cancel();
        throw Error("Context response too large");
      }
      chunks.push(value);
    }
    return new Response(Buffer.concat(chunks), { status: response.status });
  }) as typeof fetch;
}

type Get = (path: string, raw?: boolean) => Promise<any>;
async function access<T>(cfg: Config, source: ContextSource, fetcher: typeof fetch, use: (get: Get) => Promise<T>) {
  function current() {
    const live = currentConfig(cfg);
    checkContextSources(live);
    requireRead(live.agentExecution?.deployment !== "test" &&
      Object.values(live.contextSources ?? {}).some(entry => isDeepStrictEqual(entry, source)));
  }
  current();
  const { app, repo, repoId } = source;
  const request = bounded(((url, init) => {
    // A suspended catalogue cannot start a fresh read. Still release an
    // already-minted installation token after a mid-read revocation.
    if (init?.method !== "DELETE") current();
    return fetcher(url, init);
  }) as typeof fetch);
  const auth = await appTokenIssuer(request)({ githubApps: { [repo.split("/")[0]]: app }, infisical: cfg.infisical },
    repo, true, "dedicated-contents-read");
  requireRead(auth);
  try {
    const get: Get = async (path, raw = false) => {
      const response = await request("https://api.github.com" + path, {
        method: "GET", headers: {
          Authorization: "Bearer " + auth.token, "X-GitHub-Api-Version": "2022-11-28",
          Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        },
      });
      if (response.status === 403 && (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0"))
        throw Error("Context check deferred");
      if (response.status === 401 || response.status === 403 ||
          response.status === 404 && path.startsWith("/installation/")) throw new Revoked();
      if (response.status === 404) throw new Missing();
      requireRead(response.status === 200 && response.body);
      const bytes = Buffer.from(await response.arrayBuffer());
      return raw ? bytes : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    };
    // The token response may omit the repository list. Verify the actual
    // one-repository grant, including the numeric ID after any rename.
    const grant = await get("/installation/repositories?per_page=2");
    const actual = grant?.repositories?.[0];
    if (grant?.total_count !== 1 || !Array.isArray(grant.repositories) || grant.repositories.length !== 1 || actual?.id !== repoId ||
        actual.full_name?.toLowerCase() !== repo.toLowerCase() || actual.disabled === true) throw new Revoked();
    return await use((suffix, raw) => get("/repos/" + repo + suffix, raw));
  } finally {
    await revokeInstallationToken(auth.token, request).catch(() => {});
  }
}

// Contents may dereference symlinks. Follow immutable tree IDs, visiting
// only the path's ancestors and never recursing into unrelated subtrees.
async function entry(get: Get, commit: string, path: string) {
  const revision = await get("/git/commits/" + commit);
  requireRead(revision?.sha === commit && sha(revision.tree?.sha));
  let id = revision.tree.sha;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    const tree = await get("/git/trees/" + id);
    requireRead(tree?.sha === id && tree.truncated === false && Array.isArray(tree.tree));
    const rows = tree.tree.filter((entry: { path: string }) => entry.path === part);
    if (!rows.length) throw new Missing();
    requireRead(rows.length === 1);
    const [row] = rows;
    requireRead(sha(row.sha));
    if (index === parts.length - 1) return row;
    if (row.type !== "tree" || row.mode !== "040000") throw new Missing();
    id = row.sha;
  }
  throw new Missing();
}

export function githubWatchReader(cfg: Config, fetcher = fetch): WatchReader {
  return {
    async permission(source, login) {
      try {
        if (typeof login !== "string" || !GITHUB_LOGIN.test(login) ||
            !listed(source.maintainers, login) && !listed(source.readers, login)) return "denied";
        return await access(cfg, source, fetcher, async get => {
          const p = await get("/collaborators/" + login + "/permission");
          const user = p?.user;
          if (user?.type !== "User" || !Number.isSafeInteger(user.id) || user.id <= 0 ||
              user.login?.toLowerCase() !== login.toLowerCase() ||
              user.permissions !== undefined && user.permissions?.pull !== true) return "denied";
          if (p.permission === "read") return "read";
          if (["admin", "write"].includes(p.permission) &&
              (user.permissions === undefined || user.permissions.push === true)) return "write";
          return "denied";
        });
      } catch (e) {
        return e instanceof Revoked || e instanceof Missing || e instanceof AppAccessError ? "denied" : "failed";
      }
    },
    async observe(source, target) {
      try {
        requireRead(validWatchTarget(source, target));
        return await access(cfg, source, fetcher, async get => {
          const head = async () => {
            const ref = await get("/git/ref/heads/" + target.branch.split("/").map(encodeURIComponent).join("/"));
            requireRead(ref?.ref === "refs/heads/" + target.branch && ref.object?.type === "commit" && sha(ref.object.sha));
            return ref.object.sha;
          };
          const commit = await head();
          if (target.root) {
            const root = await entry(get, commit, target.root);
            if (root.type !== "tree" || root.mode !== "040000") throw new Missing();
            requireRead(await head() === commit);
          }
          return { status: "ok" as const, commit };
        });
      } catch (e) {
        return { status: e instanceof Revoked || e instanceof AppAccessError ? "revoked" :
          e instanceof Missing ? "missing" : "failed" };
      }
    },
    async document(source, target, commit, path) {
      try {
        const key = target.root ? target.root + "/" + path : path;
        requireRead(validWatchTarget(source, target) && sha(commit) && watchPath(path) &&
          underRoot(key, target.root) && /\.(md|markdown)$/i.test(path));
        return await access(cfg, source, fetcher, async get => {
          const file = await entry(get, commit, key);
          requireRead(file.type === "blob" && ["100644", "100755"].includes(file.mode) &&
            Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 256 * 1024);
          const bytes = await get("/git/blobs/" + file.sha, true);
          requireRead(bytes.length === file.size && blobOf(bytes) === file.sha);
          return sourceContent({ kind: "file", path: key, mode: file.mode, bytes }).text;
        });
      } catch { return; }
    },
  };
}
