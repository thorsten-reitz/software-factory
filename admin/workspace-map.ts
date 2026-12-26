// The host validates the whole map before publication. Diagnostics and access
// previews belong on the host. Browser views use scoped projections only.
import { isDeepStrictEqual } from "node:util";
import { REPO_NAME } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import {
  baseline, preferenceKeys, projectPreferences, validChoice, type PreferenceKey, type PreferenceValues,
} from "./workspace-preferences.ts";

export type Role = "contributor" | "owner" | "auditor";
export type Defaults = Pick<PreferenceValues, "language" | "theme">;
type Choices = { [K in PreferenceKey]?: PreferenceValues[K][] };
type Named = { id: string; name: string };
type Offering = Named & { defaults?: Partial<PreferenceValues> };
export type PolicyFacts = {
  kind: "experiment" | "standard";
  data: "public" | "synthetic" | "internal" | "sensitive" | "customer";
  production: boolean; customerObligations: boolean; requiresProfile: boolean;
};
type Project = Named & { policyFacts?: PolicyFacts; offerings: string[]; primary?: string; repositories: string[]; defaults?: Partial<PreferenceValues> };
type Grant = { login: string; project: string; role: Role };
export type WorkspaceMap = {
  organisation: Named & { defaults: Defaults & Partial<PreferenceValues>; choices?: Choices };
  offerings: Offering[];
  projects: Project[];
  memberships: Grant[];
};
export type MembershipView = Named & {
  role: Role; offerings: Named[]; primary?: string; defaults: Defaults; sources: Record<keyof Defaults, string>;
};

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

function fields(value: unknown, path: string, keys: string[]) {
  check(value && typeof value === "object" && !Array.isArray(value), path + " must be an object");
  for (const key of Object.keys(value)) check(keys.includes(key), path + ": unknown field " + key);
  return value as Record<string, unknown>;
}

function rows<T>(value: unknown, path: string, read: (item: unknown, at: string) => T): T[] {
  check(Array.isArray(value), path + " must be an array");
  return Array.from(value, (item, i) => read(item, path + "[" + i + "]"));
}

function defaults(value: unknown, path: string): Partial<PreferenceValues> {
  const input = fields(value, path, preferenceKeys);
  const result: Partial<PreferenceValues> = {};
  for (const key of preferenceKeys) {
    if (input[key] === undefined) continue;
    check(validChoice(key, input[key]), path + "." + key + " is unknown");
    Object.assign(result, { [key]: input[key] });
  }
  return result;
}

function choices(value: unknown, defaults: Partial<PreferenceValues>): Choices {
  const input = fields(value, "organisation.choices", preferenceKeys);
  const result: Choices = {};
  for (const key of preferenceKeys) {
    if (input[key] === undefined) continue;
    const options = rows(input[key], "organisation.choices." + key, (option, path) => {
      check(validChoice(key, option), path + " is unknown");
      return option;
    });
    check(options.length && new Set(options).size === options.length,
      "organisation.choices." + key + " must be nonempty and unique");
    check(options.includes(defaults[key] ?? baseline[key]), "organisation.choices." + key + " must include the default");
    Object.assign(result, { [key]: options });
  }
  return result;
}

// Only facts from the reviewed, revision-bound map can qualify a project.
// Never turn an absent declaration into a set of permissive defaults.
function policyFacts(value: unknown, path: string): PolicyFacts {
  const facts = fields(value, path, ["kind", "data", "production", "customerObligations", "requiresProfile"]);
  const { kind, data, production, customerObligations, requiresProfile } = facts;
  check((kind === "standard" || kind === "experiment") &&
    (data === "public" || data === "synthetic" || data === "internal" || data === "sensitive" || data === "customer") &&
    typeof production === "boolean" && typeof customerObligations === "boolean" && typeof requiresProfile === "boolean",
    path + " requires a project kind, data classification and explicit production, customer and profile declarations");
  return { kind, data, production, customerObligations, requiresProfile };
}

function references(input: unknown, path: string, resolve: (key: string) => string | undefined) {
  const seen = new Set<string>();
  return rows(input, path, (item, at) => {
    const id = typeof item === "string" && resolve(item);
    check(id, at + ": unknown reference");
    check(!seen.has(id), at + ": duplicate link to " + id);
    seen.add(id);
    return id;
  }).sort();
}

const grantKey = (login: string, project: string) => login.toLowerCase() + "/" + project;

export function validateMap(raw: unknown, repos: string[]): WorkspaceMap {
  const map = fields(raw, "map", ["organisation", "offerings", "projects", "memberships"]);
  const ids = new Set<string>();
  const named = (item: Record<string, unknown>, path: string) => {
    const { id, name } = item;
    check(typeof id === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(id), path + ".id must be a lowercase identifier");
    check(!ids.has(id), path + ": duplicate identifier " + id);
    ids.add(id);
    check(typeof name === "string" && name.trim() && !/[\x00-\x1f\x7f]/.test(name), path + ".name must be a display name");
    return { id, name: name.trim() };
  };
  const overrides = (item: Record<string, unknown>, path: string) =>
    item.defaults === undefined ? {} : { defaults: defaults(item.defaults, path + ".defaults") };

  const org = fields(map.organisation, "organisation", ["id", "name", "defaults", "choices"]);
  const { language, theme, ...optional } = defaults(org.defaults, "organisation.defaults");
  check(language && theme, "organisation.defaults requires language and theme");
  // Do not materialise optional fields in an existing reviewed document.
  const initial = { language, theme, ...optional };
  const organisation = {
    ...named(org, "organisation"), defaults: initial,
    ...(org.choices === undefined ? {} : { choices: choices(org.choices, initial) }),
  };
  const offerings = rows(map.offerings, "offerings", (item, path) => {
    const row = fields(item, path, ["id", "name", "defaults"]);
    return { ...named(row, path), ...overrides(row, path) };
  });
  const offeringIds = new Set(offerings.map(o => o.id));
  const repositories = new Map<string, string>();
  for (const repo of repos) {
    check(typeof repo === "string" && REPO_NAME.test(repo), "Invalid configured repository");
    check(!repositories.has(repo.toLowerCase()), "Duplicate configured repository " + repo);
    repositories.set(repo.toLowerCase(), repo);
  }
  const projects = rows(map.projects, "projects", (item, path) => {
    const row = fields(item, path, ["id", "name", "defaults", "offerings", "primary", "repositories", "policyFacts"]);
    const linked = references(row.offerings, path + ".offerings", id => offeringIds.has(id) ? id : undefined);
    const primary = row.primary === undefined && linked.length === 1 ? linked[0] : row.primary;
    check(linked.length ? typeof primary === "string" && linked.includes(primary) : primary === undefined,
      path + ".primary must identify one linked offering when offerings are assigned");
    return {
      ...named(row, path), ...overrides(row, path), offerings: linked,
      ...(row.policyFacts === undefined ? {} : { policyFacts: policyFacts(row.policyFacts, path + ".policyFacts") }),
      ...(typeof primary === "string" ? { primary } : {}),
      repositories: references(row.repositories, path + ".repositories", repo => repositories.get(repo.toLowerCase())),
    };
  });

  const projectIds = new Set(projects.map(p => p.id));
  const granted = new Set<string>();
  const memberships = rows<Grant>(map.memberships, "memberships", (item, path) => {
    const { login, project, role } = fields(item, path, ["login", "project", "role"]);
    check(typeof login === "string" && GITHUB_LOGIN.test(login), path + ".login must be a GitHub login");
    check(typeof project === "string" && projectIds.has(project), path + ".project is unknown");
    check(role === "owner" || role === "contributor" || role === "auditor", path + ".role is unknown");
    const key = grantKey(login, project);
    check(!granted.has(key), path + ": duplicate membership for " + key);
    granted.add(key);
    return { login, project, role };
  });
  return { organisation, offerings, projects, memberships };
}

export function repositoryProjects(map: WorkspaceMap, repo: string): string[] {
  return map.projects.filter(p => p.repositories.some(r => r.toLowerCase() === repo.toLowerCase())).map(p => p.id).sort();
}

export function membershipsFor(map: WorkspaceMap, login: string): MembershipView[] {
  const roles = new Map(map.memberships.filter(g => g.login.toLowerCase() === login.toLowerCase()).map(g => [g.project, g.role]));
  const result: MembershipView[] = [];
  for (const project of map.projects) {
    const role = roles.get(project.id);
    if (!role) continue;
    const { id, name, primary } = project;
    const offerings = map.offerings.filter(o => project.offerings.includes(o.id));
    const { language, theme } = projectPreferences(map, project, {});
    result.push({
      id, name, role, offerings: offerings.map(o => ({ id: o.id, name: o.name })), ...(primary ? { primary } : {}),
      defaults: { language: language.value, theme: theme.value },
      sources: { language: language.sources.at(-1)!.id!, theme: theme.sources.at(-1)!.id! },
    });
  }
  return result;
}

// Resolve from the complete host map, before filtering for a principal.
// Presentation defaults never narrow this set of restriction sources.
export function repositoryScope(map: WorkspaceMap, repo: string) {
  const projects = repositoryProjects(map, repo);
  const offerings = new Set(map.projects.filter(p => projects.includes(p.id)).flatMap(p => p.offerings));
  return { repo, projects, offerings: [...offerings].sort() };
}

export function inspectMap(map: WorkspaceMap, repos: string[]) {
  const repositories = repos.map(repo => repositoryScope(map, repo));
  return { repositories, unlinked: repositories.filter(r => !r.projects.length).map(r => r.repo) };
}

// Preview and live checks share one role rule. "answer" still requires runner trust.
const index = (map: WorkspaceMap | null) => new Map(map?.memberships.map(g => [grantKey(g.login, g.project), g]));

function capabilities(grants: Map<string, Grant>, login: string, projects: string[]) {
  const roles = projects.map(id => grants.get(grantKey(login, id))?.role);
  if (!roles.length || roles.includes(undefined)) return [];
  return roles.includes("auditor") ? ["read"] : ["read", "answer"];
}

export function permittedRepositories(map: WorkspaceMap, login: string, repos: string[]) {
  const grants = index(map);
  return repos.flatMap(repo => {
    const scope = repositoryScope(map, repo);
    const allowed = capabilities(grants, login, scope.projects);
    return allowed.includes("read") ? [{ ...scope, answer: allowed.includes("answer") }] : [];
  });
}

export function previewChanges(before: WorkspaceMap | null, after: WorkspaceMap, repos: string[]) {
  const affected = new Set<string>();
  const oldProjects = new Map(before?.projects.map(p => [p.id, p]));
  const newProjects = new Map(after.projects.map(p => [p.id, p]));
  const changedOfferings = new Set(after.offerings.filter(o =>
    !isDeepStrictEqual(o, before?.offerings.find(old => old.id === o.id))).map(o => o.id));
  const orgChanged = !isDeepStrictEqual(before?.organisation, after.organisation);
  for (const [id, p] of newProjects) {
    if (orgChanged || !isDeepStrictEqual(p, oldProjects.get(id)) || p.offerings.some(o => changedOfferings.has(o))) affected.add(id);
  }
  for (const id of oldProjects.keys()) if (!newProjects.has(id)) affected.add(id);

  const oldGrants = index(before), newGrants = index(after);
  const logins = new Set<string>();
  const roleChanges = [];
  for (const key of new Set([...oldGrants.keys(), ...newGrants.keys()])) {
    const old = oldGrants.get(key), next = newGrants.get(key);
    const { project, login } = next ?? old!;
    logins.add(login.toLowerCase());
    if (old?.role === next?.role) continue;
    affected.add(project);
    roleChanges.push({ login, project, before: old?.role ?? null, after: next?.role ?? null });
  }

  const repositories = [];
  for (const repo of repos) {
    const prior = before ? repositoryProjects(before, repo) : [];
    const current = repositoryProjects(after, repo);
    const gained = [], lost = [];
    for (const login of logins) {
      const was = capabilities(oldGrants, login, prior), now = capabilities(newGrants, login, current);
      const added = now.filter(c => !was.includes(c)), removed = was.filter(c => !now.includes(c));
      if (added.length) gained.push({ login, capabilities: added });
      if (removed.length) lost.push({ login, capabilities: removed });
    }
    if (gained.length || lost.length || !isDeepStrictEqual(prior, current)) {
      for (const id of [...prior, ...current]) affected.add(id);
      repositories.push({ repo, before: prior, after: current, gained, lost });
    }
  }
  return { affectedProjects: [...affected].sort(), roleChanges, repositories };
}
