import type { SecurityProfiles } from "./config.ts";
import type { Evidence } from "./security-evidence.ts";
import { composeProfiles } from "./security-composition.ts";
import { fossPolicy } from "./security-foss.ts";
import type { Pin } from "./security-catalogue.ts";
import type { Plan } from "./security-catalogue/composition.ts";

export const policyActions = ["send", "review-access", "verify-change", "release", "edit-offline"] as const;
export type PolicyAction = typeof policyActions[number];
export type PolicyScope = {
  revision: string; organisation: string; repo: string; workItem?: string;
  projects: { id: string; offerings: string[]; repositories: string[]; owners: string[] }[];
};

// Supplied by the trusted host adapter, never taken from the catalogue or a
// workspace request. The verified release records which projects must roll
// forward together on shared resources, even within one compatibility series.
export type ProjectRevision = {
  project: string; revision: string; bindingRevision: string; source: string;
  automatic?: boolean;
  ismsApproved: boolean; ownerApproved: boolean; active: boolean;
  effectiveAt: number; expiresAt: number; withdrawnAt?: number;
  mandatoryBaseline?: Pin; compatibility?: string;
  catalogues: unknown[]; plan: Plan;
  display?: { measure: Pin; en: string; de: string }[];
  rollout?: { sequence: number; projects: string[] };
};
type Notice = {
  project: string; repo?: string; action?: PolicyAction; effectiveAt: number;
  type: "require" | "withdraw"; revision: string;
};
export type PolicyInputs = {
  /** Hosted scopes remain managed even if their required signed row is absent. */
  managedProjects?: string[];
  now: number; revisions?: ProjectRevision[]; notices?: Notice[];
  inputs?: Record<string, string>; author?: string; evidence?: Evidence[];
};

type Mode = SecurityProfiles["mode"];
type Graph = ReturnType<typeof composeProfiles>;
type Selection = {
  id: string; mode: Mode; revision: string | null; reasons: string[];
  graph?: Graph; baseline?: Pin; compatibility?: string; rollout?: ProjectRevision["rollout"];
};

const time = (n: number) => Number.isSafeInteger(n) && n >= 0;
const reference = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(s);
export const relevant = (action: PolicyAction, check: PolicyAction) =>
  action === check || (action === "release" && check === "verify-change");

function adoption(row: ProjectRevision, action: PolicyAction, scope: PolicyScope, data: PolicyInputs) {
  const reasons: string[] = [];
  if (row.ismsApproved !== true) reasons.push("isms-approval-required");
  if (row.automatic === true) {
    const pin = row.plan.projects.find(p => p.id === row.project)?.automaticBaseline;
    if (row.ownerApproved !== false || !pin || row.mandatoryBaseline?.id !== pin.id ||
        row.mandatoryBaseline.revision !== pin.revision) reasons.push("invalid-profile");
  } else if (row.ownerApproved !== true) reasons.push("owner-approval-required");
  if (row.active !== true) reasons.push("inactive");
  if (!time(row.effectiveAt) || !time(row.expiresAt) || row.expiresAt <= row.effectiveAt)
    reasons.push("invalid-validity");
  else if (data.now < row.effectiveAt) reasons.push("not-yet-effective");
  else if (data.now >= row.expiresAt) reasons.push("expired");
  if (row.withdrawnAt !== undefined && (!time(row.withdrawnAt) || data.now >= row.withdrawnAt))
    reasons.push("withdrawn");

  return [...reasons, ...noticeStatus(scope, action, data, row.project, row.revision).reasons];
}

// The workspace and policy decision use the same notice applicability rules.
// Do not project private revision names, owners or unrelated announcements.
export function noticeStatus(scope: PolicyScope, action: PolicyAction, data: PolicyInputs,
                             project: string, revision: string | null) {
  const reasons: string[] = [];
  const notices: { project: string; type: "require" | "withdraw"; effectiveAt: number }[] = [];
  const required = new Map<string, { at: number; revisions: Set<string> }>();
  for (const n of data.notices ?? []) {
    if (n.project !== project || (n.repo !== undefined && n.repo.toLowerCase() !== scope.repo.toLowerCase())) continue;
    if (!time(n.effectiveAt) || !reference(n.revision) || !["require", "withdraw"].includes(n.type) ||
        (n.action !== undefined && !policyActions.includes(n.action))) {
      reasons.push("invalid-notice");
      continue;
    }
    if (n.action !== undefined && !relevant(action, n.action)) continue;
    const { type, effectiveAt } = n;
    if (type === "withdraw") {
      if (n.revision !== revision) continue;
      notices.push({ project, type, effectiveAt });
      if (data.now >= effectiveAt) reasons.push("withdrawn");
    } else if (data.now < effectiveAt) {
      if (n.revision !== revision) notices.push({ project, type, effectiveAt });
    } else {
      const key = JSON.stringify([n.repo?.toLowerCase(), n.action]);
      const prior = required.get(key);
      if (!prior || effectiveAt > prior.at)
        required.set(key, { at: effectiveAt, revisions: new Set([n.revision]) });
      else if (prior.at === effectiveAt) prior.revisions.add(n.revision);
    }
  }
  for (const { at, revisions } of required.values()) {
    const missing = !revision || !revisions.has(revision);
    if (revisions.size > 1) reasons.push("conflicting-notices");
    if (missing) reasons.push("update-required");
    if (missing || revisions.size > 1) notices.push({ project, type: "require", effectiveAt: at });
  }
  return { reasons, notices };
}

function select(scope: PolicyScope, project: PolicyScope["projects"][number], action: PolicyAction,
                data: PolicyInputs, settings: SecurityProfiles): Selection {
  const { id, offerings, repositories } = project;
  const required = new Set<string>();
  for (const repo of repositories) {
    const owner = repo.split("/")[0].toLowerCase();
    if (settings.requiredSources && Object.hasOwn(settings.requiredSources, owner))
      required.add(settings.requiredSources[owner]);
  }
  const mode = required.size || data.managedProjects?.includes(id) ? "managed" : settings.mode;
  const missing = (reason: string): Selection => ({ id, mode, revision: null, reasons: [reason] });
  if (!repositories.some(repo => repo.toLowerCase() === scope.repo.toLowerCase())) return missing("unresolved-binding");
  if (mode === "off") return { id, mode, revision: null, reasons: [] };
  if (required.size > 1) return missing("incompatible-sources");

  let candidate: ProjectRevision | ReturnType<typeof fossPolicy>;
  const result: Selection = { id, mode, revision: null, reasons: [] };
  if (mode === "foss") {
    candidate = fossPolicy(scope.organisation, id, offerings, scope.workItem);
  } else {
    const rows = data.revisions?.filter(r => r.project === id) ?? [];
    if (rows.length !== 1) return missing(rows.length ? "ambiguous-revision" : "missing-revision");
    const row = rows[0];
    if (!reference(row.source) || (required.size && !required.has(row.source))) return missing("wrong-source");
    if (row.bindingRevision !== scope.revision) return missing("stale-binding");
    if (!reference(row.revision)) return missing("invalid-revision");
    result.reasons = adoption(row, action, scope, data);
    result.baseline = row.mandatoryBaseline;
    result.compatibility = row.compatibility;
    result.rollout = row.rollout;
    candidate = row;
  }
  result.revision = candidate.revision;
  try {
    const { plan, catalogues } = candidate;
    const graph = composeProfiles(catalogues, plan, { project: id, ...(scope.workItem && { workItem: scope.workItem }) });
    const assigned = plan.projects.find(p => p.id === id)!;
    if (mode === "managed" && !!assigned.automaticBaseline !== ("automatic" in candidate && candidate.automatic === true))
      return missing("invalid-profile");
    if (plan.organisation.id !== scope.organisation ||
        JSON.stringify([...new Set(assigned.offerings)].sort()) !== JSON.stringify([...offerings].sort()))
      return missing("incomplete-scope");
    const baseline = result.baseline;
    if (baseline !== undefined && !plan.organisation.profiles.some(p =>
      p.id === baseline.id && p.revision === baseline.revision))
      return missing("missing-baseline");
    if (graph.usage === "example-only") result.reasons.push("example-only");
    result.graph = graph;
  } catch {
    // No candidate content, source details or cross-project traces escape.
    result.reasons.push("invalid-profile");
  }
  return result;
}

export function selectRevisions(scope: PolicyScope, action: PolicyAction, data: PolicyInputs, settings: SecurityProfiles) {
  if (!time(data.now) || !policyActions.includes(action) || !scope.revision || !scope.organisation ||
      !scope.repo || !scope.projects.length || new Set(scope.projects.map(p => p.id)).size !== scope.projects.length)
    throw new Error("Incomplete policy context");
  return [...scope.projects].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(project => select(scope, project, action, data, settings));
}
