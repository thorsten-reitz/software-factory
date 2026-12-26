// A workspace decision is a request, never a write to the active policy.
// Both submission and the runner rebuild the report from trusted host inputs.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { activeWorkspace, inspectWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { ends, readCache } from "./security-cache.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import {
  activeDecisions, publishEvent, readJournal, type Baseline, type Decision, type Journal, type Resolution,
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
type Status = "none" | "review" | "pending" | "active" | "refused" | "identity-required" | "incomplete" | "ineligible";
type Review = {
  status: Status; previous?: string; candidate?: string; effectiveAt?: number; expiresAt?: number;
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
    heads: [...caches].map(([source, cache]) => ({ source, digest: cache.chain.at(-1)!.digest, staging: cache.staging })),
  };
}

function materials(bindings: Bindings, caches: Caches, base: Baseline, candidate: PolicyPin, now: number,
                   originalTargets?: string[]) {
  const notices: NonNullable<PolicyInputs["notices"]> = [];
  const sources = new Map<string, Verified[]>();
  for (const { source, digest } of base.heads) {
    const cache = caches.get(source)!;
    const last = cache.chain.findIndex(r => r.digest === digest);
    ensure(last >= 0);
    const chain = cache.chain.slice(0, last + 1);
    sources.set(source, chain);
    for (const row of chain) notices.push(...row.statement.notices);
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
  const current = base.pins.map(ref => verifiedRevision(caches.get(ref.source)!, locate(ref), bindings, ref.project));
  const changed = targets.map(id => verifiedRevision(caches.get(candidate.source)!, row, bindings, id));
  const before = { revisions: current, notices, now };
  const proposed = { revisions: [...current.filter(r => !targets.includes(r.project)), ...changed], notices, now };
  return { before, proposed, targets };
}

function owner(cfg: Config, login: string, project: string, revision: string) {
  const member = workspacePrincipal(cfg, login);
  ensure(member?.revision === revision && member.memberships.some(p => p.id === project && p.role === "owner"));
  return member;
}

function sourceFor(cfg: Config, project: string) {
  return Object.entries(cfg.policySources ?? {}).find(([, source]) => source.projects.includes(project));
}

function eligible(report: ImpactReport, project: string, row: Verified, cache: Cache, at: number) {
  const bundle = row.statement.bundle!;
  if (!report.complete || !report.affected.includes(project) || at >= ends(row)) return false;
  // A fresh commit cannot resurrect an expressly withdrawn payload or
  // downgrade a mandatory baseline by reissuing an earlier version.
  for (const item of cache.chain) {
    for (const n of item.statement.notices) {
      if (n.project !== project || n.effectiveAt > at) continue;
      const prior = cache.chain.find(r => r.header.commit === n.revision);
      const old = prior?.statement.bundle;
      if (n.type === "withdraw" && prior && old?.approval.projects.includes(project) &&
          (old.sha256 === bundle.sha256 ||
           cache.ruleDigest(prior, project, n.action) === cache.ruleDigest(row, project, n.action))) return false;
      const required = old?.coverage.mandatoryBaseline;
      const candidate = bundle.coverage.mandatoryBaseline;
      if (n.type === "require" && required && (!candidate ||
          candidate.id !== required.id || candidate.revision < required.revision)) return false;
    }
  }
  return !report.rows.some(r => r.projects.includes(project) && r.proposed.projects.some(p =>
    p.id === project && p.reasons.some(reason =>
      ["expired", "withdrawn", "update-required", "conflicting-notices", "invalid-notice"].includes(reason))));
}

export function adoption(load: () => Config, options: AdoptionOptions = {}) {
  const clock = options.now ?? Date.now;
  const samples = options.samples ?? (() => []);

  function comparison(cfg: Config, journal: Journal, project: string, binding: string, now: number) {
    const source = sourceFor(cfg, project);
    if (!source) return;
    const [name, settings] = source;
    const cache = readCache(cfg, name, now);
    const row = cache.latestStaged(project, binding);
    if (!row) return;
    const bindings = activeWorkspace(cfg);
    ensure(bindings.revision === binding);
    const bundle = row.statement.bundle!;
    const affected = bundle.approval.projects;
    const repos = new Set(bundle.coverage.targets.flatMap(p => p.repositories.map(r => r.toLowerCase())));
    const related = bindings.map.projects.filter(p => p.repositories.some(r => repos.has(r.toLowerCase())) ||
      affected.includes(p.id)).map(p => p.id);
    const caches: Caches = new Map([[name, cache]]);
    for (const [id, other] of Object.entries(cfg.policySources ?? {})) {
      if (id !== name && other.projects.some(p => related.includes(p))) caches.set(id, readCache(cfg, id, now));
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
    const { before, proposed, targets } = materials(bindings, caches, base, candidate, time);
    const report = compareImpact(bindings, cfg.securityProfiles, before, proposed, targets, samples());
    const exempt = settings.allowAuthorSignoff?.includes(project) === true;
    const canSign = exempt && eligible(report, project, row, cache, time);
    return { candidate, predecessor, base, report, bundle, exempt, canSign, refusal, request, applied, expiresAt: ends(row) };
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

  function review(login: string, project: string, binding: string): Review {
    const cfg = load();
    owner(cfg, login, project, binding);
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
    return counts;
  }

  function history(project: string) {
    return readJournal(load()).events.filter(e => e.project === project);
  }

  // Re-open the original map, verified pins and notice cutoffs. Changed
  // external input references fail closed instead of altering the old answer.
  function replay(correlation: string) {
    const cfg = load();
    const entry = readJournal(cfg).events.find((e): e is Decision =>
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
    const result = comparison(cfg, readJournal(cfg), project, revision, clock());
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
      if (e.outcome !== "active") return [];
      const report = requests.get(e.correlation)!.impact;
      return report.decisions.filter(d => d.projects.includes(project) && d.queueRef &&
          d.before.result !== d.proposed.result).map(d => ({
        correlation: e.correlation, at: e.at, binding: e.binding, repo: d.repo, action: d.action,
        queueRef: d.queueRef!, inputRef: d.inputRef, previous: d.before.revision,
        revision: d.proposed.revision, reason: "policy-changed" as const,
      }));
    });
  }
  return { review, decide, apply, history, replay, impact, rechecks };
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
