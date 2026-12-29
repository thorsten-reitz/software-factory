// Isolated #285 watch. Model a supervised handover on a test installation.
// No live receiver, production record or independent recording is upgraded.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import type { AssessmentScope } from "../admin/workspace-assessment.ts";
import { contributionStore } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { handoverBinding, specificationPin } from "../admin/workspace-handover.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { appendReceipt, inspectHistory } from "./action-history.ts";
import type { BuildSetup } from "./check-build-fixture.ts";
import { reserveHandover, settleHandover } from "./handover-store.ts";
import { historyFixture } from "./pr-history-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { handoverService, previewHandover } from "./supervised-handover.ts";
import { registerAcceptance } from "./transition-history-fixture.ts";

const witnessed:BuildSetup = f => {
  const { cfg,plan:{ ref },first:{ context } } = f;
  const { origin } = context.change, { issue,projects,actor } = origin;
  assert.equal(origin.installation.deployment,"test");
  const review = previewHandover({ ...f.host,producer:undefined });
  assert.ok(review.policyRevision && review.approvals.length && review.approvals.every(c => c.verified));
  const policy = review.policyRevision, pin = specificationPin(ref);
  const request = fingerprint(["test-handover",pin,policy,f.plan.evidence]);
  const { result,...binding } = handoverBinding(ref,{
    format:"factory-handover/v1",status:"confirmed",issue,pin,request,
  },projects);
  assert.ok(reserveHandover(cfg,{ repo:issue.repo,request,pin,path:ref.path,existing:[8,42] }));
  const receipt = { ...binding,operation:"handover",service:handoverService,actor,policy,
    evidence:fingerprint(review.approvals),grant:fingerprint("synthetic receiver"),
    audience:fingerprint(f.plan.audience),payload:fingerprint(f.publication),at:f.now(),correlation:request,attempt:request };
  const once = (kind:string) => fingerprint(["factory-handover-route/v1",request,kind]);
  assert.ok(appendReceipt(cfg,{ ...receipt,kind:"pending",reason:"publication" },once("pending"),binding.descriptor));
  assert.ok(settleHandover(cfg,issue.repo,request,issue));
  assert.ok(appendReceipt(cfg,{ ...receipt,kind:"observed",reason:"observed",result },once("observed"),result));
  const observed = inspectHistory(cfg,binding.item).rows.at(-1)!;
  context.policy = origin.policy = policy;
  origin.handover = request;
  origin.specification.pin = pin;
  origin.receipt = fingerprint(observed);
};

export async function deliveryEngineeringFixture(t:TestContext, release = "v1.2.3") {
  const f = historyFixture(t,release,witnessed);
  registerAcceptance(f);
  const { cfg,change,target:{ repo,repoId,pr:number,sourceId,head } } = f;
  const { project,generation } = change.origin, revision = activeWorkspace(cfg).revision;
  const plan = deliveryStore(cfg.dataDir,project,generation).detail(change.delivery!.id)!;
  const scope:AssessmentScope = { project,generation,revision,login:"auditor",plan };
  const item = { repo,repoId,type:"pr" as const,number,sourceId };
  const links = contributionStore(cfg.dataDir,project,generation);
  const link = (base = 0) => links.save("owner",revision,plan.id,{ ...item,sourceRevision:head },{
    requestId:randomUUID(),base,action:base % 2 ? "unlink" : "link",sourceRevision:head,planRevision:plan.revision,
  },() => plan.revision);
  assert.equal(await f.poll(),"ready");
  f.merge.mergedAt = Date.now();
  f.merge.pull.merged_at = new Date(f.merge.mergedAt).toISOString();
  return { ...f,scope,item,head,link };
}
