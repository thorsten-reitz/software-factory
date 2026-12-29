import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { initializeHistory, historyStatus } from "../runner/action-history.ts";
import { loadConfig } from "../runner/config.ts";
import { deliveryEngineeringFixture } from "../runner/delivery-engineering-fixture.ts";
import { deliverySourcesKey, type DeliveryRegistration } from "../runner/delivery-inventory.ts";
import { deliveryPolicy, type DeliverySources } from "../runner/delivery-sources.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { sessionStore } from "../runner/workbench-session-store.ts";
import { createHandler } from "./main.ts";
import { registerAssessmentContract } from "./workspace-assessment-contract-tests.ts";
import { assessmentFixture, recordingAssessments } from "./workspace-assessment-fixture.ts";
import { type AssessmentBatch, type AssessmentScope, validBatch } from "./workspace-assessment.ts";
import { contributionStore } from "./workspace-contribution-store.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { installedAssessments } from "./workspace-evidence.ts";
import { installedQueue } from "./workspace-installed.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace, projectGenerations } from "./workspace-store.ts";

const origin = "https://factory.example.org";
function url(s:AssessmentScope) {
  return origin + "/workspace/delivery-assessment?revision=" + s.revision + "&project=" + s.project + "&delivery=" + s.plan.id;
}
function fixture(t:TestContext) {
  const root = mkdtempSync(join(tmpdir(),"sf-285-test-"));
  t.after(() => rmSync(root,{ recursive:true,force:true }));
  const file = join(root,"config.json"), project = "roads", r = "off/r", s = "off/s";
  writeFileSync(file,JSON.stringify({ dataDir:join(root,"data"),repos:[r,s],
    admin:{ users:["operator"],domain:"factory.example.org",workspace:{ enabled:true } },
    agentExecution:{ deployment:"test",target:"off-evidence",mandates:[] } }));
  const cfg = loadConfig(file);
  const draft:WorkspaceMap = {
    organisation:{ id:"off",name:"OFF",defaults:{language:"en",theme:"light"} },
    offerings:[{ id:"validation",name:"Validation" },{ id:"publishing",name:"Publishing" }],
    projects:[{ id:project,name:"Roads",offerings:["validation","publishing"],primary:"validation",repositories:[r,s] },
      { id:"shared",name:"Shared",offerings:[],repositories:[s] }],
    memberships:[project,"shared"].flatMap(id => [
      { project:id,login:"owner",role:"owner" as const },{ project:id,login:"audit",role:"auditor" as const },
    ]).concat([{ project,login:"narrow",role:"owner" }]),
  };
  const revision = activateWorkspace(cfg,{draft},previewWorkspace(cfg,{draft}).approval,"OFF-285","owner").revision;
  const generation = projectGenerations(cfg,revision).get(project)!;
  const { release,goal,training } = assessmentFixture(deliveryStore(cfg.dataDir,project,generation),revision,"owner");
  const issue = (repo:string,number:number) => ({ repo,number,type:"issue" as const,repoId:repo.slice(-1),
    sourceId:"I-" + number,title:"OFF",sourceRevision:new Date().toISOString() });
  const items = [issue(r,4),issue(r,7),issue(s,7)];
  const { batches } = recordingAssessments(cfg.dataDir,project,generation,release,goal,training,items);
  const scope = { project,generation,revision,plan:release,login:"owner" };
  const provider = installedAssessments(() => cfg,() => ({ batches }));
  return { cfg,scope,provider,batches,items,goal,training,inject:(b:AssessmentBatch) => { batches.set(release.id,b); } };
}

registerAssessmentContract("installed #285",fixture);

test("#285 one assessment spans two offerings, same-number issues and separate release facts",async t => {
  const { cfg,scope,batches,items } = fixture(t);
  const batch = batches.get(scope.plan.id)!;
  const links = contributionStore(cfg.dataDir,scope.project,scope.generation);
  for (const source of items.slice(1)) links.save("owner",scope.revision,scope.plan.id,source,{
    action:"link",requestId:randomUUID(),sourceRevision:source.sourceRevision,base:0,planRevision:1,
  },() => 1);
  const req = batch.requirements.find(r => r.id === "topology")!;
  const { title,sourceRevision,...item } = items[2];
  req.subject.item = item;
  const fact = batch.facts.find(f => f.requirement === req.id)!;
  fact.subject = structuredClone(req.subject);
  fact.result = "failed";
  const calls:string[] = [];
  let interrupt = false;
  const provider = installedAssessments(() => cfg,() => ({batches}));
  const serve = createHandler(() => cfg,undefined,undefined,{
    assessments:provider,contributions:async (_,repo,numbers) => {
      assert.equal(existsSync(join(cfg.dataDir,".workspace-activating")),false);
      calls.push(repo);
      assert.deepEqual(numbers,[7]);
      if (interrupt) fact.current = false;
      return { sources:items.filter(i => i.repo === repo && i.number === 7),incomplete:false };
    },observeSessionRead:() => assert.fail("session scan"),
  });
  const read = async (login = "owner") => (await serve(new Request(url(scope),{ headers:{ "x-forwarded-user":login } }))).json();
  const held = await read();
  assert.deepEqual(calls.sort(),["off/r","off/s"]);
  assert.deepEqual([held.progress,held.release,held.deployment,held.complete],["confirmed","confirmed","confirmed",false]);
  assert.equal(held.criteria[0].state,"failed");
  assert.equal(held.criteria.flatMap((c:any) => c.checks).filter((c:any) => c.kind === "progress").length,1);
  assert.equal(held.criteria[0].checks.find((c:any) => c.repo === "off/s").raw,"failed");
  const limited = await read("narrow");
  assert.ok(!limited.complete);
  assert.doesNotMatch(JSON.stringify(limited),/off\/s|Topology|hiddenCount/);
  fact.result = "passed";
  assert.equal((await read()).complete,true);
  // Each repository's policy is evaluated separately. A missing original
  // for one repository must not discredit a different deployed change.
  cfg.securityProfiles = { mode:"foss" };
  const watch = { repo:"off/r",repoId:"r",issue:7,pr:8,head:"a".repeat(40),author:"writer",
    commit:"c".repeat(40),digest:fingerprint("roads"),publishedAt:Date.now() };
  const proof = { bindingRevision:scope.revision,project:scope.project,projectRevision:"FOSS:1",
    inputs:{ sourceRevision:watch.commit,artefactDigest:watch.digest,destination:scope.plan.target },
    result:"passed" as const,at:watch.publishedAt,repo:watch.repo,workItem:policyWorkItem(watch.repo,"issue",7) };
  const originals:DeliverySources = { binding:"test",outcomes:[],policies:[{ ...watch,evidence:[
    { ...proof,measure:{ id:"FOSS-CHANGE",revision:1 },source:"required-ci",kind:"machine-check" },
    { ...proof,measure:{ id:"FOSS-RELEASE",revision:1 },source:"release-review",kind:"manual-review",reviewer:"owner" },
  ] }] };
  const good = deliveryPolicy(cfg,scope,watch,originals);
  assert.ok(good.decisions.every(d => d.ready));
  const late = deliveryPolicy(cfg,scope,{ ...watch,publishedAt:watch.publishedAt-1 },originals);
  assert.equal(late.decisions[1].ready,false);
  const heldPolicy = deliveryPolicy(cfg,scope,{...watch,repo:"off/s",repoId:"s"});
  batch.rules[0].decisions = [...good.decisions,...heldPolicy.decisions];
  const partly = await read();
  assert.deepEqual([partly.release,partly.deployment,partly.complete],["confirmed","confirmed",false]);
  assert.ok(partly.criteria[0].checks.some((c:any) => c.repo === "off/s" && c.reason === "policy"));
  delete batch.rules[0].decisions;
  batch.rules[0].human = true;
  batch.rules[0].initiators = ["writer","owner"];
  const own = (await read()).criteria[0];
  assert.equal(own.state,"pending");
  assert.equal(own.choices,undefined);
  batch.rules[0].human = false;
  interrupt = true;
  assert.equal((await read()).complete,false);
  batch.requirements = batch.requirements.filter(r => r.id !== "topology");
  assert.equal((await read()).complete,false);
  const live = installedAssessments(() => ({...cfg,agentExecution:undefined}),() => ({batches}));
  assert.equal(live.synthetic,false);
  assert.equal(await live.read(scope),undefined);
});

test("#285 the installed host reads an independent outcome without a release and preserves a human decision",async t => {
  const { cfg,scope,goal } = fixture(t);
  initializeHistory(cfg);
  scope.plan = goal;
  const { plan,project,generation } = scope;
  const entry:DeliveryRegistration = {
    project,generation,delivery:plan.id,planRevision:plan.revision,assessment:plan.assessment,
    readers:["owner","audit"],expiresAt:Date.now()+3600000,changes:[],initiator:"writer",service:"observer",
    outcomes:plan.criteria.map(c => ({ criterion:c.id,source:"exercise" })),
  };
  cfg.deliveryEvidence = [entry];
  const binding = deliverySourcesKey(cfg,scope,entry);
  const originals = sessionStore<DeliverySources>(cfg,binding);
  const records:DeliverySources = { binding,policies:[],outcomes:entry.outcomes.map(o => ({
    ...o,record:fingerprint(o),evidence:fingerprint(["witness",o]),result:"passed",observedAt:Date.now(),expiresAt:entry.expiresAt,
  })) };
  const serve = createHandler(() => cfg,undefined,undefined,{
    contributions:async () => assert.fail("unrelated GitHub read"),observeSessionRead:() => assert.fail("session scan"),
  });
  async function call(login = "owner",body?:object,token = "",status = 200) {
    const res = await serve(new Request(url(scope),{ method:body ? "POST" : "GET",body:body && JSON.stringify(body),
      headers:{ "x-forwarded-user":login,origin,"content-type":"application/json","x-csrf-token":token } }));
    assert.equal(res.status,status);
    return res.json();
  }
  assert.equal((await call()).complete,false);
  assert.ok(originals.append(0,records,Date.now()));
  const before = historyStatus(cfg);
  const page = await call();
  assert.deepEqual([page.outcome,page.release,page.deployment,page.complete],["unknown","na","na",false]);
  const c = page.criteria[1];
  assert.deepEqual(c.choices,["accept","refuse"]);
  const choice = { requestId:randomUUID(),criterion:c.id,stamp:c.stamp,choice:"accept" };
  assert.equal((await call("audit")).token,undefined);
  await call("audit",choice,page.token,403);
  const approved = await call("owner",choice,page.token);
  assert.ok(approved.complete);
  assert.equal((await call("owner",choice,page.token)).replayed,true);
  assert.ok((await call("audit")).complete);
  const undo = { ...choice,choice:"withdraw",stamp:approved.criteria[1].stamp,requestId:randomUUID() };
  const withdrawn = await call("owner",undo,approved.token);
  assert.equal(withdrawn.complete,false);
  const accept = { ...choice,stamp:withdrawn.criteria[1].stamp,requestId:randomUUID() };
  assert.ok((await call("owner",accept,withdrawn.token)).complete);
  assert.deepEqual(historyStatus(cfg),before);
  const list = origin + "/workspace/deliveries?revision=" + scope.revision;
  const headers = { "x-forwarded-user":"owner",origin,"content-type":"application/json" };
  const { projects } = await (await serve(new Request(list,{ headers }))).json();
  const token = projects.find((p:any) => p.project === project).token;
  const { id,name,target,criteria,kind,revision,owner } = plan;
  const reopened = await serve(new Request(list + "&project=" + project,{ method:"POST",
    headers:{ ...headers,"x-csrf-token":token },body:JSON.stringify({ id,name,kind,target,criteria,owner,
      requestId:randomUUID(),base:revision,reopen:true }) }));
  assert.equal(reopened.status,200);
  const next = await call("audit");
  assert.equal(next.complete,false);
  assert.equal(next.previous[0].complete,true);
  assert.equal(next.previous[0].assessment,1);
  entry.readers = ["owner"];
  const revoked = await call("audit");
  assert.deepEqual(revoked.previous,[]);
  assert.doesNotMatch(JSON.stringify(revoked),/exercise|observedAt|stamp|record/);
  assert.equal((await call()).complete,false);
});

test("#285 automatic PR lookup, fresh original on every open and no dispatch on assessment",async t => {
  const f = await deliveryEngineeringFixture(t);
  const { scope,item,head } = f;
  f.link();
  await f.land();
  const load = () => loadConfig(f.path);
  const sources = await installedQueue(load,new Request(url(scope),{headers:{ "x-forwarded-user":scope.login }}));
  assert.ok(sources.prEvidence?.(item.repo,item.number));
  const provider = sources.assessments!;
  const batch = await provider.read(scope);
  assert.ok(batch && validBatch(scope,provider,batch) && provider.current(scope,batch));
  const before = historyStatus(load());
  let currentHead = head;
  const serve = createHandler(load,undefined,undefined,{
    contributions:async () => ({ sources:[{ ...item,title:"Roads",sourceRevision:currentHead },
      { ...f.change.origin.issue,title:"Original",sourceRevision:new Date().toISOString() }],incomplete:false }),
    observeSessionRead:() => assert.fail("unexpected scan"),
  });
  const read = async (login = scope.login) => (await serve(new Request(url(scope),{headers:{ "x-forwarded-user":login }}))).json();
  const page = await read();
  assert.equal(page.merge,"confirmed",JSON.stringify(page));
  assert.ok(!page.complete);
  assert.equal(page.release,"unknown");
  assert.equal(page.deployment,"unknown");
  assert.equal(page.criteria[0].checks.filter((c:any) => c.kind === "progress").length,1);
  assert.match(JSON.stringify(page),/specificationUrl/);
  assert.doesNotMatch(JSON.stringify(page),/PRIVATE|grantRevision|nodeId|sourceId|receipt/);
  currentHead = "a".repeat(40);
  assert.equal((await read()).merge,"unknown");
  assert.equal((await read("partial")).complete,false);
  assert.deepEqual(historyStatus(load()),before);
  const alternate = { ...load() };
  const changed = installedAssessments(() => alternate);
  const pending = await changed.read(scope);
  assert.ok(pending && changed.current(scope,pending));
  delete alternate.featureRepositories;
  assert.equal(changed.current(scope,pending),false);
  assert.equal(await changed.read(scope),undefined);
  f.link(1);
  assert.equal(provider.current(scope,batch),false);
});
