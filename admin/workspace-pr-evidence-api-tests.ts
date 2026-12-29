import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectHistory } from "../runner/action-history.ts";
import { evidenceItem } from "../runner/engineering-evidence.ts";
import { prFixture } from "../runner/pr-evidence-fixture.ts";
import { historyFixture } from "../runner/pr-history-fixture.ts";
import { loadConfig } from "../runner/config.ts";
import { importPrCI } from "../runner/pr-source.ts";
import { reviewFixture, roadImport } from "../runner/review-findings-fixture.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { createHandler } from "./main.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

test("#250 My Work resolves the current shared PR on list and direct access without writing evidence", async t => {
  const f = prFixture(t);
  f.local();
  f.result("success");
  assert.equal(importPrCI(f.source), "recorded");
  const { repo, number, sourceId, head } = f.pr;
  const { issue, project } = f.context.change.origin;
  const work: WorkFact = { type: "issue", number: issue.number, sourceId: issue.sourceId,
    stage: "accepting", title: "Road network", assignment: [], since: null };
  const pull: WorkFact = { type: "pr", number, sourceId, sourceRevision: head,
    factoryIssue: issue.number, title: "Road network implementation", assignment: [], since: null };
  const sources: QueueSources = {
    read: async (_, r) => r === repo ? [work, pull] : [], historical: async () => null,
    prEvidence: (r, n) => r === repo && number === n ? f.source : undefined,
  };
  const serve = createHandler(() => f.cfg, undefined, undefined, sources);
  async function get(login: string, ref?: string, status = 200) {
    const url = "https://factory.example.org/workspace/work" + (ref ? "?ref=" + ref : "");
    const res = await serve(new Request(url, { headers: { "x-forwarded-user": login } }));
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return res.json();
  }
  const log = () => inspectHistory(f.cfg, evidenceItem(f.context.change)).rows;
  const before = log();
  const { items } = await get("owner");
  assert.equal(items.length, 1);
  const [row] = items;
  assert.equal(row.type, "pr");
  assert.deepEqual(row.projects, [project]);
  assert.equal(row.evidence.tested, true);
  assert.equal(row.evidence.prUrl, row.url);
  const [{ ref }] = row.contexts;
  const detail = async () => (await get("auditor", ref)).selection.item;
  f.originals.set("approval", "withdrawn");
  const observed = await detail();
  assert.equal(observed.evidence.head, head);
  assert.equal(observed.evidence.tested, true);
  assert.equal(observed.evidence.review, true);
  assert.equal(observed.evidence.gates.release, false);
  assert.deepEqual(observed.actions, []);
  assert.deepEqual(await get("partial", ref, 404), { error: "not-found" });
  f.controls.denied.add("ci");
  const limited = await detail();
  assert.equal(limited.evidence.restricted, true);
  assert.doesNotMatch(JSON.stringify(limited), /actions\/runs|github-actions|hiddenCount|PRIVATE_/);
  work.hold = true;
  assert.equal((await get("owner")).items[0].reason, "hold");
  work.hold = false;
  work.run = { startedAt: null };
  assert.equal((await get("owner")).items[0].type, "issue");
  delete work.run;
  pull.sourceRevision = "e".repeat(40);
  assert.equal((await detail()).evidence, undefined);
  pull.sourceRevision = head;
  work.sourceId = "replaced-issue";
  assert.equal((await detail()).evidence, undefined);
  work.sourceId = issue.sourceId;
  f.controls.access = false;
  assert.equal((await detail()).evidence, undefined);
  pull.sourceId = "replaced-pr";
  assert.deepEqual(await get("owner", ref, 404), { error: "not-found" });
  assert.deepEqual(log(), before);
});

test("#214 My Work rechecks private review summaries on list and direct access without changing engineering evidence", async t => {
  const { f,shared,other } = reviewFixture(t);
  f.local();
  f.result("success");
  assert.equal(importPrCI(f.source),"recorded");
  const original = f.originals.get("acceptance");
  assert.ok(original && typeof original !== "string");
  const { check } = original;
  const ref = { reference:fingerprint(original),control:check.control,revision:check.revision };
  assert.equal(shared.publish("build").save(),"recorded");
  assert.equal(shared.publish("acceptance",{ phase:"acceptance",producer:check.producer,
    attempt:check.execution.attempt,findings:[{ ...roadImport(),evidence:[ref] }] }).save(),"recorded");
  const { repo,number,sourceId,head } = f.pr;
  const pull:WorkFact = { type:"pr",number,sourceId,sourceRevision:head,title:"Road network",
    factoryIssue:f.context.change.origin.issue.number,assignment:[],since:null };
  let reports:QueueSources["reviewReports"];
  const sources:QueueSources = {
    read:async (_,r) => r === repo ? [pull] : [], historical:async () => null,
    prEvidence:() => f.source, reviewReports:(r,n) => reports?.(r,n),
  };
  const serve = createHandler(() => f.cfg,undefined,undefined,sources);
  async function get(query = "",login = "auditor",status = 200) {
    const res = await serve(new Request("https://factory.example.org/workspace/work" + query,
      { headers:{ "x-forwarded-user":login } }));
    assert.equal(res.status,status);
    return res.json();
  }
  const before = (await get()).items[0];
  assert.equal(before.evidence.impacts,undefined);
  reports = () => shared.host;
  const [row] = (await get()).items;
  const { impacts,...unchanged } = row.evidence;
  assert.deepEqual(unchanged,before.evidence);
  assert.equal(impacts.head,head);
  assert.equal(impacts.findings[0].verification,"verified");
  assert.doesNotMatch(JSON.stringify(impacts),/PRIVATE|sourceId|road-import|warning|assessor|acceptance|AC-2/);
  const query = "?ref=" + row.contexts[0].ref;
  const detail = async () => (await get(query)).selection.item.evidence;
  assert.deepEqual((await detail()).impacts,impacts);
  assert.deepEqual(await get(query,"partial",404),{ error:"not-found" });
  f.controls.denied.add("acceptance");
  assert.equal((await detail()).impacts.findings[0].verification,"untested");
  f.controls.denied.clear();
  shared.blocked.add("build");
  shared.blocked.add("acceptance");
  assert.deepEqual(await detail(),unchanged);
  shared.blocked.clear();
  shared.controls.available = false;
  assert.deepEqual(await detail(),unchanged);
  shared.controls.available = true;
  const originalIssue = shared.access.issue;
  shared.access.issue = 100;
  assert.deepEqual(await detail(),unchanged);
  shared.access.issue = originalIssue;
  shared.controls.after = () => { shared.blocked.add("acceptance"); };
  assert.equal((await detail()).impacts.findings[0].verification,"untested");
  shared.controls.after = () => {};
  shared.blocked.clear();
  reports = () => other.host;
  assert.deepEqual(await detail(),unchanged);
  reports = () => { throw Error("PRIVATE_SOURCE"); };
  assert.deepEqual(await detail(),unchanged);
  reports = () => shared.host;
  assert.deepEqual((await detail()).impacts,impacts);
  shared.controls.after = () => { f.controls.access = false; };
  assert.equal(await detail(),undefined);
});

test("#282 an existing PR link retains verified facts after merge only for authorised history readers", async t => {
  const f = historyFixture(t);
  const { repo,repoId,pr:number,sourceId,head:sourceRevision } = f.target;
  const pull: WorkFact = { type:"pr",number,sourceId,sourceRevision,title:"Road network",
    factoryIssue:f.watch.origin.issue.number,assignment:[],since:null };
  const sources: QueueSources = {
    read:async (_,r) => r === repo && !pull.terminal ? [pull] : [],
    historical:async () => pull,
    contributions:async () => ({ sources:[{ repo,repoId,type:"pr",number,sourceId,sourceRevision,
      title:pull.title,terminal:pull.terminal }],incomplete:false }),
  };
  const serve = createHandler(() => loadConfig(f.path),undefined,undefined,sources);
  async function work(query = "", login = "auditor", status = 200) {
    const res = await serve(new Request("https://factory.example.org/workspace/work" + query,
      { headers:{ "x-forwarded-user":login } }));
    assert.equal(res.status,status);
    assert.equal(res.headers.get("cache-control"),"no-store");
    return res.json();
  }
  await f.poll();
  const [item] = (await work()).items;
  assert.equal(item.evidence.history.reviews[0].state,"current");
  const query = "?ref=" + item.contexts[0].ref;
  await f.land();
  pull.terminal = "merged";
  assert.deepEqual((await work()).items,[]);
  const old = (await work(query)).selection.item;
  assert.equal(old.group,"history");
  assert.equal(old.evidence.history.landed.commit,f.merge.commit);
  assert.equal(old.evidence.merge,f.watch.merge);
  assert.deepEqual(old.actions,["github"]);
  assert.doesNotMatch(JSON.stringify(old),/PRIVATE|REVIEWER-1|nodeId|dismissal_message/);
  await work(query,"partial",404);
  pull.sourceRevision = "f".repeat(40);
  assert.equal((await work(query)).selection.item.evidence,undefined);
  pull.sourceRevision = sourceRevision;
  pull.terminal = "closed";
  assert.equal((await work(query)).selection.item.evidence,undefined);
  pull.terminal = "merged";
  f.watch.history!.readers = ["owner"];
  f.write();
  assert.equal((await work(query)).selection.item.evidence,undefined);
  assert.ok((await work(query,"owner")).selection.item.evidence.history);
});
