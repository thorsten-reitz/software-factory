import { isDeepStrictEqual } from "node:util";
import type { Config } from "../runner/config.ts";
import { resolvePolicy, policyActions, type PolicyScope, type PolicyAction, type PolicyInputs } from "../runner/security-policy.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { ScopeError } from "./workspace-scope.ts";
import { activeWorkspace } from "./workspace-store.ts";
import { localPolicy } from "../runner/security-local.ts";

type Query = { revision: string; repo: string; project: string; workItem?: string; action: PolicyAction };
type Load = (scope: PolicyScope, action: PolicyAction, preview: boolean) => PolicyInputs;

function query(raw: unknown): Query {
  const fields = ["revision", "repo", "project", "workItem", "action"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Reflect.ownKeys(raw).some(k => typeof k !== "string" || !fields.includes(k))) throw new ScopeError("not-found");
  const { revision, repo, project, workItem, action } = { ...raw } as Query;
  if (typeof revision !== "string" || !revision || typeof repo !== "string" || typeof project !== "string" ||
      !policyActions.includes(action) || (workItem !== undefined &&
      (typeof workItem !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(workItem))))
    throw new ScopeError("not-found");
  return { revision, repo, project, workItem, action };
}

// Inspection uses the existing all-project read decision, even with profiles
// switched off. Neither the selected project nor a review grants execution.
export function workspaceSecurity(currentConfig: () => Config, login: string | null, load?: Load) {
  function current(q: Query) {
    const cfg = currentConfig();
    const member = workspacePrincipal(cfg, login);
    if (!member) throw new ScopeError("denied");
    if (member.revision !== q.revision) throw new ScopeError("scope-changed");
    const binding = member.repositories.find(r => r.repo === q.repo && r.projects.includes(q.project));
    if (!binding) throw new ScopeError("not-found");

    // The public membership projection omits other repositories and reviewers.
    // Derive them privately from the exact revision used for the read decision.
    const { revision, map } = activeWorkspace(cfg);
    if (revision !== member.revision) throw new ScopeError("scope-changed");
    const scope: PolicyScope = {
      revision, organisation: map.organisation.id, repo: binding.repo,
      ...(q.workItem !== undefined && { workItem: q.workItem }),
      projects: binding.projects.map(id => {
        const project = map.projects.find(p => p.id === id)!;
        const owners = map.memberships.filter(m => m.project === id && m.role === "owner")
          .map(m => m.login.toLowerCase()).sort();
        return { id, offerings: project.offerings, repositories: project.repositories, owners };
      }),
    };
    return { scope, settings: structuredClone(cfg.securityProfiles) };
  }

  function inspect(raw: unknown, preview: boolean) {
    try {
      const q = query(raw);
      const before = current(q);
      const inputs = (load ?? localPolicy(currentConfig()))(structuredClone(before.scope), q.action, preview);
      const result = resolvePolicy(before.scope, q.action, inputs, before.settings, preview);
      if (!isDeepStrictEqual(before, current(q))) throw new ScopeError("scope-changed");
      return result;
    } catch (error) {
      if (error instanceof ScopeError) throw error;
      throw new ScopeError("unavailable");
    }
  }
  return {
    preview: (request: unknown) => inspect(request, true),
    resolve: (request: unknown) => inspect(request, false),
  };
}
