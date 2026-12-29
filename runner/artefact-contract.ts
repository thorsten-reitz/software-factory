// #284 is an additive exchange. A v1 engineering reader must never
// interpret a tag or a successful build as an environment observation.
export type Environment = "staging" | "production";
export type Rollout = "deploy" | "rollback";
export type Operation = "package" | "release" | Rollout;
export type Approval = {
  id:string; login:string; binding:string; at:number; expiresAt:number; approved:boolean;
};
export type RolloutInput = {
  operation:Rollout; subject:string; digest:string; environment:Environment; target:string;
  actor:string; policy:string; evidence:string; expiresAt:number; eligible:boolean; approvers:string[];
  approval?:Approval; previous?:string; coverage:"enforced" | "observation-only" | "unavailable";
};
export type ArtefactDecision = {
  format:"factory-artefact-decision/v1"; operation:Operation; subject:string; scope:string;
  policy:string; evidence:string; issuedAt:number; expiresAt:number; outcome:"allow" | "hold";
  reasons:string[]; coverage:RolloutInput["coverage"];
};

export type PipelineTarget = {
  repo:string; repoId:string; commit:string; mergedAt:number; branch:string;
  workflowId:number; path:string; name:string; tag:string; target:string;
};
export type Build = {
  repoId:string; commit:string; workflowId:number; run:number; attempt:number; name:string;
  digest:string; at:number; id:number; expiresAt:number;
};
export type Publication = {
  repoId:string; commit:string; tag:string; id:number; asset:number; name:string; digest:string; at:number;
};
export type ProofKind = "test" | "inventory" | "vulnerability" | "provenance" | "gate";
export type Requirement = { kind:ProofKind; control:string; producer:string };
export type Destination = {
  environment:Environment; target:string; controller:string; observer:string; approvers:string[];
};
export type Pipeline = Pick<PipelineTarget,"workflowId" | "path" | "name" | "tag" | "target"> & {
  checks:Requirement[]; environments:Destination[];
};
export type Proof = Requirement & {
  subject:string; digest:string; reference:string; result:"passed" | "failed" | "skipped";
  at:number; expiresAt:number;
};
export type Attempt = {
  binding:string;
  id:string; repoId:string; operation:Rollout; subject:string; digest:string; actor:string; approval?:Approval;
  controller:string; environment:Environment; target:string; at:number; previous?:string;
  status:"failed" | "partial" | "pending" | "succeeded";
};
export type Runtime = {
  binding:string;
  repoId:string; observer:string; environment:Environment; target:string; event:string; digest:string;
  sequence:number; at:number; expiresAt:number; reference:string;
};
// A runner-installed receiver owns each read. No part of this interface
// is an HTTP request, uploaded file, or decision made by a pipeline job.
export type PipelineReaders = {
  check(subject:string, build:Build, expected:Requirement):Promise<Proof | undefined>;
  attempts(target:Destination, repoId:string, binding:string):Promise<Attempt[] | undefined>;
  runtime(target:Destination, repoId:string, binding:string):Promise<Runtime | undefined>;
};

type State = "verified" | "held" | "unknown";
export type ArtefactView = {
  tag:string; commit:string; built?:string; tested?:string; published?:string;
  packaging:State; publication:State; at?:number; last?:Record<string,number>; reasons:string[];
  environments:{ environment:Environment; target:string; running?:string; at?:number;
    state:State; reasons:string[]; approval?:{actor:string;at:number;expiresAt:number};
    attempts:{ operation:Rollout; digest:string; at:number; status:Attempt["status"]; previous?:number }[] }[];
};
