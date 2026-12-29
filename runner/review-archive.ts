// Private runner storage for #214. The witnessed #213 index contains only
// pins. A crash after storing an original can be retried without publishing
// anything or replacing its bytes.
import type { Config } from "./config.ts";
import { validReviewReport, type ReviewReport } from "./review-contract.ts";
import type { ReviewHost } from "./review-findings.ts";
import { indexReview, type ReviewOrigin } from "./review-journal.ts";
import { reviewScope, type ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, resolveProvenance, sourceRef, type ProvenanceRecord, type SourceRef } from "./security-provenance.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type ReviewArchive = {
  host:ReviewHost;
  // Independently registered private input and any other contributing
  // sources, including the reviewed comparison with the diff. The first
  // pin must cover the exact private proposal (or the approved forecast).
  inputs(origin:ReviewOrigin):SourceRef[] | undefined;
};
type Original = { row:ProvenanceRecord; report:ReviewReport };
const store = (cfg:Config,id:string) => sessionStore<Original>(cfg,fingerprint(["review-original/v1",id]));
const local = (ref:SourceRef) => /^impact-[a-f0-9]{64}$/.test(ref.id);

// Parent readers retain their own current source, deployment and history
// checks. Only the newly generated private derivative lives in this store.
export function archivedReviews(host:ReviewHost):ReviewHost {
  return { ...host,sources(login,target) {
    const cfg = host.load(), sources = host.sources(login,target);
    function read(ref:SourceRef) {
      const entry = store(cfg,ref.id).read();
      if (entry?.version === 1 && fingerprint(sourceRef(entry.value.row)) === fingerprint(ref)) return entry.value;
    }
    return {
      permitted:(pin,old) => sources.permitted(pin,old),
      satisfies:handling => sources.satisfies?.(handling) === true,
      lookup:ref => local(ref) ? read(ref)?.row : sources.lookup(ref),
      current:row => local(sourceRef(row)) ? { ...row,access:true } : sources.current(row),
      report:ref => local(ref) ? read(ref)?.report : sources.report(ref),
    };
  } };
}

export function archiveReview(archive:ReviewArchive,login:string,target:ReviewTarget,
    report:ReviewReport,input:unknown,current:()=>boolean) {
  if (!validReviewReport(report) || fingerprint(target.subject) !== fingerprint(report.subject)) return "invalid";
  const { format,findings,...origin } = report;
  const { host } = archive;
  function authorised() {
    const cfg = host.load(), access = host.current(login,target);
    if (!access || access.route === "legacy") return;
    const scope = reviewScope(cfg,login,target,access);
    const inputs = archive.inputs(structuredClone(origin));
    if (!scope || !inputs?.length || inputs[0].fingerprint !== fingerprint(input)) return;
    const sources = host.sources(login,target);
    const { handling,status } = resolveProvenance({ refs:inputs,scope:scope.sources,
      lookup:r => sources.lookup(r),current:r => sources.current(r),
      target:"export",audience:"workspace",destination:"review" });
    if (status !== "allow" || (handling.obligations.length || handling.deploymentRules?.length) &&
        sources.satisfies?.(handling) !== true) return;
    const { project,generation,subject } = target;
    const id = "impact-" + fingerprint([project,generation,subject,access.issue,access.route,
      origin.phase,origin.attempt,origin.run]);
    const row = derivativeRecord({ id,kind:"summary",authority:"review-reports",revision:"v1",
      scope:scope.sources,handling,inputs,content:canonicalJSON(report) });
    const pin = { source:sourceRef(row),origin };
    if (sources.permitted(pin,false) !== true) return;
    return { cfg,access,row,pin,binding:fingerprint([cfg.dataDir,scope.pin,pin]) };
  }
  const start = authorised();
  if (!start) return "restricted";
  if (!current()) return "attempt";
  const { cfg,row,pin } = start;
  const journal = store(cfg,row.id), value = { row,report };
  const before = journal.read();
  if (!before && !journal.append(0,value,Date.now())) return "unavailable";
  if (before && (before.version !== 1 || fingerprint(before.value) !== fingerprint(value))) return "conflict";
  const live = authorised();
  if (!live || live.binding !== start.binding) return "restricted";
  if (!current()) return "attempt";
  return indexReview(cfg,target,live.access,pin,report);
}
