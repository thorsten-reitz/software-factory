// The runner resolves the expected attempt and the actual diff separately
// from the v1 job event. A worker can request a test by its control name,
// never supply an original, a producer, a grant or an assessment.
import { scan } from "./archive-files.ts";
import type { Result } from "./engineering-contract.ts";
import { parseEvent } from "./report-events.ts";
import { archiveReview, type ReviewArchive } from "./review-archive.ts";
import { validReviewReport, type ReviewFinding, type ReviewReport } from "./review-contract.ts";
import type { ReviewEvidenceRef } from "./review-evidence.ts";
import type { ReviewTarget } from "./review-policy.ts";
import { forecast, predictions, type Prediction } from "./review-prediction.ts";
import { fingerprint } from "./security-action-storage.ts";

export type ImpactProposal = {
  format:"factory-impacts/v1";
  findings:(Omit<ReviewFinding,"evidence"> & { checks?:string[] })[];
};
export type ImpactAttempt = {
  target:ReviewTarget; issue:number; login:string; session:string; attempt:string;
  stage:string; mode:"new"|"update"; producer:string; observedAt:number; files:string[];
  plan?:{ phase:"specification"|"clarification"; producer:string; attempt:string; observedAt:number;
    criteria:string[]; impacts?:Prediction[] };
} & ({ phase:"build"; tests:ReviewEvidenceRef[] } | {
  phase:"accept"; builder:string; checks:{ criterion:string; scenario:string; result:Result; ref:ReviewEvidenceRef }[];
});
export type ImpactHost = {
  archive:ReviewArchive;
  // Read only a host-confirmed terminal report and matching registration.
  resolve():ImpactAttempt | undefined;
};

function observations(run:ImpactAttempt,proposal:ImpactProposal):ReviewFinding[] | undefined {
  const result:ReviewFinding[] = [];
  for (const entry of proposal.findings) {
    if (!entry || Object.hasOwn(entry,"evidence")) return;
    const { checks = [],...finding } = entry;
    if (!Array.isArray(checks) || checks.length > 16 || new Set(checks).size !== checks.length ||
        !Array.isArray(finding.files) || !Array.isArray(finding.criteria) ||
        finding.files.some(f => !run.files.includes(f)) ||
        run.plan && finding.criteria.some(c => !run.plan!.criteria.includes(c))) return;
    const evidence:ReviewEvidenceRef[] = [];
    if (run.phase === "build") {
      for (const control of checks) {
        const tests = run.tests.filter(t => t.control === control && t.revision === run.target.subject.head);
        if (tests.length !== 1) return;
        evidence.push(tests[0]);
      }
    } else {
      // The verifier cannot cherry-pick a passing example, omit a
      // counterexample, or apply an outcome to an unrelated criterion.
      if (checks.length || finding.criteria.length !== 1) return;
      const examples = run.checks.filter(c => c.criterion === finding.criteria[0]);
      if (!examples.length || examples.some(c => c.ref.revision !== run.target.subject.head) ||
          !Array.isArray(finding.examples) ||
          finding.examples.some(id => !examples.some(c => c.scenario === id))) return;
      const outcome = examples.some(c => c.result === "failure") ? "failed" :
        examples.every(c => c.result === "success") ? "passed" : "inconclusive";
      if (finding.result !== outcome) return;
      finding.examples = examples.map(c => c.scenario);
      evidence.push(...examples.map(c => c.ref));
    }
    result.push({ ...finding,evidence });
  }
  return result;
}

// This service is also usable by registered #99 jobs without a linked
// factory specification. Legacy publication itself never calls this API.
export function recordImpacts(host:ImpactHost,raw:unknown) {
  try {
    if (!raw || typeof raw !== "object" || !Object.hasOwn(raw,"review")) return "absent";
    const run = structuredClone(host.resolve());
    if (!run) return "unavailable";
    const { target,login,phase,attempt,issue,mode,session,stage,producer,observedAt,plan } = run;
    const { subject } = target, { repo,pr,base,head } = subject;
    const { review,...v } = structuredClone(raw) as Record<string,unknown>;
    if (phase !== "build" && phase !== "accept" || !session || !attempt ||
        !(phase === "build" ? ["built","updated"] : ["accepted","rework","unresolved"]).includes(stage) ||
        v.stage !== stage || v.session !== undefined && v.session !== session || v.sha !== head ||
        run.phase === "accept" && run.builder.toLowerCase() === producer.toLowerCase()) return "attempt";
    delete v.session;
    const access = host.archive.host.current(login,target);
    if (!access || access.issue !== issue || access.route === "legacy" ||
        fingerprint(access.subject) !== fingerprint(subject)) return "restricted";
    try {
      parseEvent(v,{ name:"review",phase,attempt,mode,repo,issue,head,sessionId:session,
        running:false,startedAt:"",finishedAt:"",exitCode:0 },
        { sessionId:session,attempt,head,revision:target.revision,reporting:{ version:1,
          identity:producer,base,checkout:head,mode,pr:"https://github.com/"+repo+"/pull/"+pr } });
    } catch { return "attempt"; }
    const proposal = review as ImpactProposal;
    if (!proposal || proposal.format !== "factory-impacts/v1") return "unsupported";
    if (Object.keys(proposal).length !== 2 || !Array.isArray(proposal.findings) ||
        !proposal.findings.length || proposal.findings.length > 64 ||
        Buffer.byteLength(JSON.stringify(proposal)) > 65536) return "invalid";
    scan(Buffer.from(JSON.stringify(proposal)));
    const findings = observations(run,proposal);
    if (!findings) return "scope";
    const report:ReviewReport = { format:"factory-review/v1",subject,attempt,producer,observedAt,findings,
      phase:phase === "build" ? "build" : "acceptance" };
    if (!validReviewReport(report)) return "invalid";
    const current = () => fingerprint([host.resolve()]) === fingerprint([run]);
    if (!current()) return "attempt";
    if (phase === "build" && plan?.impacts) {
      const expected = predictions(plan.impacts,plan.criteria);
      if (!expected) return "invalid";
      const result = archiveReview(host.archive,login,target,{ format:"factory-review/v1",subject,
        phase:plan.phase,producer:plan.producer,attempt:plan.attempt,observedAt:plan.observedAt,
        findings:expected.map(forecast) },expected,current);
      if (result !== "recorded" && result !== "replayed") return result;
      if (!current()) return "attempt";
    }
    return archiveReview(host.archive,login,target,report,proposal,current);
  } catch { return "unavailable"; }
}
