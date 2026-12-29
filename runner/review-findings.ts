// Private host API for reporting, My Work and assessments. The host supplies
// the authenticated login and current original readers. No request may supply
// a report, policy mapping, grant or check result to this projection.
import { withVerifiedHistory } from "./action-history.ts";
import type { Config } from "./config.ts";
import type { PrSource } from "./pr-source.ts";
import type { Perspective, ReviewFinding, ReviewReport, ReviewSubject } from "./review-contract.ts";
import { reviewEvidence, type ReviewEvidence } from "./review-evidence.ts";
import { matchesReview, reviewIndex, type ReviewPin } from "./review-journal.ts";
import { reviewApplicability, reviewScope, type ReviewAccess, type ReviewRules, type ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";
import { resolveProvenance, type Handling, type ProvenanceRequest, type SourceRef } from "./security-provenance.ts";

type Sources = Pick<ProvenanceRequest,"lookup"|"current"> & {
  // A retained report needs its own current original grant.
  permitted(pin:ReviewPin,retained:boolean):boolean;
  // Must confirm all inherited obligations and deployment constraints.
  satisfies?(handling:Handling):boolean;
  report(source:SourceRef):unknown;
};
export type ReviewHost = {
  load():Config;
  current(login:string,target:ReviewTarget):ReviewAccess | undefined;
  rules(target:ReviewTarget):ReviewRules | undefined;
  sources(login:string,target:ReviewTarget):Sources;
  engineering?:PrSource;
};
type Account = Omit<ReviewFinding,"key"|"evidence"|"result"> &
  Omit<ReviewPin["origin"],"subject"> & {
    source:string; reported:ReviewFinding["result"]; evidenceState:ReviewEvidence["state"];
    evidence:(ReviewEvidence & { id:string })[];
  };
type Finding = {
  id:string; key:string; base:string; head:string; stale:boolean; perspectives:Perspective[];
  accounts:Account[]; conflict:boolean;
};

function samePull(a:ReviewSubject,b:ReviewSubject) {
  return a.repo === b.repo && a.repoId === b.repoId && a.pr === b.pr && a.sourceId === b.sourceId;
}

function open(host:ReviewHost,login:string,target:ReviewTarget) {
  const cfg = host.load(), access = host.current(login,target);
  if (!access) return;
  const scope = reviewScope(cfg,login,target,access);
  if (!scope) return;
  const rules = host.rules(target);
  if (!rules) return;
  const pin = fingerprint([cfg.dataDir,scope.pin,rules]);
  return { cfg,access,scope,rules,pin };
}

function collect(host:ReviewHost,login:string,target:ReviewTarget,state:NonNullable<ReturnType<typeof open>>) {
  const { cfg,access,scope,rules } = state;
  const { project,generation,revision,subject } = target;
  const { pins } = reviewIndex(cfg,target,access);
  const findings = new Map<string,Finding>(), suggested = new Set<Perspective>();
  const checked = new Map<string,ReviewEvidence | undefined>();
  function allowed(sources:Sources,pin:ReviewPin,retained:boolean) {
    if (sources.permitted(pin,retained) !== true) return false;
    const { status,handling } = resolveProvenance({
      scope:scope.sources,refs:[pin.source],lookup:ref => sources.lookup(ref),current:row => sources.current(row),
      target:"export",audience:"workspace",destination:"review",
    });
    if (status !== "allow") return false;
    return !handling.obligations.length && !handling.deploymentRules?.length || sources.satisfies?.(handling) === true;
  }
  function evidence(row:ReviewFinding,account:ReviewPin["origin"],stale:boolean) {
    const original = account.subject;
    const observations:Account["evidence"] = [];
    for (const ref of row.evidence) {
      const id = fingerprint(["review-original/v1",project,generation,original,ref]);
      const key = account.phase === "acceptance" ? fingerprint([id,account]) : id;
      if (!checked.has(key)) {
        if (checked.size >= 128) throw Error("Review outside evidence bounds");
        const source = host.engineering;
        if (!source || source.load().dataDir !== cfg.dataDir) return;
        const { repo,repoId,pr,sourceId,head,base } = original;
        const match = reviewEvidence(source,login,{ project,generation,revision,repo,repoId,pr,sourceId,head,
          issue:access.issue },base,ref,account);
        if (match?.route !== access.route) return;
        checked.set(key,match);
      }
      const proof = checked.get(key);
      if (!proof) return;
      observations.push(stale ? { id,route:proof.route,synthetic:proof.synthetic,state:"stale",
        revision:proof.revision,control:proof.control,observedAt:proof.observedAt } : { id,...proof });
    }
    return observations;
  }
  // Filter by the complete source lineage before grouping. No diagnostic,
  // count, recommendation or conflict can disclose a hidden contributor.
  const reports:{ pin:ReviewPin; stale:boolean; value:ReviewReport }[] = [];
  const sources = pins.length ? host.sources(login,target) : undefined;
  for (const pin of pins) {
    const original = pin.origin.subject;
    if (!sources || !samePull(subject,original)) continue;
    const stale = original.head !== subject.head || original.base !== subject.base;
    if (!allowed(sources,pin,stale)) continue;
    const value = sources.report(pin.source);
    if (matchesReview(pin,value)) reports.push({ pin,stale,value });
  }
  // Resolve controls only after the final report read. That read may
  // itself have changed the authority to see an earlier original.
  for (const { pin,stale,value } of reports) {
    const { subject:original,...origin } = pin.origin;
    const source = fingerprint(["review-source/v1",project,generation,pin]);
    for (const finding of value.findings) {
      const observations = evidence(finding,pin.origin,stale);
      if (!observations) continue;
      const { key,perspectives,evidence:refs,result,...fields } = finding;
      const id = fingerprint(["review-finding/v1",project,generation,original,key]);
      const row:Finding = findings.get(id) ?? { id,key,base:original.base,head:original.head,
        stale,perspectives:[],accounts:[],conflict:false };
      // A second producer can contradict the first without replacing it.
      // Identical replays of a single immutable source have only one voice.
      if (row.accounts.some(a => a.source === source)) continue;
      row.perspectives = [...new Set([...row.perspectives,...perspectives])].sort();
      if (!stale) for (const p of perspectives) suggested.add(p);
      const evidenceState = stale ? "stale" : !observations.length ? "missing" :
        observations.find(o => o.state !== "verified")?.state ?? "verified";
      row.accounts.push({ ...origin,...fields,perspectives,source,reported:result,evidenceState,evidence:observations });
      findings.set(id,row);
    }
  }
  const applicability = reviewApplicability(scope,rules,suggested);
  if (!applicability) return;
  for (const row of findings.values()) {
    const verdicts = new Set<string>();
    for (const a of row.accounts) {
      if (a.reported === "passed" || a.reported === "failed") verdicts.add(a.reported);
      for (const observation of a.evidence) {
        if (observation.state === "conflict") row.conflict = true;
        if (observation.state !== "verified") continue;
        if (observation.result === "failure") verdicts.add("failed");
        if (observation.result === "success") verdicts.add("passed");
      }
    }
    row.conflict ||= verdicts.size > 1;
  }
  if (reports.length) {
    const current = host.sources(login,target);
    if (reports.some(r => !allowed(current,r.pin,r.stale))) return;
  }
  // Deliberately no verdict, grant, hidden count or aggregate pass.
  return { format:"factory-review-view/v1" as const,repo:subject.repo,pr:subject.pr,
    base:subject.base,head:subject.head,route:access.route,
    synthetic:access.route === "recording" || cfg.agentExecution?.deployment === "test",
    applicability,findings:[...findings.values()] };
}

export function readReview(host:ReviewHost,login:string,target:ReviewTarget) {
  try {
    const selected = structuredClone(target);
    const first = open(host,login,selected);
    if (!first) return;
    return withVerifiedHistory(first.cfg,() => {
      const view = collect(host,login,selected,first);
      if (!view) return;
      // A contributor, provider or grant can change as another is read.
      // Revalidate the projection, including original ACLs, before release.
      const next = open(host,login,selected);
      if (next?.pin !== first.pin) return;
      const fresh = collect(host,login,selected,next);
      if (!fresh || fingerprint(fresh) !== fingerprint(view) || open(host,login,selected)?.pin !== first.pin) return;
      return structuredClone(fresh);
    });
  } catch { return; }
}
export type ReviewView = NonNullable<ReturnType<typeof readReview>>;
