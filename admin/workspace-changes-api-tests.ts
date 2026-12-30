import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import type { ChangeTopic } from "../runner/review-changes.ts";
import type { Perspective } from "../runner/review-contract.ts";
import { createHandler } from "./main.ts";
import { changesFixture } from "./workspace-changes-fixture.ts";
import type { WorkItem } from "./workspace-queue.ts";

const origin = "https://factory.example.org";
const security = "security-data-protection";

async function fixture(t:TestContext) {
  const state = changesFixture(t);
  const { cfg,sources,pull,legacy } = state;
  const serve = createHandler(() => cfg,undefined,undefined,sources);
  async function response(path:string,login = "owner",status = 200,body?:unknown,token = "") {
    const method = body === undefined ? "GET" : "POST";
    const res = await serve(new Request(origin + "/workspace/" + path,{
      method,headers:{ "x-forwarded-user":login,origin,"x-csrf-token":token,"content-type":"application/json" },
      body:JSON.stringify(body),
    }));
    assert.equal(res.status,status,[login,method,path.split("?")[0]].join(" "));
    assert.equal(res.headers.get("cache-control"),"no-store");
    return res;
  }
  async function request(...args:Parameters<typeof response>) {
    const data = await (await response(...args)).json();
    assert.doesNotMatch(JSON.stringify(data),/PRIVATE_LOG_SAMPLE|PRIVATE_SOURCE|recordDigest/);
    if (args[2] === 404) assert.deepEqual(data,{ error:"not-found" });
    return data;
  }
  const { items,revision } = await request("work") as { items:WorkItem[]; revision:string };
  const link = (n:number) => items.find(i => i.type === "pr" && i.number === n)!.contexts[0].ref;
  const ref = link(pull.number), query = "?revision=" + revision + "&ref=" + ref;
  const path = "changes" + query;
  async function open(login = "owner") {
    const { review,item } = (await request(path,login)).selection;
    const topics:ChangeTopic[] = review.changes.topics;
    const topic = (name:Perspective) => topics.find(r => r.perspective === name)!;
    const row = (name:Perspective,key:string) => {
      const finding = review.findings.find((r:{key:string;stale:boolean}) => !r.stale && r.key === key);
      return topic(name).rows.find(r => r.after === finding.id)!;
    };
    return { review,item,topic,row };
  }
  async function form(finding:string|undefined) {
    assert.ok(finding);
    const url = "specialists" + query + "&finding=" + finding;
    const { version,token,topics } = (await request(url)).selection.review.specialists;
    const topic = topics.find((r:{perspective:string}) => r.perspective === security);
    const action = { version,perspective:security,kind:"assess",judgement:"clear",text:"Checked the new log fields." };
    return { topic,post:(status = 200) => request(url,"owner",status,action,token) };
  }
  return { ...state,response,request,revision,ref,other:link(legacy.number),path,open,form };
}

test("#219 a direct changes link follows each reader's last assessment across visits and retries",async t => {
  const { cfg,response,request,path,open,ref,other,revision,revisions,shared } = await fixture(t);
  const before = historyStatus(cfg);
  const owner = await open(), contributor = await open("contributor");
  for (const name of ["ui-ux",security] as const) {
    assert.equal(owner.topic(name).previous?.head,revisions.a);
    assert.equal(contributor.topic(name).previous?.head,revisions.b);
  }
  assert.equal(owner.row("ui-ux","road-warning").status,"changed");
  assert.equal(contributor.row("ui-ux","road-warning").status,"unchanged");
  assert.equal(owner.row(security,"road-log").status,"added");
  assert.equal(contributor.row(security,"road-parser").status,"changed");
  await (await response(path)).body!.cancel();
  await request(path,"partial",404);
  await request(path,"operator",403);
  await request(path.replace(revision,"former"),"owner",409);
  await request(path,"owner",404,{ actor:"contributor" });
  for (const url of [path.replace(ref,other),path + "&ref=" + ref,path + "&actor=contributor",
    path + "&head=" + revisions.a,path + "&finding=" + owner.row(security,"road-log").after])
    await request(url,"owner",404);
  shared.controls.retained = false;
  const restricted = await open();
  assert.equal(restricted.topic("ui-ux").baseline,"unavailable");
  assert.doesNotMatch(JSON.stringify(restricted.review),/Flag missing roads|Which road is missing|Can a rejected file expose/);
  shared.controls.retained = true;
  shared.controls.available = false;
  await request(path,"owner",404);
  shared.controls.available = true;
  assert.deepEqual((await open()).review.changes,owner.review.changes);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#219 a push invalidates an open specialist form and only a fresh assessment advances the baseline",async t => {
  const { cfg,open,form,push,revisions,shared } = await fixture(t);
  const old = await open();
  const stale = await form(old.row(security,"road-log").after);
  const head = "8".repeat(40);
  push(head);
  const before = historyStatus(cfg);
  await stale.post(404);
  const current = await open();
  assert.equal(current.review.head,head);
  assert.equal(current.topic(security).previous?.head,revisions.a);
  const fresh = await form(current.row(security,"road-log").after);
  assert.equal(fresh.topic.state,"outstanding");
  assert.deepEqual(fresh.topic.events,[]);
  assert.deepEqual(historyStatus(cfg),before);
  const result = await fresh.post();
  assert.equal(result.replayed,false);
  const recorded = historyStatus(cfg);
  shared.controls.available = false;
  await fresh.post(404);
  shared.controls.available = true;
  assert.deepEqual(await fresh.post(),{ ...result,replayed:true });
  const after = await open();
  assert.equal(after.topic(security).previous?.head,head);
  assert.equal(after.topic("ui-ux").previous?.head,revisions.a);
  assert.deepEqual(after.item.evidence.gates,current.item.evidence.gates);
  assert.deepEqual(after.item.evidence.checks,current.item.evidence.checks);
  assert.deepEqual(historyStatus(cfg),recorded);
});
