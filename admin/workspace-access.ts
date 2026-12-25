// Both the sign-in proxy and the HTTP service use the same admission rules.
// This is an entry check only. It deliberately supplies no project data or capabilities.
import { readFileSync } from "node:fs";
import type { Config } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";

type Admin = Config["admin"];

export function workspaceLogins(admin: Admin): Set<string> {
  const grants = admin?.workspace;
  const logins = new Set<string>();
  if (grants?.enabled !== true || !Array.isArray(grants.memberships)) return logins;
  const seen = new Set<string>();
  for (const grant of grants.memberships) {
    if (!grant || typeof grant.login !== "string" || !GITHUB_LOGIN.test(grant.login)
      || typeof grant.project !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(grant.project)
      || !["owner", "contributor", "auditor"].includes(grant.role)) return new Set();
    const key = grant.login.toLowerCase() + "/" + grant.project;
    if (seen.has(key)) return new Set();
    seen.add(key);
    logins.add(grant.login);
  }
  return logins;
}

export function workspaceLogin(admin: Admin, req: Request): string | null {
  const login = req.headers.get("x-forwarded-user");
  if (!login || !GITHUB_LOGIN.test(login)) return null;
  for (const member of workspaceLogins(admin)) {
    if (member.toLowerCase() === login.toLowerCase()) return login;
  }
  return null;
}

// Preserve configured spelling for the GitHub provider. Never write an empty
// filter, a wildcard or a caller-controlled environment line into the proxy.
export function proxyUsers(admin: Admin): string {
  if (!Array.isArray(admin?.users) || !admin.users.length ||
      !admin.users.every(u => typeof u === "string" && GITHUB_LOGIN.test(u))) {
    throw new Error("Invalid admin.users");
  }
  return [...new Set([...admin.users, ...workspaceLogins(admin)])].join(",");
}

if (import.meta.main) {
  const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
  console.log(proxyUsers(cfg.admin));
}
