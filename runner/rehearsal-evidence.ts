// #286. Only the trusted controller can populate this snapshot. A browser
// selects a run, never an actor, a path, requirements, findings or results.
import { REPO_NAME } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { legacyImages, supervisedImages, type SupervisedImages } from "./supervised-compatibility.ts";
import type { verifiedCalls } from "./workbench-release.ts";
import type { inspectReleaseLegacy } from "./workbench-release-legacy.ts";
import type { PilotReview } from "./workbench-release-pilot.ts";

const plan = {
  ci: ["A", "operator"], upgrade: ["A", "operator"], grants: ["A", "owner"],
  assistant: ["A", "consultant"], legacy: ["A", "operator"], rollback: ["A", "operator"],
  browser: ["B", "consultant"], handover: ["B", "owner"], restriction: ["B", "operator"],
  engineering: ["C", "operator"], recovery: ["C", "operator"], domain: ["C", "reviewer"],
} as const;
export type StepId = keyof typeof plan;
export const rehearsalSteps = Object.keys(plan) as StepId[];
type Role = typeof plan[StepId][1];
type Milestone = typeof plan[StepId][0];
type GrantScope = "provider" | "repository" | "publication";
export type RehearsalState = "pending" | "denied" | "failed" | "stale" | "unknown" | "verified";
type Reason = "verified" | "recording" | "incomplete" | "denied" | "failed" | "unavailable" | "expired" |
  "changed" | "inventory" | "uncertain" | "review" | "missing" | "edit-mix";
type Review = Pick<PilotReview, "answer" | "citations" | "edits"> & { reference: string };
type Details = { reviews?: Review[]; expected?: string; actual?: string; url?: string;
  originals?: {kind:string;reference:string}[] };
export type RehearsalStep = {
  id: StepId; milestone: Milestone; role: Role; actor: string; state: RehearsalState; reason: Reason;
  at?: number; reference?: string; revision: string; details?: Details;
};
type Identity = {
  actor: string; startedAt: number;
  run: string; project: string; generation: string; delivery: string; deliveryRevision: number;
  candidate: string; target: string; previous: string; previousCommit: string; recording: boolean;
};
export type RehearsalRecord = Identity & {
  version: string; revision: string; steps: RehearsalStep[]; milestones: Record<Milestone, RehearsalState>;
  images: { role: string; expected: string; installed: string; protocol: string;
    expectedProtocol: string; commit: string; version: string }[];
  grants: { scope: GrantScope; expiresAt: number; allowed: boolean }[];
};

type Grant = { scope: GrantScope; revision: string; expiresAt: number; allowed: boolean };
type Legacy = NonNullable<Awaited<ReturnType<typeof inspectReleaseLegacy>>>;
type Saved = { sequence: number; reference: string };
export type RehearsalFacts = {
  ci: { commit: string; runs: { name: string; subject: string; result: string; reference: string }[] };
  upgrade: { before: string; after: string; priorCommit: string; currentCommit: string };
  grants: { approvals: Record<GrantScope, string> };
  assistant: { live: boolean; calls: ReturnType<typeof verifiedCalls>; reviews: Review[]; writes: number;
    accepted: number; rejected: number; disabled: boolean };
  legacy: Legacy;
  rollback: { restored: string; preserved: boolean; held: boolean; pickups: number; receipt: string };
  browser: { decision: string; example: string; specification: string; reviewed: boolean };
  handover: { specification: string; issue: number; observed: number; reservation: string; receipt: string };
  restriction: { refused: boolean; witness: string; receivers: Record<"model" | "issue" | "pr" | "report" | "push", boolean> };
  engineering: { route: "supervised" | "recording" | "legacy"; attachment: string; head: string;
    originalCI: string[]; acceptance: string; tested: boolean };
  recovery: { backup: Saved; restore: { status: "held"; sequence: number; pruned: number; running: number; unknown: number };
    drained: boolean; reconciled: boolean; witness: string };
  domain: { expected: string; actual: string; decision: "pending" | "accepted" | "refused"; head: string };
};
type Receipt<K extends StepId> = {
  id: K; scope: string; actor: string; at: number; expiresAt: number;
  outcome: "observed" | "failed" | "denied" | "pending" | "uncertain";
  facts?: RehearsalFacts[K];
};
export type RehearsalSource = Identity & {
  format: "rehearsal-source/v1"; actors: Record<Role, string>; images: SupervisedImages;
  // Registered by the independent collector, never supplied by the page.
  guidance?: { provider:string; model:string; maxCalls:number; maxCostCents:number;
    assistant:string; publisher:string; observer:string; legacyRepo?:string };
  // #252 can belong to an outcome on another installation, while the
  // controller presents the release plan which includes that outcome.
  off?: Pick<Identity, "project" | "generation" | "delivery" | "deliveryRevision">;
  repo: string; pr?: number; head?: string; legacyHead?: string; policy: string;
  specification?: string; handover?: string; checks: string[]; grants: Grant[];
  // Pinned separately by the controller. A missing original and an operation
  // which has not started yet must remain distinguishable.
  pins: Partial<Record<StepId, string>>;
  observations: { [K in StepId]?: Receipt<K> };
};

const grantScopes = ["provider", "repository", "publication"] as const;
const components = ["runner", "admin", "job"] as const;
const uuid = (v: string) => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const sha = (v: string) => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const hash = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const login = (v: string) => typeof v === "string" && GITHUB_LOGIN.test(v);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const name = (v: string) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const text = (v: string) => typeof v === "string" && v.trim().length && v.length <= 8192 && v.isWellFormed() &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(v);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Unavailable rehearsal evidence");
}

function identity(s: RehearsalSource): Identity {
  const { run, actor, startedAt, project, generation, delivery, deliveryRevision,
    candidate, target, previous, previousCommit, recording } = s;
  check(s.format === "rehearsal-source/v1" && uuid(run) && login(actor) && positive(startedAt) &&
    name(project) && uuid(generation) && uuid(delivery) && positive(deliveryRevision) && sha(candidate) &&
    name(target) && name(previous) && sha(previousCommit) && typeof recording === "boolean");
  return { run, actor, startedAt, project, generation, delivery, deliveryRevision,
    candidate, target, previous, previousCommit, recording };
}

// Never reuse an existing run directory for a second candidate, even if a
// release tag and display name are identical. Current PR/grant changes
// invalidate only their dependants without changing this original run ID.
export function rehearsalBinding(s: RehearsalSource) {
  check(typeof s.repo === "string" && REPO_NAME.test(s.repo));
  if (s.off) check(name(s.off.project) && uuid(s.off.generation) && uuid(s.off.delivery) && positive(s.off.deliveryRevision));
  return fingerprint([s.format, identity(s), s.repo, s.images.reviewed, s.off, ...s.guidance ? [s.guidance] : []]);
}

const needsGrants = (id: StepId) => !["ci", "upgrade", "rollback", "recovery"].includes(id);
function scope(s: RehearsalSource, id: StepId) {
  const actor = s.actors[plan[id][1]];
  return fingerprint([rehearsalBinding(s), id, actor, s.policy,
    id === "ci" && s.checks, id !== "ci" && s.images.installed, needsGrants(id) && s.grants,
    needsGrants(id) && id !== "grants" && s.pins.grants,
    id === "legacy" && [s.legacyHead, s.pins.assistant],
    ["browser", "handover", "engineering", "domain"].includes(id) && s.specification,
    ["handover", "engineering", "domain"].includes(id) && s.handover,
    ["engineering", "domain"].includes(id) && [s.pr, s.head, s.pins.handover],
    id === "domain" && s.pins.engineering]);
}

// Called only by a trusted collector after verifying the source and actor.
// Persist the pin independently of the mutable availability of the original.
export function rehearsalReceipt<K extends StepId>(s: RehearsalSource, id: K, at: number, expiresAt: number,
    outcome: Receipt<K>["outcome"], facts?: RehearsalFacts[K]) {
  const receipt: Receipt<K> = { id, at, expiresAt, actor:s.actors[plan[id][1]], scope:scope(s,id),
    outcome, ...(facts && {facts}) };
  return { receipt, pin:fingerprint(receipt) };
}

type Finding = Pick<RehearsalStep,"state" | "reason" | "details">;
const pending: Finding = { state:"pending", reason:"incomplete" };
const changed: Finding = { state:"stale", reason:"changed" };
const failed: Finding = { state:"failed", reason:"failed" };
const denied: Finding = { state:"denied", reason:"denied" };
const unknown: Finding = { state:"unknown", reason:"unavailable" };
const expired: Finding = { state:"stale", reason:"expired" };
const proven = (s: RehearsalSource, details?: Details): Finding =>
  ({ state:"verified", reason:s.recording ? "recording" : "verified", ...(details && {details}) });
const original = (kind: string, reference: string) => ({kind,reference});

export function reviewDetails(f: Pick<RehearsalFacts["assistant"],"reviews"|"calls">) {
  check(f.reviews.length === 4 && f.calls.length >= 12 && f.calls.length <= 64);
  const runs = [...new Set(f.calls.map(c => c.run))];
  check(runs.length === 4 && runs.every(hash) && new Set(f.calls.map(c => c.request)).size === f.calls.length);
  return f.reviews.map((review, i) => {
    const calls = f.calls.filter(c => c.run === runs[i]);
    check(review.reference === runs[i] && text(review.answer) && review.citations.length > 0 &&
      review.citations.length <= 32 && review.edits.length === (i === 3 ? 2 : 0) &&
      calls[0].operation === "model" && calls.at(-1)?.operation === "model" &&
      calls.some(c => c.operation === "source-read") && calls.every(c => positive(c.at) &&
        hash(c.request) && hash(c.outcome) && ["source-read","model"].includes(c.operation)));
    const citations = review.citations.map(({label, text:value}) => {
      check(text(label) && text(value)); return {label, text:value};
    });
    const edits = review.edits.map(({before,after}) => {
      check(text(before) && text(after)); return {before,after};
    });
    return { answer:review.answer, reference:review.reference, citations, edits };
  });
}

function assess(s: RehearsalSource, id: StepId, actor: string, now: number, prior: RehearsalStep[]): Finding {
  const row = s.observations[id], pin = s.pins[id];
  if (needsGrants(id)) {
    if (s.grants.some(g => !g.allowed)) return denied;
    if (s.grants.some(g => g.expiresAt <= now)) return expired;
    if (!grantScopes.every(k => s.grants.some(g => g.scope === k))) return {state:"unknown",reason:"missing"};
  }
  // An observed prior installation is expected before the first upgrade.
  // It cannot verify the candidate or excuse a missing pinned result.
  if (id === "upgrade" && !row && !pin && s.images.reviewed.runner.commit === s.candidate &&
      s.images.installed.runner.commit === s.previousCommit && s.images.installed.runner.version === s.previous &&
      legacyImages({reviewed:s.images.installed,installed:s.images.installed})) return pending;
  if (id === "upgrade" && (s.images.reviewed.runner.commit !== s.candidate || !supervisedImages(s.images)))
    return { state:"failed", reason:"inventory" };
  if (!row) return pin ? {state:"unknown",reason:"missing"} : pending;
  if (!hash(pin!) || pin !== fingerprint(row) || row.id !== id ||
      !positive(row.at) || row.at < s.startedAt || row.at > now || !positive(row.expiresAt) ||
      row.expiresAt <= row.at) return unknown;
  if (row.actor !== actor || row.scope !== scope(s,id)) return changed;
  if (row.expiresAt <= now) return expired;
  if (row.outcome === "uncertain") return { state:"unknown",reason:"uncertain" };
  if (row.outcome === "denied") return denied;
  if (row.outcome === "failed") return failed;
  if (row.outcome === "pending") return pending;
  if (row.outcome !== "observed" || !row.facts) return unknown;
  const verified = (k: StepId) => prior.some(v => v.id === k && v.state === "verified");
  if (needsGrants(id) && id !== "grants" && !verified("grants")) return unknown;
  switch (row.id) {
    case "ci": {
      const { commit,runs } = row.facts;
      if (commit !== s.candidate || runs.some(r => r.subject !== s.candidate)) return changed;
      if (runs.some(r => r.result === "denied")) return denied;
      if (runs.some(r => r.result === "failure")) return failed;
      if (runs.some(r => r.result === "stale")) return changed;
      if (runs.some(r => r.result === "unknown")) return unknown;
      if (runs.length !== s.checks.length || new Set(runs.map(r => r.reference)).size !== runs.length ||
          !s.checks.every(name =>
        runs.filter(r => r.name === name && hash(r.reference) && r.result === "success").length === 1)) return pending;
      return proven(s,{originals:runs.map(r => original("ci",r.reference))});
    }
    case "upgrade": {
      const f = row.facts;
      if (f.priorCommit !== s.previousCommit || f.currentCommit !== s.candidate) return changed;
      if (!hash(f.before) || f.before !== f.after) return failed;
      return proven(s,{originals:[original("queue",f.before)]});
    }
    case "grants":
      if (!s.grants.every(g => row.facts!.approvals[g.scope] === g.revision)) return changed;
      return proven(s,{originals:s.grants.map(g => original(g.scope,g.revision))});
    case "assistant": {
      const f = row.facts;
      if (f.live !== !s.recording || f.calls.some(c => c.at < s.startedAt || c.at > row.at)) return unknown;
      if (f.writes !== 0 || f.disabled !== true) return failed;
      // Earlier guided runs allowed two identical choices. Explain those
      // receipts without exposing answers or reclassifying them as passed.
      if (s.guidance && (f.accepted === 2 && f.rejected === 0 || f.accepted === 0 && f.rejected === 2)) {
        reviewDetails(f);
        return {state:"failed",reason:"edit-mix"};
      }
      if (f.accepted !== 1 || f.rejected !== 1) return failed;
      return proven(s,{ reviews:reviewDetails(f), originals:f.calls.map(c => original(c.operation,c.outcome)) });
    }
    case "legacy": {
      if (!verified("assistant")) return unknown;
      const { mode, pr, head, startedAt, finishedAt, check, build, acceptance, ci } = row.facts;
      if (!s.legacyHead || head !== s.legacyHead) return changed;
      const sends = s.observations.assistant!.facts!.calls.filter(c => c.operation === "model");
      // Preserve #233's second-resolution concurrency condition on replay.
      if (mode !== "legacy" || !positive(pr) || ![check,build,acceptance,ci].every(hash) ||
          !positive(startedAt) || !positive(finishedAt) || startedAt >= finishedAt || finishedAt > row.at ||
          !sends.some(c => c.at < startedAt) || !sends.some(c => c.at >= startedAt + 1000)) return unknown;
      return proven(s,{originals:[original("check",check),original("build",build),
        original("acceptance",acceptance),original("ci",ci)]});
    }
    case "rollback": {
      const f = row.facts;
      if (f.restored !== s.previousCommit || f.preserved !== true || f.held !== true ||
          f.pickups !== 1 || !hash(f.receipt)) return failed;
      return proven(s,{originals:[original("rollback",f.receipt)]});
    }
    case "browser": {
      const f = row.facts;
      if (!s.specification || f.specification !== s.specification) return changed;
      if (!hash(f.decision) || !hash(f.example) || f.reviewed !== true) return pending;
      return proven(s,{originals:[original("decision",f.decision),original("example",f.example),
        original("specification",f.specification)]});
    }
    case "handover": {
      const f = row.facts;
      if (!s.specification || !s.handover || f.specification !== s.specification || f.reservation !== s.handover) return changed;
      if (!positive(f.issue) || f.observed !== 1 || !hash(f.receipt)) return failed;
      return proven(s,{originals:[original("handover",f.reservation),original("issue",f.receipt)]});
    }
    case "restriction": {
      const f = row.facts;
      if (!["model","issue","pr","report","push"].every(k =>
        f.receivers[k as keyof typeof f.receivers] === false) || f.refused !== true || !hash(f.witness)) return failed;
      return proven(s,{originals:[original("witness",f.witness)]});
    }
    case "engineering": {
      const f = row.facts;
      if (!verified("handover")) return unknown;
      if (!s.pr || !s.head || f.head !== s.head) return changed;
      if (f.route !== (s.recording ? "recording" : "supervised") || !hash(f.attachment) ||
          !Array.isArray(f.originalCI) || !f.originalCI.length || f.originalCI.length > 128 ||
          !f.originalCI.every(hash) || !hash(f.acceptance) ||
          new Set([...f.originalCI, f.acceptance]).size !== f.originalCI.length + 1 || f.tested !== true) return pending;
      return proven(s,{originals:[original("engineering",f.attachment),original("acceptance",f.acceptance),
        ...f.originalCI.map(ref => original("ci",ref))]});
    }
    case "recovery": {
      const {backup,restore,drained,reconciled,witness} = row.facts;
      if (!hash(backup.reference) || !hash(witness) || !Number.isSafeInteger(backup.sequence) || backup.sequence < 0 ||
          !Number.isSafeInteger(restore.pruned) || restore.pruned < 0 || restore.status !== "held" ||
          backup.sequence !== restore.sequence || restore.unknown !== 0 || restore.running !== 0 ||
          drained !== true || reconciled !== true) return failed;
      return proven(s,{originals:[original("archive",backup.reference),original("witness",witness)]});
    }
    case "domain": {
      const f = row.facts;
      if (!s.pr || !s.head || f.head !== s.head) return changed;
      if (!verified("engineering") || !text(f.expected) || !text(f.actual)) return unknown;
      const details = {expected:f.expected, actual:f.actual,
        ...(!s.recording && {url:"https://github.com/" + s.repo + "/pull/" + s.pr})};
      if (f.decision === "pending") return { state:"pending", reason:"review", details };
      if (f.decision === "refused" || actor.toLowerCase() === s.actor.toLowerCase()) return {...denied, details};
      return f.decision === "accepted" ? proven(s,details) : unknown;
    }
  }
  return unknown;
}

function aggregate(steps: RehearsalStep[], stage: Milestone, recording: boolean): RehearsalState {
  const rows = steps.filter(s => s.milestone === stage);
  const state = (["denied","failed","unknown","stale","pending"] as const)
    .find(value => rows.some(s => s.state === value));
  if (state) return state;
  return recording && stage !== "B" ? "pending" : "verified";
}

export function readRehearsal(source: RehearsalSource, now = Date.now()): RehearsalRecord {
  const s = structuredClone(source);
  const binding = rehearsalBinding(s);
  check(positive(now) && now >= s.startedAt && (s.pr === undefined || positive(s.pr)) &&
    (s.head === undefined || sha(s.head)) && (s.legacyHead === undefined || sha(s.legacyHead)) &&
    hash(s.policy) && (s.specification === undefined || hash(s.specification)) &&
    (s.handover === undefined || hash(s.handover)) && Array.isArray(s.checks) &&
    s.checks.length > 0 && s.checks.length <= 128 && s.checks.every(text) &&
    new Set(s.checks).size === s.checks.length && Object.keys(s.pins).every(k => Object.hasOwn(plan,k)) &&
    Object.keys(s.observations).every(k => Object.hasOwn(plan,k)) &&
    Array.isArray(s.grants) && s.grants.length <= grantScopes.length &&
    new Set(s.grants.map(g => g.scope)).size === s.grants.length);
  const grants = s.grants.map(({scope, revision, allowed, expiresAt}) => {
    check(grantScopes.includes(scope) && hash(revision) && positive(expiresAt) && typeof allowed === "boolean");
    return {scope,expiresAt,allowed};
  });
  const images = components.map(role => {
    const expected = s.images.reviewed[role], installed = s.images.installed[role];
    for (const component of [expected,installed]) check(name(component.version) && sha(component.commit) &&
      name(component.protocol) && typeof component.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(component.digest));
    return {role,expected:expected.digest,installed:installed.digest,protocol:installed.protocol,
      expectedProtocol:expected.protocol,commit:installed.commit,version:installed.version};
  });
  const steps: RehearsalStep[] = [];
  for (const id of rehearsalSteps) {
    const [milestone, role] = plan[id], actor = s.actors[role];
    check(login(actor));
    let finding: Finding;
    try { finding = assess(s,id,actor,now,steps); } catch { finding = unknown; }
    const row = s.observations[id], pin = s.pins[id];
    const original = row && pin && hash(pin) && fingerprint(row) === pin && row.id === id &&
      row.scope === scope(s,id) && row.actor === actor && positive(row.at) && row.at <= now && row.at >= s.startedAt;
    const revision = fingerprint([scope(s,id),pin,original && row.at,finding]);
    steps.push({ id,milestone,role,actor,revision,...finding, ...(original && {at:row.at,reference:pin}) });
  }
  const state = (stage: Milestone) => aggregate(steps,stage,s.recording);
  const milestones = { A:state("A"),B:state("B"),C:state("C") };
  const revision = fingerprint([binding,images,s.actors,s.grants,steps,milestones]);
  return { ...identity(s),version:s.images.reviewed.runner.version,revision,images,grants,steps,milestones };
}

// A draft for separate human review. Even the internal run ID and reference
// hashes are omitted. This representation cannot be read as release proof.
export function redactedRehearsal(record: RehearsalRecord) {
  const {recording,milestones:{A,B,C},steps} = record;
  return {format:"rehearsal-summary/v1",recording,milestones:{A,B,C},
    steps:steps.map(({id,state}) => ({id,state}))};
}
