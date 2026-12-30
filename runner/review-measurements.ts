// Read only the typed records registered for this finding. The browser
// never selects a source, scanner, requirement or revision.
import type { PrEvidence } from "./pr-evidence.ts";
import { compareScans, validEffects, validScan, type Scan } from "./review-advisories.ts";
import type { ReviewSubject } from "./review-contract.ts";
import { readReview } from "./review-findings.ts";
import { fields } from "./review-observation.ts";
import { compareRuns, validRun, type PerformanceRun } from "./review-performance.ts";
import { reviewScope, type ReviewTarget } from "./review-policy.ts";
import type { scopedReviewContext } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";
import { resolveProvenance, validRef, type SourceRef } from "./security-provenance.ts";
import { credentialFree } from "./workbench-credential-check.ts";

type Pair = { scan?:SourceRef; performance?:SourceRef };
export type MeasurementRegistration = {
  subject:ReviewSubject; key:string; binding:string; requirement:{id:string;revision:number};
  control:string; effects:SourceRef; baseline:Pair; proposed:Pair;
};
export type MeasurementHost = {
  lookup(login:string,target:ReviewTarget,key:string):MeasurementRegistration | undefined;
  read(ref:SourceRef):unknown;
};
type Context = NonNullable<ReturnType<typeof scopedReviewContext>>;
type Side = "baseline"|"proposed";
type Capture<T> = {
  revision:string; observedAt:number; expiresAt:number;
  state:"available"|"failed"|"skipped"|"missing"; value?:T;
};

function grant({ reader,scope:target }:Context,host:MeasurementHost,login:string,key:string) {
  const access = reader.current(login,target);
  if (!access || access.route === "legacy") return;
  const scope = reviewScope(reader.load(),login,target,access);
  if (!scope?.decision.policyReady) return;
  const reg = structuredClone(host.lookup(login,structuredClone(target),key));
  if (!reg || reg.key !== key || reg.binding !== scope.binding ||
      fingerprint(reg.subject) !== fingerprint(target.subject)) return;
  const index = scope.decision.checks.findIndex(c => c.measure.id === reg.requirement.id &&
    c.measure.revision === reg.requirement.revision);
  if (index < 0) return;
  // Use the same approved wording and opaque private measure IDs as Security.
  const { measure,kind,display } = scope.inspect().checks[index];
  const requirement = { ...measure,kind,display,policyRevision:scope.policyRevision };
  const sources = reader.sources(login,target);
  const sourceScope = scope.sources;
  let synthetic = false;
  function status(ref?:SourceRef) {
    if (!ref) return "missing";
    if (!validRef(ref)) return "unavailable";
    const { status,reasons,handling } = resolveProvenance({ scope:sourceScope,refs:[ref],
      lookup:r => sources.lookup(r),current:r => sources.current(r),
      target:"export",audience:"workspace",destination:"review" });
    if (status !== "allow") {
      if (reasons.length === 1 && reasons[0] === "source-changed") return "stale";
      if (reasons.length === 1 && reasons[0] === "source-unavailable") return "unavailable";
      return "restricted";
    }
    if (!handling.categories.length || handling.categories.some(c => !["synthetic","public","internal"].includes(c)) ||
        (handling.obligations.length || handling.deploymentRules?.length) && sources.satisfies?.(handling) !== true)
      return "restricted";
    if (handling.categories.includes("synthetic")) synthetic = true;
    return "available";
  }
  if (status(reg.effects) !== "available" || reg.effects.revision !== target.subject.head) return;
  const pair = (p:Pair) => ({ scan:status(p.scan),performance:status(p.performance) });
  const states = { baseline:pair(reg.baseline),proposed:pair(reg.proposed) };
  return { reg,states,requirement,synthetic,pin:fingerprint([scope.pin,reg,states,requirement,synthetic]) };
}

function read(host:MeasurementHost,ref:SourceRef) {
  const value = structuredClone(host.read(structuredClone(ref)));
  if (value && fingerprint(value) === ref.fingerprint &&
      credentialFree(Buffer.from(JSON.stringify(value).normalize("NFKC")))) return value;
}

function capture<T>(host:MeasurementHost,ref:SourceRef|undefined,state:string,revision:string,
                    valid:(input:unknown)=>input is T,now:number):{state:string;record?:Capture<T>} {
  if (!ref || state !== "available") return { state };
  try {
    const record = read(host,ref) as Capture<T>;
    if (!fields(record,"revision observedAt expiresAt state","value") ||
        !Number.isSafeInteger(record.observedAt) || record.observedAt <= 0 || record.observedAt > now ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= record.observedAt ||
        record.expiresAt > 8640000000000000) return { state:"unavailable" };
    if (ref.revision !== revision || record.revision !== revision || record.expiresAt <= now) return { state:"stale" };
    if (record.state === "available" ? valid(record.value) :
        ["failed","skipped","missing"].includes(record.state) && !("value" in record))
      return { state:record.state,record };
  } catch { /* An unreadable source cannot stand in for a clean run. */ }
  return { state:"unavailable" };
}

export function readMeasurements(context:Context,host:MeasurementHost,login:string,evidence:PrEvidence,
                                 finding:string,requested?:string) {
  try {
    const { reader,scope:target,view } = context;
    const row = view.findings.find(r => r.id === finding && !r.stale && r.head === target.subject.head &&
      r.base === target.subject.base && r.perspectives.some(p =>
        p === "security-data-protection" || p === "architecture-engineering-operations"));
    if (!row || evidence.restricted || evidence.head !== row.head || evidence.base !== row.base) return;
    const initial = grant(context,host,login,row.key);
    if (!initial) return;
    const { reg,states,requirement,synthetic } = initial;
    const { control } = reg;
    if (!evidence.checks.some(c => c.control === control) ||
        !row.accounts.some(a => a.evidence.some(e => e.control === control))) return;
    const effects = read(host,reg.effects);
    if (!validEffects(effects)) return;

    const now = Date.now();
    let earliestExpiry = Infinity;
    let original:{side:Side;kind:keyof Pair;record:Capture<Scan|PerformanceRun>}|undefined;
    function side(which:Side) {
      const refs = reg[which], state = states[which];
      const revision = which === "baseline" ? reg.subject.base : reg.subject.head;
      const scan = capture(host,refs.scan,state.scan,revision,validScan,now);
      const run = capture(host,refs.performance,state.performance,revision,validRun,now);
      function describe(kind:keyof Pair,c:{state:string;record?:Capture<Scan|PerformanceRun>}) {
        const { state,record } = c;
        if (!record) return { state };
        const { observedAt,expiresAt,value } = record;
        earliestExpiry = Math.min(earliestExpiry,expiresAt);
        const info = { state,revision,observedAt,expiresAt };
        if (!value) return info;
        const id = fingerprint(["review-observation/v1",reg.binding,reg.requirement,control,finding,which,kind,refs[kind]]);
        if (id === requested) original = { side:which,kind,record };
        if ("advisories" in value) {
          const { source,database,dependencies } = value;
          return { ...info,original:id,source,database,dependencies };
        }
        const { dataset,workload,environment,versions,method,samples } = value;
        return { ...info,original:id,dataset,workload,environment,versions,method,samples };
      }
      return { scan:scan.record?.value,run:run.record?.value,
        summary:{ scan:describe("scan",scan),performance:describe("performance",run) } };
    }
    const a = side("baseline"), b = side("proposed");
    if (requested !== undefined && !original) return;
    const baseline = a.summary, proposed = b.summary;
    const advisories = compareScans(a.scan,b.scan,baseline.scan.state,proposed.scan.state);
    const metrics = compareRuns(a.run,b.run,baseline.performance.state,proposed.performance.state);
    // Later reads may revoke the report, a sibling source or an inherited
    // grant. Drop the whole response if the authorised snapshot changed.
    const current = readReview(reader,login,target);
    if (!current || fingerprint(current) !== fingerprint(view) ||
        grant(context,host,login,row.key)?.pin !== initial.pin || Date.now() >= earliestExpiry) return;
    return { synthetic,effects,requirement,control,baseline,proposed,advisories,metrics,...(original && { original }) };
  } catch { return; }
}
