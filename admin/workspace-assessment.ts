// Trusted, host-only boundary for #138. Expectations are pinned separately
// from observations. Neither an incomplete list of records nor a browser
// request can decide which gates apply.
import { isDeepStrictEqual } from "node:util";
import type { HistoryView } from "../runner/action-history.ts";
import type { resolvePolicy } from "../runner/security-policy.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { REPO_NAME } from "../runner/config.ts";
import { validSource, uuid } from "./workspace-contribution-store.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import type { Detail } from "./workspace-delivery-store.ts";

export type AssessmentScope = {
  project: string; generation: string; revision: string; login: string; plan: Detail;
};
export type Subject = {
  kind: "progress" | "release" | "deployment" | "gate" | "outcome"; name: string;
  repo?: string; repoId?: string; target?: string; revision?: string; artifact?: string;
  environment?: string; delivery?: string;
  item?: Pick<ContributionSource, "repo" | "repoId" | "sourceId" | "number" | "type">;
};
export type Requirement = {
  id: string; criterion: string; subject: Subject;
  // Where a protected effect is required, resolve this binding from #181
  // and include only its authorised #183 proof in the same batch.
  effect?: { item: string; request: string; descriptor: string; projects: string[]; approval?: string;
    operation: string; scope: string };
};
export type Fact = {
  requirement: string; subject: Subject; record: string; evidence: string;
  observedAt: number; expiresAt: number; current: boolean;
  integrity: HistoryView["status"]; history?: HistoryView;
  result: "published" | "deployed" | "passed" | "failed" | "pending" | "draft" | "merged";
};
export type Rule = {
  criterion: string; policy: string; expiresAt: number; allowed: boolean; human: boolean;
  independent: boolean; initiator: string; initiators?: string[]; service: string; preparer?: string;
  // An adapter for a protected source must supply the actual host decision.
  decisions?: ReturnType<typeof resolvePolicy>[];
};
export type AssessmentBatch = {
  format: "delivery-evidence/v1"; binding: string; synthetic: boolean;
  requirements: Requirement[]; facts: Fact[]; rules: Rule[];
};
// Safe display metadata from a scoped provider. No raw records, log text
// or actor grants. Never use these fields to satisfy an observation.
export type CheckDetail = {
  revision?:string; commit?:string; artifact?:string; route?:"recording"|"legacy"|"supervised";
  raw?:string; reason?:"missing"|"failed"|"stale"|"unavailable"|"conflict"|"approval"|"policy"|"gate"|"mismatch";
  role?:"owner"|"reviewer"|"builder"|"operator"|"acceptance"|"ci"; policy?:string;
  coverage?:"enforced"|"observation-only"|"unavailable";
  issueUrl?:string; specificationUrl?:string; repo?:string; observedAt?:string;
  review?:State; tested?:State; merge?:State; awaitingDeployment?:boolean;
};
export type AssessmentProvider = {
  synthetic: boolean; dataDir: string;
  read(scope: AssessmentScope): Promise<AssessmentBatch | undefined>;
  // These are synchronous checks against current grants, original source
  // identities, pinned requirements and a batch version, never another scan.
  inventory(scope: AssessmentScope): string | undefined;
  current(scope: AssessmentScope, batch: AssessmentBatch): boolean;
  access(scope: AssessmentScope, batch: AssessmentBatch, criterion: string, reader: string): "read" | "decide" | "deny";
  original?(scope: AssessmentScope, original: Detail, fact: Fact): boolean;
  retained?(scope: AssessmentScope, digest: string): boolean;
  // Pin the original source grants independently of the reader's role.
  archiveScope?(scope: AssessmentScope): string | undefined;
  detail?(scope: AssessmentScope, batch: AssessmentBatch, requirement: Requirement): CheckDetail | undefined;
  // The same rollout can have many fresh runtime samples.
  decisionSubject?(batch:AssessmentBatch, requirement:Requirement):string | undefined;
  // Only a host that rechecks the full witnessed handover may follow a
  // specification or issue to a PR without a second manual link.
  attributed?(scope:AssessmentScope,batch:AssessmentBatch,item:NonNullable<Subject["item"]>):boolean;
};

export const assessmentBinding = (project: string, generation: string, plan: Detail) =>
  fingerprint(["delivery-evidence/v1", project, generation, plan.id, plan.assessment, plan.kind, plan.target, plan.criteria]);
export const hash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const token = (v: unknown): v is string => typeof v === "string" && /^[\w.:-]{1,256}$/.test(v);
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n < 8640000000000000;
const unique = (keys: string[]) => new Set(keys).size === keys.length;

function validSubject(s: Subject, plan: Detail) {
  if (!["progress", "release", "deployment", "gate", "outcome"].includes(s.kind) ||
      typeof s.name !== "string" || !s.name.trim() || s.name.length > 160 ||
      [s.artifact, s.revision, s.environment].some(v => v !== undefined && !token(v)) ||
      (s.delivery !== undefined && !uuid(s.delivery)) ||
      (s.target !== undefined && (typeof s.target !== "string" || !s.target.trim() || s.target.length > 1000))) return false;
  if (s.repo || s.repoId || s.item || s.kind !== "outcome") {
    if (!s.repo || !REPO_NAME.test(s.repo) || typeof s.repoId !== "string" ||
        !/^[\w.:+/=-]{1,256}$/.test(s.repoId)) return false;
    if (s.item && (!validSource(s.item) || s.item.repo !== s.repo || s.item.repoId !== s.repoId)) return false;
  }
  if (s.kind === "progress") return !!s.item;
  if (s.kind === "outcome") return true;
  if (!s.target || (plan.kind === "release" && s.target !== plan.target)) return false;
  return s.kind !== "deployment" || !!(s.environment && s.artifact);
}

export function validBatch(scope: AssessmentScope, provider: AssessmentProvider, b: AssessmentBatch) {
  const { plan, project, generation } = scope;
  const { requirements, rules, facts } = b;
  const ids = new Set(plan.criteria.map(c => c.id));
  if (b.format !== "delivery-evidence/v1" || b.synthetic !== provider.synthetic ||
      b.binding !== assessmentBinding(project, generation, plan) ||
      !Array.isArray(rules) || rules.length !== ids.size || !unique(rules.map(r => r.criterion)) ||
      !rules.every(rule => ids.has(rule.criterion)) ||
      !Array.isArray(requirements) || requirements.length > 200 || !Array.isArray(facts) || facts.length > 400 ||
      !unique(requirements.map(r => r.id)) || requirements.some(r =>
        !token(r.id) || !ids.has(r.criterion) || !validSubject(r.subject, plan)) ||
      provider.inventory(scope) !== fingerprint(requirements)) return false;
  const releases = requirements.filter(r => r.subject.kind === "release").map(r => r.subject);
  if (plan.kind === "release" && !releases.length) return false;
  return requirements.every(({ subject: s }) => s.kind !== "deployment" || !releases.length ||
    releases.some(r => r.repoId === s.repoId && r.repo === s.repo && r.target === s.target &&
      r.artifact === s.artifact && (!r.revision || r.revision === s.revision)));
}

export function ruleCurrent(rule: Rule, scope: AssessmentScope, b: AssessmentBatch, required: Requirement[], now: number) {
  if (rule.allowed !== true || !hash(rule.policy) || !time(rule.expiresAt) || now >= rule.expiresAt ||
      typeof rule.human !== "boolean" || typeof rule.independent !== "boolean" ||
      rule.initiators !== undefined && (!Array.isArray(rule.initiators) || rule.initiators.length > 32) ||
      ![rule.initiator, rule.service, ...rule.initiators ?? [], ...(rule.preparer === undefined ? [] : [rule.preparer])].every(s =>
        typeof s === "string" && GITHUB_LOGIN.test(s))) return false;
  const repos = new Set(required.flatMap(r => r.subject.repo ? [r.subject.repo] : []));
  if (!rule.decisions) return b.synthetic || !repos.size;
  return Array.isArray(rule.decisions) && rule.decisions.length <= 200 &&
    rule.decisions.every(d => d.format === "security-policy/v1" && !d.preview && d.policyReady && d.ready &&
      d.bindingRevision === scope.revision && time(d.evaluatedAt) && d.evaluatedAt <= now && hash(d.policyRevision) &&
      d.projects.some(p => p.id === scope.project) && repos.has(d.repo)) &&
    required.every(({ subject: s }) => !s.repo || rule.decisions!.some(d =>
      d.repo === s.repo && d.action === (s.kind === "release" ? "release" : "verify-change")));
}

// An approval proves permission only. The original verified observation
// must independently match the work item, effect and exact observed record.
export function effectConfirmed(r: Requirement, fact: Fact, rule: Rule, now: number) {
  const pin = r.effect;
  if (!pin) return true;
  const h = fact.history;
  if (!h || !["verified", "pruned"].includes(h.status) || !Array.isArray(h.rows) || h.rows.length > 100 ||
      (h.expiresAt !== undefined && (!time(h.expiresAt) || h.expiresAt <= now)) ||
      !Array.isArray(pin.projects) || !pin.projects.length ||
      !token(pin.operation) || ![pin.request, pin.item, pin.descriptor, pin.scope, ...pin.projects].every(hash) ||
      (pin.approval !== undefined && !hash(pin.approval))) return false;
  const matching = h.rows.filter(row => row.request === pin.request);
  let observed = false;
  for (const row of matching) {
    if (row.item !== pin.item || row.descriptor !== pin.descriptor || row.policy !== rule.policy ||
        row.operation !== pin.operation || row.scope !== pin.scope ||
        !isDeepStrictEqual([...row.projects].sort(), [...pin.projects].sort()) || !time(row.at) || row.at > now) return false;
    if (row.kind === "observed" || row.kind === "reconciled") {
      if (row.reason !== "observed" || row.approval !== pin.approval || row.result !== fact.record ||
          row.evidence !== fact.evidence) return false;
      observed = true;
    } else if (observed || !["allowed", "approved", "dispatch", "pending", "review", "unknown"].includes(row.kind)) return false;
  }
  return observed;
}

export type State = "confirmed" | "failed" | "unknown";
export function observation(required: Requirement, facts: Fact[], rule: Rule, now: number) {
  const rows = facts.filter(f => f.requirement === required.id);
  const f = rows[0];
  if (!f || rows.some(other => !isDeepStrictEqual(other, f)) || f.current !== true ||
      !isDeepStrictEqual(required.subject, f.subject) || !hash(f.record) || !hash(f.evidence) ||
      f.integrity !== "verified" || !time(f.observedAt) || !time(f.expiresAt) ||
      now < f.observedAt || now >= f.expiresAt || !effectConfirmed(required, f, rule, now))
    return { state: "unknown" as const };
  const expected = { progress: "merged", release: "published", deployment: "deployed", gate: "passed", outcome: "passed" };
  const state: State = f.result === expected[f.subject.kind] ? "confirmed" : f.result === "failed" ? "failed" : "unknown";
  return { state, fact: f, observedAt: new Date(f.observedAt).toISOString() };
}
