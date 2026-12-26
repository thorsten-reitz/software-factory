import { createHash } from "node:crypto";
import { securitySettings, type SecurityProfiles } from "./config.ts";
import { publicCheck } from "./security-foss.ts";
import { canonicalJSON, type Level, type Measure, type Parameters, type Pin } from "./security-catalogue.ts";
import { evidenceBindings, verification, verified } from "./security-evidence.ts";
import {
  relevant, selectRevisions, type PolicyAction, type PolicyInputs, type PolicyScope,
} from "./security-revisions.ts";

export { policyActions, type PolicyAction, type PolicyInputs, type PolicyScope, type ProjectRevision } from "./security-revisions.ts";

type Selections = ReturnType<typeof selectRevisions>;
type Origin = { project: string; level: Level; id: string; path: Pin[] };
type Requirement = { measure: Measure; digest: string; origins: Origin[] };
type Conflict = { reason: string; projects: string[]; origins: Origin[] };
const levels: Level[] = ["organisation", "offering", "project", "work-item"];
const sets = ["allowedProviders", "allowedTools", "allowedDestinations"] as const;
const fields = { allowedProviders: "provider", allowedTools: "tool", allowedDestinations: "destination" } as const;
const sorted = (ids: string[]) => [...new Set(ids)].sort();
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const order = (a: Origin, b: Origin) => levels.indexOf(a.level) - levels.indexOf(b.level)
  || compare(a.id, b.id) || compare(a.project, b.project) || compare(canonicalJSON(a.path), canonicalJSON(b.path));
const pin = ({ id, revision }: Pin) => ({ id, revision });

function combine(rows: Selections, action: PolicyAction, publicTransfers: Set<string>) {
  const requirements = new Map<string, Requirement>();
  const constraints: Parameters = {};
  const sources = new Map<keyof Parameters, Set<Origin>>();
  const conflicts: Conflict[] = [];
  const profiles = new Map<string, { digest: string; project: string }>();
  const managed = rows.filter(r => r.mode === "managed" && r.graph);
  if (new Set(managed.map(r => r.compatibility)).size > 1)
    conflicts.push({ reason: "incompatible-revisions", projects: managed.map(r => r.id), origins: [] });
  const baselines = new Set(managed.map(r => canonicalJSON(r.baseline ? pin(r.baseline) : null)));
  if (baselines.size > 1)
    conflicts.push({ reason: "incompatible-baselines", projects: managed.map(r => r.id), origins: [] });

  function restrict(parameters: Parameters | undefined, origin: Origin) {
    if (!parameters) return;
    for (const name of sets) {
      const values = parameters[name];
      if (!values) continue;
      const prior = constraints[name];
      constraints[name] = prior ? prior.filter(v => values.includes(v)) : sorted(values);
      if (!sources.has(name)) sources.set(name, new Set());
      sources.get(name)!.add(origin);
    }
    const minutes = parameters.maxApprovalMinutes;
    if (minutes !== undefined && minutes <= (constraints.maxApprovalMinutes ?? Infinity)) {
      if (minutes !== constraints.maxApprovalMinutes) sources.set("maxApprovalMinutes", new Set());
      constraints.maxApprovalMinutes = minutes;
      sources.get("maxApprovalMinutes")!.add(origin);
    }
  }

  for (const row of rows) {
    if (!row.graph) {
      if (row.reasons.includes("invalid-profile"))
        conflicts.push({ reason: "invalid-profile", projects: [row.id], origins: [] });
      continue;
    }
    const used = new Set<string>();
    for (const { measure, digest, origins: paths } of row.graph.measures) {
      if (!relevant(action, measure.action)) continue;
      if (row.mode === "foss" && action === "send" &&
          (measure.id === publicCheck.id) !== publicTransfers.has(row.id)) continue;
      const entry = requirements.get(measure.id) ?? { measure, digest, origins: [] as Origin[] };
      const contributed: Origin[] = [];
      for (const { level, id, path, narrow } of paths) {
        const origin = { project: row.id, level, id, path };
        contributed.push(origin);
        for (const ref of path) used.add(ref.id);
        restrict(measure.rule.parameters, origin);
        restrict(narrow, origin);
      }
      if (entry.digest !== digest) {
        const all = [...entry.origins, ...contributed].sort(order);
        conflicts.push({ reason: "incompatible-measures", projects: sorted(all.map(o => o.project)), origins: all });
        continue;
      }
      entry.origins.push(...contributed);
      requirements.set(measure.id, entry);
    }
    for (const profile of row.graph.profiles) {
      if (!used.has(profile.id)) continue;
      const prior = profiles.get(profile.id);
      if (prior && prior.digest !== profile.digest)
        conflicts.push({ reason: "incompatible-profiles", projects: [prior.project, row.id], origins: [] });
      else if (!prior) profiles.set(profile.id, { digest: profile.digest, project: row.id });
    }
  }
  for (const name of sets) {
    if (constraints[name]?.length === 0) {
      const origins = [...sources.get(name)!].sort(order);
      conflicts.push({ reason: "empty-" + fields[name] + "-set", projects: sorted(origins.map(o => o.project)), origins });
    }
  }
  const constraintOrigins = Object.fromEntries([...sources].map(([key, values]) => [key, [...values].sort(order)]));
  return { constraints, constraintOrigins, conflicts, requirements: [...requirements.values()].sort((a, b) => compare(a.measure.id, b.measure.id)) };
}

// Identify the exact rule set separately from the evaluation time, evidence,
// adoption state and currently selected project. Never hash the user's content.
function policyRevision(scope: PolicyScope, action: PolicyAction, rows: Selections, settings: SecurityProfiles) {
  const projects = rows.map(({ id, mode, revision, graph, baseline, compatibility }) => ({
    id, mode, revision, baseline, compatibility,
    profiles: graph?.profiles.map(p => p.digest),
    measures: graph?.measures.map(m => [m.digest, m.origins]),
  }));
  return createHash("sha256").update(canonicalJSON({
    format: "security-policy/v1", binding: scope.revision, repo: scope.repo, workItem: scope.workItem, action, projects,
    publicDestinations: rows.some(r => r.mode === "foss") ? settings.publicDestinations ?? [] : undefined,
  })).digest("hex");
}

// Both preview and the service use this projection. An active policy and
// current evidence are prerequisites, never a substitute for authorisation.
export function resolvePolicy(scope: PolicyScope, action: PolicyAction, data: PolicyInputs,
                              host?: SecurityProfiles, preview = false) {
  const settings = securitySettings(host);
  const rows = selectRevisions(scope, action, data, settings);
  const mode = rows.every(r => r.mode === rows[0].mode) ? rows[0].mode : "mixed";
  const inputs = data.inputs ?? {};
  const contextFor = (project: string) => ({
    project, owners: scope.projects.find(p => p.id === project)!.owners,
    projectRevision: rows.find(row => row.id === project)!.revision!,
    bindingRevision: scope.revision, repo: scope.repo, workItem: scope.workItem,
    now: data.now, author: data.author, inputs,
  });
  const publicTransfers = new Set<string>();
  // A trusted classification can select the FOSS public check only for the
  // specific projects it covers. It cannot replace a managed requirement.
  if (action === "send" && settings.publicDestinations?.includes(inputs.destination)) {
    for (const row of rows) {
      if (row.mode === "foss" && row.graph && verified(publicCheck, contextFor(row.id), data.evidence ?? []))
        publicTransfers.add(row.id);
    }
  }
  const { constraints, constraintOrigins, conflicts, requirements } = combine(rows, action, publicTransfers);
  const projects = rows.map(({ id, mode, revision, reasons }) => ({ id, mode, revision, reasons: sorted(reasons) }));
  const blockers = [...projects.flatMap(p => p.reasons), ...conflicts.map(c => c.reason)];
  // A scoped successor may coexist with a peer's compatible active pin.
  // A release that explicitly changes both projects still needs both owners.
  for (const { rollout } of rows) {
    if (rollout && rows.some(p => p.mode === "managed" && rollout.projects.includes(p.id) &&
        (!p.rollout || p.rollout.sequence < rollout.sequence))) blockers.push("shared-approval-required");
  }
  const reasons: string[] = [];
  for (const name of sets) {
    const allowed = constraints[name];
    if (!allowed?.length) continue;
    const value = inputs[fields[name]];
    if (!value) reasons.push("missing-" + fields[name]);
    else if (!allowed.includes(value)) reasons.push("excluded-" + fields[name]);
  }

  const checks = requirements.map(({ measure, origins }) => {
    const unverified: string[] = [];
    const records = [];
    for (const project of sorted(origins.map(o => o.project))) {
      const context = { ...contextFor(project), maxApprovalMinutes: constraints.maxApprovalMinutes };
      const record = verification(measure, context, data.evidence ?? []);
      if (record) records.push({ project, ...record });
      else unverified.push(project);
    }
    if (measure.inputs.some(k => !Object.hasOwn(inputs, k) || typeof inputs[k] !== "string" || !inputs[k].trim()))
      reasons.push("missing-input");
    if (unverified.length) reasons.push("unverified");
    return {
      measure: pin(measure), action: measure.action, kind: measure.rule.type,
      ...(measure.rule.type === "manual-review" && { reviewerRole: measure.rule.reviewerRole }),
      inputs: measure.inputs, validity: { ...measure.verification.validity, boundTo: evidenceBindings(measure) },
      origins: origins.sort(order), verified: !unverified.length, unverified, records,
    };
  });

  for (const row of rows) {
    if (row.mode === "off" || !row.graph || action === "edit-offline") continue;
    const has = (a: PolicyAction, kind?: Measure["rule"]["type"]) =>
      row.graph!.measures.some(({ measure }) => measure.action === a && (!kind || measure.rule.type === kind));
    if (!has(action) || (action === "review-access" && !has(action, "manual-review")) ||
        (action === "release" && !has("release", "manual-review")) ||
        (relevant(action, "verify-change") && !has("verify-change", "machine-check")))
      blockers.push("missing-requirement");
  }
  const policyReady = !preview && mode !== "off" && !blockers.length;
  return {
    format: "security-policy/v1" as const, mode, preview, evaluatedAt: data.now, action,
    repo: scope.repo, ...(scope.workItem && { workItem: scope.workItem }),
    bindingRevision: scope.revision, policyRevision: policyRevision(scope, action, rows, settings),
    projects, checks, constraints, constraintOrigins, conflicts, reasons: sorted([...blockers, ...reasons]),
    policyReady, ready: policyReady && !reasons.length,
  };
}
