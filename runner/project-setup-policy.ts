// Preview only. A setup grant permits seeing the effect on the proposed
// project, never the identities, grants or private rules of its peers.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { permittedRepositories, previewChanges, repositoryProjects } from "../admin/workspace-map.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { engineeringRoute } from "./agent-gate.ts";
import { currentConfig, securitySettings, type Config } from "./config.ts";
import { readFossAccess } from "./foss-access.ts";
import { experimentPreview, ownerRebindRequired, type BaselineStatus } from "./security-adoption.ts";
import { readJournal } from "./security-history.ts";
import { inspectResolved } from "./security-inspection.ts";
import { localPolicy } from "./security-local.ts";
import type { Bindings } from "./security-payload.ts";
import { policyActions, resolvePolicy, type PolicyInputs, type PolicyScope } from "./security-policy.ts";
import { assistanceStatus, engineeringStatus, type AssistantCatalogue } from "./workbench-routing.ts";

type Options = {
  catalogue?: AssistantCatalogue; now?: number;
  grantRevision?: (repo: string) => string | undefined;
};
type Status = BaselineStatus["status"] | "active" | "off" | "foss" | "unavailable";
type Check = {
  id: string; revision: number; action: string; kind: string; verified: boolean; currentVerified?: boolean; inherited: string[];
};
type Route = ReturnType<typeof engineeringStatus>;
export type ProjectSetupPolicy = {
  status: Status; reason: string; revision: string | null; baselineRevision?: number;
  blockers: string[]; mappingBlockers: string[]; checks: Check[];
  assistance: ReturnType<typeof assistanceStatus>;
  repositories: {
    repo: string; shared: boolean; mode: string; overrides: string[]; reasons: string[];
    constraints: string[]; checks: Check[]; current: Route; proposed: Route;
  }[];
};

const unique = (values: string[]) => [...new Set(values)].sort();

// A paused repository has passed the policy gate. Check that pausing it
// cannot conceal a hold or a newly allowed route on the next manual resume.
const eligible = (route: Route) => route.mode === "legacy" || route.reason === "paused";

function indirectChange(cfg: Config, active: Bindings | undefined, proposal: Bindings, shown: string[]) {
  // A changed peer or an old binding can also affect work outside the
  // selected project. The first map can even lift a mapless installation's
  // hold on unlinked repositories. Reveal only whether a transition exists.
  let candidates = cfg.repos;
  if (active) {
    const affected = new Set(previewChanges(active.map, proposal.map, cfg.repos).affectedProjects);
    const resources = new Set([...active.map.projects, ...proposal.map.projects]
      .filter(p => affected.has(p.id)).flatMap(p => p.repositories));
    candidates = candidates.filter(repo => resources.has(repo));
  }
  return candidates.some(repo => !shown.includes(repo) &&
    eligible(engineeringStatus(cfg, repo)) !== eligible(engineeringRoute(cfg, repo, undefined, proposal)));
}

function assistance(cfg: Config, login: string, project: string, active: Bindings | undefined, catalogue?: AssistantCatalogue) {
  const member = active && workspacePrincipal(cfg, login);
  if (member?.memberships.some(m => m.id === project)) return assistanceStatus(cfg, catalogue, { member, project });
  const host = assistanceStatus(cfg, catalogue);
  // A new project has no active generation to which an opt-in can be bound.
  return host.mode === "live" ? { mode: "held", reason: "access" } as const : host;
}

function resource({ revision, map }: Bindings, repo: string, ids: string[]): PolicyScope {
  return {
    organisation: map.organisation.id, repo, revision,
    projects: map.projects.filter(p => ids.includes(p.id)).map(p => ({
      id: p.id, offerings: p.offerings, repositories: p.repositories.length ? p.repositories : [repo],
      owners: map.memberships.filter(g => g.project === p.id && g.role === "owner").map(g => g.login),
    })),
  };
}

// Explain outstanding controls using verified candidates. A missing
// adoption remains inactive even when the host can verify its payload.
function inputs(scope: PolicyScope, read: ReturnType<typeof localPolicy>, same: boolean,
                experiments: ReturnType<typeof experimentPreview>, now: number) {
  const data: PolicyInputs = same ? read(scope, "send") : {
    now, revisions: [], notices: experiments.notices, managedProjects: experiments.managedProjects,
  };
  const missing = (id: string) => !data.revisions?.some(r => r.project === id);
  const peers = scope.projects.map(p => p.id);
  const candidates = experiments.revisions.filter(r => peers.includes(r.project) && missing(r.project));
  if (same && peers.some(id => missing(id) && !experiments.result.has(id) && data.managedProjects?.includes(id)))
    candidates.push(...(read(scope, "send", true).revisions ?? []).filter(r => !r.automatic && missing(r.project)));
  return { ...data, revisions: [...data.revisions ?? [], ...candidates] };
}

function access(cfg: Config, scope: PolicyScope, grantRevision: string, now: number) {
  return {
    inputs: { resource: scope.repo, grantRevision },
    evidence: readFossAccess(cfg, scope, grantRevision, now),
  };
}

// Old access evidence is informative only. Never transfer it across a
// revision, even when both maps happen to have identical project lists.
function previousAccess(cfg: Config, active: Bindings, login: string, repo: string, grant: string, now: number) {
  const visible = permittedRepositories(active.map, login, [repo])[0];
  if (!visible) return;
  const scope = resource(active, repo, visible.projects);
  const data = { ...localPolicy(cfg, { now: () => now })(scope, "review-access"), ...access(cfg, scope, grant, now) };
  return resolvePolicy(scope, "review-access", data, cfg.securityProfiles).checks
    .find(c => c.measure.id === "FOSS-ACCESS")?.verified;
}

// Use a distinct revision (e.g. "proposed") for any map change. Owner
// approvals and access reviews can only apply to the exact active map.
export function projectSetupPolicy(snapshot: Config, bindings: Bindings, project: string, login: string,
                                   options: Options = {}): ProjectSetupPolicy {
  const blocked = ["policy-unavailable"];
  const report: ProjectSetupPolicy = {
    status: "unavailable", reason: "unavailable", revision: null, checks: [], repositories: [],
    blockers: blocked, mappingBlockers: blocked, assistance: { mode: "unavailable", reason: "unavailable" },
  };
  try {
    const cfg = currentConfig(snapshot), settings = securitySettings(cfg.securityProfiles);
    const now = options.now ?? Date.now();
    const active = lstatSync(join(cfg.dataDir, "workspace-map"), { throwIfNoEntry: false }) ? activeWorkspace(cfg) : undefined;
    const { map } = bindings;
    const same = active?.revision === bindings.revision;
    if (same && !isDeepStrictEqual(active.map, map)) return report;
    // A proposal can never select an archived decision by its UUID.
    if (!same) bindings = { map, revision: "proposed" };
    const journal = readJournal(cfg);
    const mapping = new Set<string>();
    // Every v1 signature is tied to the global revision, even for an
    // unrelated offering edit. Require a coordinated host rebind.
    if (active && !same && ownerRebindRequired(journal, active.revision)) mapping.add("rebind-required");
    const target = map.projects.find(p => p.id === project);
    if (!same && indirectChange(cfg, active, bindings, target?.repositories ?? []))
      mapping.add("engineering-change");
    if (!project) return { ...report, mappingBlockers: [...mapping], blockers: [...mapping] };
    if (!target) return report;
    report.assistance = assistance(cfg, login, project, active, options.catalogue);
    const ids = unique([project, ...target.repositories.flatMap(repo => repositoryProjects(map, repo))]);
    const experiments = experimentPreview(cfg, bindings, ids, now, journal);
    const facts = target.policyFacts;
    const ownerRule = (r: string) => Object.hasOwn(settings.requiredSources ?? {}, r.split("/")[0].toLowerCase());
    const managed = experiments.managedProjects.includes(project) || settings.mode === "managed" ||
      target.repositories.some(ownerRule);
    const baseline = experiments.result.get(project);
    // A resource addition always changes the map revision. An experiment
    // that already adopted this exact rule may prepare a paused, unshared
    // repository under it. Never treat the proposed binding as active.
    let extending = false;
    if (!same && active && baseline?.status === "automatic-pending") {
      const before = active.map.projects.find(p => p.id === project);
      const added = target.repositories.filter(repo => !cfg.repos.includes(repo));
      if (before && added.length && added.every(repo => repositoryProjects(map, repo).length === 1) &&
          isDeepStrictEqual(active.map, { ...map, projects: map.projects.map(p => p !== target ? p :
            { ...p, repositories: p.repositories.filter(r => !added.includes(r)) }) })) {
        const current = experimentPreview(cfg, active, [project], now, journal);
        const applied = current.revisions.find(row => row.project === project && row.active && row.automatic);
        extending = current.result.get(project)?.status === "automatic" && !!applied &&
          experiments.revisions.some(row => row.project === project && row.revision === applied.revision && row.source === applied.source);
      }
    }
    report.status = baseline?.status ?? (managed ? "owner-required" : settings.mode === "off" ? "off" : "foss");
    report.reason = report.status.startsWith("automatic") ? "organisation-rule" :
      managed ? "owner-review" : report.status === "foss" ? "built-in" : "disabled";
    const blockers = new Set<string>();
    let approved = managed && !baseline;
    // The registration transaction adds a pause only for new entries. Never
    // disturb the existing schedule, even while constructing this preview.
    const projected = { ...cfg, repos: [...cfg.repos], paused: { ...cfg.paused } };
    for (const repo of target.repositories) {
      if (cfg.repos.includes(repo)) continue;
      projected.repos.push(repo);
      projected.paused[repo] = {};
    }
    const read = localPolicy(cfg, { now: () => now });
    // As in #174, a project with no repository still has an assessable
    // baseline. The synthetic key is never registered or returned.
    for (const repo of target.repositories.length ? target.repositories : [":setup"]) {
      const peers = repo === ":setup" ? [project] : repositoryProjects(map, repo);
      const scope = resource(bindings, repo, peers);
      const data = inputs(scope, read, same, experiments, now);
      const pin = data.revisions.find(r => r.project === project);
      if (pin?.mandatoryBaseline) report.baselineRevision = pin.mandatoryBaseline.revision;
      const grant = repo !== ":setup" && options.grantRevision?.(repo);
      if (same && grant) Object.assign(data, access(cfg, scope, grant, now));
      const previous = grant && !same && active ? previousAccess(cfg, active, login, repo, grant, now) : undefined;
      const actions = policyActions.filter(a => a !== "edit-offline").map(action => {
        const result = resolvePolicy(scope, action, data, settings);
        if (extending && result.projects.some(p => p.id !== project || !p.revision ||
            p.reasons.some(r => r !== "inactive"))) extending = false;
        if (result.conflicts.length || !result.policyReady && result.mode !== "off" &&
            (result.projects.some(p => p.id !== project && p.reasons.length) ||
             result.projects.every(p => !p.reasons.length) || pin?.active)) blockers.add("policy-conflict");
        return inspectResolved(scope, data, result, false);
      });
      const own = actions[0].projects.find(p => p.id === project)!;
      report.revision = own.revision;
      approved &&= !!pin?.active && !pin.automatic && actions.every(a => a.projects.find(p => p.id === project)?.current);
      const checks = actions.flatMap(a => a.checks.filter(c => c.action === a.action).map((c, i) => ({
        // Never bind a review to the inspector's process-local aliases.
        id: /^TOM-[a-f0-9]{16}$/.test(c.measure.id) ? "TOM-" + (i + 1) : c.measure.id,
        revision: c.measure.revision, action: c.action, kind: c.kind, verified: c.verified,
        ...(c.measure.id === "FOSS-ACCESS" && previous !== undefined && { currentVerified: previous }),
        inherited: unique(c.origins.map(o => o.project === project ? o.level : "shared")),
      })));
      if (repo === ":setup") { report.checks = checks; continue; }
      const current = engineeringStatus(cfg, repo), proposed = engineeringRoute(projected, repo, undefined, bindings);
      if (current.mode === "unavailable" || proposed.mode === "unavailable") mapping.add("policy-unavailable");
      if (current.reason !== "detached" && eligible(current) !== eligible(proposed))
        mapping.add("engineering-change");
      // Legacy also honours historical mandates if a private source later
      // disappears. Never use a public fallback to provision such a resource.
      if (["policy", "observed"].includes(proposed.reason) && ["foss", "off"].includes(actions[0].mode))
        blockers.add("policy-conflict");
      const shared = peers.length > 1;
      const overrides = [
        shared && "shared", scope.projects.some(p => p.repositories.some(ownerRule)) && "owner-mapping",
        settings.mode === "managed" && "organisation-policy", settings.publicDestinations?.length && "public-destinations",
        baseline && baseline.status !== "owner-required" && "organisation-rule",
        managed && report.reason === "owner-review" && "project-policy",
        facts?.customerObligations && "customer-obligations", facts?.requiresProfile && "profile-required",
        facts?.production && "production", ["customer", "sensitive"].includes(facts?.data ?? "") && "sensitive-data",
        checks.some(c => c.inherited.includes("offering")) && "offering",
      ].filter((value): value is string => typeof value === "string");
      const constraints = unique(actions.flatMap(a => Object.keys(a.constraints).map(k =>
        k === "maxApprovalMinutes" ? k + "=" + a.constraints.maxApprovalMinutes : k)));
      report.repositories.push({
        repo, shared, mode: actions[0].mode, current, proposed, overrides, checks,
        constraints, reasons: unique(actions.flatMap(a => a.reasons)),
      });
    }
    if (approved) report.status = "active";
    if (!extending && ["owner-required", "automatic-pending", "automatic-blocked"].includes(report.status)) blockers.add(report.status);
    return { ...report, mappingBlockers: [...mapping], blockers: unique([...blockers, ...mapping]) };
  } catch {
    return { ...report, status: "unavailable", reason: "unavailable", revision: null };
  }
}
