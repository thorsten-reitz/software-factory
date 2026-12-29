// Shared #213/#214 offline test inputs. The protected index, project
// memberships, policy selection and source handling run unchanged.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { prFixture } from "./pr-evidence-fixture.ts";
import type { ReviewFinding, ReviewReport } from "./review-contract.ts";
import { readReview, type ReviewHost } from "./review-findings.ts";
import { indexReview, type ReviewPin } from "./review-journal.ts";
import { reviewScope, type ReviewAccess, type ReviewRules, type ReviewTarget } from "./review-policy.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef, type ProvenanceRecord } from "./security-provenance.ts";

export function roadImport():ReviewFinding {
  return {
    key:"road-import",perspectives:["ui-ux","product-delivery-domain"],
    change:"Flag disconnected roads during import.",relevance:"The reviewer must decide whether to keep a partial network.",
    checked:"Imported two segments with a gap.",uncertainty:"The rural sample has not been checked.",
    request:"Check the gap warning and the retained segments.",result:"passed",
    claims:[{ kind:"fact",text:"The importer showed a warning." },
      { kind:"assumption",text:"The segments should connect." },
      { kind:"estimate",text:"The gap is about a metre." },
      { kind:"judgement",text:"The warning is easy to miss." }],
    files:["src/import.ts"],criteria:["AC-2"],examples:["two-roads"],evidence:[],
  };
}

export function reviewFixture(t:TestContext) {
  const f = prFixture(t);
  function project(change:typeof f.context.change) {
    const { repo,repoId,number:pr,sourceId,base,head } = change.pr!;
    const { project,generation,route,issue } = change.origin;
    const subject = { repo,repoId,pr,sourceId,base,head };
    const target:ReviewTarget = { project,generation,revision:f.revision,subject };
    const access:ReviewAccess = { subject,issue:issue.number,route,version:"grant-1" };
    const scope = reviewScope(f.cfg,"owner",target,access);
    assert.ok(scope);
    const mapping:ReviewRules = { binding:scope.binding,policyRevision:scope.policyRevision,rules:[] };
    const registry = new Map<string,ProvenanceRecord>(), originals = new Map<string,unknown>();
    const blocked = new Set<string>();
    const controls = { retained:true,available:true,after:() => {} };
    const host:ReviewHost = {
      load:() => f.cfg,
      current:() => controls.available ? structuredClone(access) : undefined,
      rules:() => mapping,
      sources:() => ({
        permitted:(_,old) => !old || controls.retained,
        lookup:ref => registry.get(ref.id),
        current:row => ({ ...row,access:!blocked.has(row.id) }),
        report:ref => { controls.after(); return structuredClone(originals.get(ref.id)); },
      }),
    };
    function publish(id:string,fields:Partial<ReviewReport> = {},parent?:ProvenanceRecord) {
      const report:ReviewReport = { format:"factory-review/v1",subject:structuredClone(target.subject),
        phase:"build",producer:"builder",observedAt:Date.now(),attempt:"build-1",findings:[roadImport()],...fields };
      const base = { id,revision:"v1",authority:"PRIVATE_SOURCE",scope:scope!.sources,content:canonicalJSON(report),
        handling:{ categories:["synthetic" as const],audiences:["workspace"],destinations:["review"],obligations:[] } };
      const row = parent ? derivativeRecord({ ...base,kind:"summary",inputs:[sourceRef(parent)] }) : sourceRecord(base);
      const { format,findings,...origin } = report;
      const pin:ReviewPin = { source:sourceRef(row),origin };
      registry.set(id,row);
      originals.set(id,report);
      const save = () => indexReview(f.cfg,target,access,pin,report);
      return { row,report,pin,save };
    }
    const read = (login = "auditor") => readReview(host,login,target);
    return { host,access,target,scope,mapping,read,publish,registry,originals,blocked,controls };
  }
  return { f,shared:project(f.first.context.change),other:project(f.second.context.change) };
}
