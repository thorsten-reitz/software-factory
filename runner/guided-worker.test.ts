import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { guidedFixture } from "./guided-fixture.ts";
import { guidedEffortScope, guidedPreview, guidedStores, permissions, requestGuided } from "./guided-state.ts";
import { guidedTick } from "./guided-worker.ts";
import { readRehearsal, redactedRehearsal, rehearsalReceipt } from "./rehearsal-evidence.ts";
import { rehearsalFixture } from "./rehearsal-evidence-fixture.ts";
import { controllerSnapshot, recordRehearsal, visibleRehearsal } from "./rehearsal-record.ts";
import { stagingLocal } from "./staging-local.ts";
import { stagingFixture } from "./staging-fixture.ts";
import { stagingStores } from "./staging-requests.ts";
import { stagingTick } from "./staging-worker.ts";

function setup(t:TestContext) {
  const f = guidedFixture(t), {cfg,root} = f;
  const origin = "https://factory.example.org";
  let run = f.source.run;
  const request = async (actor="owner", body?:object, token?:string, status=200, list=false) => {
    const response = await f.handler()(new Request(origin+"/workspace/rehearsals"+(list ? "" : "?run="+run),{
      method:body ? "POST" : "GET",body:body && JSON.stringify(body),
      headers:{origin,"x-forwarded-user":actor,"content-type":"application/json","x-csrf-token":token ?? ""},
    }));
    assert.equal(response.status,status,actor+" "+(body ? "POST" : "GET"));
    assert.equal(response.headers.get("cache-control"),"no-store");
    return response.json();
  };
  const send = async (operation:string,fields={},who="owner",status=200) => {
    const view = await request(who);
    return request(who,{action:"guide",operation,subject:view.overview.version,base:view.version,
      confirmation:view.guided.confirmation ?? "none",requestId:randomUUID(),...fields},view.token,status);
  };
  const guide = () => guidedTick(() => cfg,run);
  const stage = () => stagingTick(() => cfg,() => stagingLocal(root),run);
  const start = async () => {
    await send("request",{rollback:true});
    for (const k of permissions) await send(k);
  };
  return {f,request,send,guide,stage,start,get run() {return run;},again:() => run = f.again()};
}

test("#288 historical repeated edit choices stay failed and the diagnosis requires trusted evidence",() => {
  for (const accepted of [0,2]) {
    const s = rehearsalFixture();
    const facts = s.observations.assistant!.facts!;
    facts.accepted = accepted;
    facts.rejected = 2-accepted;
    const refresh = () => {
      for (const id of ["grants","assistant"] as const) {
        const row = s.observations[id]!;
        const {receipt,pin} = rehearsalReceipt(s,id,row.at,row.expiresAt,"observed",row.facts);
        s.pins[id] = pin;
        Object.assign(s.observations,{[id]:receipt});
      }
    };
    const assistant = () => readRehearsal(s).steps.find(row => row.id === "assistant")!;
    refresh();
    assert.equal(assistant().reason,"failed"); // Unguided #286 record
    s.guidance = {provider:"synthetic",model:"recording",maxCalls:16,maxCostCents:0,
      assistant:"recording-assistant",publisher:"recording-publisher",observer:"recording-observer"};
    refresh();
    const step = assistant();
    assert.equal(step.state,"failed");
    assert.equal(step.reason,"edit-mix");
    assert.equal(step.reference,s.pins.assistant);
    assert.equal(step.details,undefined);
    assert.doesNotMatch(JSON.stringify(redactedRehearsal(readRehearsal(s))),/edit-mix|accepted|rejected/);
    s.grants[0].allowed = false;
    assert.equal(assistant().state,"denied");
    s.grants[0].allowed = true;
    facts.writes = 1;
    assert.equal(assistant().state,"unknown");
    refresh();
    assert.equal(assistant().reason,"failed");
  }
});

test("#288 two consecutive unattended recordings resume with a second identity and retain pending live checks",async t => {
  const test = setup(t), {f,request,send,guide,stage} = test;
  const first = test.run;
  for (const repeat of [false,true]) {
    if (repeat) test.again();
    const run = test.run;
    await test.start();
    // Recreate the worker, providers and request handlers after every tick.
    // No open page, token transfer or reviewer is needed during the build.
    for (let k=0;k<15;k++) {
      await guide();
      if (k === 8) {
        const {original,work} = guidedStores(f.cfg,run);
        const receipt = original.read(), saved = work.read()!;
        assert.ok(receipt && saved.value.result);
        if (!repeat) {
          // Crash after the independent receipt but before its acknowledgement.
          const {result,...claim} = saved.value;
          assert.ok(work.append(saved.version,claim,Date.now()));
          await guide();
          assert.deepEqual(work.read()!.value.result,result);
          assert.equal(original.read()?.version,1);
        }
      }
      await stage();
    }
    const row = (await request("author",undefined,undefined,200,true)).runs.find((r:{run:string}) => r.run === run);
    assert.deepEqual(row.tasks,["assistant"]);
    assert.equal(row.actor,"author");
    const owner = await request();
    assert.equal(owner.guided.status,"review");
    assert.equal(owner.guided.removed,true);
    assert.equal(existsSync(join(f.root,run,"instance")),false);
    assert.ok(owner.guided.reviews.every((r:{citations:unknown[]}) => r.citations.length));
    assert.equal(owner.guided.reviews.length,4);
    const choices = repeat ? ["reject","accept"] : ["accept","reject"];
    await send("decide",{choices},"owner",403);
    await send("choose",{edit:0,choice:choices[0]},"author");
    await send("choose",{edit:1,choice:choices[0]},"author");
    const {requests} = guidedStores(f.cfg,run), before = requests.read();
    await send("decide",{choices:[choices[0],choices[0]]},"author",400);
    await guide();
    assert.deepEqual(requests.read(),before);
    const reopened = await request("author");
    assert.equal(reopened.guided.status,"review");
    assert.deepEqual(reopened.guided.draft,{0:choices[0],1:choices[0]});
    await send("choose",{edit:1,choice:choices[1]},"author");
    await send("decide",{choices},"author");
    await guide();
    if (!repeat) {
      // Simulate loss of the final acknowledgement after the controller
      // has committed its record. The prepared seal alone must suffice.
      const {work} = guidedStores(f.cfg,run), latest = work.read()!;
      const {proof,finishedAt,...prepared} = latest.value;
      assert.ok(proof && finishedAt && prepared.seal);
      const version = controllerSnapshot(f.cfg,run)!.version;
      assert.ok(work.append(latest.version,prepared,Date.now()));
      await guide();
      assert.equal(work.read()!.value.proof,proof);
      assert.equal(controllerSnapshot(f.cfg,run)!.version,version);
    }
    await guide();
    const done = await request("author");
    assert.equal(done.guided.status,"complete");
    assert.equal(done.guided.legacy.linked,43);
    assert.equal(done.guided.legacy.head.length,40);
    assert.deepEqual(done.record.steps.filter((s:{state:string}) => s.state !== "verified")
      .map((s:{id:string}) => s.id),["engineering","domain"]);
    assert.deepEqual(done.record.milestones,{A:"pending",B:"verified",C:"pending"});
    assert.doesNotMatch(JSON.stringify(done.summary),/shared|owner|author|citation|commit|sha256|token/i);
    const scope = guidedEffortScope(f.cfg,run)!;
    assert.ok(scope.complete && scope.finishedAt && scope.waitMs > 0);
    assert.equal(scope.previous,repeat ? first : undefined);
    assert.equal(!!done.effort.report.prior,repeat);
    assert.equal(done.effort.report.pair,"pending");
  }
});

test("#288 bounded request, role, CSRF, grant revision, stale head and cancellation",async t => {
  const {f,request,send,run,guide} = setup(t);
  await request("partial",undefined,undefined,404);
  const a = await request();
  const body = {action:"guide",operation:"request",rollback:true,requestId:randomUUID(),
    subject:a.overview.version,base:a.version,confirmation:a.guided.confirmation};
  await request("owner",body,"bad",403);
  for (const extra of [{repo:"production"},{provider:"external"},{token:"foreign"},{result:"verified"}])
    await request("owner",{...body,...extra},a.token,400);
  await send("request",{rollback:true},"auditor",403);
  await send("request",{rollback:true},"contributor",403);
  await send("request",{rollback:false},"owner",400);
  await request("owner",{...body,action:"stage",operation:"start",confirmation:a.staging.confirmation},a.token,403);
  await request("owner",body,a.token);
  await request("owner",body,a.token);
  assert.equal(guidedStores(f.cfg,run).requests.read()?.version,1);
  await send("publication",{},"author",403);
  await send("provider");
  await send("repository");
  await guide();
  assert.equal(stagingStores(f.cfg,run).requests.read(),undefined);
  await send("publication");
  f.source.head = "5".repeat(40);
  f.save();
  await guide();
  assert.equal((await request()).guided.status,"changed");
  assert.equal(existsSync(f.root),false);
});

test("#288 cancel before provisioning and expired spend approval cannot start an exercise",async t => {
  for (const cancel of [false,true]) {
    const {f,request,send,run,start,guide} = setup(t);
    await start();
    if (cancel) await send("cancel");
    else {
      f.source.grants[0].expiresAt = Date.now()-1;
      f.save();
    }
    await guide();
    assert.equal((await request()).guided.status,cancel ? "cancelled" : "changed");
    assert.equal(stagingStores(f.cfg,run).requests.read(),undefined);
    assert.equal(guidedStores(f.cfg,run).original.read(),undefined);
  }
});

test("#288 no installed live adapter leaves the real check pending and allocates nothing",async t => {
  const f = stagingFixture(t,"v0.6.2",s => {
    s.recording = false;
    s.guidance = {provider:"registered",model:"reviewed",assistant:"assistant",publisher:"publisher",
      observer:"observer",maxCostCents:500,maxCalls:16,legacyRepo:"off-demo/engine"};
  });
  const {cfg,source:{run}} = f;
  Object.assign(f.profile,{provider:"pool",credential:"staging-only",boundary:"isolated-synthetic"});
  cfg.agentExecution = {deployment:"staging",target:"dedicated-controller",mandates:[]};
  const view = () => visibleRehearsal(cfg,"owner",run)!;
  assert.equal(guidedPreview(cfg,view())?.status,"changed");
  f.packet.access.repositories.push("off-demo/engine");
  f.save();
  for (const operation of ["request",...permissions]) {
    const confirmation = guidedPreview(cfg,view())?.confirmation;
    assert.equal(requestGuided(cfg,view(),{operation,confirmation,requestId:randomUUID(),rollback:true},()=>true),200);
  }
  await guidedTick(() => cfg,run);
  assert.equal(guidedPreview(cfg,view())?.status,"pending");
  assert.equal(stagingStores(cfg,run).requests.read(),undefined);
  assert.equal(guidedStores(cfg,run).original.read(),undefined);
});

test("#288 revoked access stops work and cleanup reconciles only verified resources",async t => {
  const {f,start,stage,guide,request,run} = setup(t);
  await start();
  await guide();
  await stage();
  await stage();
  const snapshot = controllerSnapshot(f.cfg,run)!;
  const {access,source} = snapshot.value;
  access.readers = access.readers.filter(n => n !== "author");
  recordRehearsal(f.cfg,{source,access,unattended:[],machineWaitMs:0},snapshot.version);
  await guide();
  await stage();
  await stage();
  await stagingTick(() => f.cfg,() => ({...stagingLocal(f.root),inspect:async () => "foreign"}),run);
  const pending = await request();
  assert.equal(pending.staging.residual,true);
  assert.deepEqual(pending.staging.operations,["reconcile"]);
  await request("owner",{action:"stage",operation:"reconcile",requestId:randomUUID(),
    confirmation:pending.staging.confirmation,base:pending.version,subject:pending.overview.version},pending.token);
  await stage();
  await stage();
  await guide();
  const ended = await request();
  assert.equal(ended.guided.removed,true);
  assert.equal(ended.staging.residual,false);
  assert.equal(ended.guided.status,"changed");
  assert.equal(guidedStores(f.cfg,run).original.read(),undefined);
});
