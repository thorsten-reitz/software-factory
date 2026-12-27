import { isDeepStrictEqual } from "node:util";
import type { Config } from "../runner/config.ts";
import { resolvePolicy, policyActions, type PolicyScope, type PolicyAction, type PolicyInputs } from "../runner/security-policy.ts";
import { inspectPolicy } from "../runner/security-inspection.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import { activeWorkspace } from "./workspace-store.ts";
import { localPolicy } from "../runner/security-local.ts";
import { executionStatus } from "../runner/agent-gate.ts";
import { projectCalls } from "../runner/agent-limits.ts";

type Query = { revision: string; repo: string; project: string; workItem?: string; action: PolicyAction };
export type ActionSelection = { model?: string; scenario?: string };
export type AgentView = {
  assistance?: {
    revision: string; purpose: string; provider: string; model: string; destination: string; audience: string;
    operations: string[]; classifications: string[]; sources: number; maxCalls: number; maxBytes: number;
    expiresAt: number; exclusions: string[];
  };
  calls?: ReturnType<typeof projectCalls>;
  scenario?: string; provenance?: import("../runner/security-provenance.ts").ProvenanceView;
  status: string; reasons: string[]; next: string; pending: boolean; inherited: string[];
  evaluatedAt: number; validUntil: string; user: string; service: string; classification: string[];
  provider: string; model: string; tools: string[]; writes: string[]; destinations: string[];
  sources: string[]; models: string[]; observed?: number; changes?: number; demoModels?: string[];
};
export type PolicyLoad = {
  (scope: PolicyScope, action: PolicyAction, preview: boolean, selection?: ActionSelection): PolicyInputs;
  // Optional read-only host projection. Never expose the runner dispatch interface.
  inspectAction?: (scope: PolicyScope, selection: ActionSelection, reader: string, sourceRevision?: string)
    => AgentView | undefined;
};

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
export function workspaceSecurity(currentConfig: () => Config, login: string | null, load?: PolicyLoad) {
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
    return { cfg, context: {
      scope, settings: structuredClone(cfg.securityProfiles),
      sources: structuredClone(cfg.policySources), dataDir: cfg.dataDir,
    } };
  }

  function evaluate<T>(raw: unknown, run: (q: Query, scope: PolicyScope, settings: Config["securityProfiles"], read: PolicyLoad) => T) {
    try {
      const q = query(raw);
      const { cfg, context } = current(q);
      const result = run(q, context.scope, context.settings, load ?? localPolicy(cfg));
      if (!isDeepStrictEqual(context, current(q).context)) throw new ScopeError("scope-changed");
      return result;
    } catch (error) {
      if (error instanceof ScopeError) throw error;
      throw new ScopeError("unavailable");
    }
  }
  function resolve(raw: unknown, preview: boolean) {
    return evaluate(raw, (q, scope, settings, read) =>
      resolvePolicy(scope, q.action, read(structuredClone(scope), q.action, preview), settings, preview));
  }

  // Only the verified selection in workspaceReader supplies a work-item key
  // and source revision. Never serialize the unrestricted #164 result.
  function inspect(target: Omit<Query, "action">, preview: boolean, sourceRevision?: string, selection: ActionSelection = {}) {
    return evaluate({ ...target, action: "send" }, (q, scope, settings, read) => {
      // The local host supplies one policy snapshot across actions. Injected
      // evidence providers may need action-specific inputs and records.
      const snapshot = load ? undefined : read(structuredClone(scope), q.action, preview);
      const actions = policyActions.filter(action => action !== "edit-offline").map(action => {
        const data = snapshot ?? read(structuredClone(scope), action, preview, selection);
        if (sourceRevision && data.inputs?.sourceRevision !== undefined && data.inputs.sourceRevision !== sourceRevision)
          throw new ScopeError("stale");
        const bound = sourceRevision ? { ...data, inputs: { ...data.inputs, sourceRevision } } : data;
        return inspectPolicy(scope, action, bound, settings, preview);
      });
      const agent = !preview && login && load?.inspectAction?.(scope, selection, login, sourceRevision);
      // Even an exact digest can disclose a short excerpt by comparison.
      // Keep the result of the checks, but withhold private content bindings.
      if (agent && agent.provenance?.status !== "allow") {
        for (const row of actions) {
          delete row.bindings.payloadDigest;
          delete row.bindings.artefactDigest;
        }
      }
      if (Object.values(selection).some(v => v !== undefined) && !agent) throw new ScopeError("not-found");
      const runtime = executionStatus(currentConfig(), q.repo);
      const calls = !preview && !agent && scope.workItem && login
        ? projectCalls({ load: currentConfig, visible: () => false }, login,
          { repo: q.repo, workItem: scope.workItem, revision: q.revision }, new Map()) : undefined;
      return { login, revision: q.revision, project: q.project, repo: q.repo, preview, actions, runtime, calls,
        ...(agent && { agent }) };
    });
  }

  return {
    preview: (request: unknown) => resolve(request, true),
    resolve: (request: unknown) => resolve(request, false),
    inspect,
  };
}
