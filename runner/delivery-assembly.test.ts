// Real delivery reader and protected records. Only the upstream GitHub,
// package, controller and independent runtime observations are recorded.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createHandler } from "../admin/main.ts";
import { contributionStore } from "../admin/workspace-contribution-store.ts";
import { installedAssessments } from "../admin/workspace-evidence.ts";
import { historyStatus } from "./action-history.ts";
import type { Attempt, Pipeline, PipelineReaders } from "./artefact-contract.ts";
import { pipelineFixture } from "./artefact-github-fixture.ts";
import { pipelineScope } from "./artefact-observations.ts";
import { rolloutBinding } from "./artefact-policy.ts";
import { pollOriginalChecks } from "./check-collector.ts";
import { checkScope } from "./check-scope.ts";
import { loadConfig } from "./config.ts";
import { deliveryEngineeringFixture } from "./delivery-engineering-fixture.ts";
import { observeMerge } from "./pr-merge.ts";
import { fingerprint } from "./security-action-storage.ts";

test("#285 installed issue handover joins the observed release and runtime, then rechecks a dismissed approval", async t => {
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  const f = await deliveryEngineeringFixture(t);
  const { cfg,scope,change,watch,merge,ci,item,head } = f, { repo,repoId } = item;
  const { project,generation,revision,plan,login } = scope;
  // Only the original issue contributes. Discovery must follow the witnessed
  // publication to its PR without requiring a second manual plan link.
  const sourceRevision = new Date(now).toISOString();
  contributionStore(cfg.dataDir,project,generation).save("owner",revision,plan.id,
    { ...change.origin.issue,sourceRevision },{
      requestId:randomUUID(),base:0,action:"link",sourceRevision,planRevision:plan.revision,
    },() => plan.revision);
  const pipeline:Pipeline = { workflowId:77,path:".github/workflows/package.yml",tag:plan.target,target:plan.target,
    name:"roads.zip",checks:[
      ...(["test","inventory","vulnerability","provenance"] as const).map(kind =>
        ({ kind,control:kind,producer:"trusted-" + kind })),
      ...f.inventory.controls.filter(c => ["merge","release"].includes(c.operation) && c.classification === "required")
        .map(c => ({ kind:"gate" as const,control:c.control,producer:"authority" })),
    ],environments:[{ environment:"staging",target:"off-staging",controller:"argocd",observer:"runtime",approvers:["reviewer"] }] };
  watch.pipeline = pipeline;
  f.write();
  assert.equal(await f.poll(),"ready");
  now += 5000;
  const github = pipelineFixture({ ...pipeline,repo,repoId,commit:merge.commit,mergedAt:merge.mergedAt,branch:"main" });
  for (const [key,value] of [...merge.responses,...github.responses]) ci.responses.set(key,value);
  const landed = await observeMerge(change,"main",merge.get);
  assert.equal(landed.state,"merged");
  const { binding } = pipelineScope(checkScope(cfg,f.id)!,landed)!;
  const { build } = github, { digest } = build, subject = fingerprint(["package/v1",binding,build]);
  const event:Attempt = { binding,id:fingerprint("rollout"),repoId,environment:"staging",target:"off-staging",
    controller:"argocd",operation:"deploy",actor:"owner",subject,digest,at:now-100,status:"succeeded" };
  const expiresAt = now + 30000;
  event.approval = { id:fingerprint("review"),login:"reviewer",approved:true,at:event.at-100,expiresAt,
    binding:rolloutBinding({ ...event,policy:change.origin.policy }) };
  let sequence = 0;
  const readers:PipelineReaders = {
    async check(_subject,_build,c) {
      return { ...c,subject,digest,reference:fingerprint([c,subject]),at:build.at+50,expiresAt,result:"passed" };
    },
    async attempts() { return [event]; },
    async runtime() {
      return { binding,repoId,observer:"runtime",environment:event.environment,target:event.target,event:event.id,
        digest,sequence:++sequence,at:now,expiresAt,reference:fingerprint(["runtime",sequence]) };
    },
  };
  const poll = () => { f.record(); return pollOriginalChecks(cfg,readers); };
  assert.equal(await poll(),"ready");
  const url = "https://factory.example.org/workspace/delivery-assessment?revision=" + revision +
    "&project=" + project + "&delivery=" + plan.id;
  const calls:number[][] = [];
  let issue = change.origin.issue;
  const serve = createHandler(() => loadConfig(f.path),undefined,undefined,{
    contributions:async (_,name,numbers) => {
      assert.equal(existsSync(join(cfg.dataDir,".workspace-activating")),false);
      assert.equal(name,repo);
      calls.push([...numbers].sort());
      return { sources:[{ ...item,title:"Roads",sourceRevision:head },{ ...issue,title:"Roads",sourceRevision }],incomplete:false };
    },observeSessionRead:() => assert.fail("unexpected session scan"),
  });
  async function read() {
    const before = historyStatus(cfg);
    const response = await serve(new Request(url,{ headers:{ "x-forwarded-user":login } }));
    assert.equal(response.status,200);
    assert.deepEqual(historyStatus(cfg),before);
    return response.json();
  }
  const page = await read();
  assert.deepEqual([page.progress,page.merge,page.release,page.deployment],
    ["confirmed","confirmed","confirmed","confirmed"],JSON.stringify(page));
  assert.equal(page.synthetic,true);
  assert.deepEqual([page.review,page.tested],["unknown","unknown"]);
  assert.equal(page.complete,false);
  assert.equal(page.criteria[0].state,"pending");
  const checks = page.criteria[0].checks;
  assert.deepEqual(checks.filter((c:any) => c.artifact).map((c:any) => [c.kind,c.artifact]),
    [["release",digest],["deployment",digest]]);
  assert.ok(checks.some((c:any) => c.specificationUrl?.includes(change.origin.specification.commit) &&
    c.issueUrl?.endsWith("/" + change.origin.issue.number) && c.subject.includes("FOSS:1")));
  assert.doesNotMatch(JSON.stringify(page),/PRIVATE|trusted-|receipt|grantRevision|session|nodeId|sourceId/);
  const decisionSubjects = async () => {
    const provider = installedAssessments(() => loadConfig(f.path));
    const batch = await provider.read(scope);
    assert.ok(batch);
    return batch.requirements.map(r => provider.decisionSubject!(batch,r)).filter(Boolean);
  };
  const first = await decisionSubjects();
  assert.equal(first.length,2);
  now += 100;
  assert.equal(await poll(),"ready");
  assert.deepEqual(await decisionSubjects(),first,"a fresh sample of the same rollout keeps the decision subject");

  issue = { ...issue,sourceId:"replacement" };
  const moved = await read();
  assert.equal(moved.merge,"unknown");
  assert.doesNotMatch(JSON.stringify(moved),/issueUrl|specificationUrl|FOSS:1/);
  issue = change.origin.issue;
  now += 1000;
  f.reviews.dismiss(f.reviews.reviews[0]);
  assert.equal(await poll(),"ready");
  const held = await read();
  assert.equal(held.merge,"confirmed");
  assert.equal(held.complete,false);
  assert.notEqual(held.release,"confirmed");
  assert.notEqual(held.deployment,"confirmed");
  assert.ok(held.criteria[0].checks.some((c:any) => c.raw === "dismissed" && c.state === "unknown"));
  const both = [item.number,issue.number].sort();
  assert.deepEqual(calls,[both,both,both]);
});
