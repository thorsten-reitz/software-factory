import assert from "node:assert/strict";
import { readdirSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { test,type TestContext } from "node:test";
import { scenarioFixture } from "../admin/workspace-scenario-fixture.ts";
import { specialistFixture } from "../admin/workspace-specialist-fixture.ts";
import { historyStatus,witnessPath } from "./action-history.ts";
import { engineeringDecision } from "./engineering-gates.ts";
import { specialistHost } from "./review-assessments.ts";
import { roadImport } from "./review-findings-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";

const security = "security-data-protection";
const clear = { kind:"assess",judgement:"clear",text:"Support access is limited to seven days." };

function fixture(t:TestContext) {
  const data = specialistFixture(t);
  const { shared,specialists } = data;
  const target = shared.target;
  const id = shared.read("owner")!.findings[0].id;
  const read = (login = "owner") => specialists.read(login,target,id)?.detail;
  const topic = () => read()!.topics.find(r => r.perspective === security)!;
  const send = (login:string,action:object,version = read(login)!.version) =>
    specialists.submit(login,target,id,{ version,perspective:security,...action });
  const facts = () => specialists.facts("owner",target,id,"merge")?.[0];
  return { ...data,id,target,read,topic,send,facts };
}

test("#218 only current independent assessments contribute monitored references, retaining dissent and withdrawals",t => {
  const { cfg,f,specialists,id,target,read,send,facts,topic } = fixture(t);
  const gate = () => engineeringDecision(f.first.host,"merge");
  const before = gate();
  assert.equal(before?.coverage,"enforced");
  assert.equal(before.outcome,"hold");
  assert.equal(facts()?.state,"outstanding");
  assert.equal(facts()?.reference,undefined);
  assert.deepEqual(specialists.facts("owner",target,id,"release"),[]);
  const first = send("owner",clear);
  assert.equal(first.status,200);
  const proof = facts()!;
  assert.equal(proof.coverage,"observation-only");
  assert.match(proof.reference!,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(proof),/Support access/);
  const concern = send("contributor",{kind:"assess",judgement:"concern",text:"Check the access list."});
  assert.equal(concern.status,200);
  assert.equal(facts()!.reference,undefined);
  const disputed = topic();
  assert.deepEqual([disputed.state,disputed.due],["disputed",["contributor"]]);
  const withdraw = { kind:"withdraw",reply:concern.id,text:"I have checked the access list." };
  assert.equal(send("owner",withdraw).status,403);
  const version = read("contributor")!.version;
  const result = send("contributor",withdraw,version);
  assert.equal(result.status,200);
  assert.deepEqual(send("contributor",withdraw,version),{...result,replayed:true});
  assert.equal(facts()!.reference,proof.reference);
  assert.equal(send("owner",{kind:"assess",judgement:"changes",text:"Remove the extra field."}).status,200);
  assert.equal(facts()!.state,"disputed");
  assert.equal(send("owner",{kind:"assess",judgement:"unable",text:"The data owner must clarify."}).status,200);
  assert.equal(facts()!.state,"outstanding");
  assert.equal(facts()!.reference,undefined);
  const events = topic().events;
  assert.deepEqual(events.map(e => e.status),["superseded","withdrawn","current","superseded","current"]);
  assert.deepEqual(gate(),before);
  for (const dir of [join(cfg.dataDir,"action-events"),witnessPath(cfg)]) {
    const files = readdirSync(dir).filter(name => name.endsWith(".json"));
    assert.ok(files.length >= events.length);
    for (const file of files) assert.doesNotMatch(readFileSync(join(dir,file),"utf8"),/Support access|access list|extra field/);
  }
});

test("#218 directory, access and policy changes invalidate a form and cannot turn an optional opinion into a rule",t => {
  const { directory,shared,id,target,read,send,specialists,topic,facts } = fixture(t);
  const rule = directory[security];
  const old = read()!;
  assert.equal(send("owner",clear,old.version).status,200);
  rule.reviewers = ["contributor","author","auditor","partial"];
  assert.equal(send("owner",clear,old.version).status,403);
  const revoked = topic();
  assert.deepEqual(revoked.reviewers,["contributor"]);
  assert.equal(revoked.events[0].status,"stale");
  assert.equal(facts()!.reference,undefined);
  const current = read("contributor")!;
  shared.access.version = "new grant";
  assert.equal(send("contributor",clear,current.version).status,412);
  assert.equal(send("contributor",clear).status,200);
  assert.equal(facts()?.state,"confirmed");
  shared.access.version = "replacement grant";
  assert.equal(facts()?.reference,undefined);
  assert.equal(send("contributor",clear).status,200);
  const prior = rule.binding;
  rule.binding = "invalid";
  assert.equal(topic().state,"unavailable");
  assert.ok(!facts()?.reference);
  rule.binding = prior;
  rule.measure = { id:"other",revision:1 };
  assert.ok(!facts()?.reference);
  shared.mapping.rules = [];
  assert.equal(topic().required,false);
  assert.deepEqual(specialists.facts("owner",target,id,"merge"),[]);
  assert.equal(topic().state,"unavailable");
  delete rule.measure;
  assert.equal(topic().state,"optional");
  assert.deepEqual(topic().events,[]);
});

test("#218 the recipient needs matching access to linked observations, even on a PR both people can open",t => {
  const { cfg,shared,read,topic,send } = fixture(t);
  const before = historyStatus(cfg);
  const request = { kind:"investigate",to:"contributor",text:"Check who reads the warnings." };
  const { sources } = shared.host;
  let denied = true;
  shared.host.sources = (login,target) => {
    const base = sources(login,target);
    return { ...base,current:row => {
      const live = base.current(row);
      if (denied && login === "contributor" && row.id === "proposed-run") return live && { ...live,access:false };
      return live;
    } };
  };
  assert.equal(topic().reviewers.includes("contributor"),false);
  assert.equal(send("owner",request).status,403);
  assert.deepEqual(historyStatus(cfg),before);
  denied = false;
  const question = send("owner",request);
  assert.equal(question.status,200);
  assert.equal(send("owner",request).replayed,true);
  assert.equal(read("contributor")!.topics[0].events.length,1);
  denied = true;
  assert.doesNotMatch(JSON.stringify(read("contributor")),/who reads/);
  assert.equal(topic().events[0].status,"stale");
});

test("#218 an obsolete original, replaced PR or changed registration cannot release a previously confirmed fact",t => {
  const { f,send,read,facts,shared,target,id,specialists } = fixture(t);
  assert.equal(send("owner",clear).status,200);
  assert.ok(facts()?.reference);
  shared.blocked.add("effects");
  assert.equal(facts()?.reference,undefined);
  assert.doesNotMatch(JSON.stringify(read()),/Support access is limited/);
  shared.blocked.clear();
  const old = read()!.version;
  const original = f.originals.get("tests");
  f.hidden.add(fingerprint(original));
  assert.equal(read(),undefined);
  assert.ok(!facts()?.reference);
  assert.equal(send("owner",clear,old).status,404);
  f.hidden.clear();
  f.first.rerun("tests","success");
  assert.equal(facts()?.reference,undefined);
  assert.notEqual(send("owner",clear,old).status,200);
  f.advance();
  assert.equal(specialists.read("owner",target,id),undefined);
});

test("#218 independent acceptance scenarios are linked privately and cannot cast a human vote",t => {
  const { f,shared,sources } = scenarioFixture(t);
  const service = specialistHost({ source:f.source,review:shared.host,
    scenarios:sources.scenarios!(f.pr.repo,f.pr.number),directory:() => ({ binding:shared.scope.binding,
      reviewers:["owner"],authors:["author"],independent:true,transition:"release",qualification:"Road imports" }) });
  const id = shared.read("owner")!.findings[0].id;
  const read = () => service.read("owner",shared.target,id)!.detail!;
  const form = read();
  const topic = form.topics.find(t => t.perspective === "product-delivery-domain")!;
  assert.equal(topic.scenario,true);
  assert.deepEqual(topic.events,[]);
  assert.equal(topic.canAssess,true);
  const decision = { ...clear,version:form.version,perspective:topic.perspective,judgement:"changes",text:"Check bridge crossings." };
  assert.equal(service.submit("owner",shared.target,id,decision).status,200);
  assert.match(JSON.stringify(read()),/Check bridge crossings/);
  shared.blocked.add("expected");
  assert.doesNotMatch(JSON.stringify(read()),/Check bridge crossings/);
  assert.deepEqual(service.facts("owner",shared.target,id,"release"),[]);
});

test("#218 a report without an original cannot support a decision, then the reviewer can retry on fresh evidence",t => {
  const { shared,target,specialists,cfg,f } = fixture(t);
  const finding = roadImport();
  finding.perspectives = [security];
  assert.equal(shared.publish("no-proof",{findings:[finding]}).save(),"recorded");
  const id = shared.read("owner")!.findings.find(r => r.key === finding.key)!.id;
  const form = () => specialists.read("owner",target,id)!.detail!;
  const submit = (version:string) => specialists.submit("owner",target,id,{ ...clear,version,perspective:security });
  const before = historyStatus(cfg);
  const missing = form();
  assert.equal(missing.topics[0].state,"unavailable");
  assert.equal(missing.topics[0].canAssess,false);
  assert.equal(submit(missing.version).status,412);
  assert.deepEqual(historyStatus(cfg),before);
  const original = f.originals.get("tests");
  assert.ok(original && typeof original !== "string");
  const evidence = [{ control:"tests",revision:f.pr.head,reference:fingerprint(original) }];
  assert.equal(shared.publish("with-proof",{producer:"verifier",findings:[{ ...finding,evidence }]}).save(),"recorded");
  assert.equal(submit(missing.version).status,412);
  const current = form();
  assert.equal(current.topics[0].state,"outstanding");
  assert.equal(submit(current.version).status,200);
  assert.equal(form().topics[0].state,"confirmed");
});
