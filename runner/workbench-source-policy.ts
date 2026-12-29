// These interfaces belong to the runner. A search string or an opaque
// result handle never supplies a repository, root, credential or grant.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { validRevision } from "../admin/workspace-contribution-store.ts";
import { repositoryScope } from "../admin/workspace-map.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { validExecution } from "./agent-mandates.ts";
import { owns, registration, sessionKey, sessionLimited } from "./agent-limits.ts";
import { currentConfig, REPO_NAME } from "./config.ts";
import { deploymentEligibility } from "./deployment-eligibility.ts";
import { currentWatchFile } from "./context-watch-passage.ts";
import { readFossAccess } from "./foss-access.ts";
import { assistanceRevision, fossReady, fossSessionRevoked, type FossSession } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Evidence } from "./security-evidence.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy, type PolicyScope } from "./security-policy.ts";
import { validHandling, type Handling, type SourceScope } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { assistantPlan, type AssistantHost, type AssistantItem } from "./workbench-routing.ts";
import { underRoot, type SourceDocument } from "./workbench-source-content.ts";
import { validItem, type SavedSelection } from "./workbench-source-selection.ts";

export type Use = "search" | "read" | "model" | "cite" | "handover";
export type SourcePin = {
  id: string; repo: string; repoId: string; sourceId: string; revision: string; digest: string;
  project: string; generation: string; handling: Handling; uses: Use[];
  watch?: { id: string; offering: string };
} & ({ kind: "file"; root: string; path: string; mode: string } | { kind: "issue"; number: number });

// A reviewed input set for one consumer. This is never a dispatch ticket.
// The adapter supplies only approved tree entries or exact issue versions.
export type SourcePlan = Pick<FossSession, "actor" | "session" | "binding" | "service" | "deployment" |
  "installation" | "catalogueDigest" | "provider" | "model" | "destination" | "audience" | "expiresAt"> & {
  version: 1; item: AssistantItem; resources: SourcePin[]; complete: boolean; eligibility?: string;
};
export type Release = { binding: string; handling: Handling; expiresAt: number };
export type SourceHost = {
  eligible?: (revision: string | undefined, sourceRules: string[]) => boolean;
  target: AssistantHost; now: () => number;
  // Reopen authenticated decisions, not the user's current attachment list.
  reviewed: () => SourcePlan | undefined;
  grantRevision: (repo: string) => string | undefined;
  // Re-resolve the head, stable resource and actual principal + service ACL.
  current: (id: string, actor: string, service: string) => SourcePin | undefined;
  // Context-only watches have their own evidence provider, never a job.
  watchEvidence?: (pin: SourcePin, scope: PolicyScope) => Evidence[];
  load: (pin: SourcePin) => SourceDocument | undefined;
  saved: () => SavedSelection | undefined;
  release: (binding: string) => Release | undefined;
};
export function requireSource(ok: unknown): asserts ok {
  if (!ok) throw Error("Source unavailable");
}
const sha = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const id = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(s);
const exact = (value: object, keys: string[]) => Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function resourceShape(pin: SourcePin) {
  // Never strip a private artifact, scenario or experiment marker and
  // accidentally import the remainder as an ordinary repository source.
  const keys = ["id", "repo", "repoId", "sourceId", "revision", "digest", "project", "generation", "handling", "uses"];
  if (pin.watch) {
    if (!exact(pin.watch, ["id", "offering"])) return false;
    keys.push("watch");
  }
  return exact(pin, [...keys, "kind", ...(pin.kind === "file" ? ["root", "path", "mode"] : ["number"])]);
}
export function permits(h: Handling, plan: SourcePlan) {
  return validHandling(h) && h.categories.length > 0 && h.categories.every(c => c === "public" || c === "synthetic") &&
    !h.obligations.length && h.destinations.includes(plan.destination) && h.audiences.includes(plan.audience);
}

export function sourcePolicy(host: SourceHost, plan: SourcePlan, pin?: SourcePin, use: Use = "read") {
  const { target } = host, { item, actor, binding } = plan;
  const cfg = currentConfig(target.load()), now = host.now();
  const principal = workspacePrincipal(cfg, actor);
  requireSource(principal && principal.revision === binding && target.binding === binding &&
    actor === target.actor && item.project === target.project && plan.version === 1 &&
    plan.service === "workbench-assistant" && id(plan.session) && Number.isSafeInteger(now) && now > 0 &&
    Number.isSafeInteger(plan.expiresAt) && now < plan.expiresAt &&
    [plan.provider, plan.model, plan.destination, plan.audience, plan.installation].every(id) &&
    plan.resources.length <= 64 && new Set(plan.resources.map(r => r.id)).size === plan.resources.length &&
    fingerprint(host.reviewed() ?? null) === fingerprint(plan) && fingerprint(target.resolve() ?? null) === fingerprint(item));
  const { revision, map } = activeWorkspace(cfg);
  const generations = projectGenerations(cfg, binding);
  requireSource(validItem(item) && revision === binding && generations.get(item.project) === item.generation &&
    !fossSessionRevoked(cfg, plan.session) && !sessionLimited(cfg, plan.session) &&
    principal.memberships.some(m => m.id === item.project && m.role !== "auditor"));
  if (plan.deployment === "test") {
    const env = cfg.agentExecution;
    requireSource(env && validExecution(env) && env.deployment === "test" && env.target === plan.installation);
  } else {
    const catalogue = target.catalogue?.();
    requireSource(catalogue && fingerprint(catalogue) === plan.catalogueDigest);
    const live = { ...target, load: () => cfg, catalogue: () => catalogue };
    const route = assistantPlan(live, "model").scope;
    requireSource(route && route.deployment === plan.deployment && route.installation === plan.installation &&
      route.provider === plan.provider && route.model === plan.model && route.destination === plan.destination &&
      route.audience === plan.audience && fingerprint(route.item) === fingerprint(item));
    if (pin) requireSource(assistantPlan(live, "source").scope);
  }

  // Resolve both policies independently. Adding a watched or contributing
  // resource to this transient policy scope never alters workspace bindings.
  const decisions: string[] = [];
  const rules = pin?.handling.deploymentRules ?? [];
  if (host.eligible) requireSource(host.eligible(plan.eligibility, rules));
  else requireSource(!plan.eligibility && !rules.length);
  if (plan.eligibility) decisions.push(plan.eligibility);
  function check(repo: string, projects: string[], workItem: string, watch?: SourcePin) {
    const grantRevision = host.grantRevision(repo);
    requireSource(projects.length && grantRevision && sha(grantRevision));
    const scope: PolicyScope = { revision, organisation: map.organisation.id, repo, workItem,
      projects: projects.map(project => {
        const p = map.projects.find(p => p.id === project)!;
        return { id: p.id, offerings: p.offerings, repositories: watch ? [...p.repositories, repo] : p.repositories,
          owners: map.memberships.filter(m => m.project === p.id && m.role === "owner").map(m => m.login) };
      }) };
    if (!host.eligible) requireSource(deploymentEligibility(cfg, [scope], undefined, now).allowed);
    const data = localPolicy(cfg, { now: () => now })(scope, "review-access");
    const evidence = watch ? host.watchEvidence?.(structuredClone(watch), structuredClone(scope)) ?? [] :
      readFossAccess(cfg, scope, grantRevision, now);
    const policy = resolvePolicy(scope, "review-access", { ...data, inputs: { resource: repo, grantRevision }, evidence },
      cfg.securityProfiles);
    const send = resolvePolicy(scope, "send", data, cfg.securityProfiles);
    requireSource(fossReady(policy) && policy.ready && fossReady(send));
    decisions.push(fingerprint([policy.policyRevision, send.policyRevision, grantRevision, evidence]));
  }

  let scope: SourceScope;
  const root = registration(cfg, sessionKey(plan.session));
  if (item.type === "draft") {
    requireSource(cfg.deploymentEligibility === undefined);
    requireSource(!root && item.owner.toLowerCase() === actor.toLowerCase());
    scope = { draft: fingerprint(item), projects: [item.project] };
    // A draft has no GitHub ACL. Check the project's current policy sources,
    // including mandatory assignments on any of its existing repositories.
    const project = map.projects.find(p => p.id === item.project)!;
    const data = localPolicy(cfg, { now: () => now })({ revision, organisation: map.organisation.id,
      repo: "", projects: [{ ...project, owners: [] }] }, "send");
    requireSource(cfg.securityProfiles?.mode === "foss" && !data.managedProjects?.includes(item.project) &&
      !project.repositories.some(r => Object.hasOwn(cfg.securityProfiles?.requiredSources ?? {}, r.split("/")[0].toLowerCase())));
    decisions.push(fingerprint([assistanceRevision, scope, cfg.securityProfiles]));
  } else {
    const grant = principal.repositories.find(r => r.repo === item.repo);
    requireSource(item.type === "issue" && grant?.answer && grant.projects.includes(item.project) &&
      root && !root.parent && root.repo === item.repo && root.issue === item.number && owns(cfg, root, actor, binding));
    scope = { repo: item.repo, issue: item.number, projects: grant.projects };
    check(item.repo, grant.projects, policyWorkItem(item.repo, "issue", item.number));
  }
  const projects = new Set(scope.projects);
  if (pin) {
    requireSource(resourceShape(pin) && id(pin.id) && id(pin.repoId) && id(pin.sourceId) && REPO_NAME.test(pin.repo) && sha(pin.digest) &&
      plan.resources.some(p => fingerprint(p) === fingerprint(pin)) &&
      generations.get(pin.project) === pin.generation && Array.isArray(pin.uses) && pin.uses.includes(use) &&
      pin.uses.every(k => ["search", "read", "model", "cite", "handover"].includes(k)) && permits(pin.handling, plan) &&
      (pin.kind === "file" ? underRoot(pin.path, pin.root) && ["100644", "100755"].includes(pin.mode) &&
        /^[a-f0-9]{40}$/.test(pin.revision) : pin.kind === "issue" && validRevision("issue", pin.revision) &&
        Number.isSafeInteger(pin.number) && pin.number > 0));
    if (item.type === "issue" && pin.repo.toLowerCase() === item.repo.toLowerCase()) {
      requireSource(pin.repoId === item.repoId);
      if (pin.kind === "issue" && pin.number === item.number)
        requireSource(pin.sourceId === item.sourceId && pin.revision === item.sourceRevision);
    }
    let origin: string[];
    if (pin.watch) {
      requireSource(pin.kind === "file" && id(pin.watch.id) && !repositoryScope(map, pin.repo).projects.length &&
        (!pin.watch.id.startsWith("context:") || currentWatchFile(cfg, actor, pin)) &&
        !cfg.repos.some(r => r.toLowerCase() === pin.repo.toLowerCase()) &&
        principal.memberships.some(m => m.id === pin.project) &&
        map.projects.some(p => p.id === pin.project && p.offerings.includes(pin.watch!.offering)));
      origin = [pin.project];
    } else {
      const grant = principal.repositories.find(r => r.repo === pin.repo);
      requireSource(grant && grant.projects.includes(pin.project));
      origin = grant.projects;
    }
    for (const p of origin) projects.add(p);
    check(pin.repo, origin, policyWorkItem(pin.repo, pin.kind, pin.kind === "issue" ? pin.number : pin.sourceId),
      pin.watch ? pin : undefined);
    requireSource(fingerprint(host.current(pin.id, actor, plan.service) ?? null) === fingerprint(pin));
  }
  return { cfg, now, scope, projects: [...projects].sort(), evidence: fingerprint(decisions) };
}
