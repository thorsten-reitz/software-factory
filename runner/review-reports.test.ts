import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { historyStatus } from "./action-history.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { readPrEvidence } from "./pr-evidence.ts";
import { importPrCI } from "./pr-source.ts";
import { reviewIndex } from "./review-journal.ts";
import { recordImpacts, type ImpactAttempt, type ImpactProposal } from "./review-reports.ts";
import { comparison, impactFixture, prediction } from "./review-reports-fixture.ts";
import { reviewSummary } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";
import { assessSpecification } from "./spec-assessment.ts";
import { reportFixtureEvent } from "./supervised-report-event-fixture.ts";

function fixture(t:TestContext) {
  const f = prFixture(t), { cfg,context,checks,source,pr } = f;
  const { change,execution } = context;
  const build = checks.find(c => c.control === "publication")!.execution;
  for (const c of checks.filter(c => c !== f.ci)) {
    if (c.kind === "test" || c.kind === "secret-scan") c.execution = build;
    if (c.kind === "acceptance") c.execution = execution;
    f.first.rerun(c.control,c.kind === "acceptance" ? "failure" : "success");
  }
  assert.equal(importEngineeringEvidence({ ...f.first.host,current:() =>
    ({ ...context,checks:checks.filter(c => c !== f.ci) }) }),"recorded");
  f.result("success");
  assert.equal(importPrCI(source),"recorded");
  const projection = impactFixture(cfg,change,source);
  const { approve,archive,target } = projection;
  const proof = (control:string) => ({ control,revision:pr.head,reference:fingerprint(f.originals.get(control)) });
  const file = "src/roads.ts", proposal = comparison(file), acceptance = comparison(file,true);
  proposal.findings[0].checks = ["tests"];
  proposal.findings.push(
    { ...proposal.findings[0],key:"new-dependency",perspectives:["architecture-engineering-operations","security-data-protection"],
      change:"Add a graph library.",files:["package.json"],checks:[],result:"not-checked",criteria:[] },
    { ...proposal.findings[0],key:"error-display",perspectives:["ui-ux"],change:"Highlight the error.",
      files:["src/error.ts"],checks:[],result:"not-checked",criteria:[] });
  const plan = { phase:"specification" as const,producer:"checker",attempt:"check-1",
    observedAt:f.now()-100,impacts:[prediction],criteria:["AC-1"] };
  const shared = { target,login:"owner",mode:"new" as const,issue:change.origin.issue.number,plan,
    observedAt:f.now(),files:[file,"package.json","src/error.ts"] };
  const built:ImpactAttempt = { ...shared,...build,phase:"build",producer:"builder",stage:"built",tests:[proof("tests")] };
  const accepted:ImpactAttempt = { ...shared,...execution,phase:"accept",builder:"builder",producer:"assessor",stage:"rework",
    checks:[{ criterion:"AC-1",scenario:"S-1",result:"failure",ref:proof("acceptance") }] };
  const event = (run:ImpactAttempt,review?:ImpactProposal) => ({
    ...reportFixtureEvent({ origin:change.origin,pr,execution:run,stage:run.stage,sequence:1,
      language:"en",summary:"Road network change",body:"Human-readable report." }),
    ...(review && { review }),
  });
  approve("specification",plan.impacts);
  approve("build",proposal);
  approve("acceptance",acceptance);
  const capture = (run:ImpactAttempt,input:unknown) => recordImpacts({ archive,resolve:() => run },input);
  return { ...projection,f,event,built,accepted,proposal,acceptance,capture };
}

test("#214 replay the road specification, implementation and independent counterexample without changing the gates",t => {
  const { f,read,built,accepted,proposal,acceptance,event,capture,blocked } = fixture(t);
  const evidence = () => readPrEvidence(f.source,"owner",f.target());
  const before = evidence();
  assert.equal(before?.checks.find(c => c.control === "ci")?.result,"success");
  assert.equal(before?.checks.find(c => c.control === "acceptance")?.result,"failure");
  const build = event(built,proposal);
  assert.equal(capture(built,build),"recorded");
  const checkpoint = historyStatus(f.cfg);
  assert.equal(capture(built,build),"replayed");
  assert.deepEqual(historyStatus(f.cfg),checkpoint);
  const pending = reviewSummary(read()!)!;
  assert.deepEqual(pending.findings.map(r => r.expectation),["anticipated","unanticipated","unanticipated"]);
  assert.ok(pending.findings.every(r => r.verification === "untested"));
  assert.equal(capture(accepted,event(accepted,acceptance)),"recorded");
  const full = read()!, road = full.findings[0];
  assert.deepEqual(road.accounts.map(a => a.phase),["specification","build","acceptance"]);
  assert.deepEqual(road.accounts.map(a => a.reported),["not-checked","passed","failed"]);
  assert.ok(road.conflict);
  assert.equal(road.accounts[2].evidence[0].revision,f.pr.head);
  assert.equal(road.accounts[2].evidence[0].result,"failure");
  assert.equal(reviewSummary(full)?.findings[0].verification,"contradicted");
  assert.deepEqual(evidence(),before);
  assert.equal(read("partial"),undefined);
  blocked.add("acceptance");
  assert.deepEqual(reviewSummary(read()!),pending);
  blocked.add("specification");
  assert.ok(reviewSummary(read()!)!.findings.every(r => r.expectation === "unknown"));
  blocked.clear();
  f.controls.denied.add("acceptance");
  assert.deepEqual(reviewSummary(read()!),pending);
});

test("#214 isolate unsupported, unscoped, stale and legacy inputs, including replays after a push",t => {
  const { f,read,built,accepted,proposal,acceptance,event,capture,access,target,approve } = fixture(t);
  const build = event(built,proposal);
  assert.equal(capture(built,event(built)),"absent");
  assert.equal(capture(built,{ ...build,review:{format:"v2"} }),"unsupported");
  for (const edit of [{ attempt:"prior" },{ session:"other" },{ phase:"accept" },{ repo:"other/roads" },
      { issue:44 },{ sha:"1".repeat(40) },{ pr:"https://github.com/off-demo/shared/pull/99" },{ producer:"other" }])
    assert.equal(capture(built,{ ...build,...edit }),"attempt");
  for (const edit of [{ checks:["acceptance"] },{ files:["unrelated.ts"] },{ criteria:["AC-3"] },
      { evidence:accepted.checks.map(c => c.ref) }]) {
    const review = { ...proposal,findings:[{ ...proposal.findings[0],...edit }] };
    assert.equal(capture(built,{ ...build,review }),"scope");
  }
  const counterfeit = structuredClone(acceptance);
  counterfeit.findings[0].result = "passed";
  assert.equal(capture(accepted,event(accepted,counterfeit)),"scope");
  assert.equal(capture({ ...accepted,producer:"Builder" },event(accepted,acceptance)),"attempt");
  assert.equal(reviewIndex(f.cfg,target,access).version,0);
  delete built.plan;
  assert.equal(capture(built,build),"recorded");
  const original = read();
  assert.ok(reviewSummary(original!)!.findings.every(r => r.expectation === "unknown"));
  const altered = structuredClone(proposal);
  altered.findings[0].request = "An unrelated proposal";
  assert.equal(capture(built,event(built,altered)),"restricted");
  approve("build",altered);
  assert.equal(capture(built,event(built,altered)),"conflict");
  approve("build",proposal);
  assert.deepEqual(read(),original);
  target.subject.head = "d".repeat(40);
  assert.equal(capture(built,build),"attempt");
  assert.ok(read()!.findings.every(r => r.stale));
  assert.equal(reviewSummary(read()!),undefined);
});

test("#214 an interrupted private import can only finish the original pinned attempt",t => {
  const { archive,built,event,proposal,capture,read,f,target,access } = fixture(t);
  delete built.plan;
  const input = event(built,proposal);
  const original = archive.inputs;
  let checks = 0;
  archive.inputs = origin => {
    if (++checks === 2) throw Error("PRIVATE_ACCESS_LOST");
    return original(origin);
  };
  assert.equal(capture(built,input),"unavailable");
  assert.equal(reviewIndex(f.cfg,target,access).version,0);
  assert.deepEqual(read()?.findings,[]);
  archive.inputs = original;
  assert.equal(capture(built,input),"recorded");
  assert.equal(capture(built,input),"replayed");
  assert.equal(reviewIndex(f.cfg,target,access).version,1);
  assert.equal(read()?.findings.length,3);
});

test("#214 optional predictions respect the assessed criteria and keep independent probes out of the brief",() => {
  const text = "## Acceptance Criteria\n- AC-1: Count disconnected roads.";
  const assess = (impacts = [prediction]) => assessSpecification(text,() => ({ impacts,findings:[],dependencies:[],
    scenarios:[{ id:"S-1",criterion:"AC-1",given:"PRIVATE_CASE",when:"count",then:"two" }] }));
  assert.deepEqual(assess()!.impacts,[prediction]);
  assert.doesNotMatch(JSON.stringify(assess()!.brief),/PRIVATE|loops/);
  for (const invalid of [[{ ...prediction,criteria:["AC-2"] }],[prediction,prediction],[]]) {
    const row = assess(invalid)!;
    assert.equal(row.status,"approved");
    assert.equal(row.impacts,undefined);
  }
});
