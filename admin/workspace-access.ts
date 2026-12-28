// OAuth admission and the service consume the same reviewed map. Workspace
// data never comes from the console allowlist, runner trust or inline grants.
import { loadConfig, type Config } from "../runner/config.ts";
import { checkContextSources, listed } from "../runner/context-watch.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { membershipsFor, permittedRepositories, type WorkspaceMap } from "./workspace-map.ts";
import { activeWorkspace } from "./workspace-store.ts";
import { setupLogins, setupWorkspace } from "../runner/project-setup-access.ts";
import { resolvePreferences, type AccountPreferences } from "./workspace-preferences.ts";

export function workspaceAccess(cfg: Config, req: Request) {
  return workspacePrincipal(cfg, req.headers.get("x-forwarded-user"));
}

// Admission to the shell confers no project membership or repository access.
// A broken optional catalogue cannot lock out existing project members.
function contextLogins(cfg: Config, map: WorkspaceMap) {
  try {
    checkContextSources(cfg);
    return Object.values(cfg.contextSources ?? {}).filter(s => s.organisation === map.organisation.id &&
      (!s.offering || map.offerings.some(o => o.id === s.offering))).flatMap(s => [...s.maintainers, ...s.readers]);
  } catch { return []; }
}

export function workspaceShellAccess(cfg: Config, req: Request) {
  return principal(cfg, req.headers.get("x-forwarded-user"), true);
}

// The host also uses this with the authenticated actor of a deferred request.
// Never accept a login from a browser query, request body or saved decision.
export function workspacePrincipal(cfg: Config, login: string | null) {
  return principal(cfg, login, false);
}

function principal(cfg: Config, login: string | null, shell: boolean) {
  if (!login || !GITHUB_LOGIN.test(login) || cfg.admin?.workspace?.enabled !== true) return null;
  const { revision, map } = shell ? setupWorkspace(cfg) : activeWorkspace(cfg);
  const memberships = membershipsFor(map, login);
  if (!memberships.length && !(shell && (listed(setupLogins(cfg, map), login) ||
      revision !== "initial" && listed(contextLogins(cfg, map), login)))) return null;
  return {
    login, revision, memberships, organisation: map.organisation.id,
    repositories: permittedRepositories(map, login, cfg.repos),
    // Only editors may choose an owner. Naming a person is never a grant.
    deliveryOwners(project: string) {
      if (!memberships.some(p => p.id === project && p.role !== "auditor")) return [];
      return map.memberships.filter(g => g.project === project && g.role !== "auditor").map(g => g.login).sort();
    },
    // Keep the full map private. Settings use the same revision as the grants.
    preferences(project: string | undefined, account: AccountPreferences) {
      if (project !== undefined && !memberships.some(p => p.id === project)) throw new Error("Unknown project");
      return resolvePreferences(map, project, account);
    },
  };
}

// Preserve configured spelling for the GitHub provider. Never write an empty
// filter, a wildcard or a caller-controlled environment line into the proxy.
export function proxyUsers(cfg: Config): string {
  const admin = cfg.admin;
  if (!Array.isArray(admin?.users) || !admin.users.length ||
      !admin.users.every(u => typeof u === "string" && GITHUB_LOGIN.test(u))) {
    throw new Error("Invalid admin.users");
  }
  const users = new Set(admin.users);
  if (admin.workspace?.enabled === true) {
    try {
      const { map, revision } = setupWorkspace(cfg);
      for (const grant of map.memberships) users.add(grant.login);
      for (const login of setupLogins(cfg, map)) users.add(login);
      if (revision !== "initial") for (const login of contextLogins(cfg, map)) users.add(login);
    } catch {
      console.error("Workspace map unavailable. Only operators can sign in. Check factory-admin workspace inspect.");
    }
  }
  return [...users].join(",");
}

if (import.meta.main) {
  console.log(proxyUsers(loadConfig(process.argv[2])));
}
