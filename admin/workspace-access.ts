// OAuth admission and the service consume the same reviewed map. Workspace
// data never comes from the console allowlist, runner trust or inline grants.
import { loadConfig, type Config } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { membershipsFor, permittedRepositories } from "./workspace-map.ts";
import { activeWorkspace } from "./workspace-store.ts";
import { resolvePreferences, type AccountPreferences } from "./workspace-preferences.ts";

export function workspaceAccess(cfg: Config, req: Request) {
  return workspacePrincipal(cfg, req.headers.get("x-forwarded-user"));
}

// The host also uses this with the authenticated actor of a deferred request.
// Never accept a login from a browser query, request body or saved decision.
export function workspacePrincipal(cfg: Config, login: string | null) {
  if (!login || !GITHUB_LOGIN.test(login) || cfg.admin?.workspace?.enabled !== true) return null;
  const { revision, map } = activeWorkspace(cfg);
  const memberships = membershipsFor(map, login);
  if (!memberships.length) return null;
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
      for (const grant of activeWorkspace(cfg).map.memberships) users.add(grant.login);
    } catch {
      console.error("Workspace map unavailable. Only operators can sign in. Check factory-admin workspace inspect.");
    }
  }
  return [...users].join(",");
}

if (import.meta.main) {
  console.log(proxyUsers(loadConfig(process.argv[2])));
}
