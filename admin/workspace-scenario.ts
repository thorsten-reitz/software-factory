// One scenario per shared finding. A preview lease can be missing or
// expire independently of the captured records and their source grants.
import type { Config } from "../runner/config.ts";
import { reviewPreview } from "../runner/review-preview.ts";
import { readScenario } from "../runner/review-scenario.ts";
import type { scopedReviewContext } from "../runner/review-summary.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { readObservation, validObservation, writeObservation, type ObservationScope } from "./workspace-observations.ts";
import { ScopeError } from "./workspace-scope-error.ts";

type Context = NonNullable<ReturnType<typeof scopedReviewContext>>;

export function guidedScenario(cfg:Config,sources:QueueSources,actor:string,issue:number,
                               context:Context,finding:string) {
  const { view,reader,scope:target } = context;
  const { subject,project,generation,revision } = target, { repo,pr } = subject;
  const row = view.findings.find(r => !r.stale && r.id === finding);
  if (!row || !row.perspectives.some(id => id === "ui-ux" || id === "product-delivery-domain")) return;
  const source = sources.scenarios?.(repo,pr);
  if (!source) return;
  const read = () => readScenario(reader,source,actor,target,row,view);
  const data = read();
  if (!data) return;
  const { scenario,policyRevision,binding,evidence } = data;
  const scope:ObservationScope = { actor,project,generation,revision,subject,policyRevision,binding,evidence,
    scenario:scenario.id,criterion:scenario.criterion,versions:scenario.versions,records:scenario.rows.map(r => r.id) };
  function lease():ReturnType<typeof reviewPreview> {
    try {
      return reviewPreview(cfg,sources.scenarioPreview?.(repo,pr),actor,target,issue,scenario.id,binding);
    } catch { return { state:"unavailable" }; }
  }
  const preview = lease();
  // A provider can change access to the comparison while resolving the lease.
  if (sources.scenarioPreview && read()?.binding !== binding) return;
  if (preview.state === "available") {
    const latest = lease();
    if (latest.state !== "available" || latest.ticket !== preview.ticket)
      return { scope,scenario,preview:{ state:"unavailable" as const } };
  }
  return { scope,scenario,preview };
}

type Guided = NonNullable<ReturnType<typeof guidedScenario>>;

export function scenarioView(dir:string,guide:Guided,canRecord:boolean,token:string) {
  const { scope,scenario,preview } = guide;
  const state = preview.state === "available" ?
    { state:preview.state,expiresAt:preview.expiresAt,ticket:preview.ticket } : { state:preview.state };
  return { ...scenario,preview:state,token,binding:scope.binding,canRecord,...readObservation(dir,scope) };
}

// No caller can submit a source, an author, a link, a preview slot or a
// decision. The response to the explicit launch request alone includes a URL.
export function scenarioAction(dir:string,guide:Guided,canRecord:boolean,input:unknown) {
  const { scope,preview } = guide;
  const identity = { login:scope.actor,revision:scope.revision };
  const invalid = { status:400,body:{ error:"invalid" } };
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Object.keys(input).length !== 2 ||
      !("binding" in input) || typeof input.binding !== "string") return invalid;
  if (input.binding !== scope.binding) throw new ScopeError("stale");
  if ("preview" in input) {
    if (typeof input.preview !== "string") return invalid;
    if (preview.state !== "available" || input.preview !== preview.ticket || preview.expiresAt <= Date.now())
      throw new ScopeError("stale");
    return { status:200,body:{ ...identity,url:preview.url } };
  }
  if (!canRecord) throw new ScopeError("denied");
  if (!("observation" in input) || !validObservation(input.observation,scope)) return invalid;
  const result = writeObservation(dir,scope,input.observation);
  return { status:result.conflict ? 412 : 200,body:{ ...identity,...result } };
}
