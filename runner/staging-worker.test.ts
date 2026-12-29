import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { recordRehearsal, visibleRehearsal } from "./rehearsal-record.ts";
import { rehearsalReceipt } from "./rehearsal-evidence.ts";
import { stagingSteps, type StagingProvider, type StagingStep } from "./staging-contract.ts";
import { stagingFixture } from "./staging-fixture.ts";
import { stagingLocal } from "./staging-local.ts";
import { validProfile } from "./staging-profile.ts";
import { requestStaging, stagingPreview, stagingStores } from "./staging-requests.ts";
import { stagingCycle, stagingTick } from "./staging-worker.ts";

function setup(t:TestContext) {
  const f = stagingFixture(t), {cfg,profile,source:{run}} = f;
  const view = () => visibleRehearsal(cfg,"owner",run)!;
  const preview = () => stagingPreview(cfg,view())!;
  const submit = (operation = "start") => requestStaging(cfg,view(),{
    operation,requestId:randomUUID(),confirmation:preview().confirmation,...operation === "start" && {rollback:true},
  },() => true);
  const stores = stagingStores(cfg,run), applied:StagingStep[] = [];
  const lost = new Set<StagingStep>();
  const adapter = ():StagingProvider => {
    const provider = stagingLocal(f.root);
    return {kind:"local",inspect:provider.inspect,async apply(command) {
      applied.push(command.step);
      const response = await provider.apply(command);
      if (lost.delete(command.step)) throw Error("Synthetic reply interrupted");
      return response;
    }};
  };
  const tick = (resolve=adapter) => stagingTick(() => cfg,resolve,run);
  return {...f,view,preview,submit,stores,applied,lost,adapter,tick,run,profile};
}

test("#287 bounded controller requests require current grants, actor and explicit rollback consent",async t => {
  const f = setup(t), origin = "https://factory.example.org";
  async function call(login:string, body?:object, token?:string, status=200) {
    const res = await f.handler()(new Request(origin+"/workspace/rehearsals?run="+f.run,{
      method:body ? "POST" : "GET",body:body && JSON.stringify(body),
      headers:{origin,"x-forwarded-user":login,"content-type":"application/json","x-csrf-token":token ?? ""},
    }));
    assert.equal(res.status,status);
    assert.equal(res.headers.get("cache-control"),"no-store");
    return res.json();
  }
  const data = await call("owner");
  assert.equal(data.staging.status,"ready");
  assert.equal(data.staging.profile.credential,undefined);
  assert.equal(data.staging.profile.policy,undefined);
  assert.equal(data.record.steps.find((s:{id:string}) => s.id === "upgrade").state,"pending");
  const start = {action:"stage",operation:"start",requestId:randomUUID(),confirmation:data.staging.confirmation,
    subject:data.overview.version,base:data.version,rollback:true};
  await call("partial",undefined,undefined,404);
  for (const user of ["auditor","contributor","author"]) {
    const peer = await call(user);
    assert.equal(peer.staging,undefined);
    await call(user,start,peer.token,403);
  }
  await call("owner",start,"bad",403);
  await call("owner",{...start,rollback:false},data.token,400);
  for (const extra of [{target:"production"},{profile:f.profile},{password:"none"},{actor:"operator"},{step:"remove"}])
    await call("owner",{...start,...extra},data.token,400);
  f.profile.revision++;
  await call("owner",start,data.token,412);
  assert.equal(f.stores.requests.read(),undefined);
  start.confirmation = (await call("owner")).staging.confirmation;
  assert.equal((await call("owner",start,data.token)).staging.status,"queued");
  assert.equal((await call("owner",start,data.token)).staging.status,"queued");
  await call("owner",{...start,requestId:randomUUID()},data.token,412);
  assert.equal(f.stores.requests.read()?.version,1);
  assert.equal(f.stores.observations.read(),undefined);
  assert.equal(existsSync(f.root),false);
  f.packet.access.readers = [];
  f.save();
  await call("owner",undefined,undefined,404);
  await f.tick();
  assert.equal(f.stores.observations.read()?.value.reason,"denied");
  assert.deepEqual(f.applied,[]);
});

test("#287 incompatible or changed profile, target, CI, reviewer or deployment cannot provision",async t => {
  const f = setup(t), p = f.profile;
  for (const extra of [{provider:"docker"},{target:"production"},{credential:"production"},
      {maxMinutes:0},{maxCostCents:1},{boundary:"internet"},{fixture:"production"},
      {requiredCI:[]},{requiredCI:["ci","ci"]},{token:"none"},{candidate:p.baseline}])
    assert.equal(validProfile({...p,...extra}),false);
  p.requiredCI = ["different"];
  assert.equal(f.preview().status,"blocked");
  p.requiredCI = ["isolation"];
  f.cfg.agentExecution = {deployment:"production",target:"unrelated",mandates:[]};
  assert.equal(f.preview().reason,"denied");
  delete f.cfg.agentExecution;
  assert.equal(f.submit(),200);
  p.revision++;
  await f.tick();
  assert.equal(f.preview().status,"failed");
  assert.equal(f.preview().reason,"changed");
  assert.deepEqual(f.applied,[]);
});

test("#287 two clean recordings survive process replacement and lost replies, while preserving original evidence",async t => {
  const f = setup(t);
  const runs = new Set<string>();
  for (const run of [f.run,randomUUID()]) {
    // A second run starts on the very same controller, with the same target
    // and profile. Give it its own CI binding and no prior stage receipts.
    if (run !== f.run) {
      const packet = structuredClone(f.packet), s = packet.source;
      s.run = run;
      const ci = s.observations.ci!;
      const row = rehearsalReceipt(s,"ci",Date.now(),ci.expiresAt,"observed",ci.facts);
      s.pins.ci = row.pin;
      s.observations.ci = row.receipt;
      recordRehearsal(f.cfg,packet,0);
    }
    const view = () => visibleRehearsal(f.cfg,"owner",run)!;
    const applied:StagingStep[] = [];
    const local = ():StagingProvider => {
      const service = stagingLocal(f.root);
      return {kind:"local",inspect:service.inspect,async apply(command) {
        applied.push(command.step);
        const response = await service.apply(command);
        if (["provision","upgrade","restore","remove"].includes(command.step)) throw Error("Response lost");
        return response;
      }};
    };
    const confirmation = stagingPreview(f.cfg,view())!.confirmation;
    assert.equal(requestStaging(f.cfg,view(),{operation:"start",requestId:randomUUID(),confirmation,rollback:true},() => true),200);
    for (let i=0;i<19;i++) await stagingCycle(() => f.cfg,local);
    const result = stagingPreview(f.cfg,view())!;
    assert.equal(result.status,"complete");
    assert.equal(result.residual,false);
    assert.equal(result.costCents,0);
    assert.deepEqual(applied,stagingSteps);
    assert.deepEqual(result.completed,stagingSteps);
    assert.equal(existsSync(join(f.root,run,"instance")),false);
    assert.ok(existsSync(join(f.root,run,"restore.json")));
    const evidence = view().record;
    assert.equal(evidence.recording,true);
    assert.notEqual(evidence.milestones.A,"verified");
    assert.deepEqual(evidence.steps.filter(s => s.state === "verified").map(s => s.id),
      ["ci","upgrade","rollback","recovery"]);
    const history = stagingStores(f.cfg,run).observations.read()!.value;
    assert.equal(history.receipts.find(s => s.step === "legacy")!.state!.legacyPickups,1);
    assert.doesNotMatch(JSON.stringify(result),/BEGIN PRIVATE KEY|password|token|temporary|\.env|dataDir/);
    runs.add(run);
  }
  assert.deepEqual(readdirSync(f.root).sort(),[...runs].sort());
});

test("#287 a second worker cannot take an unexpired lease and observes a lost result before dispatch",async t => {
  const f = setup(t);
  assert.equal(f.submit(),200);
  await f.tick();
  const provider = f.adapter();
  let release!:()=>void, entered!:()=>void;
  const busy = new Promise<void>(resolve => entered = resolve);
  const wait = new Promise<void>(resolve => release = resolve);
  const old = f.tick(() => ({...provider, async apply(cmd) {
    const response = await provider.apply(cmd);
    entered();
    await wait;
    return response;
  }}));
  await busy;
  await f.tick();
  assert.deepEqual(f.applied,["preflight","provision"]);
  const prior = f.stores.observations.read()!;
  t.mock.timers.enable({apis:["Date"],now:prior.value.lease!.until+1});
  await f.tick();
  release();
  await old;
  assert.equal(f.preview().next,"hold");
  assert.deepEqual(f.applied,["preflight","provision"]);
  assert.equal(f.submit("cancel"),200);
  for (let i=0;i<4;i++) await f.tick();
  assert.equal(f.preview().status,"cancelled");
  assert.deepEqual(f.applied.slice(2),["fence","revoke","remove"]);
});

test("#287 busy requests wait without journal churn. Cancellation fences before uncertain work is reconciled",async t => {
  const f = setup(t);
  f.submit();
  await f.tick();
  const provider = f.adapter();
  let busy = true;
  const service = ():StagingProvider => ({...provider,inspect:async command =>
    command.step === "provision" && busy ? "waiting" : provider.inspect(command)});
  await f.tick(service);
  const pending = f.stores.observations.read()!.version;
  await f.tick(service);
  assert.equal(f.stores.observations.read()!.version,pending);
  assert.equal(f.submit("cancel"),200);
  for (let i=0;i<3;i++) await f.tick(service);
  assert.equal(f.preview().status,"uncertain");
  assert.equal(f.preview().residual,true);
  assert.deepEqual(f.applied,["preflight","fence","revoke"]);
  busy = false;
  assert.equal(f.submit("reconcile"),200);
  for (let i=0;i<3;i++) await f.tick(service);
  assert.equal(f.preview().residual,false);
  assert.deepEqual(f.applied,["preflight","fence","revoke","remove"]);
});

test("#287 wrong admission evidence and changed permissions fail before the first allocation",async t => {
  for (const mode of ["credential","authority","expiry","budget"]) {
    const f = setup(t), provider = f.adapter();
    f.submit();
    const service = ():StagingProvider => ({kind:"local",async inspect(command) {
      if (mode === "authority") f.cfg.admin.users = [];
      return provider.inspect(command);
    },async apply(command) {
      const result = await provider.apply(command);
      if (typeof result === "object" && result.preflight) {
        if (mode === "credential") result.preflight.credential = "WRONG-SENSITIVE-ALIAS";
        if (mode === "budget") result.preflight.estimatedCents = 100;
      }
      return result;
    }});
    if (mode === "expiry") f.profile.expiresAt = Date.now()-1;
    await f.tick(service);
    assert.ok(f.stores.observations.read()!.value.stoppedAt);
    assert.doesNotMatch(JSON.stringify(f.stores.observations.read()),/WRONG-SENSITIVE-ALIAS/);
    assert.equal(f.applied.includes("provision"),false);
    assert.equal(existsSync(join(f.root,f.run,"instance")),false);
  }
});

test("#287 a cost overrun first reported during cleanup fails the run without blocking removal",async t => {
  const f = setup(t), provider = f.adapter();
  assert.equal(f.submit(),200);
  const service = ():StagingProvider => ({...provider,async apply(cmd) {
    const result = await provider.apply(cmd);
    if (typeof result === "object" && ["fence","revoke","remove"].includes(cmd.step))
      result.costCents = f.profile.maxCostCents + 1;
    return result;
  }});
  for (let i=0;i<=stagingSteps.length;i++) await f.tick(service);
  const result = f.preview();
  assert.deepEqual(result.completed,stagingSteps);
  assert.equal(result.residual,false);
  assert.equal(result.costCents,1);
  assert.equal(result.status,"failed");
  assert.equal(result.reason,"budget");
  assert.equal(f.view().record.steps.find(s => s.id === "upgrade")?.state,"pending");
});

test("#287 expiry and policy withdrawal after provisioning allow only owned retirement",async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  for (const mode of ["expired","changed"]) {
    const f = setup(t);
    assert.equal(f.submit(),200);
    await f.tick();
    await f.tick();
    if (mode === "expired") t.mock.timers.tick(3600001);
    else f.cfg.stagingProfiles = [];
    for (let i=0;i<4;i++) await f.tick();
    assert.deepEqual(f.applied,["preflight","provision","fence","revoke","remove"]);
    assert.equal(f.preview().status,"failed");
    assert.equal(f.preview().reason,mode);
    assert.equal(f.preview().residual,false);
    assert.equal(existsSync(join(f.root,f.run,"instance")),false);
  }
});

test("#287 changed queue fails closed. An uncertain cleanup retains evidence and waits for ownership",async t => {
  const f = setup(t);
  assert.equal(f.submit(),200);
  const provider = f.adapter();
  const service = ():StagingProvider => ({kind:"local",inspect:async cmd =>
    cmd.step === "remove" ? "foreign" : provider.inspect(cmd),
    async apply(cmd) {
      const r = await provider.apply(cmd);
      if (cmd.step === "drain" && typeof r === "object") r.state!.queue = "a".repeat(64);
      return r;
    }});
  for (let i=0;i<8;i++) await f.tick(service);
  const preview = f.preview();
  assert.equal(preview.status,"uncertain");
  assert.equal(preview.reason,"foreign");
  assert.equal(preview.residual,true);
  assert.deepEqual(preview.operations,["reconcile"]);
  assert.deepEqual(f.applied,["preflight","provision","hold","drain","fence","revoke"]);
  assert.equal(existsSync(join(f.root,f.run,"instance")),true);
  assert.equal(f.submit("reconcile"),200);
  await f.tick();
  await f.tick();
  assert.equal(f.preview().status,"failed");
  assert.equal(f.preview().residual,false);
  assert.equal(f.applied.at(-1),"remove");
  assert.equal(f.view().record.steps.find(s => s.id === "upgrade")?.state,"pending");
});
