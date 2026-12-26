// Protected, host-only comparison. The owner receives projectImpact(), never
// the full report, the material inputs or the approvals in the synthetic queue.
import { securitySettings, type Config } from "./config.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { inspectResolved, type PolicyInspection } from "./security-inspection.ts";
import { digest, ensure } from "./security-manifest.ts";
import type { Bindings } from "./security-payload.ts";
import {
  policyActions, resolvePolicy, type PolicyAction, type PolicyInputs, type PolicyScope,
} from "./security-policy.ts";

type Settings = Config["securityProfiles"];
type Result = ReturnType<typeof resolvePolicy>;
export type ImpactSample = Pick<PolicyInputs, "author" | "evidence"> & {
  repo: string; workItem?: string; action: PolicyAction; inputs: Record<string, string>; queued?: string;
};
export type ImpactRow = {
  projects: string[]; repo: string; workItem: boolean; itemNumber?: number; action: PolicyAction;
  before: PolicyInspection; proposed: PolicyInspection;
  change: "blocked" | "permitted" | "changed" | "unchanged";
  requirementsChanged: boolean; revisionChanged: boolean; queued?: string; recheck: boolean;
  possibleRepos?: string[];
};
export type ImpactReplay = {
  format: "policy-impact/v1"; digest: string; bindingRevision: string; evaluatedAt: number;
  targets: string[]; context: string;
  decisions: {
    repo: string; projects: string[]; itemRef?: string; action: PolicyAction; inputRef: string; queueRef?: string;
    before: ReturnType<typeof decision>; proposed: ReturnType<typeof decision>;
  }[];
};
export type ImpactReport = {
  digest: string; complete: boolean; evaluatedAt: number; affected: string[]; unchanged: string[];
  rows: ImpactRow[]; projectRows: ImpactRow[]; replay: ImpactReplay;
};

const hash = (value: unknown) => digest(canonicalJSON(value));
const sorted = (values: string[]) => [...new Set(values)].sort();
function decision(result: Result) {
  // Keep the original answer as well as a fingerprint over all rule versions,
  // origins, constraints and applicable record times. Rechecking the same
  // answer later should not depend on the process-local UI aliases or clock.
  const { evaluatedAt, ...material } = result;
  return {
    revision: result.policyRevision, ready: result.ready, policyReady: result.policyReady,
    reasons: result.reasons, result: hash(material),
  };
}

function requirements(result: Result) {
  const checks = result.checks.map(({ verified, unverified, records, ...rule }) => rule);
  return hash({ checks, constraints: result.constraints, origins: result.constraintOrigins, conflicts: result.conflicts });
}

const missing = new Set([
  "ambiguous-revision", "wrong-source", "stale-binding", "invalid-revision", "invalid-validity",
  "invalid-notice", "invalid-profile", "missing-baseline", "incomplete-scope", "missing-requirement",
  "unresolved-binding", "incompatible-sources", "example-only", "isms-approval-required",
]);

function comparison(old: Result, next: Result): ImpactRow["change"] {
  const blocked = (r: Result) => !r.policyReady || r.reasons.some(reason => reason.startsWith("excluded-"));
  if ((old.ready && !next.ready) || (!blocked(old) && blocked(next))) return "blocked";
  if (!old.ready && next.ready) return "permitted";
  return decision(old).result === decision(next).result ? "unchanged" : "changed";
}

function resources({ map, revision }: Bindings) {
  const repos = new Map<string, PolicyScope>();
  for (const { id, offerings, repositories } of map.projects) {
    const owners = map.memberships.filter(m => m.project === id && m.role === "owner")
      .map(m => m.login.toLowerCase()).sort();
    for (const repo of repositories) {
      const key = repo.toLowerCase();
      const scope: PolicyScope = repos.get(key) ?? { organisation: map.organisation.id, revision, repo, projects: [] };
      scope.projects.push({ id, offerings, repositories, owners });
      repos.set(key, scope);
    }
  }
  return repos;
}

function reference(data: PolicyInputs, projects: Set<string>) {
  const revisions = (data.revisions ?? []).filter(row => projects.has(row.project))
    .map(({ catalogues, plan, ...pin }) => hash(pin)).sort();
  const notices = (data.notices ?? []).filter(n => projects.has(n.project)).map(hash).sort();
  return { revisions, notices };
}

// Use one clock, one scope and the same inputs on both sides. Baseline rows
// describe obligations even before the host has a concrete action to check.
// A concrete sample must include the inputs for the action it represents.
export function compareImpact(bindings: Bindings, settings: Settings, before: PolicyInputs, proposed: PolicyInputs,
                              targets: string[], samples: ImpactSample[] = []): ImpactReport {
  ensure(before.now === proposed.now && targets.length && sorted(targets).length === targets.length);
  const repos = resources(bindings);
  const all = sorted(bindings.map.projects.map(p => p.id));
  const relevant = new Set(targets);
  const affected = new Set<string>();
  const rows: ImpactRow[] = [], projectRows: ImpactRow[] = [];
  const decisions: ImpactReplay["decisions"] = [];
  // At setup a project may not yet have a repository. Resolve the full
  // baseline without inventing a repository grant. A later attachment
  // changes the binding revision and requires a new decision.
  for (const id of targets) {
    const project = bindings.map.projects.find(p => p.id === id);
    if (project && !project.repositories.length && proposed.revisions?.some(r => r.project === id && r.automatic)) {
      const repo = ":setup";
      const owners = bindings.map.memberships.filter(m => m.project === id && m.role === "owner").map(m => m.login);
      repos.set(repo, { revision: bindings.revision, organisation: bindings.map.organisation.id, repo,
        projects: [{ id, offerings: project.offerings, repositories: [repo], owners }] });
    }
  }
  let complete = targets.every(id => [...repos.values()].some(r => r.projects.some(p => p.id === id)));
  const located = new Map<string, string>();
  for (const sample of samples) {
    const key = sample.repo.toLowerCase();
    ensure(repos.has(key) && policyActions.includes(sample.action));
    ensure(sample.queued === undefined || !!sample.queued);
    if (sample.workItem !== undefined) {
      ensure(sample.workItem && (!located.has(sample.workItem) || located.get(sample.workItem) === key));
      located.set(sample.workItem, key);
    }
  }
  const possible = new Map<string, Set<string>>();
  for (const data of [before, proposed]) {
    for (const row of data.revisions ?? []) {
      const project = bindings.map.projects.find(p => p.id === row.project);
      const assignment = row.plan.projects.find(p => p.id === row.project);
      for (const item of assignment?.workItems ?? []) {
        const candidates = possible.get(item.id) ?? new Set<string>();
        const known = located.get(item.id);
        const names = project?.repositories.map(repo => repo.toLowerCase()) ?? [];
        // A reusable template can also name an item in a different
        // experiment. A trusted locator narrows it to its actual repository.
        if (known && row.automatic && !names.includes(known)) continue;
        if (known) ensure(names.includes(known));
        for (const name of known ? [known] : names) candidates.add(name);
        possible.set(item.id, candidates);
      }
    }
  }
  // Offline editing depends only on this binding and applicable notices.
  // Compute its independent answer once per side for all shown alternatives.
  const offline = (scope: PolicyScope) => ({
    old: resolvePolicy(scope, "edit-offline", before, settings),
    next: resolvePolicy(scope, "edit-offline", proposed, settings),
  });
  const compare = (scope: PolicyScope, alternative: ReturnType<typeof offline>, action: PolicyAction,
                   itemNumber?: number, sample?: ImpactSample, summary = false) => {
    const projects = sorted(scope.projects.map(p => p.id));
    const inputs = sample?.inputs ?? before.inputs;
    const evidence = sample?.evidence ?? before.evidence;
    const author = sample?.author ?? before.author;
    const inputsFor = (data: PolicyInputs) => summary
      ? { ...data, inputs: undefined, evidence: undefined, author: undefined }
      : { ...data, inputs, evidence, author };
    const oldData = inputsFor(before), newData = inputsFor(proposed);
    const old = action === "edit-offline" ? alternative.old : resolvePolicy(scope, action, oldData, settings);
    const next = action === "edit-offline" ? alternative.next : resolvePolicy(scope, action, newData, settings);
    const change = comparison(old, next);
    const inspect = (data: PolicyInputs, result: Result, edit: Result) => {
      const shown = inspectResolved(scope, data, result, edit.ready);
      return summary ? { ...shown, ready: false, policyReady: false, offline: false } : shown;
    };
    (summary ? projectRows : rows).push({
      repo: summary ? "" : scope.repo, projects, workItem: !!scope.workItem, itemNumber, action,
      before: inspect(oldData, old, alternative.old), proposed: inspect(newData, next, alternative.next),
      change: summary && change === "permitted" ? "changed" : change,
      requirementsChanged: requirements(old) !== requirements(next), revisionChanged: old.policyRevision !== next.policyRevision,
      queued: sample?.queued, recheck: !!sample?.queued && change !== "unchanged",
      possibleRepos: scope.workItem ? [...(possible.get(scope.workItem) ?? [])].sort() : undefined,
    });
    if (summary) return;
    if (change !== "unchanged") for (const id of projects) affected.add(id);
    // An item known only to a reusable template is deliberately held on a
    // shared repository if an explicit peer has no matching assignment.
    // Keep that blocked result in the comparison. It does not invalidate
    // the rest of either plan. Never ignore a missing concrete input.
    const heldItem = scope.workItem && !sample && [before, proposed].some(data =>
      data.revisions?.some(r => r.automatic && projects.includes(r.project) &&
        r.plan.projects.some(p => p.id === r.project && p.workItems.some(item => item.id === scope.workItem)))) &&
      next.projects.filter(p => p.reasons.includes("invalid-profile")).every(p =>
        proposed.revisions?.some(r => !r.automatic && r.project === p.id &&
          r.plan.projects.some(plan => plan.id === p.id && !plan.workItems.some(item => item.id === scope.workItem))));
    if (next.projects.some(p => targets.includes(p.id) && (p.mode !== "managed" || !p.revision)) ||
        next.reasons.some(reason => missing.has(reason) && !(heldItem && reason === "invalid-profile")) ||
        (sample && [old, next].some(r => r.reasons.some(reason =>
          ["missing-input", "missing-tool", "missing-destination", "missing-provider", "missing-model"].includes(reason))))) complete = false;
    decisions.push({
      repo: scope.repo, projects, action, before: decision(old), proposed: decision(next),
      ...(scope.workItem && { itemRef: hash(scope.workItem) }), ...(sample?.queued && { queueRef: hash(sample.queued) }),
      inputRef: hash({ inputs, author, evidence: evidence?.map(hash).sort() }),
    });
  };

  // An unrelated project has no edge to the targeted release. Walk every
  // repository attached to a target, including all its linked projects. Do
  // not let another project's unrelated resources enter a review digest.
  const summaries = new Map<string, PolicyScope["projects"][number]>();
  for (const key of [...repos.keys()].sort()) {
    const scope = repos.get(key)!;
    const ids = scope.projects.map(p => p.id);
    if (!ids.some(id => targets.includes(id))) continue;
    for (const project of scope.projects) {
      relevant.add(project.id);
      if (ids.length > 1) summaries.set(project.id, project);
    }
    const local = samples.filter(s => s.repo.toLowerCase() === key);
    const items = new Set(local.flatMap(s => s.workItem ? [s.workItem] : []));
    // Work-item keys are repository-qualified one-way identifiers. Without
    // a host-provided locator, conservatively inspect all possible bindings.
    for (const [item, names] of possible) if (names.has(key)) items.add(item);
    const sortedItems = [...items].sort();
    for (const workItem of [undefined, ...sortedItems]) {
      const itemNumber = workItem === undefined ? undefined : sortedItems.indexOf(workItem) + 1;
      const resource = { ...scope, workItem };
      const alternative = offline(resource);
      for (const action of policyActions) {
        const matching = local.filter(s => s.workItem === workItem && s.action === action)
          .sort((a, b) => hash(a).localeCompare(hash(b)));
        if (!matching.length) compare(resource, alternative, action, itemNumber);
        else for (const sample of matching) compare(resource, alternative, action, itemNumber, sample);
      }
    }
  }

  const context = hash({
    settings: securitySettings(settings), bindings: bindings.revision,
    before: reference(before, relevant), proposed: reference(proposed, relevant),
  });
  const material = {
    format: "policy-impact/v1" as const, bindingRevision: bindings.revision, targets: sorted(targets), context, decisions,
  };
  const replay = { ...material, evaluatedAt: before.now, digest: hash(material) };
  // A project can have only hidden shared repositories. Give its owner the
  // project's own obligations without using a real repo or any action inputs.
  for (const project of summaries.values()) {
    const repo = ":project";
    const scope = {
      revision: bindings.revision, organisation: bindings.map.organisation.id, repo,
      projects: [{ ...project, repositories: [...project.repositories, repo] }],
    };
    const alternative = offline(scope);
    for (const action of policyActions) compare(scope, alternative, action, undefined, undefined, true);
  }
  return {
    digest: replay.digest, complete, evaluatedAt: before.now, affected: [...affected].sort(),
    unchanged: all.filter(id => !affected.has(id)), rows, replay, projectRows,
  };
}

export function projectImpact(report: ImpactReport, project: string, allowedRepos: readonly string[]) {
  const allowed = new Set(allowedRepos.map(id => id.toLowerCase()));
  const relevant = report.rows.filter(row => row.projects.includes(project));
  // Do not infer a work item's repository from a project alone. It could be
  // assigned to a different shared resource the current owner cannot see.
  const visible = relevant.filter(row => allowed.has(row.repo.toLowerCase()) &&
    row.possibleRepos?.every(repo => allowed.has(repo)) !== false);
  const hidden = visible.length < relevant.length;
  if (hidden) visible.push(...report.projectRows.filter(row => row.projects.includes(project)));
  // Renumber after filtering so gaps never disclose hidden item counts.
  const numbers = new Map<string, Map<number, number>>();
  const rows = visible.map(({ projects, queued, possibleRepos, ...row }) => {
    if (row.itemNumber !== undefined) {
      const map = numbers.get(row.repo) ?? new Map<number, number>();
      if (!map.has(row.itemNumber)) map.set(row.itemNumber, map.size + 1);
      numbers.set(row.repo, map);
      row.itemNumber = map.get(row.itemNumber);
    }
    return row;
  });
  return { project, complete: report.complete && !!relevant.length, hidden, rows };
}

// Resolve against the original verified materials supplied by the host.
// A current catalogue, map or record must never silently replace a prior one.
export function replayImpact(replay: ImpactReplay, bindings: Bindings, settings: Settings,
                             before: PolicyInputs, proposed: PolicyInputs, samples: ImpactSample[] = []) {
  const now = replay.evaluatedAt;
  const rerun = compareImpact(bindings, settings, { ...before, now }, { ...proposed, now }, replay.targets, samples);
  ensure(canonicalJSON(rerun.replay) === canonicalJSON(replay));
  return rerun;
}
