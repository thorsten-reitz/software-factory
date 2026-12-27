import { AsyncLocalStorage } from "node:async_hooks";
import type { Config } from "./config.ts";
import { appFor, appTokenIssuer, type GitHubAuth, type TokenPermissions } from "./github-app.ts";
import { redact } from "./jobfiles.ts";

// Keep a runner's host checks across asynchronous calls, including GitHub
// authentication. Nested publication paths may narrow, never replace them.
const checks = new AsyncLocalStorage<(target?: string) => void>();
export function checkedEffects<T>(guard: (target?: string) => void, work: () => T): T {
  const parent = checks.getStore();
  guard();
  return checks.run(parent ? target => { parent(target); guard(target); } : guard, work);
}

/**
 * One issue of several: an error about it is logged and does not stop the others. When the host checks above no longer
 * hold, the error is not about the issue, and the whole pass ends. Returns whether the work succeeded.
 */
export async function isolated(event: string, data: Record<string, unknown>, work: () => Promise<unknown>): Promise<boolean> {
  try { await work(); return true; }
  catch (e) {
    checks.getStore()?.();
    log(event, { ...data, error: String(e).slice(0, 500) });
    return false;
  }
}

// Software Factory – Runner: Log-Zeilen und externe Befehle (gh, docker, git)

export function log(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

const unstarted = new WeakSet<Error>();
function notStarted(e: unknown) {
  const error = e instanceof Error ? e : new Error(String(e));
  unstarted.add(error);
  return error;
}
/** Did the call fail before the command even ran, e.g. for want of a token? Then nothing can have reached GitHub. */
export const neverStarted = (e: unknown) => e instanceof Error && unstarted.has(e);

function start(cmd: string[], input: string | undefined, env: Record<string, string> | undefined) {
  try {
    return Bun.spawn(cmd, {
      stdin: input !== undefined ? new Blob([input]) : "ignore",
      stdout: "pipe", stderr: "pipe",
      env: { ...process.env, ...env },
    });
  } catch (e) { throw notStarted(e); }
}

export async function run(cmd: string[], opts: { input?: string; env?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
  const proc = start(cmd, opts.input, opts.env);
  // Kein Aufruf darf den Runner dauerhaft blockieren
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, opts.timeoutMs ?? 5 * 60_000);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]).finally(() => clearTimeout(timer));
  if (timedOut) throw new Error(`${cmd.slice(0, 3).join(" ")}: Zeitlimit überschritten`);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")}: ${err.trim() || out.trim()}`);
  return out;
}
const issueAppToken = appTokenIssuer();
let githubConfig: Pick<Config, "githubApps" | "infisical"> = {};

export function configureGitHub(cfg: Pick<Config, "githubApps" | "infisical">, audit = false) {
  if (audit && JSON.stringify([githubConfig.githubApps, githubConfig.infisical]) !== JSON.stringify([cfg.githubApps, cfg.infisical])) {
    const owners = Object.entries(cfg.githubApps ?? {}).map(([owner, app]) => ({
      owner, appId: app?.appId, installationId: app?.installationId,
      keySource: app?.keyRef ? "infisical" : "file", keyReference: app?.keyRef ?? null,
    }));
    log("github:policy", { owners });
  }
  githubConfig = cfg;
}

export function configuredAppLogin(repo: string) {
  const slug = appFor(githubConfig, repo)?.slug;
  return slug ? `${slug}[bot]` : undefined;
}

export function repositoryFromUrl(url: string) {
  return url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/\d+(?:$|[/?#])/)?.[1];
}

export function githubTarget(args: string[]): string | undefined {
  const repoIndex = args.indexOf("-R");
  if (repoIndex >= 0) return args[repoIndex + 1];
  if (args[0] === "api" && args[1] === "graphql") {
    const owner = args.find((arg) => arg.startsWith("owner="))?.slice(6);
    const name = args.find((arg) => arg.startsWith("name="))?.slice(5);
    return owner && name ? `${owner}/${name}` : undefined;
  }
  if (args[0] === "api") {
    return args.find((arg) => /^\/?repos\/[a-z0-9_-]+\/[a-z0-9_.-]+(?:[/\?]|$)/i.test(arg))
      ?.match(/^\/?repos\/([^/]+\/[^/?]+)/)?.[1];
  }
  if (args[0] === "pr" && args[2]) return repositoryFromUrl(args[2]);
  if (args[0] === "project" && args.includes("--owner")) return args[args.indexOf("--owner") + 1];
}

export async function gh(args: string[], input?: string, target = githubTarget(args)) {
  return ghWithConfig(githubConfig, args, input, target);
}

// Keep every page of one request on its own host configuration.
export async function ghWithConfig(cfg: typeof githubConfig, args: string[], input?: string, target = githubTarget(args)) {
  let auth: GitHubAuth | undefined;
  try {
    const guard = checks.getStore();
    guard?.(target);
    auth = target ? await issueAppToken(cfg, target) : undefined;
    if (target) guard?.(target);
  } catch (e) { throw notStarted(e); }
  if (!auth) return run(["gh", ...args], { input });
  try {
    return await run(["gh", ...args], { input, env: {
      GH_TOKEN: auth.token, GITHUB_TOKEN: "", GH_ENTERPRISE_TOKEN: "", GITHUB_ENTERPRISE_TOKEN: "",
      GH_HOST: "github.com", GH_DEBUG: "", GH_PROMPT_DISABLED: "1",
    } });
  } catch (e) {
    const error = new Error(redact(String(e).replaceAll(auth.token, "[removed]")));
    throw neverStarted(e) ? notStarted(error) : error;
  }
}

/** A new token for one run, limited to `repo` and `permissions` (#76). Without an app for the owner: undefined. */
export const mintRunToken = (cfg: Pick<Config, "githubApps" | "infisical">, repo: string, permissions: TokenPermissions) =>
  issueAppToken(cfg, repo, true, permissions);

/** Token of the legacy login for a run (login mode, unchanged by #76) */
export const legacyToken = async () => (await gh(["auth", "token"])).trim();

export function jobGitIdentity(auth: GitHubAuth) {
  return auth.email
    ? ["-e", `FACTORY_GIT_NAME=${auth.login}`, "-e", `FACTORY_GIT_EMAIL=${auth.email}`]
    : [];
}

export function appGitIdentity(repo: string) {
  return issueAppToken(githubConfig, repo).then((auth) => {
    const identity = auth?.email ? { name: auth.login, email: auth.email } : undefined;
    return identity ? { author: identity, committer: identity } : undefined;
  });
}
export async function docker(args: string[], env?: Record<string, string>, timeoutMs?: number) {
  if (["run", "build", "start", "exec"].includes(args[0])) checks.getStore()?.();
  return run(["docker", ...args], { env, timeoutMs });
}
