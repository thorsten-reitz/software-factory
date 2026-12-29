// A producer can checkpoint the authorised original of an external
// criterion or supply original policy inputs. It cannot set applicability,
// readiness, a decision, or a display title. Reads never issue commands.
import type { AssessmentScope, Fact } from "../admin/workspace-assessment.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { deliverySourcesKey, type DeliveryRegistration } from "./delivery-inventory.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Evidence } from "./security-evidence.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { issueScope } from "./security-work-item.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Outcome = Pick<Fact,"record"|"evidence"|"result"|"observedAt"|"expiresAt"> & { source:string; criterion:string };
export type DeliverySources = {
  binding:string; outcomes:Outcome[];
  policies:{ repoId:string; pr:number; head:string; evidence:Evidence[] }[];
};

export function deliverySources(cfg:Config,s:AssessmentScope,entry?:DeliveryRegistration) {
  if (!entry) return;
  const key = deliverySourcesKey(cfg,s,entry);
  const store = sessionStore<DeliverySources>(cfg,key), saved = store.read();
  if (!saved) return;
  const { value } = saved;
  if (value.binding !== key || !Array.isArray(value.outcomes) || value.outcomes.length > 100 ||
      !Array.isArray(value.policies) || value.policies.length > 32 ||
      value.policies.some(o => !Array.isArray(o.evidence) || o.evidence.length > 200))
    throw Error("Invalid original record");
  return { value,current:() => store.read()?.version === saved.version };
}

// A monitored publication cannot serve as an owner approval. Evaluate the
// original #178 inputs again against every project sharing the repository.
export function deliveryPolicy(cfg:Config,s:AssessmentScope,watch:{
  repo:string; repoId:string; issue:number; pr:number; head:string; author:string; commit?:string; digest?:string;
  publishedAt?:number;
},source?:DeliverySources) {
  const { repo,repoId,issue,pr,head,author,commit,digest } = watch;
  const { map,revision } = activeWorkspace(cfg);
  const scope = issueScope(map,revision,repo,issue);
  const records = source?.policies.filter(p => p.repoId === repoId && p.pr === pr && p.head === head);
  if (revision !== s.revision || !scope.projects.some(p => p.id === s.project)) throw Error("Changed workspace");
  const inputs = { sourceRevision:commit ?? head,artefactDigest:digest ?? "",destination:s.plan.target };
  const read = localPolicy(cfg);
  const decisions = (["verify-change","release"] as const).map(action => {
    const decision = resolvePolicy(scope,action,{ ...read(scope,action),author,inputs,
      evidence:records?.length === 1 ? records[0].evidence : [] },cfg.securityProfiles);
    // Keep later failures effective. A newer approval cannot retroactively
    // authorise a release that was already published.
    if (action === "release" && watch.publishedAt && decision.checks.some(c =>
        c.records.some(r => r.at > watch.publishedAt!))) return { ...decision,ready:false };
    return decision;
  });
  const pin = fingerprint(decisions.map(({ policyRevision,ready,projects,checks }) => [policyRevision,ready,projects,checks]));
  return { decisions,pin };
}
