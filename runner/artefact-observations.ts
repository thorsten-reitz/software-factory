// Trusted pipeline reads. Only the closed set of original identities and
// digests enters the witnessed journal. No job output or release notes.
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import type { Approval, Attempt, Build, Destination, Pipeline, PipelineReaders, PipelineTarget,
  Proof, Publication, Requirement, Runtime } from "./artefact-contract.ts";
import { readPipeline } from "./artefact-github.ts";
import { digest, hash, identifier, login, time } from "./artefact-policy.ts";
import type { CheckGet } from "./check-provider.ts";
import type { CheckScope } from "./check-scope.ts";
import { observeMerge, type MergeObservation } from "./pr-merge.ts";
import { fingerprint } from "./security-action-storage.ts";

type Merge = Extract<MergeObservation,{state:"merged"}>;
type EnvironmentRead = { attempts?:Attempt[]; runtime?:Runtime };
export type Observations = {
  format:"factory-artefact-observation/v1"; binding:string; merge:string;
  build?:Build; subject?:string; publication?:Publication; proofs:Proof[]; environments:EnvironmentRead[];
};

const unique = (values:string[]) => new Set(values).size === values.length;
function valid(p: Pipeline) {
  return identifier(p.tag) && identifier(p.name) && Number.isSafeInteger(p.workflowId) && p.workflowId > 0 &&
    typeof p.path === "string" && /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(p.path) &&
    Array.isArray(p.checks) && p.checks.length <= 64 && p.checks.some(c => c.kind === "test") &&
    unique(p.checks.map(c => c.control)) && p.checks.every(c => identifier(c.producer) && identifier(c.control) &&
      ["test","inventory","vulnerability","provenance","gate"].includes(c.kind)) &&
    Array.isArray(p.environments) && p.environments.length > 0 && p.environments.length <= 16 &&
    unique(p.environments.map(e => fingerprint([e.environment,e.target]))) &&
    p.environments.every(e => ["staging","production"].includes(e.environment) &&
      [e.target,e.controller,e.observer].every(identifier) && e.observer !== e.controller &&
      Array.isArray(e.approvers) && e.approvers.length > 0 && e.approvers.length <= 128 && e.approvers.every(login));
}

// Resolve the protected delivery independently. A matching tag on another
// release, a renamed repository or a historical merge alone is insufficient.
export function pipelineScope(s:CheckScope, merge:Merge) {
  const p = s.watch.pipeline, { change } = s, { origin,delivery,pr } = change;
  if (!p || !delivery || !pr || !s.watch.history || !valid(p) || origin.route !== "supervised" ||
      merge.base !== pr.base || merge.head !== pr.head || merge.branch !== s.publication.target.baseRef) return;
  const plan = deliveryStore(s.cfg.dataDir,origin.project,origin.generation).detail(delivery.id);
  if (!plan || plan.revision !== delivery.revision || plan.kind !== "release" || plan.target !== p.target) return;
  const target:PipelineTarget = { repo:pr.repo,repoId:pr.repoId,commit:merge.commit,mergedAt:merge.mergedAt,
    branch:merge.branch,workflowId:p.workflowId,path:p.path,name:p.name,tag:p.tag,target:p.target };
  const binding = fingerprint(["pipeline/v1",change,s.requirements,s.inventory.ref,merge.original,plan.assessment,p]);
  return { target,binding,p,assessment:plan.assessment };
}
export type PipelineScope = NonNullable<ReturnType<typeof pipelineScope>>;

function expiry(at:number, until:number) {
  return time(at) && Number.isSafeInteger(until) && at < until && until <= 8640000000000000;
}
function proof(o:Proof | undefined, subject:string, build:Build, c:Requirement) {
  if (!o || o.subject !== subject || o.digest !== build.digest || !hash(o.reference) ||
      o.kind !== c.kind || o.control !== c.control || o.producer !== c.producer || o.at < build.at ||
      !expiry(o.at,o.expiresAt) || !["passed","failed","skipped"].includes(o.result)) return;
  const { kind,control,producer,reference,result,at,expiresAt } = o;
  return { kind,control,producer,subject,digest:build.digest,reference,result,at,expiresAt };
}
function approval(a?:Approval) {
  if (a && hash(a.id) && hash(a.binding) && login(a.login) && typeof a.approved === "boolean" && expiry(a.at,a.expiresAt)) {
    const { id,binding,login,at,expiresAt,approved } = a;
    return { id,binding,login,at,expiresAt,approved };
  }
}
function attempt(o:Attempt, destination:Destination,repoId:string,binding:string):Attempt {
  const { id,operation,subject,digest:sha,actor,environment,target,controller,at,previous,status } = o;
  if (o.binding !== binding || o.repoId !== repoId || !hash(id) || !hash(subject) || !digest(sha) || !login(actor) || !time(at) ||
      environment !== destination.environment || target !== destination.target || controller !== destination.controller ||
      !["deploy","rollback"].includes(operation) || !["failed","partial","pending","succeeded"].includes(status) ||
      previous !== undefined && !hash(previous) || operation === "rollback" && !previous)
    throw Error("Unverified environment history");
  return { binding,id,repoId,operation,subject,digest:sha,actor,environment,target,controller,at,status,
    ...(previous && {previous}),...(approval(o.approval) && { approval:approval(o.approval) }) };
}
async function environment(reader:PipelineReaders, d:Destination, repoId:string, binding:string) {
  const row:EnvironmentRead = {};
  try {
    const source = await reader.attempts(structuredClone(d),repoId,binding);
    if (Array.isArray(source) && source.length <= 128 && unique(source.map(o => o.id)))
      row.attempts = source.map(o => attempt(o,d,repoId,binding)).sort((a,b) => a.at - b.at);
  } catch { /* A missing controller cannot substitute for independent readback. */ }
  try {
    const live = await reader.runtime(structuredClone(d),repoId,binding);
    if (live && live.binding === binding && live.repoId === repoId && live.observer === d.observer && live.environment === d.environment && live.target === d.target &&
        hash(live.event) && digest(live.digest) && Number.isSafeInteger(live.sequence) && live.sequence > 0 &&
        hash(live.reference) && expiry(live.at,live.expiresAt)) {
      const { observer,environment,target,event,digest,sequence,at,expiresAt,reference } = live;
      row.runtime = { binding,repoId,observer,environment,target,event,digest,sequence,at,expiresAt,reference };
    }
  } catch { /* The most recent permitted time remains available in the journal. */ }
  return row;
}

export async function observeArtefacts(s:CheckScope, merge:MergeObservation, get:CheckGet, readers?:PipelineReaders) {
  if (merge.state !== "merged") return;
  const scope = pipelineScope(s,merge);
  if (!scope) return;
  const { target,p,binding } = scope;
  const { build,release } = await readPipeline(get,target);
  const subject = build && fingerprint(["package/v1",binding,build]);
  const proofs:Proof[] = [];
  if (build && subject && readers) for (const c of p.checks) {
    try {
      const raw = await readers.check(subject,structuredClone(build),structuredClone(c));
      const verified = proof(raw,subject,build,c);
      if (verified) proofs.push(verified);
    } catch { /* A scanner outage affects this control only. */ }
  }
  const environments = await Promise.all(p.environments.map(d =>
    readers ? environment(readers,d,target.repoId,binding) : {}));
  // Re-resolve source IDs, attempt, immutable digest and tag after every
  // external read. Never assemble a pass across a rebuild or moved tag.
  if (readers) {
    const end = await readPipeline(get,target);
    if (fingerprint([build,release]) !== fingerprint([end.build,end.release])) return;
  }
  const final = await observeMerge(s.change,merge.branch,get);
  if (final.state !== "merged" || final.original !== merge.original) return;
  return { format:"factory-artefact-observation/v1",binding,merge:merge.original,proofs,environments,
    ...(build && { build,subject }),...(release && { publication:release }) } satisfies Observations;
}
