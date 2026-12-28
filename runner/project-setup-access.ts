import { lstatSync } from "node:fs";
import { join } from "node:path";
import { membershipsFor, permittedRepositories, repositoryProjects, validateMap, type WorkspaceMap } from "../admin/workspace-map.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { listed } from "./context-watch.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import type { SetupDraft, SetupScope } from "./project-setup-types.ts";

export class SetupError extends Error {}
export function requireSetup(ok: unknown, reason = "invalid"): asserts ok {
  if (!ok) throw new SetupError(reason);
}

const id = (s: string) => typeof s === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(s);
const list = (v: string[], pattern: RegExp) => Array.isArray(v) &&
  v.every(x => typeof x === "string" && pattern.test(x)) && new Set(v.map(x => x.toLowerCase())).size === v.length;

// Never turn a damaged or missing *active record* into a first installation.
export function setupWorkspace(cfg: Config) {
  if (!cfg.projectSetup || lstatSync(join(cfg.dataDir, "workspace-map"), { throwIfNoEntry: false })) return activeWorkspace(cfg);
  const map = validateMap({ organisation: cfg.projectSetup.organisation, offerings: [], projects: [], memberships: [] }, cfg.repos);
  return { revision: "initial", map };
}

export function setupLogins(cfg: Config, map: WorkspaceMap) {
  const rules = cfg.projectSetup;
  if (!rules || !cfg.admin?.workspace?.enabled || rules.organisation?.id !== map.organisation.id) return [];
  try {
    const ids = new Set([map.organisation.id]);
    const logins = new Set<string>();
    for (const row of [...rules.offerings, ...rules.projects]) {
      requireSetup(id(row.id) && !ids.has(row.id) && list(row.leads, GITHUB_LOGIN));
      ids.add(row.id);
      for (const login of row.leads) logins.add(login);
    }
    for (const p of rules.projects) {
      requireSetup(list(p.owners, GITHUB_LOGIN) && p.owners.length && list(p.members.map(m => m.login), GITHUB_LOGIN));
      requireSetup(p.members.every(m => list(m.roles, /^(contributor|auditor)$/)));
      requireSetup(p.offerings.every(id) && list([...p.attach, ...p.create], REPO_NAME));
      if (p.facts !== undefined) validateMap({ organisation: map.organisation, offerings: [], memberships: [],
        projects: [{ id: p.id, name: p.id, policyFacts: p.facts, offerings: [], repositories: [] }] }, []);
    }
    return [...logins];
  } catch { return []; }
}

export function setupAccess(cfg: Config, login: string) {
  if (!cfg.projectSetup || !cfg.admin?.workspace?.enabled || !GITHUB_LOGIN.test(login) ||
      lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
  const { map, revision } = setupWorkspace(cfg);
  const leads = setupLogins(cfg, map);
  const memberships = membershipsFor(map, login);
  if (!leads.length || !listed(leads, login) && !memberships.length) return;
  const permitted = permittedRepositories(map, login, cfg.repos).map(r => r.repo.toLowerCase());
  const scopes: SetupScope[] = [];
  for (const { leads, ...scope } of cfg.projectSetup.projects) {
    const project = map.projects.find(p => p.id === scope.id);
    // Extend an existing project only as its owner. Even a setup lead
    // cannot replace grants, classification facts or existing bindings.
    if (project ? !memberships.some(m => m.id === project.id && m.role === "owner") : !listed(leads, login)) continue;
    const attach = scope.attach.filter(repo => !project?.repositories.some(r => r.toLowerCase() === repo.toLowerCase()) &&
      (!repositoryProjects(map, repo).length || permitted.includes(repo.toLowerCase())));
    const create = scope.create.filter(repo => !listed(cfg.repos, repo));
    const { id, owners, members, offerings, facts } = scope;
    scopes.push({ id, owners, members: members.map(({ login, roles }) => ({ login, roles })), offerings, facts, attach, create });
  }
  const offerIds = cfg.projectSetup.offerings.filter(o => listed(o.leads, login) &&
    !map.offerings.some(item => item.id === o.id)).map(o => o.id);
  const visibility = new Set([...scopes.flatMap(p => p.offerings), ...memberships.flatMap(m => m.offerings.map(o => o.id))]);
  const offerings = map.offerings.filter(o => visibility.has(o.id)).map(({ id, name }) => ({ id, name }));
  return { map, revision, memberships, permitted, scopes, offerIds, offerings };
}
export type SetupAccess = NonNullable<ReturnType<typeof setupAccess>>;

// An activated offering is no longer an available choice. Still let its
// explicitly listed lead reconcile the original admission request.
export function canReconcile(cfg: Config, actor: string, draft: SetupDraft) {
  const access = setupAccess(cfg, actor);
  if (!access) return false;
  const rules = draft.kind === "project" ? cfg.projectSetup!.projects : cfg.projectSetup!.offerings;
  return rules.some(row => row.id === draft.id && listed(row.leads, actor)) ||
    draft.kind === "project" && access.scopes.some(scope => scope.id === draft.id);
}
