// Host-only adapter. The runner owns the records. A page can select a plan
// but cannot install an inventory, reader grant, producer or test mode.
import { withVerifiedHistory } from "../runner/action-history.ts";
import { installedCheckSource } from "../runner/check-collector.ts";
import { registeredChecks } from "../runner/check-scope.ts";
import type { Config } from "../runner/config.ts";
import { deliveryProjection } from "../runner/delivery-evidence.ts";
import { deliveryInventory } from "../runner/delivery-inventory.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import {
  assessmentBinding, type AssessmentBatch, type AssessmentProvider, type AssessmentScope, type CheckDetail,
} from "./workspace-assessment.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { sourceKey } from "./workspace-contribution-store.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { projectGenerations } from "./workspace-store.ts";

export function registeredPr(cfg:Config,repo:string,pr:number) {
  const watches = registeredChecks(cfg)?.watches;
  const match = watches && [...watches.values()].filter(w => w.history && w.origin.issue.repo === repo && w.pr === pr);
  if (match?.length === 1) return installedCheckSource(cfg,match[0].origin.issue.repoId,pr);
}

export function installedEvidence(load:()=>Config,req:Request):QueueSources {
  const path = new URL(req.url).pathname;
  if (!["/workspace/work","/workspace/perspectives","/workspace/scenario","/workspace/measurements","/workspace/action",
    "/workspace/specialists","/workspace/changes","/workspace/deliveries","/workspace/delivery-assessment"].includes(path)) return {};
  const cfg = load();
  if (!cfg.checkEvidence && !cfg.deliveryEvidence) return {};
  const dataDir = cfg.dataDir;
  return {
    prEvidence(repo,pr) {
      const now = load();
      if (now.dataDir === dataDir) return registeredPr(now,repo,pr);
    },
    assessments:installedAssessments(load),
  };
}

export type Projection = {
  batch:AssessmentBatch; inventory:string; details:Map<string,CheckDetail>;
  current:()=>boolean; grant:(reader:string)=>boolean; attributed?:Set<string>; subjects?:Map<string,string>;
};
type Recorded = () => { batches:Map<string,AssessmentBatch>; readers?:string[] };
const binding = (s:AssessmentScope) => assessmentBinding(s.project,s.generation,s.plan);

function access(cfg:Config,s:AssessmentScope,reader:string) {
  const member = workspacePrincipal(cfg,reader);
  return member?.revision === s.revision && member.memberships.some(m => m.id === s.project) &&
    projectGenerations(cfg,s.revision).get(s.project) === s.generation;
}

// Isolated #197 contract exercises. Capture expectations before replacing
// provider responses. Installed HTTP requests never pass a recording here.
function recordedReader(source:Recorded) {
  const inventories = new Map([...source().batches].map(([id,b]) => [id,fingerprint(b.requirements)]));
  function read(s:AssessmentScope):Projection | undefined {
    const { plan } = s, batch = structuredClone(source().batches.get(plan.id)), inventory = inventories.get(plan.id);
    if (!batch || !inventory || !batch.synthetic || batch.binding !== binding(s)) return;
    const details = new Map<string,CheckDetail>();
    for (const { id,subject } of batch.requirements) {
      const pr = subject.item?.type === "pr";
      details.set(id,{ route:"recording",coverage:"observation-only",repo:subject.repo,
        ...(pr && { revision:subject.revision,review:"unknown",tested:"unknown",merge:"unknown" }),
        ...(subject.artifact && { artifact:subject.artifact }),
        role:subject.kind === "gate" ? "ci" : "owner" });
    }
    const digest = fingerprint(batch);
    return { batch,inventory,details,current:() => fingerprint(source().batches.get(plan.id) ?? null) === digest,
      grant:reader => source().readers?.includes(reader) ?? true };
  }
  return read;
}

export function installedAssessments(load:()=>Config, recording?:Recorded):AssessmentProvider {
  const initial = load(), dataDir = initial.dataDir, synthetic = initial.agentExecution?.deployment === "test";
  const recorded = synthetic && recording ? recordedReader(recording) : undefined;
  const seen = new WeakMap<AssessmentBatch,{ projection:Projection; scope:string; digest:string }>();
  const inventories = new WeakMap<AssessmentScope,string>();
  const host = () => {
    const cfg = load();
    if (cfg.dataDir !== dataDir || (cfg.agentExecution?.deployment === "test") !== synthetic ||
        recording && !recorded) return;
    return cfg;
  };
  function active(cfg:Config,s:AssessmentScope) {
    return access(cfg,s,s.login) && fingerprint(deliveryStore(dataDir,s.project,s.generation).detail(s.plan.id) ?? null) === fingerprint(s.plan);
  }
  const provider:AssessmentProvider = {
    dataDir,synthetic,
    async read(scope) {
      const cfg = host();
      if (!cfg || !active(cfg,scope)) return;
      const projection = recorded ? recorded(scope) : withVerifiedHistory(cfg,() => deliveryProjection(load,scope));
      if (!projection || !projection.grant(scope.login) || projection.batch.synthetic !== synthetic ||
          projection.batch.requirements.length > 200 || projection.batch.facts.length > 400) return;
      const batch = projection.batch;
      inventories.set(scope,projection.inventory);
      seen.set(batch,{ projection,scope:fingerprint(scope),digest:fingerprint(batch) });
      return batch;
    },
    inventory:scope => inventories.get(scope),
    current(scope,batch) {
      try {
        const prior = seen.get(batch), cfg = host();
        return !!cfg && !!prior && prior.scope === fingerprint(scope) && prior.digest === fingerprint(batch) &&
          active(cfg,scope) && prior.projection.grant(scope.login) && prior.projection.current();
      } catch { return false; }
    },
    access(scope,batch,criterion,reader) {
      const cfg = host(), prior = seen.get(batch);
      if (!cfg || !prior || prior.scope !== fingerprint(scope) || !scope.plan.criteria.some(c => c.id === criterion) ||
          !prior.projection.grant(reader) || !access(cfg,scope,reader)) return "deny";
      return workspacePrincipal(cfg,reader)?.memberships.find(m => m.id === scope.project)?.role === "auditor" ? "read" : "decide";
    },
    detail(_scope,batch,requirement) { return seen.get(batch)?.projection.details.get(requirement.id); },
    decisionSubject(batch,requirement) { return seen.get(batch)?.projection.subjects?.get(requirement.id); },
    attributed(_scope,batch,item) { return !!seen.get(batch)?.projection.attributed?.has(sourceKey(item)); },
    original(scope,plan,fact) {
      const cfg = host(), other = { ...scope,plan };
      if (!cfg || !active(cfg,other)) return false;
      const original = recorded?.(other);
      if (!original?.grant(scope.login) || !original.current()) return false;
      const matches = original.batch.facts.filter(f => f.requirement === fact.requirement);
      return matches.length === 1 && fingerprint(matches[0]) === fingerprint(fact);
    },
    archiveScope(scope) {
      // Only compare current and retained grants and the original paths.
      // A later head must never replace an archived assessment.
      try {
        const cfg = host();
        if (!cfg || !access(cfg,scope,scope.login)) return;
        if (recorded) return binding(scope);
        const inventory = deliveryInventory(cfg,scope);
        if (inventory) return fingerprint([binding(scope),cfg.agentExecution?.deployment,cfg.agentExecution?.target,
          inventory.registered,inventory.selections]);
      } catch { return; }
    },
    retained(scope,digest) {
      const cfg = host();
      if (!cfg || !access(cfg,scope,scope.login)) return false;
      if (!recorded) return !!provider.archiveScope!(scope);
      const old = recorded(scope);
      return !!old?.grant(scope.login) && fingerprint(old.batch) === digest;
    },
  };
  return provider;
}
