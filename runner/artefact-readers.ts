// Host-only #197 and #286 adapters. Discovery starts at the active plan,
// contribution index and registered watches. No source ID comes from a page.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import type { AssessmentScope, Fact, Subject } from "../admin/workspace-assessment.ts";
import { contributionStore, linked, sourceKey } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import type { ArtefactView } from "./artefact-contract.ts";
import { digest, hash, time } from "./artefact-policy.ts";
import { readArtefacts, type ArtefactReport } from "./artefact-store.ts";
import { registeredChecks } from "./check-scope.ts";
import { currentConfig, type Config } from "./config.ts";
import { readRehearsal, type RehearsalSource } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { supervisedImages } from "./supervised-compatibility.ts";

type Reader = (cfg:Config,login:string,repoId:string,pr:number) => ArtefactReport | undefined;
type Row = { subject:Subject; fact?:Omit<Fact,"requirement"> };
type Contribution = { view:ArtefactView; synthetic:boolean; rows:Row[] };

function inventory(cfg:Config, scope:AssessmentScope) {
  const { project,generation,revision,login,plan } = scope;
  const member = workspacePrincipal(cfg,login), registry = registeredChecks(cfg);
  if (!member || !registry || member.revision !== revision || projectGenerations(cfg,revision).get(project) !== generation ||
      plan.kind !== "release") return;
  const current = deliveryStore(cfg.dataDir,project,generation).detail(plan.id);
  if (!current || fingerprint(current) !== fingerprint(plan)) return;
  const links = contributionStore(cfg.dataDir,project,generation);
  const edges = links.index().filter(e => e.delivery === plan.id && linked(e) && e.source.type === "pr");
  const matches = [...registry.watches.values()].flatMap(w => {
    const { origin,pipeline,pr } = w, { repo,repoId } = origin.issue;
    if (!pipeline || pipeline.target !== plan.target || origin.project !== project || origin.generation !== generation ||
        !member.repositories.some(r => r.repo === repo && r.projects.includes(project))) return [];
    const selected = edges.filter(({ source }) => source.repo === repo.toLowerCase() &&
      source.repoId === repoId && source.number === pr);
    if (selected.length !== 1) return [];
    const edge = selected[0], link = links.history(edge).at(-1)!;
    return [{ watch:w,edge,head:link.sourceRevision }];
  });
  return { matches,synthetic:registry.provider === "recorded-actions" };
}

function reports(snapshot:Config, scope:AssessmentScope, read:Reader) {
  const cfg = currentConfig(snapshot), before = inventory(cfg,scope);
  if (!before || read !== readArtefacts && !before.synthetic) return [];
  const { plan,login } = scope;
  const results = before.matches.flatMap(({watch,edge,head}) => {
    const { repo,repoId } = watch.origin.issue;
    // Re-open the authorised original, including both current and retained
    // grants, even if a report was available a moment ago.
    const report = read(cfg,login,repoId,watch.pr);
    if (!report || report.synthetic !== before.synthetic || report.assessment !== plan.assessment ||
        report.deliveryTarget !== plan.target || report.view.tag !== watch.pipeline!.tag ||
        report.change.delivery?.id !== plan.id || report.change.delivery.revision !== plan.revision ||
        fingerprint(report.change.origin) !== fingerprint(watch.origin)) return [];
    const { pr,candidate } = report.change;
    if (!pr || pr.repo !== repo || sourceKey(pr) !== sourceKey(edge.source) ||
        pr.head !== head || candidate?.commit !== head) return [];
    return [{ report,link:edge.events.at(-1)! }];
  });
  const after = inventory(currentConfig(snapshot),scope);
  if (!after || fingerprint(after) !== fingerprint(before)) return [];
  // Loss of the freshness marker still permits the last observation time.
  // An expired positive report can never supply a current fact.
  return results.filter(({report:r}) => Number.isSafeInteger(r.expiresAt) && (r.expiresAt > Date.now() ||
    r.view.packaging === "unknown" && r.view.publication === "unknown" && !r.view.built && !r.view.published &&
    !r.view.tested && r.view.environments.every(e => e.state === "unknown" && !e.running)));
}

// These are observations for independently defined requirements. #285 owns
// the criterion mapping, completeness, current policy and human decisions.
export function artefactContribution(report:ArtefactReport, link:string):Contribution {
  const { view,synthetic,change,deliveryTarget,original,expiresAt,publishedAt } = report;
  const { repo,repoId,type,sourceId,number } = change.pr!;
  const item = { repo,repoId,type,sourceId,number };
  const base = { repo,repoId,item,target:deliveryTarget,delivery:change.delivery!.id,revision:view.commit,
    ...(view.built && { artifact:view.built }) };
  const release = !!publishedAt && time(publishedAt) && view.packaging === "verified" && view.publication === "verified" &&
    view.tested === view.built && view.published === view.built;
  function row(subject:Subject, state:ArtefactView["publication"], actual?:string, at?:number,
      until = expiresAt):Row {
    if (state === "unknown" || !digest(view.built) || !digest(actual) || !hash(report.subject) ||
        !at || !time(at) || until <= Date.now()) return { subject };
    const result = release && state === "verified" && actual === view.built ?
      subject.kind === "release" ? "published" : "deployed" : "failed";
    const evidence = fingerprint(["delivery-artefact/v1",link,report.binding,report.subject,original,subject,actual,at,result]);
    return { subject,fact:{ subject,record:original,evidence,observedAt:at,expiresAt:until,current:true,
      integrity:"verified",result } };
  }
  const rows = [row({ ...base,kind:"release",name:view.tag },view.publication,view.published,publishedAt)];
  // #197 requires an exact artefact for each deployment subject. Keep the
  // last observation in the view when there is no current build to match.
  if (view.built) for (const e of view.environments) {
    const subject:Subject = { ...base,kind:"deployment",name:e.target,environment:e.environment };
    rows.push(row(subject,e.state,e.running,e.at,Math.min(expiresAt,e.approval?.expiresAt ?? expiresAt)));
  }
  return { view,synthetic,rows };
}

export function deliveryArtefacts(cfg:Config,scope:AssessmentScope,read:Reader = readArtefacts):Contribution[] {
  try {
    return reports(cfg,scope,read).map(({report,link}) => artefactContribution(report,link));
  } catch { return []; }
}

// A separate, optional read beside #286's engineering receipt. Do not
// synthesise a receipt, mark a step tested or advance a milestone here.
export function rehearsalArtefacts(snapshot:Config,login:string,s:RehearsalSource,
    read:Reader = readArtefacts):ArtefactView | undefined {
  try {
    const cfg = currentConfig(snapshot), { project,generation,delivery,deliveryRevision } = s.off ?? s;
    const revision = workspacePrincipal(cfg,login)?.revision;
    const plan = deliveryStore(cfg.dataDir,project,generation).detail(delivery);
    if (!revision || !plan || plan.revision !== deliveryRevision || !s.pr || !s.head ||
        !supervisedImages(s.images) || s.images.installed.runner.commit !== s.candidate ||
        !readRehearsal(s).steps.some(step => step.id === "engineering" && step.state === "verified")) return;
    const receipt = s.observations.handover?.facts;
    if (!receipt) return;
    const matches = reports(cfg,{ project,generation,revision,login,plan },read).filter(({report}) => {
      const { origin,pr } = report.change;
      return report.synthetic === s.recording && origin.route === "supervised" &&
        origin.installation.deployment === (s.recording ? "test" : "staging") && origin.installation.target === s.target &&
        origin.actor === fingerprint(s.actors.owner) && origin.policy === s.policy && origin.handover === s.handover &&
        origin.specification.pin === s.specification && origin.issue.number === receipt.issue &&
        origin.receipt === receipt.receipt && pr?.repo === s.repo && pr.number === s.pr && pr.head === s.head;
    });
    if (matches.length === 1) return matches[0].report.view;
  } catch { return; }
}
