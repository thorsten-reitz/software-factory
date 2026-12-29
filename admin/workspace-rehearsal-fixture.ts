// No installed service imports this synthetic controller.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { rehearsalFixture } from "../runner/rehearsal-evidence-fixture.ts";
import { recordRehearsal, type RehearsalUpdate } from "../runner/rehearsal-record.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { a, adoptionFixture, repo } from "../runner/security-adoption-fixture.ts";
import { deliveryStore } from "./workspace-delivery-store.ts";
import { projectGenerations } from "./workspace-store.ts";
import { createHandler } from "./main.ts";

export function controllerFixture(t?: TestContext, configure?:(source:RehearsalUpdate["source"])=>void) {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, rehearsalController:"demo-controller", admin:{ ...f.cfg.admin!, users:["owner","operator"] } };
  const generation = projectGenerations(cfg,f.revision).get(a)!;
  const plan = deliveryStore(cfg.dataDir,a,generation).save("owner",f.revision,{
    kind:"release", name:"Road checks", target:"v0.7.0", base:0, owner:"owner", requestId:randomUUID(),
    reopen:false, criteria:[{id:randomUUID(),text:"Verify road connectivity",human:true}],
  },() => {}).delivery;
  const source = rehearsalFixture(Date.now(),{project:a,generation,delivery:plan.id,deliveryRevision:plan.revision});
  configure?.(source);
  const packet: RehearsalUpdate = {source,access:{
    readers:["owner","contributor","author","auditor","partial","operator"], repositories:[repo],
    revision:fingerprint("demo-only"), expiresAt:Date.now()+86400000,
  }, machineWaitMs:source.guidance ? 0 : 45000, unattended:[]};
  let version = recordRehearsal(cfg,packet,0);
  const save = () => version = recordRehearsal(cfg,packet,version);
  const handler = () => createHandler(() => cfg,undefined,async () => [],{
    read:async () => [],historical:async () => null,clarification:async () => null,
  });
  return { ...f,cfg,plan,packet,source,save,handler };
}
