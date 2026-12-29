import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import { perspectives } from "../runner/review-contract.ts";
import { adminSecret, createHandler, csrfToken } from "./main.ts";
import { workLinks } from "./workspace-links.ts";
import { perspectiveFixture } from "./workspace-perspective-fixture.ts";
import type { WorkItem } from "./workspace-queue.ts";

const origin = "https://factory.example.org";
const ui = "ui-ux", product = "product-delivery-domain", security = "security-data-protection";

async function fixture(t:TestContext) {
  const state = perspectiveFixture(t);
  const { cfg,sources,pull,legacy } = state;
  const serve = createHandler(() => cfg,undefined,undefined,sources);
  async function request(path:string,login = "owner",status = 200,body?:unknown,token = "",site = origin) {
    const res = await serve(new Request(origin + "/workspace/" + path,{
      headers:{ "x-forwarded-user":login,origin:site,"x-csrf-token":token,"content-type":"application/json" },
      ...(body !== undefined && { method:"POST",body:JSON.stringify(body) }),
    }));
    assert.equal(res.status,status);
    assert.equal(res.headers.get("cache-control"),"no-store");
    return res.json();
  }
  const { items,revision } = await request("work") as { items:WorkItem[]; revision:string };
  const link = (n:number) => items.find(row => row.number === n)!.contexts[0].ref;
  const path = (ref:string) => "perspectives?revision=" + revision + "&ref=" + ref;
  const primary = path(link(pull.number)), other = path(link(legacy.number));
  const open = async (url = primary,login = "owner") => (await request(url,login)).selection.review;
  return { ...state,items,revision,request,path,link,primary,other,open };
}

test("#215 one shared My Work PR gives each reviewer a scoped comparison and a legacy PR keeps its source",async t => {
  const { cfg,f,pull,legacy,items,primary,other,request,shared } = await fixture(t);
  const before = historyStatus(cfg);
  const matches = items.filter(row => row.number === pull.number);
  assert.equal(matches.length,1);
  assert.equal(matches[0].assignment,"mine");
  assert.doesNotMatch(JSON.stringify(items),/The second segment|reviewerToken|recordDigest/);
  const { login,selection } = await request(primary,"auditor");
  const { item,review,project } = selection;
  assert.equal(login,"auditor");
  assert.equal(project,shared.target.project);
  assert.equal(item.assignment,"others");
  assert.equal(item.repo,f.pr.repo);
  assert.deepEqual(item.evidence,matches[0].evidence);
  assert.deepEqual([review.head,review.base,review.state],[f.pr.head,f.pr.base,"available"]);
  assert.equal(review.findings.length,1);
  const [finding] = review.findings;
  assert.deepEqual(finding.perspectives.sort(),[product,ui]);
  assert.equal(finding.verification,"contradicted");
  assert.deepEqual(finding.accounts.map((a:{phase:string}) => a.phase),["specification","build","acceptance"]);
  assert.equal(finding.accounts[2].evidence[0].result,"failure");
  assert.equal(review.applicability.length,4);
  assert.deepEqual(review.applicability.find((a:{perspective:string}) => a.perspective === security),
    { perspective:security,status:"required",reason:shared.mapping.rules[0].reason,policyRevision:shared.scope.policyRevision });
  assert.doesNotMatch(JSON.stringify(review),/PRIVATE_|recordDigest|sourceId|repoId|hiddenCount|attempt/);
  const empty = (await request(other)).selection;
  assert.equal(empty.review.state,"missing");
  assert.deepEqual(empty.review.findings,[]);
  assert.equal(empty.review.base,legacy.baseRevision);
  assert.equal(empty.review.head,legacy.sourceRevision);
  assert.equal(empty.item.url,"https://github.com/" + empty.item.repo + "/pull/" + legacy.number);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#215 personal focus survives lost replies, rediscovered PRs and independent account edits without any decision",async t => {
  const { cfg,request,open,primary,other,items,link,pull } = await fixture(t);
  const before = historyStatus(cfg);
  const consultant = await open(), frontend = await open(primary,"auditor");
  assert.deepEqual(consultant.preferences.selected,Object.keys(perspectives));
  const save = async (token:string,version:string,field:string,value:string[]|null,login="owner",status=200) => {
    const response = await request(primary,login,status,{ version,change:{ field,value } },token);
    assert.equal(response.login,login);
    assert.deepEqual(Object.keys(response).sort(),["login","preferences","revision"]);
    return response.preferences;
  };
  const { token } = consultant, version = consultant.preferences.version;
  const saved = await save(token,version,"defaults",[product]);
  assert.deepEqual(await save(token,version,"defaults",[product]),saved);
  assert.deepEqual(await save(token,version,"defaults",[ui],"owner",412),saved);
  await save(frontend.token,frontend.preferences.version,"defaults",[ui],"auditor");
  assert.deepEqual((await open(other)).preferences.selected,[product]);
  const focused = await save(token,saved.version,"override",[product,ui]);
  const dismissed = await save(token,focused.version,"dismissed",[ui]);
  const ref = link(pull.number);
  const renewed = (await request("work")).items.find((r:WorkItem) => r.number === pull.number);
  assert.notEqual(renewed.contexts[0].ref,ref);
  const detail = await request(primary.replace(ref,renewed.contexts[0].ref));
  assert.deepEqual(detail.selection.review.preferences,dismissed);
  assert.deepEqual(detail.selection.review.preferences.selected,[product,ui]);
  assert.deepEqual(detail.selection.review.applicability,consultant.applicability);
  assert.deepEqual(detail.selection.item.evidence,items.find(i => i.number === pull.number)!.evidence);
  assert.deepEqual((await open(other)).preferences.selected,[product]);
  const independent = await open(primary,"auditor");
  assert.deepEqual(independent.preferences.selected,[ui]);
  assert.deepEqual(independent.preferences.dismissed,[]);
  pull.sourceRevision = "d".repeat(40);
  const pushed = await open();
  assert.equal(pushed.head,pull.sourceRevision);
  assert.deepEqual(pushed.preferences,dismissed);
  assert.deepEqual(pushed.findings,[]);
  const inherited = await save(token,dismissed.version,"override",null);
  assert.deepEqual(inherited.selected,[product]);
  const reset = await save(token,inherited.version,"defaults",null);
  assert.deepEqual(reset.selected,Object.keys(perspectives));
  assert.deepEqual(historyStatus(cfg),before);
});

test("#215 direct preference requests reject forged actors, targets, decisions, foreign tokens and stale bookmarks",async t => {
  const { cfg,request,primary,other,open,revision,link,pull,path,shared,f } = await fixture(t);
  const { token,preferences } = await open();
  const change = { field:"override",value:[product] };
  const body = { version:preferences.version,change };
  const missing = { error:"not-found" };
  assert.deepEqual(await request(primary,"partial",404),missing);
  assert.deepEqual(await request(primary,"partial",404,body,token),missing);
  await request(primary,"operator",403);
  await request(primary,"owner",403,body,"");
  await request(primary,"auditor",403,body,token);
  await request(other,"owner",403,body,token);
  await request(primary,"owner",403,body,csrfToken(adminSecret(cfg),"owner"));
  await request(primary,"owner",403,body,token,"https://foreign.example.org");
  await request(primary + "&login=owner","owner",404);
  await request(primary + "&ref=" + link(pull.number),"owner",404);
  await request(primary.replace(revision,"former"),"owner",409);
  for (const invalid of [null,{ ...body,login:"auditor" },{ ...body,version:"stale" },
    { ...body,change:{ ...change,approval:true } },{ ...body,change:{ ...change,value:["owner"] } },
    { ...body,change:{ ...change,field:"required" } },{ ...body,change:{ ...change,value:[] } }])
    await request(primary,"owner",400,invalid,token);
  assert.deepEqual((await open()).preferences,preferences);
  const links = workLinks(() => adminSecret(cfg));
  const { project,generation } = shared.target, { repo,repoId,sourceId,number,head } = f.pr;
  const pinned = path(links.linksFor([project],repo,"pr",number,sourceId,{ repoId,generation,head })[0].ref);
  assert.equal((await open(pinned)).head,head);
  pull.sourceRevision = "d".repeat(40);
  assert.deepEqual(await request(pinned,"owner",412),{ error:"stale" });
  pull.sourceId = "replacement";
  assert.deepEqual(await request(primary,"owner",404),missing);
  assert.deepEqual(await request(primary,"owner",404,body,token),missing);
});

test("#215 opening evidence and returning recheck the reviewer, original grant and workspace membership",async t => {
  const { f,shared,cfg,primary,open,request } = await fixture(t);
  const detail = await open();
  assert.match(JSON.stringify(detail),/second segment was lost/);
  f.controls.denied.add("acceptance");
  const restricted = await open();
  assert.equal(restricted.state,"restricted");
  assert.doesNotMatch(JSON.stringify(restricted),/second segment was lost|contradicted/);
  f.controls.denied.clear();
  shared.blocked.add("acceptance");
  const back = await open();
  assert.equal(back.findings[0].verification,"untested");
  assert.doesNotMatch(JSON.stringify(back),/second segment was lost/);
  shared.blocked.clear();
  assert.equal((await open()).findings[0].verification,"contradicted");
  shared.controls.after = () => { cfg.admin!.workspace!.enabled = false; };
  assert.deepEqual(await request(primary,"owner",403),{ error:"denied" });
  await request(primary,"owner",403,{ version:detail.preferences.version,
    change:{ field:"defaults",value:[security] } },detail.token);
});

test("#215 a grant lost between My Work and the comparison also removes the earlier evidence summary",async t => {
  const { f,sources,primary,request } = await fixture(t);
  const reports = sources.reviewReports!;
  let reads = 0;
  sources.reviewReports = (repo,pr) => {
    if (++reads === 2) f.controls.denied.add("acceptance");
    return reports(repo,pr);
  };
  const { selection } = await request(primary);
  assert.equal(selection.review.state,"restricted");
  assert.equal(selection.review.findings[0].verification,"untested");
  assert.equal(selection.item.evidence.restricted,true);
  assert.equal(selection.item.evidence.checks.some((c:{control:string}) => c.control === "acceptance"),false);
  assert.doesNotMatch(JSON.stringify(selection),/second segment was lost|contradicted/);
});

test("#215 the detail cannot recover a rejected factory issue by dropping the original linkage",async t => {
  const { pull,primary,request } = await fixture(t);
  pull.factoryIssue = pull.factoryIssue! + 100;
  const { selection } = await request(primary);
  assert.equal(selection.review.state,"unavailable");
  assert.equal(selection.item.evidence,undefined);
  assert.doesNotMatch(JSON.stringify(selection),/second segment was lost|contradicted/);
});

test("#215 a changed base cannot present the previous comparison or its checks as current",async t => {
  const { pull,primary,request } = await fixture(t);
  pull.baseRevision = "e".repeat(40);
  const { selection } = await request(primary);
  assert.equal(selection.review.state,"stale");
  assert.equal(selection.review.base,pull.baseRevision);
  assert.deepEqual(selection.review.findings,[]);
  assert.deepEqual(selection.review.applicability,[]);
  assert.equal(selection.item.evidence,undefined);
  assert.doesNotMatch(JSON.stringify(selection),/second segment was lost|contradicted/);
});
