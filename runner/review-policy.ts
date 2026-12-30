// Review perspectives are a reading aid. They confer neither a project
// role nor the authority to approve a change. Only the trusted host can
// map effective measures to requirements for this exact revision.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { repositoryProjects } from "../admin/workspace-map.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { perspectives, validPerspective, validReviewSubject, type Perspective, type ReviewSubject } from "./review-contract.ts";
import { fingerprint } from "./security-action-storage.ts";
import { inspectResolved } from "./security-inspection.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";

export type ReviewTarget = {
  project:string; generation:string; revision:string; subject:ReviewSubject;
};

// Supplied independently of the report by the authorised PR resolver.
// A PR with no linked issue keeps its own work-item namespace.
export type ReviewAccess = {
  subject:ReviewSubject; issue?:number; route:"legacy"|"recording"|"supervised";
  version:string;
};
export type PerspectiveRule = {
  perspective:Perspective; reason:string;
} & ({ kind:"required"; measure:{ id:string; revision:number } } | { kind:"excluded" });
export type ReviewRules = { binding:string; policyRevision:string; rules:PerspectiveRule[] };

// The private producer and the reader must agree on today's project
// lifetime, repository, originating work item and exact change.
export function reviewAccess(cfg:Config, target:ReviewTarget, access:ReviewAccess) {
  const { project,generation,revision,subject } = target, { repo,pr } = subject;
  if (!validReviewSubject(subject) || !validReviewSubject(access.subject) ||
      fingerprint(access.subject) !== fingerprint(subject) ||
      !["legacy","recording","supervised"].includes(access.route) ||
      typeof access.version !== "string" || !access.version ||
      access.route === "recording" && !["test","staging"].includes(cfg.agentExecution?.deployment ?? "") ||
      access.issue !== undefined && (!Number.isSafeInteger(access.issue) || access.issue < 1 || access.issue === pr)) return;
  const active = activeWorkspace(cfg);
  if (active.revision !== revision || projectGenerations(cfg,revision).get(project) !== generation ||
      !cfg.repos.includes(repo) || !repositoryProjects(active.map,repo).includes(project)) return;
  return active;
}

export function reviewScope(cfg:Config, login:string, target:ReviewTarget, access:ReviewAccess) {
  const active = reviewAccess(cfg,target,access);
  if (!active) return;
  const { project,generation,revision,subject } = target, { repo,pr } = subject;
  const member = workspacePrincipal(cfg,login);
  const repository = member?.repositories.find(r => r.repo === repo && r.projects.includes(project));
  if (!repository || member?.revision !== revision) return;
  const issue = access.issue ?? pr;
  const scope = issueScope(active.map,revision,repo,issue);
  if (scope.projects.length !== repository.projects.length ||
      !scope.projects.every(p => repository.projects.includes(p.id))) return;
  if (!access.issue) scope.workItem = policyWorkItem(repo,"pr",pr);
  const data = localPolicy(cfg)(scope,"verify-change");
  const decision = resolvePolicy(scope,"verify-change",data,cfg.securityProfiles);
  const { policyRevision,policyReady,mode,preview,reasons } = decision;
  if (preview || !policyReady && !(mode === "off" && !reasons.length)) return;
  const projects = [...repository.projects].sort();
  const installation = [cfg.agentExecution?.deployment,cfg.agentExecution?.target];
  const binding = fingerprint(["review-policy/v1",installation,project,generation,revision,subject,
    scope.workItem,projects,access.route,policyRevision]);
  const pin = fingerprint([binding,member.login,access.version,member.memberships,repository,decision.projects]);
  return { binding,policyRevision,pin,decision,sources:{ repo,issue,projects },
    inspect:() => inspectResolved(scope,data,decision,false) };
}

type Scope = NonNullable<ReturnType<typeof reviewScope>>;
export type Applicability = {
  perspective:Perspective; status:"available"|"recommended"|"required"; reason:string;
  policyRevision?:string; exclusion?:{ binding:string; reason:string };
};

// A selection with no visible findings is still available. An exclusion is
// a scoped explanation of non-applicability, never a passed check.
export function reviewApplicability(scope:Scope, mapping:ReviewRules, suggested:Set<Perspective>):Applicability[] | undefined {
  const { binding,policyRevision,decision } = scope;
  if (mapping.binding !== binding || mapping.policyRevision !== policyRevision ||
      !Array.isArray(mapping.rules) || mapping.rules.length > 4) return;
  const rules = new Map<Perspective,PerspectiveRule>();
  for (const r of mapping.rules) {
    if (!validPerspective(r.perspective) || rules.has(r.perspective) ||
        typeof r.reason !== "string" || !r.reason.trim() || r.reason.length > 500 ||
        /[\p{Cc}\p{Cf}]/u.test(r.reason)) return;
    if (r.kind === "required") {
      if (!decision.policyReady || !decision.checks.some(c =>
          c.measure.id === r.measure.id && c.measure.revision === r.measure.revision)) return;
    } else if (r.kind !== "excluded" || !decision.policyReady) return;
    rules.set(r.perspective,r);
  }
  return (Object.keys(perspectives) as Perspective[]).map(perspective => {
    const r = rules.get(perspective);
    if (r?.kind === "required") return { perspective,status:"required",reason:r.reason,policyRevision };
    if (r?.kind === "excluded") return { perspective,status:"available",reason:"excluded",policyRevision,
      exclusion:{ binding,reason:r.reason } };
    return suggested.has(perspective) ? { perspective,status:"recommended",reason:"current-finding" } :
      { perspective,status:"available",reason:"optional" };
  });
}
