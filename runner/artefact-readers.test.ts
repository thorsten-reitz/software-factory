import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { assessmentBinding, observation, validBatch, type AssessmentBatch, type AssessmentProvider,
  type AssessmentScope } from "../admin/workspace-assessment.ts";
import { contributionStore } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { deliveryArtefacts } from "./artefact-readers.ts";
import type { ArtefactReport } from "./artefact-store.ts";
import type { Config } from "./config.ts";
import { historyFixture } from "./pr-history-fixture.ts";
import { readRehearsal, rehearsalReceipt, rehearsalSteps } from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { rehearsalArtefacts } from "./rehearsal-evidence-sources.ts";
import { fingerprint } from "./security-action-storage.ts";

function fixture(t:TestContext) {
  const { cfg,change,watch,write } = historyFixture(t,"Road service");
  const { project,generation } = change.origin, revision = activeWorkspace(cfg).revision;
  const pr = change.pr!, store = deliveryStore(cfg.dataDir,project,generation);
  const plan = store.detail(change.delivery!.id)!;
  const scope:AssessmentScope = { project,generation,revision,plan,login:"auditor" };
  const links = contributionStore(cfg.dataDir,project,generation);
  function link(base:number) {
    const sourceRevision = pr.head;
    return links.save("owner",revision,plan.id,{ ...pr,sourceRevision },{
      requestId:randomUUID(),base,action:base % 2 ? "unlink" : "link",sourceRevision,planRevision:plan.revision,
    },() => plan.revision);
  }
  const environment = "staging",target = "roads-east",tag = "v1.0.0";
  watch.pipeline = { target:plan.target,tag,workflowId:123,path:".github/workflows/build.yml",name:"roads.zip",
    checks:[{ kind:"test",producer:"runner",control:"test" }],
    environments:[{ environment,target,controller:"ship",observer:"monitor",approvers:["author"] }] };
  write();
  const at = Date.now()-1000,expiresAt = at+60000,sha = "sha256:" + fingerprint("package");
  const report:ArtefactReport = { synthetic:true,change,assessment:plan.assessment,deliveryTarget:plan.target,
    original:fingerprint("original"),subject:fingerprint("subject"),expiresAt,publishedAt:at-1000,
    decisions:[],binding:fingerprint("binding"),last:{publication:at-1000},
    view:{ tag,commit:"e".repeat(40),built:sha,tested:sha,published:sha,at:at-1000,
      packaging:"verified",publication:"verified",reasons:[],environments:[{
        environment,target,running:sha,state:"verified",reasons:[],attempts:[],at,
        approval:{ actor:"author",at:at-500,expiresAt:expiresAt-10000 },
      }] } };
  const read = (_:Config,login:string,id:string,n:number) =>
    login === "auditor" && id === pr.repoId && n === pr.number ? structuredClone(report) : undefined;
  const discover = () => deliveryArtefacts(cfg,scope,read);
  return { cfg,scope,report,store,read,discover,link,watch,write };
}

test("#284 a linked contribution supplies #197 subjects and observations without deciding any criteria",t => {
  const { cfg,scope,report,store,discover,link } = fixture(t);
  assert.deepEqual(discover(),[]);
  link(0);
  const [{ rows,synthetic }] = discover();
  const { project,generation,plan } = scope;
  const criterion = plan.criteria[0].id;
  assert.equal(synthetic,true);
  assert.deepEqual(rows.map(r => r.fact?.result),["published","deployed"]);
  assert.equal(rows[0].fact?.observedAt,report.publishedAt);
  assert.equal(rows[1].fact?.observedAt,report.view.environments[0].at);
  assert.equal(rows[1].fact?.expiresAt,report.view.environments[0].approval?.expiresAt);
  assert.equal(rows[0].subject.item?.sourceId,report.change.pr!.sourceId);
  assert.equal(rows[0].subject.revision,report.view.commit);
  const batch:AssessmentBatch = { format:"delivery-evidence/v1",synthetic,
    binding:assessmentBinding(project,generation,plan),
    requirements:rows.map(({subject}) => ({ subject,criterion,id:subject.kind })),
    facts:rows.map(({subject,fact}) => ({ ...fact!,requirement:subject.kind })),
    rules:[{ criterion,policy:fingerprint("policy"),expiresAt:report.expiresAt,allowed:true,human:true,
      independent:true,initiator:"owner",service:"runner" }] };
  const provider:AssessmentProvider = { dataDir:cfg.dataDir,synthetic,inventory:() => fingerprint(batch.requirements),
    read:async () => batch,current:() => true,access:() => "read" };
  assert.ok(validBatch(scope,provider,batch));
  for (const r of batch.requirements) assert.equal(observation(r,batch.facts,batch.rules[0],Date.now()).state,"confirmed");
  assert.deepEqual(store.detail(plan.id),plan);

  const env = report.view.environments[0];
  env.running = "sha256:" + fingerprint("another");
  env.state = "held";
  const [held] = discover();
  assert.equal(held.view.environments[0].running,env.running);
  assert.equal(held.rows[1].subject.artifact,report.view.built);
  assert.equal(held.rows[1].fact?.result,"failed");
  report.view.publication = "held";
  report.view.published = env.running;
  const [mismatch] = discover();
  assert.equal(mismatch.rows[0].subject.artifact,report.view.built);
  assert.equal(mismatch.rows[0].fact?.result,"failed");
  assert.equal(mismatch.view.published,env.running);
  env.state = "unknown";
  delete env.running;
  report.view.publication = "unknown";
  delete report.view.published;
  const [missing] = discover();
  assert.equal(missing.view.environments[0].at,env.at);
  assert.ok(missing.rows.every(r => !r.fact));
});

test("#284 no observation follows changed identities, stale plans, revoked access or a concurrent unlink",t => {
  const { cfg,scope,report,discover,link,read,watch,write } = fixture(t);
  link(0);
  assert.deepEqual(deliveryArtefacts(cfg,scope),[]);
  assert.deepEqual(deliveryArtefacts(cfg,{ ...scope,login:"owner" },read),[]);
  assert.deepEqual(deliveryArtefacts(cfg,{ ...scope,revision:randomUUID() },read),[]);
  assert.deepEqual(deliveryArtefacts(cfg,{ ...scope,generation:randomUUID() },read),[]);
  assert.deepEqual(deliveryArtefacts(cfg,{ ...scope,plan:{ ...scope.plan,assessment:2 } },read),[]);
  for (const change of [
    (r:ArtefactReport) => r.change.pr!.sourceId += "other",
    (r:ArtefactReport) => r.change.pr!.repoId += "other",
    (r:ArtefactReport) => r.change.pr!.head = "a".repeat(40),
    (r:ArtefactReport) => r.change.delivery!.id = randomUUID(),
    (r:ArtefactReport) => r.change.delivery!.revision++,
    (r:ArtefactReport) => r.change.origin.generation = randomUUID(),
    (r:ArtefactReport) => r.deliveryTarget += "other",
    (r:ArtefactReport) => r.assessment++,
    (r:ArtefactReport) => r.synthetic = false,
    (r:ArtefactReport) => r.expiresAt = Date.now()-1,
  ]) {
    const changed = structuredClone(report);
    change(changed);
    assert.deepEqual(deliveryArtefacts(cfg,scope,() => changed),[]);
  }
  assert.equal(discover().length,1);
  assert.deepEqual(deliveryArtefacts(cfg,scope,() => { link(1); return report; }),[]);
  assert.deepEqual(discover(),[]);
  link(2);
  assert.equal(discover().length,1);
  delete watch.pipeline;
  write();
  assert.deepEqual(discover(),[]);
});

test("#284 #286 reads only the same witnessed rehearsal, without changing steps or milestones",t => {
  const { cfg,scope,report,read,link } = fixture(t);
  link(0);
  const { origin,delivery } = report.change;
  const s = rehearsalFixture();
  s.off = { project:origin.project,generation:origin.generation,delivery:delivery!.id,deliveryRevision:delivery!.revision };
  s.policy = origin.policy;
  s.specification = origin.specification.pin;
  s.handover = origin.handover;
  Object.assign(s.observations.handover!.facts!,{ specification:s.specification,reservation:s.handover,receipt:origin.receipt });
  for (const id of rehearsalSteps) {
    const row = s.observations[id]!;
    const { receipt,pin } = rehearsalReceipt(s,id,row.at,row.expiresAt,"observed",row.facts);
    Object.assign(s.observations,{ [id]:receipt });
    s.pins[id] = pin;
  }
  const before = readRehearsal(s);
  const view = () => rehearsalArtefacts(cfg,scope.login,s,read);
  assert.deepEqual(view(),report.view);
  assert.deepEqual(readRehearsal(s),before);
  assert.equal(before.milestones.C,"pending");
  assert.equal(rehearsalArtefacts(cfg,"owner",s,read),undefined);
  for (const changes of [{ recording:false },{ head:"a".repeat(40) },{ target:"elsewhere" },
      { handover:fingerprint("elsewhere") },{ off:{ ...s.off,deliveryRevision:2 } }])
    assert.equal(rehearsalArtefacts(cfg,scope.login,{ ...s,...changes },read),undefined);
  delete s.observations.handover;
  assert.equal(view(),undefined);
});
