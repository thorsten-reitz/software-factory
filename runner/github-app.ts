import { createSign } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import type { Config } from "./config.ts";
import { credentialJson, credentialResolver } from "./credentials.ts";

export type GitHubAppConfig = {
  appId: number;
  installationId: number;
  slug: string;
  keyFile?: string;
  keyRef?: string;
  legacyLogin?: string;
  legacyMarkersBefore?: string;
  reviewFallback?: string;
};
type AuthConfig = Pick<Config, "githubApps" | "infisical">;
export type GitHubAuth = { token: string; expires: number; login: string; email?: string };

const OWNER = /^[a-z0-9][a-z0-9_-]{0,38}$/i;
const REPOSITORY = /^(?!\.\.?$)[a-z0-9._-]{1,100}$/i;
const KEY_DIR = "/etc/software-factory";
const API = "https://api.github.com";
const RENEW_MS = 5 * 60_000;

export function appFor(cfg: AuthConfig, ownerOrRepo: string) {
  const owner = ownerOrRepo.split("/")[0].toLowerCase();
  const entry = Object.entries(cfg.githubApps ?? {}).find(([key]) => key.toLowerCase() === owner);
  // Keep an invalid entry distinct from an absent one. An invalid app never selects legacy auth.
  return entry ? entry[1] || ({} as GitHubAppConfig) : undefined;
}

function localKey(path: string) {
  let fd: number | undefined;
  try {
    const real = realpathSync(path);
    if (!path.startsWith(KEY_DIR + "/") || !real.startsWith(KEY_DIR + "/")) throw new Error();
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o077) !== 0 || stat.size > 16_384) throw new Error();
    return readFileSync(fd, "utf8");
  } catch { throw new Error("GitHub App: key file must be a root-only file under /etc/software-factory"); }
  finally { if (fd !== undefined) closeSync(fd); }
}

function jwtFor(appId: number, key: string, now: number) {
  const seconds = Math.floor(now / 1000);
  const segment = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = segment({ alg: "RS256", typ: "JWT" });
  const payload = segment({ iat: seconds - 60, exp: seconds + 540, iss: String(appId) });
  const unsigned = `${header}.${payload}`;
  try {
    const signature = createSign("RSA-SHA256").update(unsigned).sign(key).toString("base64url");
    return `${unsigned}.${signature}`;
  } catch { throw new Error("GitHub App: signing key is invalid"); }
}

export function appTokenIssuer(fetcher = fetch, now = Date.now, readKey = localKey, resolve = credentialResolver) {
  const cache = new Map<string, { fingerprint: string; pending: Promise<GitHubAuth> }>();
  const request = (path: string, token: string, body?: object) => credentialJson(fetcher, "GitHub App", API + path, {
    headers: {
      Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });

  async function mint(cfg: AuthConfig, owner: string, repo: string | undefined, app: GitHubAppConfig): Promise<GitHubAuth> {
    const { appId, installationId, slug, keyRef, keyFile } = app;
    if (!Number.isSafeInteger(appId) || appId <= 0 || !Number.isSafeInteger(installationId) || installationId <= 0 ||
        !slug || !/^[a-z0-9-]+$/.test(slug) || Boolean(keyRef) === Boolean(keyFile)) {
      throw new Error("GitHub App: expected app ID, installation ID, slug and exactly one key source");
    }
    const key = keyRef ? await resolve(cfg.infisical, "github", fetcher)(keyRef) : readKey(keyFile!);
    const jwt = jwtFor(appId, key, now());
    const installation = repo
      ? await request(`/repos/${owner}/${repo}/installation`, jwt)
      : await request(`/app/installations/${installationId}`, jwt);
    if (installation?.id !== installationId || installation.app_id !== appId ||
        installation.app_slug !== slug || installation.account?.login?.toLowerCase() !== owner ||
        installation.suspended_at) {
      throw new Error("GitHub App: installation does not match the configured app, owner and repository");
    }
    const result = await request(`/app/installations/${installationId}/access_tokens`, jwt, repo ? { repositories: [repo] } : {});
    const expires = Date.parse(result?.expires_at);
    if (typeof result?.token !== "string" || !result.token || !Number.isFinite(expires) || expires <= now() + RENEW_MS) {
      throw new Error("GitHub App: missing or invalid installation token");
    }
    const login = `${slug}[bot]`;
    // An agent can use the token with git without calling the user endpoint, which requires user authentication.
    const bot = await request(`/users/${encodeURIComponent(login)}`, result.token);
    if (!Number.isSafeInteger(bot?.id) || bot.type !== "Bot" || bot.login !== login) {
      throw new Error("GitHub App: could not verify the bot identity");
    }
    return { token: result.token, expires, login, email: `${bot.id}+${login}@users.noreply.github.com` };
  }

  return async (cfg: AuthConfig, target: string, fresh = false): Promise<GitHubAuth | undefined> => {
    const app = appFor(cfg, target);
    if (!app) return undefined;
    const [owner, repo, extra] = target.toLowerCase().split("/");
    if (!OWNER.test(owner) || (repo !== undefined && !REPOSITORY.test(repo)) || extra !== undefined) {
      throw new Error("GitHub App: invalid owner or repository");
    }
    if (fresh) return mint(cfg, owner, repo, app);
    const cacheKey = target.toLowerCase();
    const fingerprint = JSON.stringify([app, cfg.infisical]);
    const prev = cache.get(cacheKey);
    if (prev?.fingerprint === fingerprint) {
      const auth = await prev.pending;
      if (auth.expires - now() > RENEW_MS) return auth;
      const latest = cache.get(cacheKey);
      if (latest && latest !== prev && latest.fingerprint === fingerprint) return latest.pending;
    }
    const pending = mint(cfg, owner, repo, app);
    cache.set(cacheKey, { fingerprint, pending });
    try { return await pending; }
    catch (error) {
      if (cache.get(cacheKey)?.pending === pending) cache.delete(cacheKey);
      throw error;
    }
  };
}
