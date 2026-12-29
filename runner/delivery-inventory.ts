// Discover requirements from the reviewed plan and contribution indices.
// A missing report cannot remove a change, control or destination.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { assessmentBinding, type AssessmentScope } from "../admin/workspace-assessment.ts";
import { contributionStore, linked, sourceKey } from "../admin/workspace-contribution-store.ts";
import { registeredChecks, watchId, type CheckWatch } from "./check-scope.ts";
import type { Config } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";

export type Mapping = {
  repoId:string; pr:number; criterion:string;
  deployments?:{ environment:"staging"|"production"; target:string; criterion:string }[];
};
export type DeliveryRegistration = {
  project:string; generation:string; delivery:string; planRevision:number; assessment:number;
  readers:string[]; expiresAt:number; changes:Mapping[]; outcomes:{ criterion:string; source:string }[];
  initiator:string; service:string; preparer?:string;
};

export function registration(cfg:Config,s:AssessmentScope) {
  const { project,generation,plan } = s;
  const list = (cfg.deliveryEvidence ?? []) as DeliveryRegistration[];
  if (!Array.isArray(list) || list.length > 256) throw Error("Invalid delivery inventory");
  const plans = list.filter(r => r.project === project && r.generation === generation && r.delivery === plan.id);
  if (!plans.length) return;
  const [entry] = plans.filter(r => r.assessment === plan.assessment && r.planRevision === plan.revision);
  const criterion = (id:string) => plan.criteria.some(c => c.id === id);
  if (!entry || plans.filter(r => r.assessment === plan.assessment && r.planRevision === plan.revision).length !== 1 ||
      !Number.isSafeInteger(entry.expiresAt) || entry.expiresAt <= Date.now() ||
      !Array.isArray(entry.readers) || !entry.readers.includes(s.login) ||
      ![...entry.readers,entry.initiator,entry.service,...(entry.preparer === undefined ? [] : [entry.preparer])]
        .every(v => typeof v === "string" && GITHUB_LOGIN.test(v)) ||
      !Array.isArray(entry.changes) || entry.changes.length > 32 || !Array.isArray(entry.outcomes) || entry.outcomes.length > 50 ||
      entry.outcomes.some(o => !criterion(o.criterion) || typeof o.source !== "string" || !/^[a-zA-Z0-9._-]{1,100}$/.test(o.source)) ||
      entry.changes.some(c => !criterion(c.criterion) || c.deployments && (!Array.isArray(c.deployments) ||
        c.deployments.length > 16 || c.deployments.some(d => !criterion(d.criterion)))))
    throw Error("Stale delivery mapping");
  return entry;
}

export function deliverySourcesKey(cfg:Config,s:AssessmentScope,registration:DeliveryRegistration) {
  return fingerprint(["delivery-sources/v1",cfg.agentExecution?.deployment,cfg.agentExecution?.target,s.revision,
    assessmentBinding(s.project,s.generation,s.plan),registration]);
}

export function attribution(cfg:Config,s:AssessmentScope) {
  const { project,generation,plan } = s;
  const select = (kind:"github"|"spec") => contributionStore(cfg.dataDir,project,generation,kind).index()
    .filter(e => e.delivery === plan.id && linked(e));
  const edges = [...select("github"),...select("spec")];
  if (edges.length > 200) throw Error("Delivery outside assessment bounds");
  const pin = fingerprint([edges,cfg.agentExecution,cfg.checkEvidence,cfg.deliveryEvidence,
    cfg.securityProfiles,cfg.policySources,cfg.repos,cfg.actionHistoryDays,cfg.featureRepositories,cfg.githubApps,cfg.pollSeconds]);
  return { edges,pin };
}

export function deliveryInventory(cfg:Config,s:AssessmentScope) {
  const { project,generation,plan } = s, { edges,pin } = attribution(cfg,s);
  const registered = registration(cfg,s), registry = registeredChecks(cfg);
  const grants = workspacePrincipal(cfg,s.login)?.repositories;
  if (!grants || edges.some(({ source }) => !grants.some(g =>
      g.repo.toLowerCase() === source.repo && g.projects.includes(project)))) return;
  if (!registered && (plan.kind !== "release" || plan.criteria.length !== 1)) return;
  const watches = new Map<string,CheckWatch>(), direct = contributionStore(cfg.dataDir,project,generation);
  const matched = new Set<string>();
  for (const [id,w] of registry?.watches ?? []) {
    const { issue,specification } = w.origin;
    if (w.origin.project !== project || w.origin.generation !== generation) continue;
    const paths = edges.filter(({source:a}) => a.repoId === issue.repoId && a.repo === issue.repo.toLowerCase() &&
      (a.type === "pr" ? a.number === w.pr : a.type === "issue" ? sourceKey(a) === sourceKey(issue) :
        a.sourceId === specification.pin));
    if (!paths.length) continue;
    if (!w.history?.readers.includes(s.login) || !w.readers.includes(s.login) || w.expiresAt <= Date.now()) return;
    for (const path of paths) matched.add(sourceKey(path.source));
    watches.set(id,w);
  }
  // Never turn a missing contribution into a smaller, passing inventory.
  if (matched.size !== edges.length || !registered && !watches.size) return;
  const changes = registered?.changes ?? [...watches.values()].map((w):Mapping =>
    ({ repoId:w.origin.issue.repoId,pr:w.pr,criterion:plan.criteria[0].id }));
  if (changes.length !== watches.size || new Set(changes.map(c => watchId(c.repoId,c.pr))).size !== changes.length) return;
  const selections = changes.map(map => {
    const watch = watches.get(watchId(map.repoId,map.pr));
    if (!watch) throw Error("Unregistered change");
    const edge = edges.find(e => e.source.repoId === map.repoId && e.source.type === "pr" && e.source.number === map.pr);
    const head = edge && direct.history(edge).at(-1)!.sourceRevision;
    return { map,watch,edge,head };
  });
  return { registered,pin,selections };
}
