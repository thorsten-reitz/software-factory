// Host-only projection of one #281 watch and its retained #282 originals.
// The caller establishes the contribution edge. A receipt or link alone
// cannot make an old revision, a recording or a monitored gate executable.
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { assessmentBinding, type AssessmentScope, type Fact, type Subject } from "../admin/workspace-assessment.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { hasReceipt, inspectHistory } from "./action-history.ts";
import { registration, sessionKeyLimited } from "./agent-limits.ts";
import { regular } from "./archive-files.ts";
import { checkFreshness, installedCheckSource } from "./check-collector.ts";
import { checkScope, watchId, type CheckScope } from "./check-scope.ts";
import { currentConfig, type Config } from "./config.ts";
import { engineeringHistory } from "./engineering-evidence.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { reservation } from "./handover-store.ts";
import { readPrEvidence, readPrHistory, type PrEvidence } from "./pr-evidence.ts";
import { prSnapshot } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { handoverService } from "./supervised-handover.ts";
import { transitionHistory } from "./transition-history.ts";

type Row = { code:string; subject:Subject; fact?:Omit<Fact,"requirement">; raw?:string; observedAt?:number };
export type DeliveryEngineering = {
  evidence:PrEvidence; synthetic:boolean; policy:string; rows:Row[]; pin:string; expiresAt:number;
  current():boolean; grant(reader:string):boolean; specification:string; handover:boolean; fossRevision?:string;
};
const same = (a:unknown,b:unknown) => fingerprint([a]) === fingerprint([b]);

// The specification was reviewed before its issue existed. Check the
// original work-item namespace and the two policy selections from #137.
// Re-evaluating selection cannot itself satisfy the publication approval.
function publication(cfg:Config, origin:EngineeringOrigin) {
  const { issue,specification,projects,handover:request } = origin;
  const { repo,repoId } = issue, { work,pin,path } = specification;
  const entry = reservation(cfg,repo,pin);
  if (!entry || entry.conflict || entry.request !== request || entry.path !== fingerprint(path) ||
      !same(entry.issue,issue)) return;
  const workItem = policyWorkItem(repo,"specification",work), item = fingerprint(workItem);
  const target = fingerprint([repo.toLowerCase(),repoId]);
  const scope = fingerprint([origin.project,origin.generation,item,target]);
  const descriptor = fingerprint(["factory-handover/v1",pin,request]), result = fingerprint([descriptor,issue]);
  const history = inspectHistory(cfg,item), rows = history.rows.filter(r => r.request === request);
  const observed = rows.find(r => r.kind === "observed");
  if (!["verified","pruned"].includes(history.status) || !observed || observed.reason !== "observed" ||
      observed.result !== result || !observed.payload || !observed.grant || !observed.audience || !observed.source ||
      fingerprint(observed) !== origin.receipt || (history.expiresAt ?? Infinity) <= Date.now() ||
      !hasReceipt(cfg,fingerprint(["factory-handover-route/v1",request,"observed"]),result)) return;
  for (const r of rows) {
    if (r.operation !== "handover" || r.service !== handoverService || r.scope !== scope ||
        r.target !== target || r.descriptor !== descriptor || r.actor !== origin.actor || r.policy !== origin.policy ||
        !same(r.projects,projects.map(fingerprint).sort()) || r.correlation !== request || r.attempt !== request ||
        r.source !== observed.source || r.evidence !== observed.evidence || r.grant !== observed.grant ||
        r.payload !== observed.payload || r.audience !== observed.audience ||
        r !== observed && (r.kind !== "pending" || r.reason !== "publication" || r.sequence >= observed.sequence)) return;
  }
  const { map,revision } = activeWorkspace(cfg);
  const policyScope = { ...issueScope(map,revision,repo,work),workItem };
  const data = localPolicy(cfg)(policyScope,"send");
  const decisions = (["send","review-access"] as const).map(action =>
    resolvePolicy(policyScope,action,data,cfg.securityProfiles,false,{ usesModel:false,usesTool:false }));
  if (decisions.some(d => !d.policyReady) || fingerprint(decisions.map(d => d.policyRevision)) !== origin.policy) return;
  const first = decisions[0].projects[0]?.revision;
  const fossRevision = first && decisions.every(d => d.mode === "foss" && d.projects.every(p => p.revision === first)) ?
    first : undefined;
  return { at:observed.at,expiresAt:history.expiresAt,fossRevision };
}

// Only a race fence. The collector and the original readers independently
// verify all evidence. A freshness marker can never supply an observation.
function stamp(s:CheckScope) {
  const marker = checkFreshness(s);
  const position = regular(join(s.cfg.dataDir,"action-position"),1024,true).data.toString("utf8");
  return { version:fingerprint([position,marker]),until:marker?.until ?? 0 };
}

export function deliveryEngineering(snapshot:Config, scope:AssessmentScope, supplied:Subject["item"],
    head:string):DeliveryEngineering | undefined {
  try {
    if (!supplied || supplied.type !== "pr") return;
    const { repo,repoId,number,sourceId } = supplied, item = { repo,repoId,number,sourceId,type:"pr" as const };
    const { project,generation,revision,login,plan } = scope;
    const cfg = currentConfig(snapshot), s = checkScope(cfg,watchId(repoId,number));
    if (!s || !s.watch.history || s.change.delivery?.id !== plan.id || s.change.delivery.revision !== plan.revision) return;
    const { origin } = s.change, { issue,policy } = origin, before = stamp(s);
    if (issue.number === number || issue.sourceId === sourceId) return;
    const binding = assessmentBinding(project,generation,plan), { watch } = s;
    const source = installedCheckSource(cfg,repoId,number);
    if (!source) return;
    const target = { repo,repoId,pr:number,sourceId,head,project,generation,revision,issue:issue.number,issueId:issue.sourceId };
    const evidence = readPrEvidence(source,login,target);
    if (!evidence?.history || evidence.restricted) return;
    const history = readPrHistory(source,login,target), batch = source.read(), snap = prSnapshot(source);
    if (!history || !batch || !snap || !same(history.change,s.change)) return;
    const sessions = () => history.attempts.map(a => registration(cfg,a.session));
    const grants = fingerprint(sessions());
    const grant = (reader:string) => {
      try {
        const live = currentConfig(snapshot), member = workspacePrincipal(live,reader);
        return member?.revision === revision && projectGenerations(live,revision).get(project) === generation &&
          member.repositories.some(r => r.repo === repo && r.projects.includes(project)) &&
          origin.projects.every(p => member.memberships.some(m => m.id === p)) &&
          watch.history!.readers.includes(member.login) && source.permitted(member.login,s.change) &&
          fingerprint(sessions()) === grants && history.attempts.every(a => !sessionKeyLimited(cfg,a.session));
      } catch { return false; }
    };
    const joined = transitionHistory(cfg,history,batch), merge = history.confirmed;
    const receipt = publication(cfg,origin);
    const handover = !!receipt && origin.route === "supervised";
    const active = handover && joined?.current && before.until > Date.now();
    const landed = !!merge && joined?.observedMerge === merge.original;
    const rows:Row[] = [];
    function add(code:string, name:string, raw:string, observedAt?:number, record?:string, expiresAt?:number,
        result:Fact["result"] = "passed") {
      const subject:Subject = { kind:code === "merge" ? "progress" : "gate",name,repo,repoId,
        ...(plan.kind === "release" && { delivery:plan.id }),target:plan.target,revision:head,
        item:code === "handover" && handover ? issue : item };
      const row:Row = { code,subject,raw,observedAt };
      const until = Math.min(watch.expiresAt,expiresAt ?? Infinity);
      if (active && record && observedAt && observedAt <= Date.now() && until > Date.now() &&
          (!merge || observedAt <= merge.mergedAt)) {
        row.fact = { subject,record,evidence:fingerprint([binding,policy,subject,code,record,raw]),observedAt,
          expiresAt:until,current:true,integrity:"verified",result };
      }
      rows.push(row);
    }
    add("handover",receipt?.fossRevision ?? "handover",handover ? "observed" : "unknown",
      receipt?.at,receipt && origin.receipt,receipt?.expiresAt);
    // After a merge GitHub closes the PR listing. As in #284, require the
    // last retained original for the exact pinned run, attempt and revision.
    const pinned = new Set(engineeringHistory(snap.host,login,(_,change,control,o) =>
      same(change,s.change) && batch.ci.some(job => job.check.control === control && same(o.check,job.check)))
      .filter(o => o.state !== "conflict").map(o => o.reference));
    const checks = history.revisions.at(-1)!.checks;
    for (const check of evidence.checks.filter(c => c.required)) {
      const { control } = check;
      const expected = s.expected.find(j => j.check.control === control);
      const local = s.local.find(o => o.check.control === control);
      const ci = checks.findLast(c => c.control === control);
      const original = ci && pinned.has(ci.reference) && ci.revision === expected?.check.revision ? ci : undefined;
      const result = landed && original ? original.result : check.result;
      const record = local && local.result === result ? fingerprint(local) :
        original?.result === result && (landed || original.at === check.observedAt) ? original.reference : undefined;
      const label = expected?.name ?? control;
      const name = label.length <= 160 && !/^[0-9a-f]{64}$/i.test(label) ? label : check.kind;
      add("check:" + control,name,landed && original ? result : check.raw ?? result,
        landed && original ? original.at : check.observedAt,
        ["success","failure","pending"].includes(result) ? record : undefined,local?.expiresAt ?? original?.expiresAt,
        result === "success" ? "passed" : result === "failure" ? "failed" : "pending");
    }
    const last = history.attempts.at(-1), accepted = joined?.acceptance;
    const independent = accepted?.length && accepted.every(o => fingerprint(o.check.producer.toLowerCase()) !== origin.actor);
    add("acceptance","acceptance",last?.phase === "accept" ? last.result : "missing",
      last?.phase === "accept" ? last.at : undefined,independent ? fingerprint(accepted.map(fingerprint)) : undefined,
      joined?.expiresAt);
    const review = history.reviews.decisions.at(-1);
    add("approval","approval",joined?.approved ? "approved" : history.reviews.renewals[0]?.reason ?? "unknown",
      joined?.approvalAt ?? review?.endedAt ?? review?.at,joined?.approved ? fingerprint(joined.reviewRefs) : undefined,
      joined?.approvalExpiresAt);
    add("merge","merge",history.merge.state,merge?.mergedAt,landed ? merge.original : undefined,undefined,"merged");
    const expiresAt = Math.min(s.watch.expiresAt,before.until > Date.now() ? before.until : Infinity,
      ...rows.map(r => r.fact?.expiresAt ?? Infinity));
    const current = () => {
      try {
        return Date.now() < expiresAt && grant(login) && stamp(s).version === before.version;
      } catch { return false; }
    };
    if (!current()) return;
    const pin = fingerprint([s.binding,rows,evidence,policy,history.scope]);
    return { evidence,synthetic:s.provider === "recorded-actions",policy,rows,pin,expiresAt,current,grant,
      specification:origin.specification.commit,handover,fossRevision:receipt?.fossRevision };
  } catch { return; }
}
