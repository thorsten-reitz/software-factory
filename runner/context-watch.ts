// The host offers reviewed choices. The browser cannot supply a repository
// identity, a credential, an audience, or an arbitrary Git ref.
import { REPO_NAME, type Config } from "./config.ts";
import type { GitHubAppConfig } from "./github-app.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { underRoot, validRoot } from "./workbench-source-content.ts";

export type ContextSource = {
  organisation: string; offering?: string;
  repo: string; repoId: number; branches: string[]; root?: string;
  maintainers: string[]; readers: string[]; proposers: string[];
  app: GitHubAppConfig;
};
export type WatchTarget = { branch: string; root: string };
export type WatchAction = "add" | "change" | "pause" | "resume" | "remove" | "refresh";
export type WatchObservation = { status: "ok"; commit: string } | { status: "failed" | "missing" | "revoked" };
export type WatchReader = {
  permission(source: ContextSource, login: string): Promise<"read" | "write" | "denied" | "failed">;
  observe(source: ContextSource, target: WatchTarget): Promise<WatchObservation>;
  document(source: ContextSource, target: WatchTarget, commit: string, path: string): Promise<string | undefined>;
};

export function watchPath(value: unknown, allowEmpty = false): value is string {
  return typeof value === "string" && (allowEmpty || value !== "") && validRoot(value);
}

export function validWatchBranch(value: unknown): value is string {
  return typeof value === "string" && value.length <= 150 && !value.includes("..") &&
    value.split("/").every(part => /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part) && !/(\.|\.lock)$/i.test(part));
}

export function validWatchTarget(source: ContextSource, target: WatchTarget) {
  const root = source.root ?? "";
  return !!target && source.branches.includes(target.branch) && validWatchBranch(target.branch) &&
    watchPath(target.root, true) && (target.root === root || underRoot(target.root, root));
}

function object(v: unknown, keys?: string[]) {
  return v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
    (!keys || Object.keys(v).every(k => keys.includes(k)));
}
function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid context source catalogue");
}

export function checkContextSources(cfg: Config) {
  if (cfg.contextSources === undefined) return;
  const id = (v: string) => typeof v === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(v);
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
  const grants = (users: string[]) => Array.isArray(users) && users.length <= 256 &&
    users.every(u => typeof u === "string" && GITHUB_LOGIN.test(u)) &&
    new Set(users.map(u => u.toLowerCase())).size === users.length;
  const policies = Object.values(cfg.policySources ?? {});
  const otherApps = [...Object.values(cfg.githubApps ?? {}), ...policies.map(p => p.app)];
  check(object(cfg.contextSources) && Object.keys(cfg.contextSources).length <= 64);
  const repos = new Map<string, number>(), names = new Map<number, string>();
  for (const [key, s] of Object.entries(cfg.contextSources)) {
    check(/^[a-z][a-z0-9_-]{0,47}$/.test(key) && !Object.hasOwn(Object.prototype, key));
    check(object(s, ["organisation", "offering", "repo", "repoId", "branches", "root", "maintainers",
      "readers", "proposers", "app"]));
    check(id(s.organisation) && (s.offering === undefined || id(s.offering)) &&
      typeof s.repo === "string" && REPO_NAME.test(s.repo) && positive(s.repoId) &&
      (s.root === undefined || watchPath(s.root, true)));
    check(Array.isArray(s.branches) && s.branches.length && s.branches.length <= 32 &&
      s.branches.every(validWatchBranch) && new Set(s.branches).size === s.branches.length);
    check(grants(s.maintainers) && grants(s.readers) && grants(s.proposers) &&
      s.proposers.every(p => listed(s.readers, p)));
    const name = s.repo.toLowerCase(), app = s.app;
    check((!repos.has(name) || repos.get(name) === s.repoId) && (!names.has(s.repoId) || names.get(s.repoId) === name));
    repos.set(name, s.repoId);
    names.set(s.repoId, name);
    check(!policies.some(p => p.repo.toLowerCase() === name || p.repoId === s.repoId));
    check(object(app, ["appId", "installationId", "slug", "keyFile", "keyRef"]) &&
      positive(app.appId) && positive(app.installationId) && typeof app.slug === "string" && /^[a-z0-9-]+$/.test(app.slug));
    check((app.keyFile === undefined) !== (app.keyRef === undefined));
    if (app.keyRef !== undefined) check(typeof app.keyRef === "string" && /^[a-zA-Z0-9_-]+$/.test(app.keyRef));
    else check(typeof app.keyFile === "string" && /^\/etc\/software-factory\/(?!.*\.\.)[a-zA-Z0-9._/-]+$/.test(app.keyFile));
    check(!otherApps.some(a => a.appId === app.appId || a.installationId === app.installationId ||
      (app.keyRef && a.keyRef?.toLowerCase() === app.keyRef.toLowerCase()) || (app.keyFile && a.keyFile === app.keyFile)));
  }
}

export const listed = (users: string[], login: string) => users.some(u => u.toLowerCase() === login.toLowerCase());
