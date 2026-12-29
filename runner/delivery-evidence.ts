// One bounded projection per selected assessment. Work items are batched
// by repository by the workspace reader after these local lookups finish.
import { assessmentBinding, type AssessmentBatch, type AssessmentScope, type CheckDetail,
  type Fact, type Requirement, type Rule, type Subject } from "../admin/workspace-assessment.ts";
import { sourceKey } from "../admin/workspace-contribution-store.ts";
import type { Projection } from "../admin/workspace-evidence.ts";
import { artefactContribution } from "./artefact-readers.ts";
import { readArtefacts } from "./artefact-store.ts";
import { checkScope, watchId } from "./check-scope.ts";
import type { Config } from "./config.ts";
import { deliveryEngineering } from "./delivery-engineering.ts";
import { attribution, deliveryInventory } from "./delivery-inventory.ts";
import { deliveryPolicy, deliverySources } from "./delivery-sources.ts";
import { fingerprint } from "./security-action-storage.ts";

type Row = { subject:Subject; fact?:Omit<Fact,"requirement"> };
const iso = (at?:number) => at && Number.isSafeInteger(at) && at > 0 && at <= Date.now() ?
  new Date(at).toISOString() : undefined;

export function deliveryProjection(load:()=>Config,s:AssessmentScope):Projection | undefined {
  const cfg = load(), { plan,project,generation } = s, inventory = deliveryInventory(cfg,s);
  if (!inventory) return;
  const { registered,selections,pin } = inventory;
  const synthetic = cfg.agentExecution?.deployment === "test";
  const source = deliverySources(cfg,s,registered);
  const binding = assessmentBinding(project,generation,plan);
  const requirements:Requirement[] = [], facts:Fact[] = [], details = new Map<string,CheckDetail>();
  const attributed = new Set<string>(), guards:(()=>boolean)[] = [], grants:((reader:string)=>boolean)[] = [];
  const policies = new Map<string,NonNullable<Rule["decisions"]>>();
  const subjects = new Map<string,string>();
  let expiry = registered?.expiresAt ?? Number.MAX_SAFE_INTEGER;
  function add(criterion:string,id:string,{subject,fact}:Row,detail:CheckDetail) {
    if (requirements.length >= 200 || details.has(id)) throw Error("Ambiguous delivery inventory");
    requirements.push({ id,criterion,subject });
    details.set(id,detail);
    if (fact) facts.push({ ...fact,requirement:id });
  }
  for (const { map,watch,edge,head:linkedHead } of selections) {
    const { repo,repoId,number:issue } = watch.origin.issue, pr = watch.pr;
    const expected = checkScope(cfg,watchId(repoId,pr));
    const original = expected?.change.pr;
    if (!original || !expected || original.repo !== repo || original.repoId !== repoId ||
        expected.change.delivery?.id !== plan.id || expected.change.delivery.revision !== plan.revision ||
        edge && (sourceKey(edge.source) !== sourceKey(original) || original.head !== linkedHead)) return;
    const { type,sourceId,head } = original;
    const item = { repo,repoId,number:pr,type,sourceId };
    const engineering = deliveryEngineering(cfg,s,item,head);
    if (!engineering || engineering.synthetic !== synthetic || !edge && !engineering.handover) return;
    const { evidence:e,rows } = engineering;
    grants.push(engineering.grant);
    guards.push(engineering.current);
    expiry = Math.min(expiry,watch.expiresAt);
    const key = sourceKey(item), id = (code:string) => fingerprint([key,code]);
    if (engineering.handover) {
      // The reader re-resolves both the issue and the PR in the same
      // repository batch before showing either original or its links.
      attributed.add(key);
      attributed.add(sourceKey(watch.origin.issue));
    }
    const base:CheckDetail = { repo,revision:head,route:e.route,policy:engineering.policy,
      coverage:"observation-only",role:e.next,commit:e.history?.landed?.commit };
    for (const row of rows) {
      const merge = row.code === "merge", approval = row.code === "approval";
      const detail:CheckDetail = { ...base,raw:row.raw,observedAt:iso(row.observedAt),
        role:approval ? "reviewer" : row.code === "acceptance" ? "acceptance" :
          row.code.startsWith("check:") ? "ci" : e.next };
      if (row.code === "handover") Object.assign(detail,{ issueUrl:e.issueUrl,specificationUrl:e.specificationUrl });
      if (merge) Object.assign(detail,{ review:e.review ? "confirmed" : "unknown",
        tested:e.tested ? "confirmed" : "unknown",merge:row.fact?.result === "merged" ? "confirmed" : "unknown" });
      if (approval && row.fact?.result !== "passed") detail.reason = "approval";
      if (row.raw === "stale" || row.raw === "unknown") detail.reason = row.raw === "stale" ? "stale" : "unavailable";
      add(map.criterion,id(row.code),row,detail);
    }

    // Missing build evidence cannot make a required destination disappear.
    // Until its digest is known there is no valid #197 deployment subject.
    const pipeline = watch.pipeline;
    const report = pipeline && readArtefacts(cfg,s.login,repoId,pr);
    if (report && (report.synthetic !== synthetic || report.deliveryTarget !== plan.target ||
        report.assessment !== plan.assessment || fingerprint(report.change) !== fingerprint(expected.change) ||
        report.view.tag !== pipeline!.tag || report.view.commit !== base.commit)) return;
    const link = edge?.events.at(-1) ?? watch.origin.receipt;
    const observed = report && artefactContribution(report,link);
    const artifact = observed?.view.built;
    if (plan.kind === "release") {
      if (pipeline && pipeline.target !== plan.target) return;
      const subject = { repo,repoId,item,target:plan.target,delivery:plan.id };
      const release = observed?.rows.find(r => r.subject.kind === "release");
      const proof = report?.deliveryProof;
      if (proof) subjects.set(id("release"),fingerprint([link,proof.release]));
      add(map.criterion,id("release"),release ?? { subject:{ ...subject,kind:"release",name:pipeline?.tag ?? "Release" } },
        { ...base,artifact,role:"owner",coverage:e.coverage?.release ?? "unavailable",awaitingDeployment:!pipeline,
          observedAt:iso(observed?.view.last?.publication),
          ...(!release?.fact && { reason:"unavailable" as const }) });
      const destinations = map.deployments ?? pipeline?.environments.map(d => ({ ...d,criterion:map.criterion })) ?? [];
      if (destinations.length !== (pipeline?.environments.length ?? 0)) return;
      const selected = new Set<string>();
      for (const d of destinations) {
        const label = fingerprint([d.environment,d.target]);
        if (!pipeline?.environments.some(a => a.environment === d.environment && a.target === d.target) || selected.has(label)) return;
        selected.add(label);
        const index = observed?.view.environments.findIndex(a => a.environment === d.environment && a.target === d.target) ?? -1;
        const env = observed?.view.environments[index];
        if (proof?.environments[index]) subjects.set(id("deploy/" + label),
          fingerprint([link,proof.release,proof.environments[index]]));
        const row = observed?.rows.find(r => r.subject.kind === "deployment" &&
          r.subject.environment === d.environment && r.subject.name === d.target);
        const reason = env?.reasons.includes("mismatch") ? "mismatch" : env?.reasons.includes("approval") ? "approval" :
          !row?.fact ? "unavailable" : undefined;
        add(d.criterion,id("deploy/" + label),row ?? { subject:{ ...subject,kind:"gate",environment:d.environment,name:d.target } },
          { ...base,artifact,role:"operator",reason,awaitingDeployment:!row,
            coverage:e.coverage?.deploy ?? "unavailable",observedAt:iso(env?.at) });
      }
    }
    if (!synthetic) {
      const request = { repo,repoId,issue,pr,head,author:watch.actor,commit:base.commit,digest:artifact,
        publishedAt:report?.publishedAt };
      const resolved = deliveryPolicy(cfg,s,request,source?.value);
      guards.push(() => deliveryPolicy(load(),s,request,source?.value).pin === resolved.pin);
      for (const c of new Set(requirements.filter(r => r.subject.item && sourceKey(r.subject.item) === key).map(r => r.criterion))) {
        const decisions = policies.get(c) ?? [];
        decisions.push(...resolved.decisions.filter(d => d.action === "verify-change" || plan.kind === "release"));
        policies.set(c,decisions);
      }
    }
  }

  // An outcome is never inferred from a merged PR or a published release.
  for (const { criterion,source:name } of registered?.outcomes ?? []) {
    const subject:Subject = { kind:"outcome",name };
    const found = source?.value.outcomes.filter(o => o.source === name && o.criterion === criterion) ?? [];
    const o = found.length === 1 ? found[0] : undefined;
    const fact = o && ["failed","passed","pending"].includes(o.result) ? { subject,record:o.record,evidence:o.evidence,
      result:o.result,observedAt:o.observedAt,expiresAt:o.expiresAt,current:true,integrity:"verified" as const } : undefined;
    add(criterion,fingerprint([criterion,name]),{ subject,fact },{ role:"owner",coverage:"observation-only",
      observedAt:iso(o?.observedAt),reason:found.length > 1 ? "conflict" : !o ? "unavailable" :
        o.expiresAt <= Date.now() ? "stale" : undefined });
  }
  const rules:Rule[] = plan.criteria.map(({ id:criterion,human }) => {
    const decisions = policies.get(criterion);
    const initiators = [...new Set(selections.filter(({map}) => map.criterion === criterion ||
      map.deployments?.some(d => d.criterion === criterion)).map(({watch}) => watch.actor))].sort();
    const covered = requirements.some(r => r.criterion === criterion && (plan.kind === "outcome" ?
      r.subject.kind === "outcome" : r.subject.kind === "release" || r.subject.kind === "deployment"));
    return { criterion,human,allowed:covered,independent:true,expiresAt:expiry,
      policy:fingerprint([binding,criterion,registered,decisions?.map(d => [d.policyRevision,d.checks]),
        selections.map(o => o.watch.origin.policy)]),
      initiator:registered?.initiator ?? initiators[0],initiators,service:registered?.service ?? "factory",
      ...(registered?.preparer && { preparer:registered.preparer }),...(decisions && { decisions }) };
  });
  const batch:AssessmentBatch = { format:"delivery-evidence/v1",binding,synthetic,requirements,facts,rules };
  const grant = (reader:string) => (!registered || registered.readers.includes(reader)) && grants.every(test => test(reader));
  return { batch,inventory:fingerprint(requirements),details,attributed,subjects,grant,current() {
    const now = load();
    return now.dataDir === cfg.dataDir && Date.now() < expiry && attribution(now,s).pin === pin &&
      (!source || source.current()) && guards.every(test => test());
  } };
}
