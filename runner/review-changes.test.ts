import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "./review-assessment-journal.ts";
import { compareChanges,snapshot,type Current,type Links } from "./review-changes.ts";
import type { ReviewView } from "./review-findings.ts";
import { roadImport } from "./review-findings-fixture.ts";

function comparison(links:Links = {}) {
  const perspective = "ui-ux";
  const repo = "off-demo/engine", pr = 44, head = "b".repeat(40), base = "a".repeat(40);
  const subject = { repo,pr,head,base,repoId:"repo",sourceId:"pull" };
  const target = { project:"off",generation:"one",revision:"r1",subject };
  const { key,evidence,result,...account } = roadImport();
  const view:ReviewView = { repo,pr,head,base,format:"factory-review-view/v1",applicability:[],synthetic:true,
    route:"recording",findings:[{ key,id:"old",head,base,perspectives:account.perspectives,stale:false,conflict:false,
      accounts:[{...account,source:"report-1",reported:result,phase:"build",producer:"builder",attempt:"b1",
        observedAt:1,evidenceState:"verified",evidence:[{id:"proof",state:"verified",result:"success",
          kind:"check",control:"tests",route:"recording",synthetic:true,revision:head}]}] }] };
  const before = view.findings[0];
  const attachments = Object.values(links).filter(value => typeof value === "string");
  const scope = { target,finding:before.id,policyRevision:"v1",issue:12,route:view.route,qualification:"UI",
    independent:true,mandate:"mandate",sources:["report-1"],originals:["proof"],attachments };
  const assessment:Entry = { id:"a",at:1,kind:"assess",actor:"owner",grant:"grant",request:"request",
    judgement:"clear",text:"Checked warning.",scope,perspective,baseline:{policy:"ui-policy",rows:[snapshot(before,links)]} };
  const entries = [assessment];
  before.stale = true;
  const after = structuredClone(before);
  after.id = "new";
  after.accounts[0].source = "report-2";
  after.head = view.head = "c".repeat(40);
  after.stale = false;
  after.accounts[0].evidence[0].revision = view.head;
  view.findings.push(after);
  const policy:Current = { perspective,policyRevision:"v1",required:false,policy:"ui-policy",tasks:new Map() };
  policy.tasks.set(after.id,{ canAssess:true,canRequest:true,state:"optional",required:false,
    events:[],links:{},attachments:[] });
  const task = policy.tasks.get(after.id)!;
  const read = (retained = false) => compareChanges(view,"owner",{entries,incomplete:false},[policy],() => retained)[0];
  return { entries,assessment,read,view,after,before,task };
}

test("#219 optional work stays quiet across equivalent checks, then names each substantive difference",() => {
  const { after,read } = comparison();
  const quiet = read();
  assert.equal(quiet.attention,false);
  assert.deepEqual(quiet.reasons,["head"]);
  assert.equal(quiet.rows[0].status,"unchanged");
  const account = after.accounts[0];
  account.files.push("package-lock.json");
  account.criteria = ["AC-4"];
  account.examples = ["bridge-crossing"];
  account.evidence[0].result = "failure";
  const changed = read().rows[0];
  assert.equal(changed.status,"changed");
  assert.equal(changed.renew,true);
  assert.deepEqual(changed.reasons,["criteria","dependency","evidence","examples","scope","shared"]);
});

test("#219 a second account on the same head cannot change which evidence was present at review",() => {
  const { view,before,read } = comparison();
  view.head = before.head;
  view.findings = [before];
  before.stale = false;
  const later = structuredClone(before.accounts[0]);
  later.criteria.push("AC-3");
  later.examples.push("missing-section");
  later.source = "another";
  before.accounts.push(later);
  const row = read().rows[0];
  assert.equal(row.before,row.after);
  assert.deepEqual(row.beforeAccounts,[0]);
  assert.equal(row.status,"changed");
  assert.ok(["criteria","examples","evidence"].every(r => row.reasons.includes(r)));
});

test("#219 prior scenario and measurement digests need a retained grant and cannot replace missing evidence",() => {
  const { assessment,task,read } = comparison({scenario:"earlier",measurements:"old-run"});
  assessment.judgement = "changes";
  task.links = { scenario:"new",measurements:"new-run" };
  assert.equal(read().baseline,"unavailable");
  assert.doesNotMatch(JSON.stringify(read()),/Checked warning|old-run|earlier/);
  const row = read(true).rows[0];
  assert.equal(row.status,"changed");
  assert.ok(row.reasons.includes("scenario") && row.reasons.includes("measurements"));
  assert.equal(row.open.length,1);
  task.links.incomplete = true;
  assert.equal(read(true).rows[0].status,"unverified");
  task.links = {};
  assert.equal(read(true).rows[0].status,"unverified");
});

test("#219 another reviewer cannot clear a concern and missing evidence or a vanished finding cannot resolve it",() => {
  const { entries,assessment,read,task,after,view } = comparison();
  assessment.judgement = "concern";
  const clear:Entry = { ...assessment,at:2,id:"second",actor:"peer",judgement:"clear",
    scope:{...assessment.scope,finding:after.id,sources:["report-2"],
      target:{...assessment.scope.target,subject:{...assessment.scope.target.subject,head:after.head}}},
    baseline:{policy:"ui-policy",rows:[snapshot(after,{})]} };
  entries.push(clear);
  task.events.push({...clear,status:"current"});
  assert.equal(read().rows[0].open[0].actor,"owner");
  const fresh:Entry = { ...clear,id:"third",at:3,actor:"owner" };
  entries.push(fresh);
  task.events.push({...fresh,status:"current"});
  assert.equal(read().rows[0].status,"resolved");
  assert.equal(read().attention,false);
  after.accounts[0].evidence[0].result = "failure";
  assert.notEqual(read().rows[0].status,"resolved");
  assert.equal(read().rows[0].open[0].actor,"owner");
  after.accounts[0].evidence[0].state = "missing";
  assert.equal(read().rows[0].status,"unverified");
  assert.equal(read().rows[0].open[0].actor,"owner");
  entries.splice(1);
  view.findings.pop();
  const removed = read().rows[0];
  assert.equal(removed.status,"unverified");
  assert.equal(removed.after,undefined);
  assert.equal(removed.open[0].kind,"concern");
});

test("#219 only independent matching acceptance can resolve an earlier failed report without a decision",() => {
  const { assessment,read,after,view } = comparison();
  assessment.baseline!.rows[0].failed = true;
  assert.notEqual(read().rows[0].status,"resolved");
  const verifier = structuredClone(after.accounts[0]);
  verifier.phase = "acceptance";
  verifier.source = "verifier";
  verifier.attempt = "a2";
  verifier.evidence = [{ id:"check",state:"verified",kind:"acceptance",result:"success",control:"accept",
    route:"recording",revision:view.head,synthetic:true }];
  after.accounts.push(verifier);
  assert.notEqual(read().rows[0].status,"resolved");
  verifier.producer = "independent";
  assert.equal(read().rows[0].status,"resolved");
  verifier.criteria = ["OTHER"];
  assert.notEqual(read().rows[0].status,"resolved");
});

test("#219 advice follows append order, the live decision status and withdrawal",() => {
  const { entries,assessment,read,before,view } = comparison();
  const ask:Entry = {...assessment,id:"q1",kind:"advice",actor:"peer",to:"owner",text:"First?"};
  entries.unshift(ask);
  entries.push({...ask,id:"q2",text:"Second?"});
  assert.deepEqual(read().rows[0].open.map(e => e.text),["Second?"]);
  view.head = before.head;
  view.findings = [before];
  before.stale = false;
  const withdrawn = { ...assessment,id:"w",at:2 };
  entries.push(withdrawn,{...assessment,id:"r",kind:"withdraw",reply:"w",at:3});
  assert.equal(read().baseline,"withdrawn");
  assert.deepEqual(read().rows[0].open.map(e => e.text),["First?","Second?"]);
  assert.equal(read().attention,true);
});
