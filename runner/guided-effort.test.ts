import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { controllerFixture } from "../admin/workspace-rehearsal-fixture.ts";
import { effortPending, effortView, notesKey, updateEffort, type Person } from "./guided-effort.ts";
import { guidedFixture } from "./guided-fixture.ts";
import { guidedPreview, guidedStores, requestGuided } from "./guided-state.ts";
import { rehearsalReceipt, rehearsalSteps, type RehearsalSource } from "./rehearsal-evidence.ts";
import { recordRehearsal, visibleRehearsal } from "./rehearsal-record.ts";
import { sessionStore } from "./workbench-session-store.ts";

test("#288 automatic samples follow the assigned task and round once per activity without issuing approvals",async t => {
  const start = Date.now();
  t.mock.timers.enable({apis:["Date"],now:start});
  const f = guidedFixture(t), {cfg,source:{run}} = f;
  const origin = "https://"+cfg.admin!.domain, url = origin+"/workspace/rehearsals?run="+run;
  const {requests,work} = guidedStores(cfg,run);
  async function call(login:string,body?:object,token="",expected=200) {
    const res = await f.handler()(new Request(url,{
      method:body ? "POST" : "GET",body:body && JSON.stringify(body),
      headers:{origin,"x-forwarded-user":login,"content-type":"application/json","x-csrf-token":token},
    }));
    assert.equal(res.status,expected);
    return res.json();
  }
  type Snapshot = Awaited<ReturnType<typeof call>>;
  function sample(data:Snapshot,milliseconds:number) {
    return {action:"measure",base:data.version,subject:data.overview.version,requestId:randomUUID(),
      guidedRevision:data.guided.revision,milliseconds};
  }
  const initial = await call("owner");
  assert.equal(initial.guided.activity,"selection");
  t.mock.timers.tick(200);
  for (const login of ["author","contributor","auditor"]) {
    const waiting = await call(login);
    assert.equal(waiting.guided.activity,undefined);
    await call(login,sample(waiting,200),waiting.token,403);
  }
  const first = sample(initial,200);
  for (const extra of [{actor:"author"},{timer:"review"},{milliseconds:0},{milliseconds:-1},
    {milliseconds:0.5},{milliseconds:"200"},{milliseconds:Number.MAX_SAFE_INTEGER}])
    await call("owner",{...first,...extra},initial.token,400);
  const part = await call("owner",first,initial.token);
  assert.equal(part.effort.own.selection,1);
  const retry = await call("owner",first,initial.token);
  assert.equal(retry.version,part.version);
  assert.equal(retry.effort.own.selection,1);
  t.mock.timers.tick(300);
  const half = await call("owner",sample(part,300),part.token);
  assert.equal(half.effort.own.selection,1);
  await call("owner",first,initial.token,412);
  t.mock.timers.tick(900);
  const selected = await call("owner",sample(half,900),half.token);
  assert.equal(selected.effort.own.selection,2);
  assert.deepEqual(selected.guided,initial.guided);
  assert.equal(requests.read(),undefined);

  const operator = visibleRehearsal(cfg,"owner",run)!;
  assert.equal(requestGuided(cfg,operator,{operation:"request",requestId:randomUUID(),rollback:true,
    confirmation:selected.guided.confirmation},() => true),200);
  const request = requests.read();
  const next = await call("owner");
  assert.equal(next.guided.activity,"approvals");
  t.mock.timers.tick(100);
  // The notes are unchanged, but a late sample must not move to the next task.
  await call("owner",sample(selected,100),selected.token,412);
  const approval = await call("owner",sample(next,100),next.token);
  assert.equal(approval.effort.own.selection,2);
  assert.equal(approval.effort.own.approvals,1);
  assert.equal(approval.effort.report.current.seconds.coordination,3);
  // A correction to zero discards the old subsecond remainder.
  const corrected = await call("owner",{action:"correct",requestId:randomUUID(),
    base:approval.version,subject:approval.overview.version,totals:{...approval.effort.own,approvals:0}},approval.token);
  t.mock.timers.tick(100);
  const resumed = await call("owner",sample(corrected,100),corrected.token);
  assert.equal(resumed.effort.own.approvals,1);
  const manual = await call("owner",{action:"start",timer:"setup",requestId:randomUUID(),
    base:resumed.version,subject:resumed.overview.version},resumed.token);
  t.mock.timers.tick(1000);
  await call("owner",sample(manual,1000),manual.token,400);
  const stopped = await call("owner",{action:"stop",requestId:randomUUID(),
    base:manual.version,subject:manual.overview.version},manual.token);
  assert.equal(stopped.effort.own.setup,1);
  assert.equal(stopped.effort.own.approvals,1);
  assert.ok(work.append(0,{startedAt:start+1600,finishedAt:Date.now(),stopped:"failed"},Date.now()));
  const finished = await call("owner");
  assert.equal(finished.guided.activity,undefined);
  await call("owner",sample(finished,100),finished.token,403);
  assert.equal((await call("owner")).version,stopped.version);
  assert.deepEqual(requests.read(),request);
});

test("#288 effort includes pre-request work, failures and corrections without granting any release status",async t => {
  const start = Date.now();
  t.mock.timers.enable({apis:["Date"],now:start});
  const f = guidedFixture(t), {cfg,source:{run}} = f;
  const view = (user = "owner") => visibleRehearsal(cfg,user,run)!;
  const origin = "https://"+cfg.admin!.domain;
  async function call(login:string, action?:string, extra:object = {}, expected=200) {
    async function send(body?:object,token = "") {
      return f.handler()(new Request(origin+"/workspace/rehearsals?run="+run,{
        method:body ? "POST" : "GET",body:body && JSON.stringify(body),
        headers:{origin,"x-forwarded-user":login,"content-type":"application/json","x-csrf-token":token},
      }));
    }
    const data = await (await send()).json();
    if (!action) return data.effort;
    const body = {action,base:data.version,subject:data.overview.version,requestId:randomUUID(),...extra};
    const res = await send(body,data.token);
    assert.equal(res.status,expected);
    return (await res.json()).effort;
  }
  await call("owner","start",{timer:"selection"});
  t.mock.timers.tick(3000);
  assert.equal(requestGuided(cfg,view(),{operation:"request",requestId:randomUUID(),rollback:true,
    confirmation:guidedPreview(cfg,view())!.confirmation},() => true),200);
  const initial = await call("owner","stop");
  assert.equal(initial.own.selection,3);
  await call("author","start",{timer:"recovery"});
  assert.equal(effortPending(cfg,view()),false);
  await call("owner","confirmEffort",{totals:initial.own},400);
  t.mock.timers.tick(12000);
  const work = guidedStores(cfg,run).work;
  assert.equal(work.append(0,{startedAt:start+3000,stopped:"failed",finishedAt:Date.now()},Date.now()),true);
  t.mock.timers.tick(20000);
  assert.equal(effortPending(cfg,view()),true);
  assert.equal(effortPending(cfg,view("auditor")),false);
  const stopped = await call("author","stop");
  assert.equal(stopped.own.recovery,12);
  assert.equal(stopped.own.selection,0);
  assert.equal(stopped.wait,12);
  assert.equal(stopped.elapsed,15);
  const totals = {...initial.own,setup:2,approvals:3,failedAttempts:1};
  await call("auditor","confirmEffort",{totals},403);
  for (const invalid of [{actor:"author"},{shells:-1},{evidence:1.5},{notes:"PRIVATE"},{wait:0}])
    await call("owner","confirmEffort",{totals:{...totals,...invalid}},400);
  const confirmed = await call("owner","confirmEffort",{totals});
  assert.equal(confirmed.confirmed,true);
  assert.equal(confirmed.outstanding,2);
  assert.equal(effortPending(cfg,view()),false);
  assert.equal(confirmed.report.current.seconds.coordination,20);
  assert.equal(confirmed.report.current.complete,false);
  assert.equal(confirmed.report.current.target,"pending");
  assert.equal(confirmed.report.pair,"pending");
  assert.equal(confirmed.report.current.recording,true);
  await call("owner","correct",{totals:{...totals,corrections:5}});
  assert.equal(effortPending(cfg,view()),true);
  assert.equal((await call("author")).totals.corrections,5);
});

// Exercise the live eligibility predicates with synthetic in-memory facts.
// These fixtures never leave the test directory and never contact a provider.
function observed(s:RehearsalSource) {
  s.recording = false;
  s.observations.assistant!.facts!.live = true;
  s.observations.engineering!.facts!.route = "supervised";
  s.observations.domain!.facts!.decision = "accepted";
  for (const id of rehearsalSteps) {
    const {at,expiresAt,facts} = s.observations[id]!;
    const row = rehearsalReceipt(s,id,at,expiresAt,"observed",facts);
    s.pins[id] = row.pin;
    Object.assign(s.observations,{[id]:row.receipt});
  }
}

test("#288 consecutive equivalent runs include all roles and disallow moving coordination into onboarding",t => {
  const now = Date.now();
  const f = controllerFixture(t,s => {s.startedAt = now-7200000; observed(s);});
  const {cfg,source:{run:first}} = f;
  const packet = structuredClone(f.packet), second = packet.source.run = randomUUID();
  packet.source.startedAt = now-3600000;
  observed(packet.source);
  recordRehearsal(cfg,packet,0);
  const before = {scope:"PRIVATE",selectedAt:now-7190000,finishedAt:now-3600000,waitMs:450000,complete:true};
  const after = {...before,selectedAt:now-3590000,finishedAt:now,previous:first};
  const read = (_:unknown,run:string) => run === first ? before : after;
  const view = (run:string,user="owner") => visibleRehearsal(cfg,user,run,now)!;
  function declare(run:string,people:Person[],user:string,values:Record<string,number>) {
    const v = view(run,user), totals = {...effortView(cfg,v,people,now,read).own,...values};
    assert.equal(updateEffort(people,v,read(cfg,run),now,{action:"confirmEffort",totals}),true);
  }
  function routine(run:string) {
    const people:Person[] = [];
    declare(run,people,"owner",{selection:20,setup:300,coordination:1010,approvals:200,recovery:90,
      corrections:30,evidence:20,failedAttempts:1,onboarding:run === first ? 6000 : 0});
    declare(run,people,"contributor",{coordination:130});
    declare(run,people,"author",{review:600,githubReview:480,reviewSwitches:2});
    return people;
  }
  const prior = routine(first), current = routine(second);
  const notes = sessionStore<{people:Person[]}>(cfg,notesKey(cfg,view(first).binding));
  assert.equal(notes.append(0,{people:prior},now),true);
  function summary(user="owner") {
    const result = effortView(cfg,view(second,user),current,now,read);
    assert.ok("report" in result);
    return result.report;
  }
  const result = summary();
  assert.equal(result.prior?.seconds.onboarding,6000);
  assert.deepEqual(result.current.seconds,{onboarding:0,coordination:1800,review:600,githubReview:480,
    human:2880,wait:450,elapsed:3600});
  assert.equal(result.pair,"met");
  assert.doesNotMatch(JSON.stringify(result),/owner|contributor|author|PRIVATE|off-demo|https?:|[a-f0-9]{32}/);
  for (const key of ["shells","configuration","pastes","switches","monitoring","onboarding","recovery"]) {
    declare(second,current,"contributor",{[key]:1});
    assert.equal(summary().pair,"missed");
    declare(second,current,"contributor",{[key]:0});
  }
  declare(second,current,"author",{githubReview:0});
  assert.equal(summary().pair,"pending");
  declare(second,current,"author",{githubReview:480});
  before.scope = "different";
  assert.equal(summary().prior,undefined);
  before.scope = after.scope;
  before.complete = false;
  assert.equal(summary().pair,"pending");
  before.complete = true;
  assert.equal(summary().pair,"met");
  f.packet.access.readers = f.packet.access.readers.filter(login => login !== "author");
  f.save();
  assert.equal(summary("author").prior,undefined);
  assert.equal(summary().pair,"pending");
});
