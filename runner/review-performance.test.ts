import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRuns, validRun, type Metric, type PerformanceRun } from "./review-performance.ts";

const memory:Metric = { id:"memory",name:"Peak memory",unit:"MiB",kind:"measured",value:256 };
const latency:Metric = { id:"latency",name:"Median latency",unit:"ms",kind:"measured",value:20 };
const baseline:PerformanceRun = {
  dataset:"OFF road network v1",workload:"100000 segments, 4 workers",environment:"Linux x64, 4 cores",
  versions:"Node 24, harness 1.0",method:"Median of peak RSS per import",samples:5,metrics:[memory],
};
const threshold = { value:300,source:"Delivery plan v2",reason:"Leave headroom for parallel imports." };
const proposed:PerformanceRun = { ...baseline,metrics:[{ ...memory,value:320,threshold }] };
const compare = (before:PerformanceRun|undefined,after:PerformanceRun|undefined) =>
  compareRuns(before,after,"available","available");

test("#217 comparable measured runs join by stable ID and retain threshold provenance without claiming a verdict",() => {
  const before = { ...baseline,metrics:[latency,memory] };
  const after = { ...proposed,metrics:[...proposed.metrics,{ ...latency,value:15 }] };
  const [peak,time] = compare(before,after);
  assert.deepEqual(peak,{ id:"memory",name:memory.name,unit:"MiB",before:memory,after:proposed.metrics[0],
    delta:64,percent:25 });
  assert.deepEqual(peak.after?.threshold,threshold);
  assert.equal(time.delta,-5);
  assert.equal(time.percent,-25);
  assert.equal(compare(proposed,proposed)[0].delta,0);
  const [onlyBefore] = compare(before,proposed).filter(r => r.id === "latency");
  assert.equal(onlyBefore.limitation,"missing");
  assert.ok(!onlyBefore.after && !("delta" in onlyBefore));
  assert.equal(compare(baseline,after)[1].limitation,"missing");
});

test("#217 every difference in collection context, unit or definition withholds the delta",() => {
  function limited(after:PerformanceRun,expected:string) {
    const [row] = compare(baseline,after);
    assert.equal(row.limitation,expected);
    assert.ok(row.before && row.after && !("delta" in row) && !("percent" in row));
  }
  for (const key of ["dataset","workload","environment","versions","method"])
    limited({ ...proposed,[key]:"Different" },key);
  limited({ ...proposed,workload:"1000 segments, 4 workers" },"workload");
  limited({ ...proposed,samples:4 },"samples");
  limited({ ...proposed,metrics:[{ ...memory,unit:"MB" }] },"unit");
  limited({ ...proposed,metrics:[{ ...memory,name:"Average memory" }] },"name");
});

test("#217 a missing or unusable capture gives no comparison or private values",() => {
  assert.equal(compare(undefined,proposed)[0].limitation,"missing");
  assert.equal(compare(baseline,undefined)[0].limitation,"missing");
  for (const state of ["missing","failed","skipped","restricted","stale","unavailable"]) {
    const [a] = compareRuns(baseline,proposed,state,"available");
    const [b] = compareRuns(baseline,proposed,"available",state);
    assert.equal(a.limitation,state);
    assert.equal(b.limitation,state);
    assert.ok(!("before" in a) && !("after" in b));
    for (const row of [a,b]) assert.ok(!("delta" in row) && !("percent" in row));
    assert.deepEqual(compareRuns(baseline,proposed,state,state),[]);
  }
  assert.equal(compareRuns(baseline,proposed,"available","unrecognised")[0].limitation,"unavailable");
});

test("#217 estimates, unknown values and justified exclusions stay distinct from measurements",() => {
  for (const kind of ["estimated","unknown","inapplicable"] as const) {
    const metric:Metric = { id:memory.id,name:memory.name,unit:memory.unit,kind,
      ...(kind === "estimated" && {value:300}),reason:"No representative load available." };
    const run = { ...baseline,metrics:[metric] };
    assert.ok(validRun(run));
    for (const [row] of [compare(baseline,run),compare(run,proposed),compare(run,run)]) {
      assert.equal(row.limitation,kind);
      assert.ok(!("delta" in row) && !("percent" in row));
    }
    const { reason,...noReason } = metric;
    assert.ok(!validRun({ ...run,metrics:[noReason] }));
    if (kind !== "estimated") assert.ok(!validRun({ ...run,metrics:[{ ...metric,value:0 }] }));
  }
});

test("#217 zero baseline and overflow cannot yield unsupported percentages",() => {
  for (const value of [0,Number.MIN_VALUE]) {
    const [row] = compare({ ...baseline,metrics:[{ ...memory,value }] },proposed);
    assert.equal(row.delta,320);
    assert.ok(!("percent" in row));
    assert.equal(row.limitation,value === 0 ? "zero" : "range");
  }
});

test("#217 reject ambiguous, oversized or sensitive performance inputs before projection",() => {
  for (const data of [null,{}, { ...baseline,raw:"private log" }, { ...baseline,method:"" },
    { ...baseline,environment:"https://private.example" },{ ...baseline,versions:"Bearer secret-value" },
    { ...baseline,environment:"ｈｔｔｐ：／／private.example" },{ ...baseline,workload:"importerId=private" },
    { ...baseline,get method() { throw Error("Unexpected read"); } },
    { ...baseline,workload:"x".repeat(301) }, { ...baseline,dataset:"<img>" },
    ...[0,1.5,NaN,Infinity].map(samples => ({ ...baseline,samples })),
    ...[[],[memory,memory],new Array(1),Array.from({length:33},(_,id) => ({ ...memory,id:String(id) }))].map(metrics =>
      ({ ...baseline,metrics }))]) assert.ok(!validRun(data));
  for (const change of [{value:NaN},{value:Infinity},{value:-1},{value:undefined},{name:"api_key=private-value"},
    {kind:"successful"},{reason:"file:///etc/private"},{log:"private"},{unit:" "},{id:""},
    {threshold:{value:300}},{threshold:{...threshold,value:NaN}},{threshold:{...threshold,source:"//internal"}},
    {threshold:{...threshold,raw:"private"}}]) {
    const data = { ...baseline,metrics:[{...memory,...change}] };
    assert.ok(!validRun(data));
    assert.deepEqual(compare(data as PerformanceRun,proposed),compareRuns(undefined,proposed,"unavailable","available"));
  }
});
