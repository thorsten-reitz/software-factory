// The host resolves a capture's revision, grant and freshness. The
// comparison uses the recorded conditions and never decides a gate.
import { fields, list, wording } from "./review-observation.ts";

export type Metric = {
  id:string; name:string; unit:string; kind:"measured"|"estimated"|"unknown"|"inapplicable";
  value?:number; reason?:string; threshold?:{value:number;source:string;reason:string};
};
export type PerformanceRun = {
  dataset:string; workload:string; environment:string; versions:string; method:string;
  samples:number; metrics:Metric[];
};
export type MetricComparison = {
  id:string; name:string; unit:string; before?:Metric; after?:Metric;
  delta?:number; percent?:number; limitation?:string;
};

const context = ["dataset","workload","environment","versions","method"] as const;
const amount = (n:unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;

function validMetric(m:Metric) {
  if (!fields(m,"id name unit kind","value reason threshold") ||
      !wording(m.id) || !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(m.id) ||
      !wording(m.name) || !wording(m.unit) ||
      !["measured","estimated","unknown","inapplicable"].includes(m.kind)) return false;
  if (m.kind === "measured" || m.kind === "estimated") {
    if (!amount(m.value)) return false;
  } else if ("value" in m) return false;
  if ((m.kind !== "measured" || "reason" in m) && !wording(m.reason!)) return false;
  const t = m.threshold;
  return !("threshold" in m) || !!t && fields(t,"value source reason") &&
    amount(t.value) && wording(t.source) && wording(t.reason);
}

export function validRun(value:unknown):value is PerformanceRun {
  const run = value as PerformanceRun;
  if (!fields(run,context.join(" ") + " samples metrics") || !context.every(k => wording(run[k])) ||
      !Number.isSafeInteger(run.samples) || run.samples < 1) return false;
  const { metrics } = run;
  const ids = new Set<string>();
  return list(metrics,32,m => {
    if (!validMetric(m) || ids.has(m.id)) return false;
    ids.add(m.id);
    return true;
  }) && metrics.length > 0;
}

function unavailable(run:PerformanceRun|undefined,state:string) {
  if (state === "available") return !run ? "missing" : validRun(run) ? undefined : "unavailable";
  return ["missing","failed","skipped","restricted","stale"].includes(state) ? state : "unavailable";
}

// Join on stable metric IDs, including one-sided measurements. Missing
// values never become zero. Thresholds are retained for explanation.
export function compareRuns(before:PerformanceRun|undefined,after:PerformanceRun|undefined,
                            baselineState:string,proposedState:string):MetricComparison[] {
  const left = unavailable(before,baselineState), right = unavailable(after,proposedState);
  const previous = new Map<string,Metric>(left ? [] : before!.metrics.map(m => [m.id,m]));
  const proposed = new Map<string,Metric>(right ? [] : after!.metrics.map(m => [m.id,m]));
  const limitation = left || right || [...context,"samples" as const].find(k => before![k] !== after![k]);
  return [...new Set([...proposed.keys(),...previous.keys()])].map(id => {
    const a = previous.get(id), b = proposed.get(id);
    const { name,unit } = (b ?? a)!;
    const row = { id,name,unit,...(a && {before:a}),...(b && {after:b}) };
    if (limitation || !a || !b) return { ...row,limitation:limitation ?? "missing" };
    if (a.name !== b.name || a.unit !== b.unit) return { ...row,limitation:a.unit !== b.unit ? "unit" : "name" };
    if (b.kind !== "measured") return { ...row,limitation:b.kind };
    if (a.kind !== "measured") return { ...row,limitation:a.kind };
    const delta = b.value! - a.value!;
    if (a.value === 0) return { ...row,delta,limitation:"zero" };
    const percent = delta / a.value! * 100;
    return Number.isFinite(percent) ? { ...row,delta,percent } : { ...row,delta,limitation:"range" };
  });
}
