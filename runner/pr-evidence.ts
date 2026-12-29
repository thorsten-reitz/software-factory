// A single permission-checked read model for My Work, project history
// and PR review. The browser supplies no actor, decision or evidence.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { currentConfig } from "./config.ts";
import type { Check, Result } from "./engineering-contract.ts";
import { engineeringFacts, engineeringHistory } from "./engineering-evidence.ts";
import { engineeringDecision } from "./engineering-gates.ts";
import type { PrHistory } from "./pr-history.ts";
import { permittedDecision, prSnapshot, type PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { engineeringReadable } from "./supervised-pickup.ts";
import type { WatchCoverage } from "./transition-policy.ts";
import type { ArtefactView } from "./artefact-contract.ts";

export type PrLocator = {
  repo: string; pr: number; sourceId: string; head: string; issue?: number; project?: string;
  repoId?: string; issueId?: string; generation?: string; revision?: string;
};
export type PrEvidence = {
  impacts?: import("./review-summary.ts").ReviewSummary;
  artefacts?: ArtefactView;
  coverage?: WatchCoverage;
  history?: ReturnType<typeof historyView>;
  route: "recording" | "legacy" | "supervised"; tested: boolean; review: boolean;
  next: "reviewer" | "ci" | "builder" | "operator" | "owner" | "acceptance";
  project: string; issue: number; pr: number; head: string; base: string; merge?: string;
  issueUrl: string; prUrl: string; specificationUrl: string;
  delivery?: { id: string; revision: number };
  checks: {
    control: string; kind: Check["kind"]; result: Result; required: boolean;
    excluded?: "outside-change" | "outside-transition" | "outside-profile";
    observedAt?: number; startedAt?: number; url?: string; producer?: string; raw?: string;
    name?: string; revision?: string; run?: string; attempt?: string;
  }[];
  gates: { merge: boolean; release: boolean }; restricted: boolean;
};

// The service keeps node IDs, session keys and original references. A PR
// panel gets only the permitted actors, exact revisions, times and reasons.
function historyView(h: PrHistory) {
  const actual = h.conflict ? undefined : h.confirmed;
  return {
    attempts:h.attempts.map(({ phase,rework,actor,head,base,result,at,expiresAt }) =>
      ({ phase,rework,actor,head,base,result,at,expiresAt })),
    revisions:h.revisions.map(({ head,base,testedMerge,scope,policy }) => ({ head,base,testedMerge,scope,policy })),
    reviews:h.reviews.decisions.map(({ login,head,base,verdict,state,reason,at,endedAt,endedBy }) =>
      ({ login,head,base,verdict,state,reason,at,endedAt,endedBy:endedBy?.login })),
    status:h.reviews.status, renewals:h.reviews.renewals,
    state:h.merge.state, conflict:h.conflict,
    ...(h.merge.state === "stale" && { currentHead:h.merge.currentHead,currentBase:h.merge.currentBase }),
    ...(actual && { landed:{ commit:actual.commit,branch:actual.branch,head:actual.head,
      strategy:actual.strategy,mergedAt:actual.mergedAt } }),
    packaging:h.packaging,publication:h.publication,deployment:h.deployment,
  };
}

// #197 resolves this private, indexed view again on every historical
// link. A saved reference cannot replace current or retained permission.
export function readPrHistory(source: PrSource, login: string, target: PrLocator) {
  try {
    const state = scope(source,login,target);
    if (!state || !source.history) return;
    const history = source.history(state.member.login);
    const latest = scope(source,login,target);
    if (history && latest?.pin === state.pin && latest.member.revision === state.member.revision) return history;
  } catch { return; }
}

function scope(source: PrSource, login: string, target: PrLocator) {
  const cfg = currentConfig(source.load()), member = workspacePrincipal(cfg, login);
  if (!member || target.revision && member.revision !== target.revision ||
      !member.repositories.some(r => r.repo === target.repo && (!target.project || r.projects.includes(target.project)))) return;
  const batch = prSnapshot(source);
  if (!batch) return;
  const { change } = batch.context, { origin, pr } = change;
  if (!pr || pr.repo !== target.repo || pr.number !== target.pr || pr.sourceId !== target.sourceId ||
      pr.head !== target.head || target.issue !== undefined && target.issue !== origin.issue.number ||
      target.issueId !== undefined && target.issueId !== origin.issue.sourceId ||
      target.repoId !== undefined && target.repoId !== pr.repoId ||
      target.project !== undefined && target.project !== origin.project ||
      target.generation !== undefined && target.generation !== origin.generation ||
      !source.permitted(member.login, change)) return;
  const memberships = member.memberships.map(m => m.id);
  if (!origin.projects.every(p => memberships.includes(p))) return;
  return { ...batch, member, memberships, cfg, pr, origin, change };
}

function nextActor(checks: PrEvidence["checks"], tested: boolean, restricted: boolean): PrEvidence["next"] {
  if (tested) return "reviewer";
  if (restricted) return "operator";
  const open = checks.filter(c => c.required && c.result !== "success");
  if (open.some(c => c.result === "failure")) return "builder";
  if (open.some(c => c.kind === "acceptance")) return "acceptance";
  if (open.some(c => c.kind === "check" && ["pending", "missing"].includes(c.result))) return "ci";
  if (open.some(c => c.kind === "review")) return "reviewer";
  return "operator";
}

export function readPrEvidence(source: PrSource, login: string, target: PrLocator): PrEvidence | undefined {
  try {
    const state = scope(source, login, target);
    if (!state) return;
    const { member, host, change, pr, origin, details, context } = state;
    const facts = engineeringFacts(host)?.facts;
    if (!facts) return;
    const testedDecision = engineeringDecision(host, "tested");
    const tested = testedDecision?.coverage === "enforced" && testedDecision.outcome === "allow";
    const review = permittedDecision(host, "review");
    const gates = { merge: tested && permittedDecision(host, "merge"), release: tested && permittedDecision(host, "release") };
    // Re-resolve grants after the decision provider has returned. Filter
    // each control against the current ACL before projecting any metadata.
    const latest = scope(source, login, target);
    if (latest?.pin !== state.pin || latest.member.revision !== member.revision) return;
    const checks: PrEvidence["checks"] = [];
    // A newly discovered attempt can fail before its first observation.
    // The previous attempt's timestamp requires its own visibility check.
    const last = new Map<string,number>();
    if (facts.some(f => f.result === "unknown" && f.observedAt && !f.reference)) {
      const controls = new Map<string,string>();
      const permitted = engineeringHistory(host, member.login, (login, subject, control, original) => {
        const expected = context.checks.find(c => c.control === control);
        const { check, reference } = original;
        if (!expected || check.kind !== "check" || expected.producer !== check.producer ||
            expected.source !== check.source || expected.revision !== check.revision ||
            fingerprint(expected.execution) !== fingerprint(check.execution) ||
            fingerprint(change) !== fingerprint(subject) || !source.permitted(login,subject,control,original)) return false;
        controls.set(reference,control);
        return true;
      });
      for (const row of permitted) last.set(controls.get(row.reference)!,row.observedAt);
    }
    let restricted = false;
    for (const [index, check] of context.checks.entries()) {
      const { control, kind } = check, fact = facts[index];
      if (!source.permitted(member.login, change, control) ||
          !engineeringReadable(latest.cfg, origin, check.execution, latest.memberships) ||
          fact.reference && !source.visible(member.login, fact.reference)) {
        restricted = true;
        continue;
      }
      const rule = testedDecision?.rules.find(r => r.control === control);
      const required = rule ? "required" in rule && rule.required : kind !== "review";
      const original = host.original(check);
      const confirmed = typeof original !== "string" && fact.reference === fingerprint(original);
      const ci = confirmed && kind === "check";
      const observedAt = fact.reference ? fact.observedAt : fact.result === "unknown" && last.get(control);
      checks.push({ control, kind, result: fact.result, required,
        ...(kind === "check" && { name: details.get(control)?.name }),
        ...(rule && "excluded" in rule && { excluded: rule.excluded }),
        ...(observedAt && { observedAt }),
        ...(confirmed && { startedAt: original.startedAt }),
        ...(ci && { raw: original.raw, producer: check.producer, url: details.get(control)?.url,
          revision: check.revision, run: check.run, attempt: check.attempt }) });
    }
    const history = !restricted && source.history?.(member.login);
    const coverage = !restricted && source.coverage?.(member.login);
    const artefacts = history && history.confirmed && source.artefacts?.(member.login)?.view;
    if (coverage && artefacts) {
      coverage.package = coverage.release = "observation-only";
      if (artefacts.environments.some(e => e.at)) coverage.deploy = "observation-only";
      if (artefacts.environments.some(e => e.attempts.some(a => a.operation === "rollback")))
        coverage.rollback = "observation-only";
    }
    if (!source.permitted(member.login, change) || history && scope(source,login,target)?.pin !== state.pin) return;
    const root = "https://github.com/" + pr.repo;
    return { route: origin.route, tested, review, next: nextActor(checks, tested, restricted),
      project: origin.project, issue: origin.issue.number, pr: pr.number, head: pr.head, base: pr.base, ...(pr.merge && { merge: pr.merge }),
      issueUrl: root + "/issues/" + origin.issue.number, prUrl: root + "/pull/" + pr.number,
      specificationUrl: root + "/blob/" + origin.specification.commit + "/" + origin.specification.path,
      ...(change.delivery && { delivery: change.delivery }), checks, gates, restricted,
      ...(history && { history:historyView(history) }),...(coverage && { coverage }),
      ...(artefacts && { artefacts }) };
  } catch { return; }
}

// Return only opaque, authorised references from the same #243 journal.
// A timeline entry or review note is never accepted as a new original.
export function prEvidenceHistory(source: PrSource, login: string, target: PrLocator) {
  try {
    const state = scope(source, login, target);
    if (!state) return [];
    const history = engineeringHistory(state.host, state.member.login,
      (login, change, control, original) => source.permitted(login, change, control, original));
    return scope(source, login, target)?.pin === state.pin ? history : [];
  } catch { return []; }
}
