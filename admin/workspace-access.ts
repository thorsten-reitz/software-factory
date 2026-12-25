// OAuth admission and the service consume the same reviewed map. Workspace
// data never comes from the console allowlist, runner trust or inline grants.
import { loadConfig, type Config } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { membershipsFor } from "./workspace-map.ts";
import { activeWorkspace } from "./workspace-store.ts";

export function workspaceAccess(cfg: Config, req: Request) {
  const login = req.headers.get("x-forwarded-user");
  if (!login || !GITHUB_LOGIN.test(login) || cfg.admin?.workspace?.enabled !== true) return null;
  const { revision, map } = activeWorkspace(cfg);
  const memberships = membershipsFor(map, login);
  return memberships.length ? { login, revision, memberships } : null;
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
