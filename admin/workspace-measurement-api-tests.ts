import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import type { MetricComparison } from "../runner/review-performance.ts";
import { createHandler } from "./main.ts";
import { measurementFixture } from "./workspace-measurement-fixture.ts";
import type { WorkItem } from "./workspace-queue.ts";

const origin = "https://factory.example.org";
const denied = { error:"not-found" };

async function fixture(t:TestContext,mode:Parameters<typeof measurementFixture>[3] = "current") {
  const state = measurementFixture(t,"en","light",mode);
  const { cfg,sources,pull,legacy } = state;
  const serve = createHandler(() => cfg,undefined,undefined,sources);
  async function response(path:string,login = "owner",status = 200,method = "GET") {
    const res = await serve(new Request(origin + "/workspace/" + path,{
      method,headers:{ "x-forwarded-user":login,origin },
    }));
    assert.equal(res.status,status,[mode,login,method,path.split("?")[0]].join(" "));
    assert.equal(res.headers.get("cache-control"),"no-store");
    return res;
  }
  async function request(path:string,login = "owner",status = 200,method = "GET") {
    const data = await (await response(path,login,status,method)).json();
    assert.doesNotMatch(JSON.stringify(data),/PRIVATE_LOG_SAMPLE|PRIVATE_SOURCE|recordDigest/);
    if (status === 404) assert.deepEqual(data,denied);
    return data;
  }
  const { items,revision } = await request("work") as { items:WorkItem[]; revision:string };
  const link = (n:number) => items.find(row => row.number === n)!.contexts[0].ref;
  const ref = link(pull.number), query = "?revision=" + revision + "&ref=" + ref;
  const overview = async () => (await request("perspectives" + query)).selection;
  const { review,item } = await overview();
  assert.equal(review.comparison,undefined);
  assert.equal(review.findings.length,1);
  const finding = review.findings[0].id;
  const path = "measurements" + query + "&finding=" + finding;
  const open = async (url = path,login = "owner") => (await request(url,login)).selection.review.comparison;
  const original = (id:string) => path + "&original=" + id;
  return { ...state,response,request,item,overview,revision,ref,other:link(legacy.number),finding,path,open,original };
}

function peak(metrics:MetricComparison[]) {
  const row = metrics.find(m => m.id === "peak-memory");
  assert.ok(row);
  return row;
}

test("#217 interrupted comparison and original reads retry without changing gates or recording decisions",async t => {
  const { cfg,response,path,open,original,shared,item,overview,proposedRun,baselineScan } = await fixture(t);
  const history = historyStatus(cfg);
  const comparison = await open();
  assert.equal(comparison.original,undefined);
  assert.equal(comparison.synthetic,true);
  assert.match(JSON.stringify(comparison.effects),/importerId/);
  const { requirement,control,metrics,advisories } = comparison;
  assert.equal(requirement.policyRevision,shared.scope.policyRevision);
  assert.ok(shared.scope.decision.checks.some(({ measure }) =>
    measure.id === requirement.id && measure.revision === requirement.revision));
  assert.ok(item.evidence.checks.some((check:{ control:string }) => check.control === control));
  assert.deepEqual(Object.fromEntries(advisories.map(({ id,status }:{ id:string; status:string }) => [id,status])),
    { "OFF-001":"existing","OFF-002":"new","OFF-003":"resolved" });
  const memory = peak(metrics);
  assert.deepEqual([memory.before?.value,memory.after?.value,memory.unit,memory.delta,memory.percent],[128,192,"MiB",64,50]);
  assert.equal(memory.after?.threshold?.value,160);
  for (const [side,kind,record] of [["baseline","scan",baselineScan],["proposed","performance",proposedRun]] as const) {
    const source = comparison[side][kind];
    assert.equal(source.state,"available");
    assert.match(source.original,/^[a-f0-9]{64}$/);
    const url = original(source.original);
    await (await response(url)).body!.cancel();
    const result = (await open(url)).original;
    assert.deepEqual([result.side,result.kind],[side,kind]);
    assert.deepEqual(result.record.value,record.value);
    assert.equal(result.record.revision,record.revision);
  }
  await (await response(path)).body!.cancel();
  assert.deepEqual(await open(),comparison);
  assert.deepEqual((await overview()).item.evidence,item.evidence);
  assert.deepEqual(historyStatus(cfg),history);
});

test("#217 a smaller workload, zero baseline and a completed empty scan have distinct meanings",async t => {
  const smaller = await (await fixture(t,"smaller")).open();
  const changed = peak(smaller.metrics);
  assert.deepEqual([changed.before?.value,changed.after?.value],[128,64]);
  assert.equal(changed.limitation,"workload");
  assert.equal(changed.delta,undefined);
  assert.equal(changed.percent,undefined);
  assert.equal(smaller.proposed.performance.state,"available");
  const zero = peak((await (await fixture(t,"zero")).open()).metrics);
  assert.deepEqual([zero.delta,zero.percent,zero.limitation],[192,undefined,"zero"]);
  const empty = await (await fixture(t,"empty")).open();
  assert.equal(empty.proposed.scan.state,"available");
  assert.deepEqual(empty.advisories,[]);
});

test("#217 incomplete evidence cannot imply a clean scan, a fix or a measured improvement",async t => {
  for (const mode of ["missing","failed","skipped","stale","restricted"] as const) {
    const { open } = await fixture(t,mode);
    const { baseline,proposed,advisories,metrics } = await open();
    for (const kind of ["scan","performance"]) {
      assert.equal(baseline[kind].state,"available");
      assert.equal(proposed[kind].state,mode);
      assert.equal(proposed[kind].original,undefined);
    }
    assert.ok(advisories.length > 0);
    for (const row of advisories) {
      assert.equal(row.status,"uncompared");
      assert.equal(row.after,undefined);
    }
    const memory = peak(metrics);
    assert.deepEqual([memory.after,memory.limitation,memory.delta,memory.percent],[undefined,mode,undefined,undefined]);
  }
});

test("#217 direct links enforce workspace, actor, PR, finding and read-only scope",async t => {
  const { request,path,ref,other,revision,finding,original,open,pull } = await fixture(t);
  const comparison = await open(path,"auditor");
  const link = original(comparison.proposed.performance.original);
  for (const url of [path,link]) {
    await request(url,"partial",404);
    await request(url,"operator",403);
    await request(url.replace(revision,"former"),"owner",409);
    await request(url.replace(ref,other),"owner",404);
    await request(url.replace(finding,"e".repeat(64)),"owner",404);
    await request(url,"owner",404,"POST");
  }
  for (const url of [path + "&actor=owner",path + "&finding=" + finding,
    original("bad"),original("0".repeat(64)),link + "&original=" + comparison.baseline.scan.original])
    await request(url,"owner",404);
  pull.sourceRevision = "d".repeat(40);
  await request(path,"owner",404);
  await request(link,"owner",404);
});

test("#217 a withdrawn original is unavailable through its old link and withheld from the comparison",async t => {
  const { request,path,open,original,shared,f } = await fixture(t);
  const comparison = await open();
  for (const side of ["baseline","proposed"]) {
    for (const kind of ["scan","performance"]) {
      const url = original(comparison[side][kind].original);
      assert.equal((await open(url)).original.side,side);
      const source = side + (kind === "scan" ? "-scan" : "-run");
      shared.blocked.add(source);
      await request(url,"owner",404);
      const partial = await open();
      assert.equal(partial[side][kind].state,"restricted");
      assert.equal(partial[side][kind].original,undefined);
      if (kind === "performance") {
        assert.equal(peak(partial.metrics).delta,undefined);
        assert.equal(peak(partial.metrics).limitation,"restricted");
      } else for (const row of partial.advisories) assert.equal(row.status,"uncompared");
      shared.blocked.delete(source);
    }
  }
  const url = original(comparison.proposed.performance.original);
  shared.blocked.add("effects");
  await request(path,"owner",404);
  await request(url,"owner",404);
  shared.blocked.delete("effects");
  f.controls.denied.add(comparison.control);
  await request(path,"owner",404);
  await request(url,"owner",404);
});
