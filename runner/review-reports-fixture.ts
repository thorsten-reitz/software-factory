import assert from "node:assert/strict";
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import type { Change } from "./engineering-contract.ts";
import type { PrSource } from "./pr-source.ts";
import { archivedReviews, type ReviewArchive } from "./review-archive.ts";
import { readReview } from "./review-findings.ts";
import { roadImport } from "./review-findings-fixture.ts";
import { reviewScope, type ReviewAccess, type ReviewTarget } from "./review-policy.ts";
import type { Prediction } from "./review-prediction.ts";
import type { ImpactProposal } from "./review-reports.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { sourceRecord, sourceRef, type ProvenanceRecord } from "./security-provenance.ts";

export const prediction:Prediction = {
  key:"road-import",perspectives:["product-delivery-domain"],change:"Count disconnected road components.",
  relevance:"A broken route can leave a town unreachable.",criteria:["AC-1"],examples:["two-roads"],
  assumptions:["The network is undirected."],questions:["How should loops be counted?"],
};

export function comparison(file:string,accept = false):ImpactProposal {
  const { evidence,...fields } = roadImport();
  const finding = { ...fields,change:prediction.change,criteria:["AC-1"],files:[file] };
  return { format:"factory-impacts/v1",findings:accept ? [{ ...finding,result:"failed",examples:["S-1"],
    checked:"Independently counted two disconnected loops.",uncertainty:"Large networks remain untested.",
    claims:[{ kind:"fact",text:"The implementation counted only one component." }] }] : [finding] };
}

// Offline source service. Approve the original projection independently
// of the v1 event, then permit/revoke its use for each reader.
export function impactFixture(cfg:Config,change:Change,engineering?:PrSource) {
  const { project,generation,route,issue } = change.origin;
  const { repo,repoId,sourceId,number:pr,head,base } = change.pr!;
  const target:ReviewTarget = { project,generation,revision:activeWorkspace(cfg).revision,
    subject:{ repo,repoId,sourceId,pr,head,base } };
  const access:ReviewAccess = { subject:target.subject,issue:issue.number,route,version:"grant-1" };
  const scope = () => reviewScope(cfg,"owner",target,access)!;
  assert.ok(scope());
  const rows = new Map<string,ProvenanceRecord>(), blocked = new Set<string>();
  function approve(phase:string,input:unknown) {
    rows.set(phase,sourceRecord({ id:phase,revision:"v1",content:canonicalJSON(input),scope:scope().sources,
      handling:{ audiences:["workspace"],categories:["synthetic"],obligations:[],destinations:["review"] },
      authority:"impact-reviewer" }));
  }
  const archive:ReviewArchive = {
    inputs:origin => rows.has(origin.phase) ? [sourceRef(rows.get(origin.phase)!)] : undefined,
    host:{ load:() => cfg,current:() => structuredClone(access),engineering,
      rules:() => ({ binding:scope().binding,policyRevision:scope().policyRevision,rules:[] }),
      sources:() => ({
        permitted:() => true,lookup:ref => rows.get(ref.id),report:() => undefined,
        current:r => ({ ...r,access:!blocked.has(r.id) }),
      }) },
  };
  const read = (login = "owner") => readReview(archivedReviews(archive.host),login,target);
  return { target,archive,approve,blocked,access,read };
}
