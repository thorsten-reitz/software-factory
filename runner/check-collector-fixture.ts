import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { roadForm } from "../admin/workspace-feature-fixture.ts";
import { featureContext } from "../admin/workspace-feature-scope.ts";
import { changeRequirements, operationRequirements } from "./change-requirements.ts";
import { checkBuildFixture, type BuildSetup } from "./check-build-fixture.ts";
import { actionFixture } from "./check-provider-fixture.ts";
import { watchId, type CheckWatch } from "./check-scope.ts";
import { loadConfig, type Config } from "./config.ts";

export function installedFixture(t: TestContext, docs = false, release?:string, setup?:BuildSetup) {
  const f = checkBuildFixture(t,true,true,false,setup);
  const { publication,origin,first } = f, { repo,repoId } = origin.issue;
  const pr = first.context.change.pr!, actor = "owner";
  const path = join(f.cfg.dataDir,"runner.json");
  const save = (cfg: Config) => writeFileSync(path,JSON.stringify(cfg),{ mode:0o600 });
  save({ ...f.cfg, featureRepositories:{ [repo]:{ repoId,proposers:[actor],
    app:{ appId:801,installationId:802,slug:"feature-review",keyRef:"feature-key" } } } });
  const cfg = loadConfig(path);
  const c = featureContext(cfg,{ actor,project:origin.project,repo })!;
  const delivery = release ? c.deliveries.save(actor,c.revision,{
    requestId:randomUUID(),base:0,reopen:false,name:"Road release",owner:actor,kind:"release",target:release,
    criteria:[{id:randomUUID(),text:"Check the running roads service",human:true}],
  },() => {}).delivery : f.delivery;
  const draft = randomUUID();
  const form = { ...roadForm,id:"PROJ-" + origin.specification.work,
    ...(docs && { title:"Fix README typo",scope:"Correct the guide" }) };
  const row = c.store.save({ id:draft,at:Date.now(),date:"2026-01-01",path:origin.specification.path,
    base:pr.base,form,delivery:delivery.id },0)!;
  const assess = (paths: string[]) => changeRequirements(c,row,
    { repo,repoId,head:pr.base,branch:"main",language:"en",index:"",specs:{},issues:[],label:cfg.label },
    { secret:"synthetic",diff:{ base:pr.base,head:pr.head,complete:true,paths } })!;
  const inventory = assess([docs ? "README.md" : "src/Main.java"]);
  const required = operationRequirements(inventory,"tested")!.controls.filter(c => c.classification === "required");
  assert.equal(required.length,1);
  const ci = actionFixture(first.context.change);
  const watch: CheckWatch = { actor,readers:[actor,"auditor","partial"],expiresAt:Date.now()+3600000,origin,
    draft,ref:inventory.ref,execution:publication.execution,pr:pr.number,merge:pr.merge,
    jobs:ci.expected.map(({ name,workflowId,path,appId,steps,subject }) => ({
      name,workflowId,path,appId,steps,subject,control:required[0].control,
    })) };
  const settings = { provider:"recorded-actions",ttlMs:3600000,watches:[watch] };
  cfg.checkEvidence = settings;
  const write = () => save(cfg);
  write();
  const id = watchId(repoId,pr.number);
  const file = join(cfg.dataDir,"recorded-actions-" + id + ".json");
  const record = () => writeFileSync(file,JSON.stringify(Object.fromEntries(ci.responses)),{ mode:0o600 });
  record();
  const target = { repo,repoId,pr:pr.number,sourceId:pr.sourceId,head:pr.head };
  return { cfg,path,write,watch,settings,ci,record,file,target,assess,id,inventory,buildHost:f.buildHost,original:f.originals[1] };
}
