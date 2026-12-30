import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import { createHandler } from "./main.ts";
import type { WorkItem } from "./workspace-queue.ts";
import { specialistFixture } from "./workspace-specialist-fixture.ts";

const origin = "https://factory.example.org";
const security = "security-data-protection", product = "product-delivery-domain";
const advice = { kind:"advice",to:"owner",text:"Does this wording explain the correction?" };
const investigate = { kind:"investigate",to:"contributor",text:"Who can search the rejection logs?" };
const clear = { kind:"assess",judgement:"clear",text:"The documented access restriction addresses my concern." };

async function fixture(t:TestContext,mode:"optional"|"required" = "required") {
  const state = specialistFixture(t,"en","light",mode);
  const { cfg,sources,pull } = state;
  const serve = createHandler(() => cfg,undefined,undefined,sources);
  async function response(path:string,login:string,status = 200,body?:unknown,token = "",site = origin) {
    const res = await serve(new Request(origin + "/workspace/" + path,{
      headers:{ "x-forwarded-user":login,origin:site,"x-csrf-token":token,"content-type":"application/json" },
      ...(body !== undefined && { method:"POST",body:JSON.stringify(body) }),
    }));
    assert.equal(res.status,status,[login,body === undefined ? "GET" : "POST",path.split("?")[0]].join(" "));
    assert.equal(res.headers.get("cache-control"),"no-store");
    return res;
  }
  async function request(...args:Parameters<typeof response>) {
    const data = await (await response(...args)).json();
    const bytes = JSON.stringify(data);
    assert.doesNotMatch(bytes,/PRIVATE_LOG_SAMPLE|PRIVATE_SOURCE|recordDigest/);
    if (!args[0].startsWith("specialists?") || args[3] !== undefined)
      for (const input of [advice,investigate,clear]) assert.ok(!bytes.includes(input.text));
    if (args[2] === 404) assert.deepEqual(data,{ error:"not-found" });
    return data;
  }
  const { items,revision } = await request("work","owner") as {items:WorkItem[];revision:string};
  const ref = items.find(i => i.number === pull.number)!.contexts[0].ref;
  const query = "?revision=" + revision + "&ref=" + ref;
  const overview = "perspectives" + query;
  const { selection } = await request(overview,"owner");
  const finding = selection.review.findings[0].id;
  const perspective = mode === "required" ? security : product;
  const path = "specialists" + query + "&finding=" + finding;
  async function open(login:string) {
    const { review } = (await request(path,login)).selection;
    const { specialists } = review;
    assert.equal(specialists.finding,finding);
    const topic = specialists.topics.find((r:{perspective:string}) => r.perspective === perspective);
    assert.ok(topic);
    const input = (fields:object) => ({ version:specialists.version,perspective,...fields });
    const post = (fields:object,status = 200) => request(path,login,status,input(fields),specialists.token);
    return { topic,input,post,token:specialists.token };
  }
  async function queue(login:string,expected:boolean) {
    const rows = (await request("work",login)).items.filter((i:WorkItem) => i.type === "pr" && i.number === pull.number);
    assert.equal(rows.length,1);
    assert.equal(rows[0].specialist,expected ? true : undefined);
    if (expected) assert.deepEqual([rows[0].group,rows[0].actor],["decisions","you"]);
  }
  return { ...state,items,revision,ref,finding,overview,selection,path,response,request,open,queue };
}

test("#218 optional advice appears on one existing PR only for its recipient and survives a lost response",async t => {
  const { cfg,overview,selection,open,queue,response,request,path,revision } = await fixture(t,"optional");
  const before = historyStatus(cfg);
  const { preferences,token } = selection.review;
  await request(overview,"owner",200,{ version:preferences.version,change:{field:"override",value:[product]} },token);
  await queue("owner",false);
  const author = await open("author");
  assert.equal(author.topic.state,"optional");
  assert.equal(author.topic.required,false);
  assert.equal(author.topic.monitored,false);
  assert.equal(author.topic.canRequest,true);
  assert.deepEqual(historyStatus(cfg),before);
  await (await response(path,"author",200,author.input(advice),author.token)).body!.cancel();
  const retry = await author.post(advice);
  assert.deepEqual([retry.login,retry.revision,retry.replayed],["author",revision,true]);
  await author.post({ ...advice,text:"Changed question." },412);
  await queue("owner",true);
  await queue("contributor",false);
  const owner = await open("owner");
  assert.deepEqual(owner.topic.due,["owner"]);
  const [question] = owner.topic.events;
  assert.equal(owner.topic.events.length,1);
  assert.deepEqual([question.id,question.actor,question.to,question.status,question.text],
    [retry.id,"author","owner","open",advice.text]);
  assert.deepEqual(question.evidence,owner.topic.evidence);
  await owner.post(clear);
  const { topic } = await open("author");
  assert.equal(topic.required,false);
  assert.equal(topic.events[0].status,"answered");
  await queue("owner",false);
  // An older assessment cannot answer a new request until the specialist
  // deliberately confirms it, even when the rationale is unchanged.
  await (await open("author")).post({ ...advice,text:"Is the same order correct for the second example?" });
  const again = await open("owner");
  assert.equal(again.topic.events.at(-1).status,"open");
  assert.equal((await again.post(clear)).replayed,false);
  assert.equal((await open("owner")).topic.events[2].status,"answered");
  assert.deepEqual((await request(overview,"owner")).selection.item.evidence.gates,selection.item.evidence.gates);
});

test("#218 an investigation answer never confirms a mandatory review or changes the engineering decision",async t => {
  const { open,queue,request,selection,overview,shared,cfg } = await fixture(t);
  const author = await open("author");
  assert.equal(author.topic.canAssess,false);
  assert.equal(author.topic.independent,true);
  assert.equal(author.topic.required,true);
  assert.equal(author.topic.monitored,true);
  assert.equal(author.topic.policyRevision,shared.scope.policyRevision);
  assert.ok(author.topic.qualification && author.topic.rule && author.topic.transition);
  assert.ok(author.topic.evidence.includes("tests"));
  assert.equal(author.topic.measurements,true);
  await author.post(clear,403);
  await author.post({ ...investigate,to:"partial" },403);
  await queue("author",false);
  await queue("owner",true);
  const question = await author.post(investigate);
  const reply = { kind:"answer",reply:question.id,text:"Only the support team can search the logs." };
  await (await open("owner")).post(reply,403);
  await queue("contributor",true);
  const investigator = await open("contributor");
  assert.ok(investigator.topic.events[0].canAnswer);
  const answer = await investigator.post(reply);
  assert.equal((await investigator.post(reply)).id,answer.id);
  const owner = await open("owner");
  const [original,answered] = owner.topic.events;
  assert.equal(original.status,"answered");
  assert.deepEqual([answered.actor,answered.reply,answered.text],["contributor",question.id,reply.text]);
  assert.deepEqual(answered.evidence,owner.topic.evidence);
  assert.equal(owner.topic.state,"outstanding");
  assert.ok(owner.topic.canAssess);
  const result = await owner.post(clear);
  const recorded = historyStatus(cfg);
  const repeated = await owner.post(clear);
  assert.equal(repeated.replayed,true);
  assert.equal(repeated.id,result.id);
  assert.deepEqual(historyStatus(cfg),recorded);
  const { topic } = await open("author");
  assert.equal(topic.state,"confirmed");
  assert.equal(topic.monitored,true);
  assert.equal(topic.events.length,3);
  const assessment = topic.events.at(-1);
  assert.deepEqual([assessment.id,assessment.actor,assessment.judgement,assessment.status],[result.id,"owner","clear","current"]);
  assert.deepEqual(assessment.evidence,topic.evidence);
  assert.ok(assessment.at > 0);
  await queue("owner",false);
  const { item } = (await request(overview,"owner")).selection;
  assert.deepEqual(item.evidence.gates,selection.item.evidence.gates);
  assert.deepEqual(item.evidence.checks,selection.item.evidence.checks);
});

test("#218 direct requests enforce workspace, PR, finding, CSRF, role and closed action fields",async t => {
  const { cfg,path,request,open,revision,ref,finding,items,selection } = await fixture(t);
  const before = historyStatus(cfg);
  const owner = await open("owner"), auditor = await open("auditor");
  assert.ok(!auditor.topic.canRequest && !auditor.topic.canAssess);
  await auditor.post(clear,403);
  const input = owner.input(clear);
  await owner.post({ ...advice,to:"owner" },403);
  await request(path,"partial",404);
  await request(path,"partial",404,input,owner.token);
  await request(path,"operator",403);
  await request(path.replace(revision,"former"),"owner",409);
  const other = items.find(i => i.type === "pr" && i.number !== selection.item.number)!.contexts[0].ref;
  for (const url of [path.replace(ref,other),path.replace(finding,"a".repeat(64)),path + "&finding=" + finding,path + "&login=owner"])
    await request(url,"owner",404);
  await request(path,"owner",403,input);
  await request(path,"owner",403,input,selection.review.token);
  await request(path,"owner",403,input,owner.token,"https://foreign.example.org");
  await request(path,"contributor",403,input,owner.token);
  for (const invalid of [{ actor:"owner" },{ policyRevision:"other" },{ evidence:["tests"] },{ required:false },
    { kind:"publish" },{ judgement:"approve" },{ perspective:"release" },{ text:"" },{ text:"x".repeat(501) },
    { text:"https://private.invalid" },{ text:"GH_TOKEN=not_a_real_token" }])
    await owner.post({ ...clear,...invalid },400);
  assert.deepEqual((await open("owner")).topic.events,[]);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#218 a changed PR head or withdrawn report prevents using an earlier specialist form",async t => {
  const { cfg,path,request,open,pull,shared } = await fixture(t);
  const owner = await open("owner");
  const before = historyStatus(cfg);
  shared.blocked.add("build");
  await request(path,"owner",404);
  await owner.post(clear,404);
  shared.blocked.delete("build");
  pull.sourceRevision = "d".repeat(40);
  await request(path,"owner",404);
  await owner.post(clear,404);
  assert.deepEqual(historyStatus(cfg),before);
});
