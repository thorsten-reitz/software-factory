// A workspace decision is a request, never a write to the active policy.
// Both submission and the runner rebuild the report from trusted host inputs.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { activeWorkspace, inspectWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { ends, readCache } from "./security-cache.ts";
import { eligibleExperiment, managedAssignments, scopedNotices, sourceFor } from "./security-experiments.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import {
  activeDecisions, previouslyAutomatic, publishEvent, readJournal, type Automatic, type Baseline, type Decision, type Journal, type Resolution,
} from "./security-history.ts";
import { compareImpact, projectImpact, replayImpact, type ImpactReport, type ImpactReplay, type ImpactSample } from "./security-impact.ts";
import { verifiedRevision, type PolicyPin } from "./security-local.ts";
import { digest, ensure, type Verified } from "./security-manifest.ts";
import type { Bindings } from "./security-payload.ts";
import type { PolicyInputs } from "./security-policy.ts";

export type AdoptionOptions = {
  now?: () => number;
  samples?: () => ImpactSample[];
  originals?: (references: ImpactReplay) => ImpactSample[];
};
export type BaselineStatus = {
  status: "automatic" | "automatic-pending" | "automatic-blocked" | "owner-required";
  at?: number; effectiveAt?: number; expiresAt?: number;
};
type Status = BaselineStatus["status"] | "none" | "review" | "pending" | "active" | "refused" | "identity-required" | "incomplete" | "ineligible";
type Review = {
  status: Status; at?: number; previous?: string; candidate?: string; effectiveAt?: number; expiresAt?: number;
  impact?: ReturnType<typeof projectImpact>; review?: string; correlation?: string;
};
const fingerprint = (value: unknown) => digest(canonicalJSON(value));
const pin = (row: Verified): PolicyPin => ({
  source: row.statement.source, commit: row.header.commit, digest: row.digest,
});
const approved = (journal: Journal) => journal.events.filter((e): e is Decision => e.outcome === "approved");
const pending = (journal: Journal) => {
  const resolved = new Set(journal.events.filter(e => e.outcome === "invalidated" || e.outcome === "active")
    .map(e => e.correlation));
  return approved(journal).filter(e => !resolved.has(e.correlation));
};
export function ownerRebindRequired(journal: Journal, binding: string) {
  return [...activeDecisions(journal, binding).values()].some(e => e.outcome === "active") ||
    pending(journal).some(e => e.binding === binding);
}
type Cache = ReturnType<typeof readCache>;
type Caches = Map<string, Cache>;

// Fresh reviews always show the live predecessor. When rechecking a signed
// comparison, preserve its original inputs for a peer that made the exact
// expected transition. Any other peer change requires fresh review.
function baseline(cfg: Config, bindings: Bindings, journal: Journal, row: Verified, caches: Caches,
                  relevant: string[], existing?: Decision): Baseline {
  const pins: Baseline["pins"] = [];
  for (const [project, active] of activeDecisions(journal, bindings.revision)) {
    if (!relevant.includes(project)) continue;
    const initial = existing && row.digest === active.candidate.digest
      ? existing.baseline.pins.find(p => p.project === project) : active.candidate;
    if (initial) pins.push({ ...initial, project });
  }
  return {
    settings: cfg.securityProfiles, pins,
    managedProjects: managedAssignments(cfg, bindings, previouslyAutomatic(journal)).filter(id => relevant.includes(id)),
    heads: [...caches].map(([source, cache]) => {
      const experiments = relevant.filter(p => !sourceFor(cfg, p) && sourceFor(cfg, p, bindings)?.[0] === source);
      return { source, digest: cache.chain.at(-1)!.digest, staging: cache.staging,
        ...(experiments.length && { experiments }) };
    }),
  };
}

function materials(bindings: Bindings, caches: Caches, base: Baseline, candidate: PolicyPin, now: number,
                   originalTargets?: string[]) {
  const notices: NonNullable<PolicyInputs["notices"]> = [];
  const sources = new Map<string, Verified[]>();
  for (const { source, digest, experiments } of base.heads) {
    const cache = caches.get(source)!;
    const last = cache.chain.findIndex(r => r.digest === digest);
    ensure(last >= 0);
    const chain = cache.chain.slice(0, last + 1);
    sources.set(source, chain);
    for (const row of chain) notices.push(...scopedNotices(row, experiments ?? []));
  }
  function locate(ref: PolicyPin) {
    const row = sources.get(ref.source)?.find(r => r.header.commit === ref.commit && r.digest === ref.digest);
    ensure(row?.statement.bundle);
    return row;
  }
  const row = locate(candidate);
  // A later scoped release may have superseded this candidate for a peer.
  // That peer keeps its active pin. Do not simulate a downgrade or silently
  // adopt a newer candidate on its behalf. Replay preserves the original set.
  const cache = caches.get(candidate.source)!;
  const targets = originalTargets ?? row.statement.bundle!.approval.projects.filter(project =>
    cache.latestStaged(project, bindings.revision)?.digest === row.digest);
  const current = base.pins.flatMap(ref => {
    const release = locate(ref);
    // Use the signed rule at this comparison's original cutoff. A peer
    // losing eligibility stops contributing an active baseline immediately.
    if (release.statement.bundle!.coverage.experimentRule) {
      const head = base.heads.find(h => h.source === ref.source);
      const latest = sources.get(ref.source)!.findLast(r => r.statement.bundle?.coverage.experimentRule &&
        r.statement.bundle.effectiveAt <= now);
      if (!head?.experiments?.includes(ref.project) || !latest ||
          !eligibleExperiment(bindings, ref.project, latest.statement.bundle!.coverage.experimentRule)) return [];
    }
    return [verifiedRevision(caches.get(ref.source)!, release, bindings, ref.project)];
  });
  const changed = targets.map(id => verifiedRevision(caches.get(candidate.source)!, row, bindings, id));
  const managedProjects = base.managedProjects;
  const before = { revisions: current, notices, now, managedProjects };
  const proposed = { managedProjects, revisions: [...current.filter(r => !targets.includes(r.project)), ...changed], notices, now };
  return { before, proposed, targets };
}

function owner(cfg: Config, login: string, project: string, revision: string) {
  const member = workspacePrincipal(cfg, login);
  ensure(member?.revision === revision && member.memberships.some(p => p.id === project && p.role === "owner"));
  return member;
}

function eligible(report: ImpactReport, project: string, row: Verified, cache: Cache, at: number, bindings: Bindings) {
  if (!report.complete || !report.affected.includes(project) || at >= ends(row)) return false;
  if (!allowedReplacement(project, row, cache, at, bindings)) return false;
  return !report.rows.some(r => r.projects.includes(project) && r.proposed.projects.some(p =>
    p.id === project && p.reasons.some(reason =>
      ["expired", "withdrawn", "update-required", "conflicting-notices", "invalid-notice"].includes(reason))));
}

function allowedReplacement(project: string, row: Verified, cache: Cache, at: number, bindings: Bindings) {
  const bundle = row.statement.bundle!;
  const automatic = !!bundle.coverage.experimentRule;
  // A fresh commit cannot resurrect an expressly withdrawn payload or
  // downgrade a mandatory baseline by reissuing an earlier version.
  for (const item of cache.chain) {
    for (const n of item.statement.notices) {
      if (n.project !== (automatic ? "*" : project) || n.effectiveAt > at) continue;
      const prior = cache.chain.find(r => r.header.commit === n.revision);
      const old = prior?.statement.bundle;
      if (n.type === "withdraw" && prior && old && (automatic ? old.coverage.experimentRule : old.approval.projects.includes(project)) &&
          (old.sha256 === bundle.sha256 ||
           cache.ruleDigest(prior, project, n.action, bindings) === cache.ruleDigest(row, project, n.action, bindings))) return false;
      const required = old?.coverage.mandatoryBaseline;
      const candidate = bundle.coverage.mandatoryBaseline;
      if (n.type === "require" && required && (!candidate ||
          candidate.id !== required.id || candidate.revision < required.revision)) return false;
    }
  }
  return true;
}

// Host-only read. A proposed binding can inspect the same signed organisation
// rule as a project view, without creating or copying a decision.
export function experimentPreview(cfg: Config, bindings: Bindings, projectIds: string[], now: number,
                                  journal = readJournal(cfg)) {
  const revisions: NonNullable<PolicyInputs["revisions"]> = [];
  const notices: NonNullable<PolicyInputs["notices"]> = [];
  const result = new Map<string, BaselineStatus>();
  const active = activeDecisions(journal, bindings.revision);
  const past = previouslyAutomatic(journal);
  const managed = managedAssignments(cfg, bindings, past);
  const caches: Caches = new Map();
  for (const project of projectIds) {
    const previous = past.has(project);
    const facts = bindings.map.projects.find(p => p.id === project)?.policyFacts;
    if (sourceFor(cfg, project) || (!facts && !previous) || !managed.includes(project)) continue;
    if (!eligibleExperiment(bindings, project)) {
      result.set(project, { status: "owner-required" });
      continue;
    }
    const source = sourceFor(cfg, project, bindings);
    result.set(project, { status: "automatic-blocked" });
    if (!source) continue;
    try {
      const [name] = source;
      const cache = caches.get(name) ?? readCache(cfg, name, now);
      caches.set(name, cache);
      const row = cache.experiment(now) ?? cache.experiment();
      if (!row) continue;
      const { coverage, effectiveAt } = row.statement.bundle!;
      if (!eligibleExperiment(bindings, project, coverage.experimentRule)) {
        result.set(project, { status: "owner-required" });
        continue;
      }
      const expiresAt = ends(row);
      const event = active.get(project);
      const applied = event?.outcome === "automatic" && event.candidate.digest === row.digest;
      const candidate = verifiedRevision(cache, row, bindings, project, !applied);
      const scoped = cache.chain.flatMap(r => scopedNotices(r, [project])).filter(n => n.project === project);
      const general = scoped.filter(n => !n.repo && !n.action && n.effectiveAt <= now);
      const deadline = Math.max(-1, ...general.filter(n => n.type === "require").map(n => n.effectiveAt));
      const held = general.some(n => n.type === "withdraw" ? n.revision === row.header.commit :
        n.effectiveAt === deadline && n.revision !== row.header.commit) ||
        (!applied && !allowedReplacement(project, row, cache, now, bindings));
      const status = held || expiresAt <= now ? "automatic-blocked" : applied ? "automatic" : "automatic-pending";
      revisions.push(candidate);
      notices.push(...scoped);
      result.set(project, { status, effectiveAt, expiresAt, ...(applied && { at: event.at }) });
    } catch { /* Keep the unavailable state. Never report a successful application on an unreadable cache. */ }
  }
  return { result, revisions, notices, managedProjects: managed };
}

export function adoption(load: () => Config, options: AdoptionOptions = {}) {
  const clock = options.now ?? Date.now;
  const samples = options.samples ?? (() => []);

  function comparison(cfg: Config, journal: Journal, project: string, binding: string, now: number, automatic = false) {
    const bindings = activeWorkspace(cfg);
    ensure(bindings.revision === binding);
    const source = sourceFor(cfg, project, automatic ? bindings : undefined);
    if (!source) return;
    const [name, settings] = source;
    const cache = readCache(cfg, name, now);
    const row = automatic ? cache.experiment(now) : cache.latestStaged(project, binding);
    if (!row) return;
    if (automatic) ensure(!settings.projects.includes(project) &&
      eligibleExperiment(bindings, project, row.statement.bundle!.coverage.experimentRule));
    const bundle = row.statement.bundle!;
    const affected = automatic ? [project] : bundle.approval.projects;
    const repos = new Set(bindings.map.projects.filter(p => affected.includes(p.id))
      .flatMap(p => p.repositories.map(r => r.toLowerCase())));
    const related = bindings.map.projects.filter(p => p.repositories.some(r => repos.has(r.toLowerCase())) ||
      affected.includes(p.id)).map(p => p.id);
    const caches: Caches = new Map([[name, cache]]);
    for (const p of related) {
      const other = sourceFor(cfg, p, bindings)?.[0];
      if (other && !caches.has(other)) caches.set(other, readCache(cfg, other, now));
    }
    const candidate = pin(row);
    const active = activeDecisions(journal, binding).get(project);
    const predecessor = active?.candidate ?? null;
    const matches = (e: { project: string; candidate: PolicyPin }) => e.project === project && e.candidate.digest === row.digest;
    const refusal = journal.events.find(e => matches(e) && e.outcome === "refused");
    const request = pending(journal).find(matches);
    const applied = active && matches(active) ? active : undefined;
    const original = request ?? (applied && approved(journal).find(e => e.correlation === applied.correlation));
    const base = baseline(cfg, bindings, journal, row, caches, related, original);
    const time = Math.max(now, bundle.effectiveAt);
    const { before, proposed, targets } = materials(bindings, caches, base, candidate, time, automatic ? [project] : undefined);
    const report = compareImpact(bindings, cfg.securityProfiles, before, proposed, targets, samples());
    const exempt = !automatic && settings.allowAuthorSignoff?.includes(project) === true;
    const canAdopt = eligible(report, project, row, cache, time, bindings);
    const canSign = exempt && canAdopt;
    return { candidate, predecessor, base, report, bundle, exempt, canAdopt, canSign, refusal, request, applied, expiresAt: ends(row) };
  }

  function prepare(cfg: Config, journal: Journal, login: string, project: string, binding: string, now: number) {
    const member = owner(cfg, login, project, binding);
    const change = comparison(cfg, journal, project, binding, now);
    if (!change) return;
    const { candidate, predecessor, report, bundle, exempt, canSign, refusal, request, applied, expiresAt } = change;
    const stamp = fingerprint({
      login: login.toLowerCase(), project, binding, candidate, predecessor,
      report: report.digest, affected: report.affected, signoff: "author-permitted",
    });
    const status: Status = refusal ? "refused" : applied && canSign ? "active" : !exempt ? "identity-required" :
      !report.complete ? "incomplete" : !canSign ? "ineligible" : request ? "pending" : "review";
    const view: Review = {
      status, candidate: candidate.commit, previous: (applied ? applied.predecessor : predecessor)?.commit,
      effectiveAt: bundle.effectiveAt, expiresAt,
      correlation: (refusal ?? applied ?? request)?.correlation,
      impact: projectImpact(report, project, member.repositories.map(r => r.repo)),
      ...(status === "review" && { review: stamp }),
    };
    return { ...change, view, stamp };
  }

  function unchanged(cfg: Config, binding: string, heads: Baseline["heads"]) {
    const current = load();
    ensure(current.dataDir === cfg.dataDir && isDeepStrictEqual(current.policySources, cfg.policySources) &&
      isDeepStrictEqual(current.securityProfiles, cfg.securityProfiles) && current.admin?.workspace?.enabled &&
      activeWorkspace(current).revision === binding);
    // A previously pending download can finish without changing the signed head.
    for (const { source, digest, staging } of heads) {
      const cache = readCache(current, source, clock());
      ensure(cache.chain.at(-1)?.digest === digest && cache.staging === staging);
    }
  }

  // A status read never adopts a candidate. Expose only outcome and times,
  // never the eligibility facts, publisher IDs or private assignment names.
  function baselines(binding: string, projectIds: string[]) {
    const cfg = load();
    const bindings = activeWorkspace(cfg);
    ensure(bindings.revision === binding);
    const { result } = experimentPreview(cfg, bindings, projectIds, clock());
    ensure(activeWorkspace(load()).revision === binding);
    return result;
  }

  function applyExperiments(cfg: Config, counts: { activated: number; pending: number; failed: number }) {
    if (!Object.values(cfg.policySources ?? {}).some(s => s.experimentOrganisation)) return;
    const bindings = activeWorkspace(cfg);
    const binding = bindings.revision;
    // Reuse verified snapshots on the common no-change path. A write
    // still rebuilds the comparison and checks the live head before commit.
    const caches: Caches = new Map();
    const active = activeDecisions(readJournal(cfg), binding);
    for (const { id: project } of bindings.map.projects) {
      if (sourceFor(cfg, project) || !eligibleExperiment(bindings, project)) continue;
      const source = sourceFor(cfg, project, bindings);
      if (!source) continue;
      try {
        const now = clock();
        const cache = caches.get(source[0]) ?? readCache(cfg, source[0], now);
        caches.set(source[0], cache);
        const row = cache.experiment(now);
        if (!row) {
          if (cache.experiment()) counts.pending++;
          continue;
        }
        const { coverage, effectiveAt, approval } = row.statement.bundle!;
        const rule = coverage.experimentRule!;
        if (!eligibleExperiment(bindings, project, rule) || now >= ends(row)) continue;
        const current = active.get(project);
        if (current?.outcome === "automatic" && current.candidate.digest === row.digest) continue;

        const journal = readJournal(cfg);
        const change = comparison(cfg, journal, project, binding, now, true);
        ensure(change && change.candidate.digest === row.digest);
        if (!change.canAdopt) continue;
        const { report, base, candidate, predecessor, expiresAt } = change;
        const event: Automatic = {
          outcome: "automatic", reason: "organisation-rule", actor: "factory", at: now, correlation: randomUUID(),
          project, binding, candidate, predecessor, effectiveAt, expiresAt, rule: { id: rule.id, revision: rule.revision },
          mandatoryBaseline: coverage.mandatoryBaseline!, author: approval.author, reviewer: approval.reviewer,
          approvedAt: approval.approvedAt, baseline: base, impact: report.replay,
          affected: report.affected, unchanged: report.unchanged,
        };
        unchanged(cfg, binding, base.heads);
        const at = clock();
        ensure(at >= effectiveAt && at < expiresAt && cache.experiment(at)?.digest === row.digest);
        publishEvent(cfg, journal, event);
        counts.activated++;
      } catch { counts.failed++; } // one unavailable experiment must not prevent independent decisions
    }
  }

  function review(login: string, project: string, binding: string): Review {
    const cfg = load();
    owner(cfg, login, project, binding);
    if (!sourceFor(cfg, project)) return baselines(binding, [project]).get(project) ?? { status: "none" };
    const journal = readJournal(cfg);
    const result = prepare(cfg, journal, login, project, binding, clock());
    unchanged(cfg, binding, result?.base.heads ?? []);
    ensure(readJournal(cfg).head === journal.head);
    return result?.view ?? { status: "none" };
  }

  function decide(login: string, project: string, binding: string, stamp: string, choice: "approve" | "refuse") {
    ensure(choice === "approve" || choice === "refuse");
    const cfg = load();
    owner(cfg, login, project, binding);
    const journal = readJournal(cfg);
    const now = clock();
    const result = prepare(cfg, journal, login, project, binding, now);
    ensure(result);
    const { candidate, predecessor, base, report, bundle, view } = result;
    const outcome = choice === "approve" ? "approved" : "refused";
    const earlier = journal.events.find(e => "review" in e && e.review === stamp && e.project === project &&
      e.actor === login.toLowerCase() && e.outcome === outcome && e.candidate.digest === candidate.digest);
    if (earlier && earlier.correlation === view.correlation) return review(login, project, binding);
    ensure(result.canSign && view.status === "review" && view.review === stamp);
    const decision: Decision = {
      project, binding, candidate, predecessor, actor: login.toLowerCase(), at: now,
      author: bundle.approval.author, reviewer: bundle.approval.reviewer, approvedAt: bundle.approval.approvedAt,
      effectiveAt: bundle.effectiveAt, expiresAt: view.expiresAt!, review: stamp,
      correlation: randomUUID(), outcome, reason: choice === "approve" ? "owner-requested" : "owner-refused",
      baseline: base, impact: report.replay, affected: report.affected, unchanged: report.unchanged,
    };
    unchanged(cfg, binding, base.heads);
    ensure(clock() < decision.expiresAt);
    publishEvent(cfg, journal, decision);
    return review(login, project, binding);
  }

  // Called only from the trusted host. Validate one request against one
  // immutable predecessor. A failed write leaves the previous pin intact.
  function apply() {
    const cfg = load();
    const counts = { activated: 0, pending: 0, invalidated: 0, failed: 0 };
    for (const request of pending(readJournal(cfg))) {
      try {
        const current = load();
        ensure(current.dataDir === cfg.dataDir);
        const journal = readJournal(current);
        const { actor, project, binding, correlation, predecessor, candidate } = request;
        if (!pending(journal).some(r => r.correlation === correlation)) continue;
        const now = clock();
        const member = workspacePrincipal(current, actor);
        let reason = "scope-changed";
        if (member?.revision === binding && member.memberships.some(m => m.id === project && m.role === "owner")) {
          const result = prepare(current, journal, actor, project, binding, now);
          reason = "review-changed";
          if (result?.canSign && result.stamp === request.review &&
              result.view.status === "pending" && result.view.correlation === correlation) {
            if (now < request.effectiveAt) { counts.pending++; continue; }
            unchanged(current, binding, result.base.heads);
            ensure(clock() < request.expiresAt);
            reason = "checks-passed";
          }
        }
        const outcome = reason === "checks-passed" ? "active" : "invalidated";
        const resolution: Resolution = {
          actor, project, binding, correlation, predecessor, candidate, at: now, outcome, reason,
        };
        publishEvent(current, journal, resolution);
        if (outcome === "active") counts.activated++;
        else counts.invalidated++;
      } catch { counts.failed++; } // retry only unresolved events on the next cycle
    }
    applyExperiments(cfg, counts);
    return counts;
  }

  function history(project: string) {
    return readJournal(load()).events.filter(e => e.project === project);
  }

  // Re-open the original map, verified pins and notice cutoffs. Changed
  // external input references fail closed instead of altering the old answer.
  function replay(correlation: string) {
    const cfg = load();
    const entry = readJournal(cfg).events.find((e): e is Decision | Automatic =>
      "impact" in e && e.correlation === correlation);
    ensure(entry);
    const { binding, baseline: base, candidate, impact } = entry;
    const current = inspectWorkspace(cfg);
    const bindings = binding === current.revision ? current : inspectWorkspace(cfg, binding);
    const caches = new Map(base.heads.map(({ source }) => [source, readCache(cfg, source, clock())]));
    const { before, proposed } = materials(bindings, caches, base, candidate, impact.evaluatedAt, impact.targets);
    const original = options.originals ? options.originals(impact) : samples();
    return replayImpact(impact, bindings, base.settings, before, proposed, original);
  }

  // The full comparison is only for a trusted host maintainer.
  function impact(project: string) {
    const cfg = load();
    const { revision } = activeWorkspace(cfg);
    const result = comparison(cfg, readJournal(cfg), project, revision, clock(), !sourceFor(cfg, project));
    ensure(result);
    unchanged(cfg, revision, result.base.heads);
    return result.report;
  }
  // A durable invalidation feed for #133. The proposed revision identifies
  // the review, never an execution grant. Re-resolve the actual mixed scope
  // with current inputs at execution time, even if this feed is empty.
  function rechecks(project: string) {
    const entries = history(project);
    const requests = new Map(entries.filter((e): e is Decision => e.outcome === "approved")
      .map(e => [e.correlation, e]));
    return entries.flatMap(e => {
      if (e.outcome !== "active" && e.outcome !== "automatic") return [];
      const report = e.outcome === "automatic" ? e.impact : requests.get(e.correlation)!.impact;
      return report.decisions.filter(d => d.projects.includes(project) && d.queueRef &&
          d.before.result !== d.proposed.result).map(d => ({
        correlation: e.correlation, at: e.at, binding: e.binding, repo: d.repo, action: d.action,
        queueRef: d.queueRef!, inputRef: d.inputRef, previous: d.before.revision,
        revision: d.proposed.revision, reason: "policy-changed" as const,
      }));
    });
  }
  return { review, decide, apply, history, replay, impact, rechecks, baselines };
}

// The normal host cycle checks only local decisions, before starting any
// new release pull. A damaged record must not interrupt unrelated work.
export function reconcileAdoptions(cfg: Config, load: () => Config, unavailable: () => void) {
  if (!Object.keys(cfg.policySources ?? {}).length) return;
  try {
    if (adoption(load).apply().failed) unavailable();
  } catch {
    unavailable();
  }
}
