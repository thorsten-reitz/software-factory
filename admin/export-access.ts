// Host only. GitHub's installation identity never substitutes for the signed-in operator.
import { REPO_NAME, type Config } from "../runner/config.ts";
import { credentialJson } from "../runner/credentials.ts";
import { appTokenIssuer, revokeInstallationToken, type GitHubAuth } from "../runner/github-app.ts";
import { log } from "../runner/shell.ts";
import type { Api } from "./export-pr.ts";

export type Repository = { id: number; repo: string; visibility: "public" | "private" | "internal"; branch: string };
const loginName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
type Access = { fetcher: typeof fetch; issue: ReturnType<typeof appTokenIssuer> };
type Destination = {
  target: Repository; userId: number; bot: { login: string; email: string };
  api: Api; recheck: () => Promise<void>;
};

// The reason goes to the host's log. The browser gets one general message, see exportFailure.
function requireAccess(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error("Unable to verify GitHub export access: " + reason);
}

async function scoped<T>(cfg: Config, repo: string, write: boolean,
  use: (api: Api, auth: GitHubAuth) => Promise<T>, { fetcher, issue }: Access = { fetcher: fetch, issue: appTokenIssuer() }) {
  requireAccess(typeof repo === "string" && REPO_NAME.test(repo), "invalid repository name");
  const auth = await issue(cfg, repo, true, write ? { contents: "write", pull_requests: "write" } : { contents: "read" });
  requireAccess(auth, "no GitHub App for the owner of " + repo);
  try {
    const base = "https://api.github.com/repos/" + repo;
    const api: Api = async (path, body) => {
      const url = new URL(base + path);
      requireAccess(path === "" || path.startsWith("/") && url.href.startsWith(base + "/"), "request outside " + repo);
      if (body !== undefined) requireAccess(write && ["/git/trees", "/git/commits", "/git/refs", "/pulls"].includes(path), "write not allowed");
      try {
        return await credentialJson(fetcher, "GitHub export", url.href, {
          cache: "no-store",
          headers: {
            Authorization: "Bearer " + auth.token, Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json",
          },
          ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (body === undefined && reason === "GitHub export: HTTP 404") return undefined;
        throw new Error(reason + " at " + (body === undefined ? "GET " : "POST ") + repo + path.split("?")[0]);
      }
    };
    return await use(api, auth);
  } finally {
    // A leftover token covers one repository and expires within the hour. The result of the work counts.
    await revokeInstallationToken(auth.token, fetcher).catch(e => log("admin:export-token-not-revoked", { repo, error: String(e) }));
  }
}

async function repository(api: Api, repo: string, destination: boolean): Promise<Repository> {
  const r = await api("");
  requireAccess(Number.isSafeInteger(r?.id) && r.id > 0 && typeof r.full_name === "string" && REPO_NAME.test(r.full_name) &&
    r.full_name.toLowerCase() === repo.toLowerCase(), repo + " not found or renamed");
  requireAccess(r.archived === false && r.disabled === false, repo + " is archived or disabled");
  requireAccess(["public", "private", "internal"].includes(r.visibility) && r.private === (r.visibility !== "public"),
    "unknown visibility of " + repo);
  const branch = r.default_branch;
  requireAccess(typeof branch === "string" && branch && !/[\s\x00-\x1f\x7f~^:?*\\\[]|\.\.|@\{|^-|\.$/.test(branch) &&
    branch.split("/").every(s => s && !s.startsWith(".") && !s.endsWith(".lock")), "unsupported default branch in " + repo);
  // Older API versions can omit both PR settings. Known policies both allow a collaborator with write access.
  if (destination) requireAccess((r.has_pull_requests === undefined || r.has_pull_requests === true) &&
    [undefined, "all", "collaborators_only"].includes(r.pull_request_creation_policy), "pull requests are restricted in " + repo);
  return { id: r.id, repo: r.full_name, visibility: r.visibility, branch };
}

export async function sourceRepository(cfg: Config, repo: string, deps?: Access) {
  return scoped(cfg, repo, false, api => repository(api, repo, false), deps);
}

async function operator(api: Api, login: string): Promise<number> {
  // The effective base permission includes team and organisation grants. Maintain maps to write,
  // triage to read. A role name or permission to submit a PR from a fork is insufficient.
  const p = await api("/collaborators/" + login + "/permission");
  const user = p?.user;
  requireAccess(user?.type === "User" && Number.isSafeInteger(user.id) && user.id > 0 &&
    typeof user.login === "string" && loginName.test(user.login) && user.login.toLowerCase() === login.toLowerCase(),
    "GitHub does not confirm a personal account " + login);
  requireAccess((p.permission === "write" || p.permission === "admin") &&
    (user.permissions === undefined || user.permissions?.push === true), login + " has no write access to the destination");
  return user.id;
}

export async function withDestination<T>(cfg: Config, repo: string, login: string, write: boolean,
  use: (ctx: Destination) => Promise<T>, deps?: Access): Promise<T> {
  requireAccess(typeof login === "string" && loginName.test(login), "invalid login");
  return scoped(cfg, repo, write, async (api, auth) => {
    requireAccess(auth.email, "unknown bot identity");
    const target = await repository(api, repo, true);
    const userId = await operator(api, login);
    const recheck = async () => {
      const current = await repository(api, repo, true);
      requireAccess(current.id === target.id && current.repo === target.repo && current.visibility === target.visibility &&
        current.branch === target.branch && await operator(api, login) === userId, repo + " or the account changed during the export");
    };
    return use({ target, userId, api, bot: { login: auth.login, email: auth.email }, recheck });
  }, deps);
}
