import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import { createHandler } from "./main.ts";
import type { WorkItem } from "./workspace-queue.ts";
import { scenarioFixture } from "./workspace-scenario-fixture.ts";

const origin = "https://factory.example.org";
const previewUrl = "http://127.0.0.1:4001";

async function fixture(t:TestContext) {
  const state = scenarioFixture(t);
  const { cfg,sources,pull,legacy } = state;
  const serve = createHandler(() => cfg,undefined,undefined,sources);
  async function request(path:string,login = "owner",status = 200,body?:unknown,token = "",site = origin) {
    const res = await serve(new Request(origin + "/workspace/" + path,{
      headers:{ "x-forwarded-user":login,origin:site,"x-csrf-token":token,"content-type":"application/json" },
      ...(body !== undefined && { method:"POST",body:JSON.stringify(body) }),
    }));
    assert.equal(res.status,status,[login,body ? "POST" : "GET",path.split("?")[0]].join(" "));
    assert.equal(res.headers.get("cache-control"),"no-store");
    const data = await res.json();
    if (status !== 200 || !body || !Object.hasOwn(body,"preview"))
      assert.ok(!JSON.stringify(data).includes(previewUrl));
    return data;
  }
  const { items,revision } = await request("work") as { items:WorkItem[]; revision:string };
  const link = (n:number) => items.find(row => row.number === n)!.contexts[0].ref;
  const ref = link(pull.number);
  const query = "?revision=" + revision + "&ref=" + ref;
  const { selection } = await request("perspectives" + query);
  assert.equal(selection.review.guided,true);
  assert.equal(selection.review.scenario,undefined);
  assert.equal(selection.review.findings.length,1);
  const finding = selection.review.findings[0].id;
  const path = "scenario" + query + "&finding=" + finding;
  const open = async (login = "owner") => (await request(path,login)).selection.review.scenario;
  const guide = await open();
  const { binding,version,token } = guide;
  const observation = { version,result:"mismatch",record:"bridge",note:"Two levels must remain separate." };
  const save = { binding,observation }, launch = { binding,preview:guide.preview.ticket };
  const post = (body:unknown,status = 200) => request(path,"owner",status,body,token);
  return { ...state,request,path,ref,other:link(legacy.number),revision,finding,open,guide,save,launch,post,selection };
}

test("#216 one scoped OFF example compares both builds and preserves independent private observations on retry",async t => {
  const { cfg,selection,guide,open,post,save,request,path,revision,expected,grant } = await fixture(t);
  const before = historyStatus(cfg);
  assert.deepEqual(selection.review.findings[0].perspectives.sort(),["product-delivery-domain","ui-ux"]);
  assert.equal(guide.id,"road-connectivity");
  assert.equal(guide.criterion,"AC-2");
  assert.equal(guide.delivery,expected.delivery);
  assert.equal(guide.goal,expected.goal);
  assert.deepEqual(guide.ux,expected.ux);
  assert.deepEqual(guide.steps,expected.steps);
  assert.deepEqual(guide.rows.map((r:any) => [r.id,r.previous,r.expected,r.proposed,r.changed,r.mismatch]),[
    ["connected","Valid","Valid","Valid",false,false],
    ["disconnected","Valid","Gap warning","Gap warning",true,false],
    ["bridge","Valid","Valid","Gap warning",true,true],
  ]);
  assert.equal(guide.canRecord,true);
  assert.doesNotMatch(JSON.stringify(guide),/recordDigest|sourceId|repoId|PRIVATE_|off-check/);
  const stored = await post(save);
  assert.deepEqual([stored.login,stored.revision,stored.conflict],["owner",revision,false]);
  assert.notEqual(stored.version,save.observation.version);
  assert.equal(stored.observation.actor,"owner");
  assert.equal(stored.observation.result,"mismatch");
  assert.equal(stored.observation.record,"bridge");
  assert.ok(stored.observation.at > 0);
  assert.deepEqual(await post(save),stored);
  const stale = await post({ ...save,observation:{ ...save.observation,result:"matched" } },412);
  assert.deepEqual(stale,{ ...stored,conflict:true });
  const frontend = await open("contributor");
  assert.equal(frontend.canRecord,true);
  assert.ok(!frontend.observation);
  grant.expiresAt = Date.now() - 1;
  const blocked = await request(path,"contributor",200,{ binding:frontend.binding,observation:{
    version:frontend.version,result:"blocked",record:"connected",note:"Preview expired before testing focus.",
  } },frontend.token);
  assert.equal(blocked.observation.actor,"contributor");
  assert.equal(blocked.observation.result,"blocked");
  assert.deepEqual((await open()).observation,stored.observation);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#216 an explicit preview request reopens the current grant and refuses expired, replaced or inaccessible builds",async t => {
  const { cfg,grant,open,post,launch,guide,revision } = await fixture(t);
  const before = historyStatus(cfg);
  assert.equal(guide.preview.state,"available");
  assert.ok(guide.preview.ticket);
  assert.deepEqual(await post(launch),{ login:"owner",revision,url:previewUrl });
  const expiresAt = grant.expiresAt, head = grant.preview.sha;
  grant.expiresAt = Date.now() - 1;
  const expired = await open();
  assert.equal(expired.preview.state,"expired");
  assert.equal(expired.preview.ticket,undefined);
  assert.deepEqual(expired.rows,guide.rows);
  await post(launch,412);
  grant.expiresAt = expiresAt;
  grant.preview.sha = "d".repeat(40);
  assert.equal((await open()).preview.state,"stale");
  await post(launch,412);
  grant.preview.sha = head;
  grant.permitted = false;
  assert.equal((await open()).preview.state,"unavailable");
  await post(launch,412);
  grant.permitted = true;
  grant.preview.slot = 2;
  await post(launch,412);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#216 only a distinct configured preview origin can be offered outside the loopback fixture",async t => {
  const { cfg,grant,open,sources,post,guide } = await fixture(t);
  sources.scenarioPreview = () => ({ current:() => grant });
  assert.equal((await open()).preview.state,"unavailable");
  cfg.preview!.domain = cfg.admin!.domain;
  assert.equal((await open()).preview.state,"unavailable");
  cfg.preview!.domain = "preview.example.org";
  const { preview } = await open();
  assert.equal(preview.state,"available");
  assert.equal((await post({ binding:guide.binding,preview:preview.ticket })).url,"https://preview.example.org:4001");
  let requests = 0;
  sources.scenarioPreview = () => ({ current:() => ({ ...grant,permitted:++requests === 1 }) });
  await post({ binding:guide.binding,preview:preview.ticket },412);
  sources.scenarioPreview = () => ({ current:() => grant });
  grant.preview.running = false;
  assert.equal((await open()).preview.state,"unavailable");
});

test("#216 direct requests reject crossed links, forged decisions, foreign tokens and read-only observations",async t => {
  const { request,path,revision,finding,ref,other,guide,save,launch,open,post,selection } = await fixture(t);
  const denied = { error:"not-found" };
  assert.deepEqual(await request(path,"partial",404),denied);
  await request(path,"operator",403);
  await request(path.replace(revision,"former"),"owner",409);
  for (const url of [path.replace(ref,other),path.replace(finding,"e".repeat(64)),path + "&actor=owner",path + "&finding=" + finding])
    assert.deepEqual(await request(url,"owner",404),denied);
  const auditor = await open("auditor");
  assert.equal(auditor.canRecord,false);
  await request(path,"auditor",403,{ binding:auditor.binding,observation:{ ...save.observation,version:auditor.version } },auditor.token);
  await request(path,"owner",403,save);
  await request(path,"owner",403,launch,guide.token,"https://foreign.example.org");
  await request(path,"owner",403,save,selection.review.token);
  await request(path,"contributor",403,save,guide.token);
  for (const body of [null,{ ...save,actor:"owner" },{ ...save,preview:launch.preview },{ ...launch,url:previewUrl },
    ...[{ record:"unknown" },{ result:"approved" },{ actor:"other" },{ note:"GH_TOKEN=not_a_real_token" },
      { approval:true },{ evidence:[] }].map(changes => ({ ...save,observation:{ ...save.observation,...changes } }))])
    await post(body,400);
  await post({ ...save,binding:"f".repeat(64) },412);
  assert.ok(!(await open()).observation);
});

test("#216 source withdrawal, modified samples and a new PR head invalidate both outstanding operations",async t => {
  const { request,path,open,shared,input,post,save,launch,pull,sources } = await fixture(t);
  const denied = { error:"not-found" };
  for (const source of ["input","expected","previous","proposed","acceptance"]) {
    shared.blocked.add(source);
    assert.deepEqual(await request(path,"owner",404),denied);
    if (source === "input") {
      assert.deepEqual(await post(save,404),denied);
      assert.deepEqual(await post(launch,404),denied);
    }
    shared.blocked.clear();
  }
  const original = input.rows[0].sample;
  input.rows[0].sample = "Unreviewed replacement";
  assert.deepEqual(await request(path,"owner",404),denied);
  input.rows[0].sample = original;
  // The lease reader can lose a source after the initial comparison.
  const resolve = sources.scenarioPreview!;
  sources.scenarioPreview = (repo,pr) => {
    shared.blocked.add("expected");
    return resolve(repo,pr);
  };
  assert.deepEqual(await post(launch,404),denied);
  sources.scenarioPreview = resolve;
  shared.blocked.clear();
  assert.ok(!(await open()).observation);
  pull.sourceRevision = "d".repeat(40);
  assert.deepEqual(await request(path,"owner",404),denied);
  assert.deepEqual(await post(save,404),denied);
  assert.deepEqual(await post(launch,404),denied);
});
