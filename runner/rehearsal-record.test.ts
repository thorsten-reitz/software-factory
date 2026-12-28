import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { controllerFixture } from "../admin/workspace-rehearsal-fixture.ts";
import type { RehearsalStep } from "./rehearsal-evidence.ts";
import { recordRehearsal, visibleRehearsal } from "./rehearsal-record.ts";

const endpoint = "/workspace/rehearsals";
type View = { login:string; token:string; version:number; overview:{version:string} };
const step = (v:{record:{steps:RehearsalStep[]}}, id:RehearsalStep["id"]) => v.record.steps.find(s => s.id === id)!;

// A fresh handler per request also exercises a controller restart between
// observing a response and the next reader opening the same run.
function client(t: TestContext) {
  const f = controllerFixture(t);
  const origin = "https://" + f.cfg.admin!.domain;
  const run = endpoint + "?run=" + f.source.run;
  const send = (login:string, path:string, token?:string, body?:object, from = origin, signal?:AbortSignal) =>
    f.handler()(new Request(origin + path, {
      method:body ? "POST" : "GET", signal, body:body && JSON.stringify(body),
      headers:{"x-forwarded-user":login,origin:from,"content-type":"application/json","x-csrf-token":token ?? ""},
    }));
  async function response(result:Promise<Response>, status:number) {
    const res = await result;
    const data = await res.json();
    assert.equal(res.status,status,JSON.stringify(data).slice(0,160));
    assert.equal(res.headers.get("cache-control"),"no-store");
    if (status !== 200) assert.deepEqual(Object.keys(data),["error"]);
    return data;
  }
  const open = (login = "owner", status = 200) => response(send(login,run),status);
  const list = (login = "owner", status = 200) => response(send(login,endpoint),status);
  const request = (view:View, action:string, extra:object = {}) => ({
    action,requestId:randomUUID(),base:view.version,subject:view.overview.version,...extra,
  });
  const post = (view:View, body:object, status = 200) => response(send(view.login,run,view.token,body),status);
  return { ...f, run, send, open, list, request, post, response };
}

test("#286 delivery, My Work and Admin return to one controller run without repeating any operation", async t => {
  const { cfg, source, plan, send, open, list, save } = client(t);
  const journal = () => readdirSync(join(cfg.dataDir,"workbench-sessions"),{recursive:true}).sort();
  const before = journal();
  const { runs } = await list();
  assert.equal(runs.length,1);
  assert.equal(runs[0].delivery,plan.id);
  assert.equal(runs[0].project,source.project);
  assert.equal(runs[0].run,source.run);
  assert.deepEqual(runs[0].tasks,[]);
  assert.deepEqual((await list("author")).runs[0].tasks,["domain"]);
  assert.equal(runs[0].next.actor,"author");
  assert.doesNotMatch(JSON.stringify(runs),/coverage\.md|citations|reviews|Match endpoints/);
  const detail = await open();
  assert.equal(detail.version,0);
  assert.deepEqual(detail.overview,runs[0]);
  assert.deepEqual((await open("contributor")).record,detail.record);
  assert.deepEqual(journal(),before);
  assert.equal(save(),1);
  const reviews = step(detail,"assistant").details!.reviews!;
  assert.deepEqual(reviews,source.observations.assistant!.facts!.reviews);
  assert.equal(reviews.length,4);
  const admin = await (await send("owner","/?lang=en")).text();
  assert.match(admin,/href="\/workspace\?view=work&amp;lang=en#rehearsals"/);
  for (const path of ["/workspace?view=projects","/workspace?view=work"]) {
    const page = await (await send("owner",path)).text();
    assert.match(page,/src="\/workspace\/rehearsals\.js"/);
    assert.ok(!page.includes(source.run));
  }
  assert.match(await (await send("owner","/workspace/projects.js")).text(),/workspaceRehearsals\.forDelivery/);
});

test("#286 uncertain checkpoint reply, concurrent edits, cancellation and request boundaries", async t => {
  const { run, open, request, post, send, response } = client(t);
  const first = await open();
  const save = request(first,"checkpoint",{step:"assistant"});
  await response(send(first.login,run,"wrong",save),403);
  await response(send(first.login,run,first.token,save,"https://untrusted.example"),403);
  await response(send(first.login,run,first.token,save,undefined,AbortSignal.abort()),412);
  await response(send(first.login,run + "&run=" + randomUUID()),400);
  await post(first,{...save,step:"launch"},400);
  await post(first,{...save,actor:"author"},400);
  await post(first,request(first,"record",{observations:{}}),400);
  assert.equal((await open()).version,0);
  await post(first,save);
  const retry = await post(first,save);
  assert.equal(retry.version,1);
  assert.equal(retry.resume.step,"assistant");
  const second = await open("contributor");
  assert.deepEqual(second.resume,retry.resume);
  const replies = await Promise.all([retry,second].map((v,i) =>
    send(v.login,run,v.token,request(v,"checkpoint",{step:i ? "browser" : "legacy"}))));
  assert.deepEqual(replies.map(r => r.status).sort(),[200,412]);
  const winner = replies[0].ok ? "owner" : "contributor";
  const again = await open("author");
  assert.equal(again.version,2);
  assert.equal(again.resume.actor,winner);
  assert.equal(again.resume.step,winner === "owner" ? "legacy" : "browser");
  await post(first,save,412);
});

test("#286 an independent summary review cannot change a milestone and is invalidated by a new PR head", async t => {
  const { open, post, request, source, save } = client(t);
  for (const login of ["owner","contributor","auditor"]) {
    const view = await open(login);
    assert.equal(view.review,false);
    await post(view,request(view,"review"),403);
  }
  const reviewer = await open("author");
  assert.ok(reviewer.review);
  await post(reviewer,request(reviewer,"review",{summary:"Approved"}),400);
  const marked = await post(reviewer,request(reviewer,"checkpoint",{step:"engineering"}));
  const reviewed = await post(marked,request(marked,"review"));
  assert.equal(reviewed.reviewed.actor,"author");
  assert.deepEqual(reviewed.record,reviewer.record);
  assert.deepEqual(reviewed.summary,{
    format:"rehearsal-summary/v1",recording:true,milestones:reviewer.record.milestones,
    steps:reviewer.record.steps.map(({id,state}:RehearsalStep) => ({id,state})),
  });
  assert.equal(reviewed.summary.milestones.C,"pending");
  assert.doesNotMatch(JSON.stringify(reviewed.summary),/owner|author|off-demo|coverage\.md|[a-f0-9]{32}/);
  assert.deepEqual((await open()).reviewed,reviewed.reviewed);
  source.head = "c".repeat(40);
  save();
  const stale = await open();
  assert.equal(stale.reviewed,undefined);
  assert.equal(stale.resume,undefined);
  assert.equal(stale.checkpointChanged,true);
  assert.equal(step(stale,"engineering").state,"stale");
  assert.equal(step(stale,"assistant").state,"verified");
  await post(reviewed,request(reviewed,"review"),412);
  source.actors.reviewer = source.actor;
  save();
  const owner = await open();
  assert.equal(owner.review,false);
  await post(owner,request(owner,"review"),403);
});

test("#286 missing receipts, unattended work, revoked grants and changed delivery affect only authorised views", async t => {
  const { packet, source, save, open, list, post, request, cfg, plan, revision } = client(t);
  const owner = await open();
  const point = await post(owner,request(owner,"checkpoint",{step:"recovery"}));
  delete source.observations.assistant;
  save();
  const next = await open("contributor");
  assert.deepEqual(next.resume,point.resume);
  assert.equal(next.overview.next.id,"assistant");
  assert.equal(next.overview.next.state,"unknown");
  assert.deepEqual(next.overview.tasks,["assistant"]);
  assert.equal(step(next,"assistant").details,undefined);
  delete source.pins.assistant;
  packet.unattended = ["assistant"];
  save();
  const automatic = await open("contributor");
  assert.deepEqual(automatic.unattended,["assistant"]);
  assert.deepEqual(automatic.overview.tasks,[]);
  source.grants[0].allowed = false;
  packet.unattended = [];
  save();
  const denied = await open();
  assert.equal(denied.overview.next.state,"denied");
  assert.equal(step(denied,"recovery").state,"verified");
  const { kind, owner:lead, criteria, id, name } = plan;
  deliveryStore(cfg.dataDir,source.project,source.generation).save("owner",revision,{
    id,kind,name,owner:lead,criteria,target:"v0.7.1",base:plan.revision,reopen:false,requestId:randomUUID(),
  },() => {});
  await open("owner",404);
  assert.deepEqual((await list()).runs,[]);
  assert.throws(save);
});

test("#286 controller access intersects original reader grants, all projects and the current map", async t => {
  const { run, cfg, source, packet, save, open, request, post, list, response, send, draft, publish } = client(t);
  await open("operator",403);
  await open("partial",404);
  assert.deepEqual((await list("partial")).runs,[]);
  await response(send("owner",endpoint + "?run=" + randomUUID()),404);
  const auditor = await open("auditor");
  assert.equal(auditor.editor,false);
  await post(auditor,request(auditor,"checkpoint",{step:"ci"}),403);
  const owner = await open();
  packet.access.readers = packet.access.readers.filter(u => u !== "owner");
  save();
  assert.deepEqual((await list()).runs,[]);
  await response(send("owner",run,owner.token,request(owner,"start",{timer:"review"})),404);
  assert.ok(visibleRehearsal(cfg,"contributor",source.run));
  assert.equal(visibleRehearsal(cfg,"contributor",source.run,packet.access.expiresAt),undefined);
  draft.memberships = draft.memberships.filter(m => m.login !== "contributor" || m.project === source.project);
  publish();
  await open("contributor",404);
  assert.deepEqual((await list("author")).runs,[]);
});

test("#286 effort is per participant, correctable and independent of elapsed and machine time", async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  const { open, post, request, packet, save } = client(t);
  const owner = await open();
  assert.equal(owner.effort.elapsed,90);
  assert.equal(owner.effort.wait,45);
  const start = request(owner,"start",{timer:"setup"});
  const started = await post(owner,start);
  t.mock.timers.tick(5000);
  assert.equal((await post(owner,start)).effort.own.setup,5);
  assert.equal((await open()).effort.running,"setup");
  assert.equal((await open("author")).effort.running,undefined);
  const totals = {setup:4,coordination:10,review:50,interruptions:1,switches:3,reentries:2};
  await post(started,request(started,"start",{timer:"review"}),400);
  await post(started,request(started,"correct",{totals}),400);
  const stopped = await post(started,request(started,"stop"));
  assert.equal(stopped.effort.own.setup,5);
  for (const extra of [{setup:-1},{switches:1.5},{review:99_999_999},{notes:"private"}])
    await post(stopped,request(stopped,"correct",{totals:{...totals,...extra}}),400);
  const corrected = await post(stopped,request(stopped,"correct",{totals}));
  const reviewer = await open("author");
  const reviewing = await post(reviewer,request(reviewer,"start",{timer:"review"}));
  t.mock.timers.tick(7000);
  const done = await post(reviewing,request(reviewing,"stop"));
  assert.equal(done.effort.own.review,7);
  assert.deepEqual(done.effort.totals,{...totals,review:57});
  assert.equal(done.effort.participants,2);
  const latest = await open();
  assert.deepEqual(latest.effort.own,corrected.effort.own);
  await post(latest,request(latest,"start",{timer:"coordination"}));
  t.mock.timers.tick(3000);
  packet.finishedAt = Date.now();
  save();
  t.mock.timers.tick(60_000);
  const finished = await open();
  assert.equal(finished.effort.elapsed,105);
  assert.equal(finished.effort.wait,45);
  assert.equal(finished.effort.finished,true);
  assert.equal(finished.effort.own.coordination,13);
  assert.equal((await open("author")).effort.totals.coordination,13);
  const closed = await post(finished,request(finished,"stop"));
  assert.equal(closed.effort.own.coordination,13);
  await post(closed,request(closed,"start",{timer:"setup"}),400);
});

test("#286 the independent controller refuses retargeting a run or accepting mismatched host checkpoints", t => {
  const { cfg, packet, source, save } = client(t);
  assert.equal(recordRehearsal(cfg,packet,0),1);
  const update = structuredClone(packet);
  update.machineWaitMs++;
  assert.throws(() => recordRehearsal(cfg,update,0));
  for (const target of [cfg.rehearsalController,"another-target"]) {
    source.target = target;
    assert.throws(save);
  }
  source.target = "off-east";
  source.candidate = "e".repeat(40);
  assert.throws(save);
  assert.equal(visibleRehearsal(cfg,"owner",source.run)!.record.target,"off-east");
});

test("#286 automation can wait on CI but cannot hide a pending human review", async t => {
  const { packet, source, save, open } = client(t);
  packet.unattended = ["domain"];
  assert.throws(save);
  delete source.pins.ci;
  delete source.observations.ci;
  packet.unattended = ["ci"];
  save();
  const view = await open("author");
  assert.deepEqual(view.unattended,["ci"]);
  assert.equal(view.overview.next.id,"domain");
  assert.deepEqual(view.overview.tasks,["domain"]);
});
