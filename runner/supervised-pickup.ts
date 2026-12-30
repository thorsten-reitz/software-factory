// One installation-wide queue for the recording worker. Signals can only
// request work. A single witnessed compare-and-append arbitrates capacity,
// ownership, the start, cancellation and completion across runner processes.
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { acceptanceStore, acceptanceSummary, currentDecision } from "./acceptance-store.ts";
import { witnessPath } from "./action-history.ts";
import { registration, sessionKey } from "./agent-limits.ts";
import { currentConfig, type Config } from "./config.ts";
import { containerIssue, containerName, heldUntil, stopRequests } from "./control.ts";
import type { Execution } from "./engineering-contract.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { sessionReadable, supervision } from "./execution-scope.ts";
import { handoverHeld } from "./handover-store.ts";
import { limitUntil } from "./limit.ts";
import { draining } from "./migration-host.ts";
import { identity, selection, type Lease, type PickupHost, type Reason } from "./pickup-scope.ts";
import { inventoryDecision } from "./recovery.ts";
import { pullRevision } from "./publication-effects.ts";
import { publicationStore } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { reportStatus, reportStore } from "./supervised-report-store.ts";
import { outstanding, queue, queueKey, type Job, type Outcome } from "./supervised-queue.ts";
import { executionEffects, observing } from "./supervised-reconciliation.ts";
import { supervisionMode } from "./supervised-activation.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Signal = "poll" | "webhook" | "retry" | "restart";
type Selected = NonNullable<ReturnType<typeof selection>>;
const leaseMs = 60000;
const active = (j: Job) => !!j.owner && !j.stopped && !j.confirmed && (!!j.started || j.owner.until > Date.now());
const name = (j: Job) => containerName(j.origin.issue.repo, j.origin.issue.number);

export function supervisedDispatch(host: PickupHost) {
  try {
    const item = identity(host);
    if (!item || !host.worker) return false;
    const q = queue(item.cfg), job = q.latest(item.request);
    const current = selection(host);
    return !!job?.started && !job.confirmed && !!current && !current.reason && same(job, current) && !pause(item.cfg, job) &&
      supervisionMode(item.cfg, host.handover, item.plan, q, host.worker) === "enabled";
  } catch { return false; }
}

function same(job: Job, s: Selected) {
  return job.decision === fingerprint(s.decision) && fingerprint(job.origin) === fingerprint(s.origin);
}
function follows(prior: Job | undefined, { decision: d }: Selected) {
  if (!prior) return d.phase === "check" && !d.previous && !d.rework;
  if (!prior.confirmed || prior.execution.attempt !== d.previous) return false;
  const { phase } = prior.execution;
  if (phase === "accept") return prior.confirmed.outcome === "rework" && !!d.rework && d.phase === "build";
  if (d.rework) return prior.confirmed.outcome !== "passed" && d.phase === phase;
  return prior.confirmed.outcome === "passed" &&
    (phase === "check" && d.phase === "build" || phase === "build" && d.phase === "accept");
}

function publicationFor(cfg: Config, jobs: Job[], job: Job) {
  if (job.execution.phase !== "accept") return;
  const previous = jobs.find(j => j.execution.attempt === job.previous);
  if (previous?.execution.phase !== "build") return;
  const source = publicationStore(cfg, previous.execution).read()?.value;
  if (source && (!source.reference || source.reference !== previous.confirmed?.reference)) throw Error("Unconfirmed PR");
  return source;
}

function decisionFor(host: PickupHost, cfg: Config, jobs: Job[], job: Job) {
  const source = publicationFor(cfg, jobs, job);
  const record = acceptanceStore(cfg, job.execution).read()?.value;
  if (!record || !source || !host.implementation) return;
  return currentDecision(cfg, host.handover.actor, job.origin, record, source, host.implementation);
}

// A queued rework can go stale between intake, claim and start. Once
// started, its own #248 push will intentionally replace the previous head.
function reworkCurrent(host: PickupHost, cfg: Config, jobs: Job[], job: Job) {
  if (job.execution.phase !== "build" || job.started) return true;
  const prior = jobs.find(j => j.execution.attempt === job.previous);
  if (!prior || !publicationFor(cfg, jobs, prior)) return true;
  const result = decisionFor(host, cfg, jobs, prior);
  return result?.stage === "rework" && prior.confirmed?.reference === result.reference;
}

// Host evidence for #250. Only the latest, reported acceptance on the
// observed revision may contribute, including after the lease is closed.
export function currentAcceptance(host: PickupHost) {
  try {
    const s = selection(host);
    if (!s || s.reason) return;
    const q = queue(s.cfg), job = q.latest(s.origin.handover);
    if (!job?.confirmed || job.execution.phase !== "accept" || !same(job, s) ||
        pause(s.cfg, job) || !enrolled(s.cfg, job)) return;
    const decision = decisionFor(host, s.cfg, q.jobs, job);
    if (decision?.reference === job.confirmed.reference) return decision;
  } catch { return; }
}

// Read the last confirmed build only while it is still the current
// subject. Starting a replacement makes its predecessor historical.
export function publishedBuild(host: PickupHost) {
  try {
    const s = selection(host);
    if (!s || s.reason) return;
    const q = queue(s.cfg), job = q.latest(s.origin.handover);
    if (!job || !same(job, s) || pause(s.cfg, job)) return;
    const build = job.execution.phase === "accept" ? q.jobs.find(j => j.execution.attempt === job.previous) : job;
    if (!build || build.execution.phase !== "build" || build.confirmed?.outcome !== "passed" ||
        !enrolled(s.cfg, build) || fingerprint(build.origin) !== fingerprint(s.origin)) return;
    const publication = publicationStore(s.cfg, build.execution).read()?.value;
    if (publication?.reference === build.confirmed.reference && publication.origin === fingerprint(s.origin))
      return { cfg: s.cfg, origin: s.origin, publication };
  } catch { return; }
}

const restoring = (cfg: Config) => !!lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false });
function pause(cfg: Config, job: Job, observeOnly = false): Reason | undefined {
  if (job.stopped || !observeOnly && stopRequests(cfg).has(name(job))) return "stopped";
  if (heldUntil(cfg) || limitUntil(cfg) > Date.now() || draining(cfg, false) || restoring(cfg)) return "paused";
}

function admission(host: PickupHost, s: Selected, q: ReturnType<typeof queue>, running = false): Reason | undefined {
  if (q.claimed(s.origin.handover)) return "paused";
  if (restoring(s.cfg)) return "paused";
  const plan = host.handover.resolve();
  if (!plan || plan.ref.repo !== s.origin.issue.repo || plan.ref.repoId !== s.origin.issue.repoId) return "stale";
  const mode = supervisionMode(s.cfg, host.handover, plan, q, host.worker);
  if (mode === "unavailable") return "runtime";
  if (mode !== "enabled" && !(running && mode === "draining")) return "paused";
}

// No transport-specific identity and no caller-selected phase or token.
// Repeated signals merely locate the existing request, even after success.
export function signalPickup(host: PickupHost, signal: Signal) {
  return intake(host, signal);
}

function intake(host: PickupHost, signal: Signal, stopped?: ReadonlySet<string>): Reason | "requested" | "existing" {
  try {
    if (!["poll", "webhook", "retry", "restart"].includes(signal)) return "unbound";
    const s = selection(host);
    if (!s) return "unbound";
    const { cfg, origin, decision } = s;
    const q = queue(cfg), prior = q.latest(origin.handover);
    if (q.claimed(origin.handover)) return "paused";
    if (restoring(cfg)) return "paused";
    const target = containerName(origin.issue.repo, origin.issue.number);
    const cancelled = s.reason === "stopped" || stopped?.has(target) || stopRequests(cfg).has(target);
    if (prior && !prior.confirmed && !prior.stopped && cancelled) {
      if (executionEffects(cfg, prior.execution).uncertain) return "recovery";
      prior.stopped = Date.now();
      return q.save() ? "stopped" : "unavailable";
    }
    if (prior?.stopped) return "stopped";
    const hold = admission(host, s, q);
    if (hold && !cancelled) return hold;
    if (prior && same(prior, s)) return s.reason ?? "existing";
    if (!follows(prior, s)) return "stale";
    if (!cancelled && s.reason && !["dependency", "clarification", "validation", "review", "runtime"].includes(s.reason))
      return s.reason;
    const previous = prior?.execution.attempt;
    const attempt = fingerprint([queueKey, origin.handover, origin.issue, decision.phase, previous]);
    const job: Job = { origin, decision: fingerprint(decision), requested: Date.now(), previous,
      execution: { phase: decision.phase, session: randomUUID(), attempt } };
    if (!reworkCurrent(host, cfg, q.jobs, job)) return "stale";
    if (cancelled) job.stopped = Date.now();
    q.jobs.push(job);
    if (!q.save()) return "unavailable";
    return job.stopped ? "stopped" : s.reason ?? "requested";
  } catch { return "unavailable"; }
}

// capacity is the runner's budget after subtracting non-pickup jobs. It is
// never provided by the webhook or a client. Reclaim the same session after
// expiry. A running recording is reattached, never launched a second time.
export function claimPickup(host: PickupHost, capacity: number): Lease | undefined {
  try {
    const s = selection(host);
    if (!s || s.reason || !Number.isSafeInteger(capacity)) return;
    const { cfg, origin } = s, q = queue(cfg), job = q.latest(origin.handover);
    const reconcile = !!job?.started && stopRequests(cfg).has(name(job)) && executionEffects(cfg, job.execution).uncertain;
    if (!job || job.confirmed || !same(job, s) || pause(cfg, job, reconcile) || admission(host, s, q, !!job.started) ||
        !reworkCurrent(host, cfg, q.jobs, job)) return;
    const now = Date.now();
    if (job.owner) {
      if (job.owner.until > now) return;
      if (job.started && !enrolled(cfg, job)) return;
      const recovery = inventoryDecision({ live: !!job.started, published: false,
        uncertain: false, stopped: false, checkpoint: !!job.decision });
      if (recovery.action !== (job.started ? "reattach" : "resume")) return;
    }
    if (!job.started && (!Number.isSafeInteger(cfg.maxParallel) ||
        q.jobs.filter(active).length >= Math.min(capacity, cfg.maxParallel))) {
      // Readers cannot infer Legacy, triage or improvement occupancy from
      // this private queue. Record the scheduler's refusal once per wait.
      if (!job.capacityWait) {
        job.capacityWait = true;
        q.save();
      }
      return;
    }
    const token = randomUUID();
    delete job.capacityWait;
    job.owner = { key: fingerprint(token), until: Math.min(now + leaseMs, s.decision.validUntil),
      reattached: !!job.started };
    return q.save() ? { execution: job.execution, token } : undefined;
  } catch { return; }
}

function owned(host: PickupHost, lease: Lease) {
  const s = selection(host);
  if (!s || s.reason) return;
  const q = queue(s.cfg), job = q.latest(s.origin.handover);
  if (!job || !active(job) || !same(job, s) || admission(host, s, q, !!job.started) ||
      !job.owner || job.owner.until <= Date.now() ||
      job.owner.key !== fingerprint(lease.token) || fingerprint(job.execution) !== fingerprint(lease.execution)) return;
  return { cfg: s.cfg, q, job, worker: s.decision.worker, dependencies: s.decision.dependencies };
}

// Host-only capability check. A view, session id or expired lease cannot
// authorise a checkout, even if the recording is still using a slot.
export function runningPickup(host: PickupHost, lease: Lease) {
  const state = owned(host, lease);
  if (!state) return;
  const { cfg, job, worker } = state;
  if (!job.started || pause(cfg, job, observing(lease)) || !enrolled(cfg, job)) return;
  const prior = state.q.jobs.filter(j => j.origin.handover === job.origin.handover && j.confirmed)
    .map(j => ({ execution: j.execution, ...j.confirmed! }));
  return { cfg, origin: job.origin, worker, until: job.owner!.until, prior, dependencies: state.dependencies };
}

// Enrol through the same witnessed session boundary as #182. Even a fresh
// Legacy retry cannot adopt this session. The recording worker has no CLI,
// checkout, credentials, network or external dispatch method.
function enrolled(cfg: Config, job: Job, create = false) {
  const key = sessionKey(job.execution.session);
  const binding = fingerprint([queueKey, job.origin, job.decision, job.execution]);
  const store = sessionStore<string>(cfg, key), saved = store.read();
  return saved ? saved.value === binding : create && store.append(0, binding, Date.now());
}

export function startPickup(host: PickupHost, lease: Lease): boolean {
  try {
    const state = owned(host, lease);
    if (!state || state.job.started || !enrolled(state.cfg, state.job, true)) return false;
    // Recheck after enrolment. The start itself is the recording worker's
    // atomic write. No intent-to-external-process gap exists in this adapter.
    const ready = owned(host, lease);
    if (!ready || ready.job.started || pause(ready.cfg, ready.job) ||
        !reworkCurrent(host, ready.cfg, ready.q.jobs, ready.job)) return false;
    ready.job.started = Date.now();
    if (!ready.q.save()) return false;
    host.worker?.started?.(structuredClone(lease.execution));
    return true;
  } catch { return false; }
}

export function completePickup(host: PickupHost, lease: Lease, outcome: Outcome, reference: string) {
  try {
    if (!["passed", "failed", "rework", "clarification", "waiting"].includes(outcome) ||
        typeof reference !== "string" || !/^[a-f0-9]{64}$/.test(reference)) return false;
    const state = owned(host, lease);
    if (!state || !state.job.started || pause(state.cfg, state.job) === "stopped" ||
        !enrolled(state.cfg, state.job)) return false;
    // A recording with publication in progress cannot be advanced by a
    // successful tool call or a progress comment. The phase owner still
    // supplies the independent result reference after final publication.
    const report = reportStore(state.cfg, state.job.execution).read()?.value;
    const published = publicationFor(state.cfg, state.q.jobs, state.job);
    if (published) {
      const decision = decisionFor(host, state.cfg, state.q.jobs, state.job);
      if (!decision || decision.reference !== reference || !report || report.stage !== decision.stage ||
          report.recipient !== published.recipient || report.pull !== fingerprint(decision.pr)) return false;
    }
    if (lease.execution.phase === "build") {
      const publication = publicationStore(state.cfg, lease.execution).read()?.value;
      if (publication && (publication.reference !== reference || outcome !== "passed" || !publication.pull ||
          !report || !["built", "updated"].includes(report.stage) || report.recipient !== publication.recipient ||
          report.pull !== fingerprint(pullRevision(publication.pull)))) return false;
    }
    if (report && (report.state !== "published" || report.progress || report.stage === "question" ||
        outcome !== (report.stage === "waiting" ? "waiting" : report.stage === "rework" ? "rework" :
          ["rejected", "failed", "unresolved"].includes(report.stage) ? "failed" : "passed"))) return false;
    state.job.confirmed = { outcome, reference, at: Date.now() };
    return state.q.save();
  } catch { return false; }
}

function installed(cfg: Config) {
  return [witnessPath(cfg), join(cfg.dataDir, "workbench-sessions"), join(cfg.dataDir, "action-position")]
    .some(path => lstatSync(path, { throwIfNoEntry: false }));
}

// Persist stop requests before the runner removes their files, even if no
// worker is currently registered. A stale callback cannot undo the stop.
export function stopPickups(cfg: Config, stops: ReadonlyMap<string, unknown>, pending = new Set<string>()) {
  if (!stops.size || !installed(cfg)) return true;
  const q = queue(cfg);
  // A stop can arrive before the first poll or while the worker registry
  // is offline. Retain the request until a protected checkpoint exists.
  for (const target of stops.keys()) {
    if (q.jobs.some(j => name(j) === target && !j.confirmed)) continue;
    for (const repo of cfg.repos) {
      const issue = containerIssue(repo, target);
      if (issue && handoverHeld(cfg, repo, issue)) pending.add(target);
    }
  }
  let changed = false;
  for (const claim of q.local) {
    if (outstanding(claim) && !claim.revoked && stops.has(containerName(claim.repo, claim.issue))) {
      claim.revoked = { reason: "stop", at: Date.now() };
      changed = true;
    }
  }
  for (const job of q.jobs) {
    if (!job.confirmed && !job.stopped && stops.has(name(job))) {
      if (executionEffects(cfg, job.execution).uncertain) {
        pending.add(name(job));
        continue;
      }
      job.stopped = Date.now();
      changed = true;
    }
  }
  return !changed || q.save();
}

export function pickupOccupancy(cfg: Config) {
  return installed(cfg) ? queue(cfg).jobs.filter(active).length : 0;
}

export function schedulePickups(cfg: Config, slots: { free: number; held: boolean; stopped: ReadonlySet<string> },
                                hosts: readonly PickupHost[]) {
  try {
    for (const registered of hosts) {
      try {
        // A warm registry cannot keep an old deployment or grant alive.
        // Use the runner's current configuration at every admission.
        if (currentConfig(registered.handover.load()).dataDir !== cfg.dataDir) continue;
        const host = { ...registered, handover: { ...registered.handover, load: () => cfg } };
        intake(host, "poll", slots.stopped);
        const current = identity(host);
        if (slots.held || !current || draining(cfg, false)) continue;
        const job = queue(cfg).latest(current.request);
        // One automatic reattachment. If that worker also disappears, wait
        // for explicit recovery instead of filling the journal on every poll.
        if (!job || job.owner?.reattached || slots.stopped.has(name(job))) continue;
        const lease = claimPickup(host, slots.free);
        if (!lease) continue;
        if (job.started || startPickup(host, lease)) host.worker?.owned?.(lease);
      } catch { /* A missing registration holds this request. */ }
    }
    slots.free -= pickupOccupancy(cfg);
  } catch {
    // An unknown occupancy cannot release a slot or end an unrelated run.
    slots.free = 0;
    slots.held = true;
  }
}

// A checkout registers a limits grant without creating a dispatcher run.
// Only a matching witnessed pickup can account for that registration.
// Keep dispatcher-owned sessions subject to their full lineage checks.
export function engineeringReadable(cfg: Config, origin: EngineeringOrigin, execution: Execution, memberships: string[]) {
  const { issue, projects, project } = origin, { session } = execution;
  if (!projects.every(p => memberships.includes(p))) return false;
  const grant = registration(cfg, sessionKey(session));
  if (!grant || origin.route !== "recording" || supervision(cfg, session, true) !== "free")
    return sessionReadable(cfg, { sessionId: session, repo: issue.repo, issue: issue.number }, project, memberships);
  const job = queue(cfg).jobs.find(j => j.execution.session === session);
  return !!job?.started && !grant.parent && grant.repo === issue.repo && grant.issue === issue.number &&
    fingerprint(grant.owner.toLowerCase()) === origin.actor && fingerprint(job.origin) === fingerprint(origin) &&
    fingerprint(job.execution) === fingerprint(execution) && enrolled(cfg, job);
}

// A scoped read does not enqueue, claim, reattach, renew or start anything.
export function pickupView(host: PickupHost, login: string) {
  try {
    const item = identity(host);
    if (!item) return;
    const { cfg, request, pin } = item;
    const q = queue(cfg), job = q.latest(request);
    if (!job || job.origin.specification.pin !== pin) return;
    const { project, generation, issue } = job.origin;
    const member = workspacePrincipal(cfg, login);
    if (!member || !member.repositories.some(r => r.repo === issue.repo && r.projects.includes(project)) ||
        projectGenerations(cfg, member.revision).get(project) !== generation ||
        !engineeringReadable(cfg, job.origin, job.execution, member.memberships.map(m => m.id)) ||
        host.visible(member.login) !== true) return;
    const selected = selection(host);
    const last = q.jobs.findLast(j => j.origin.handover === request && j.confirmed);
    let reason: Reason | undefined;
    if (job.stopped) reason = "stopped";
    else if (!job.confirmed) {
      reason = !selected ? "unavailable" : !same(job, selected) ? "stale" :
        selected.reason ?? pause(cfg, job) ?? admission(host, selected, q);
      if (!reason && job.capacityWait) reason = "capacity";
      if (!reason && job.owner && job.owner.until <= Date.now()) reason = "recovery";
      if (!reason && !job.owner && q.jobs.filter(active).length >= cfg.maxParallel) reason = "capacity";
    }
    const effects = executionEffects(cfg, job.execution);
    if (effects.uncertain) reason = "recovery";
    const state = reason ? "held" : job.confirmed ? "confirmed" : job.started ? "running" :
      job.owner ? "claimed" : "requested";
    const next = reason === "clarification" || reason === "review" ? "owner" :
      reason === "dependency" ? "dependency" : reason === "recovery" && job.owner?.reattached ? "operator" :
      reason === "recovery" || reason === "capacity" ? "runner" :
      reason ? "operator" : job.confirmed?.outcome === "clarification" ? "owner" :
      job.confirmed?.outcome === "waiting" ? "dependency" :
      job.execution.phase === "check" && job.confirmed?.outcome === "passed" ? "builder" :
      job.execution.phase === "check" && job.confirmed?.outcome === "failed" ? "author" :
      job.confirmed ? "reviewer" : job.owner ? "worker" : "runner";
    const record = job.started && reportStore(cfg, job.execution).read()?.value;
    const report = record && reportStatus(record);
    const acceptance = job.execution.phase === "accept" && acceptanceStore(cfg, job.execution).read()?.value;
    const decision = acceptance && !reason && selected && same(job, selected) && !selected.reason &&
      decisionFor(host, cfg, q.jobs, job);
    const summary = acceptance && (decision && decision.reference === job.confirmed?.reference ?
      acceptanceSummary(acceptance) : { stage: "held", next: !acceptance.stage || !decision ? "operator" : "worker",
        holds: [!acceptance.stage ? "interrupted" : !decision ? "revalidate" : "report"] });
    const stale = summary && summary.stage === "held" && !decision;
    return { state: stale ? "held" : state, reason: stale ? reason ?? "stale" : reason,
      next: stale || effects.uncertain ? "operator" : !reason && report ? report.next : next,
      ...(effects.publication || effects.report ? { effects: {
        publication: effects.publication, report: effects.report, uncertain: effects.uncertain } } : {}),
      ...(summary && { acceptance: summary }),
      ...(report && { report }), route: job.origin.route, requested: job.requested,
      ...job.execution, previous: job.previous, started: job.started,
      last: last?.confirmed && { attempt: last.execution.attempt, outcome: last.confirmed.outcome, at: last.confirmed.at } };
  } catch { return; }
}
