import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { scenarioFixture } from "../admin/workspace-scenario-fixture.ts";
import { historyStatus } from "./action-history.ts";
import { roadImport } from "./review-findings-fixture.ts";
import { readScenario } from "./review-scenario.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sourceRef,type ProvenanceRecord } from "./security-provenance.ts";

function fixture(t:TestContext,lang:"en"|"de"="en") {
  const state = scenarioFixture(t,lang);
  const { sources,f,shared,registration } = state;
  const guide = sources.scenarios!(f.pr.repo,f.pr.number)!;
  const finding = shared.read("owner")!.findings[0];
  const open = (login = "owner",target = shared.target,row = finding) =>
    readScenario(shared.host,guide,login,target,row);

  // Re-pin a new, internally consistent source so malformed examples must
  // fail their own checks, not just the immutable content fingerprint.
  function replace(key:"input"|"expected"|"previous"|"proposed",value:unknown,edit:Partial<ProvenanceRecord> = {}) {
    const id = registration[key].id;
    const row = { ...shared.registry.get(id)!,fingerprint:fingerprint(value),...edit };
    shared.registry.set(id,row);
    shared.originals.set(id,value);
    registration[key] = sourceRef(row);
  }
  return { ...state,guide,finding,open,replace };
}

test("#216 compare records by ID against the independent answer, keeping captures and review history separate",t => {
  const { cfg,f,finding,registration,open,replace,proposed } = fixture(t);
  const before = historyStatus(cfg);
  const { scenario,binding,evidence } = open()!;
  assert.deepEqual(finding.perspectives.sort(),["product-delivery-domain","ui-ux"]);
  assert.deepEqual([scenario.id,scenario.criterion],[registration.scenario,registration.criterion]);
  assert.deepEqual(scenario.versions,{input:"sample-1",expected:"spec-1",previous:f.pr.base,proposed:f.pr.head});
  assert.deepEqual(scenario.rows.map(r => [r.id,r.counterexample,r.changed,r.mismatch]),[
    ["connected",false,false,false],["disconnected",true,true,false],["bridge",true,true,true],
  ]);
  const bridge = scenario.rows[2];
  assert.deepEqual([bridge.previous,bridge.expected,bridge.proposed],["Valid","Valid","Gap warning"]);
  assert.match(bridge.why,/different heights/);
  assert.ok(evidence.length >= 5 && evidence.every(ref => /^[0-9a-f]{64}$/.test(ref)));
  assert.doesNotMatch(JSON.stringify(scenario),/sourceId|recordDigest|authority|PRIVATE|hiddenCount|approval|password/);
  const other = open("contributor")!;
  assert.deepEqual(other.scenario,scenario);
  assert.notEqual(other.binding,binding);
  replace("proposed",{ ...proposed,rows:proposed.rows.toReversed() });
  assert.deepEqual(open()!.scenario.rows,scenario.rows);
  assert.notEqual(open()!.binding,binding);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#216 the registered example, criterion, original control and both revisions must be current",t => {
  const { f,shared,finding,open,registration,previous,proposed,replace } = fixture(t);
  assert.equal(open("partial"),undefined);
  assert.equal(open("owner",{ ...shared.target,generation:"expired" }),undefined);
  assert.equal(open("owner",shared.target,{ ...finding,stale:true }),undefined);
  const original = structuredClone(registration);
  for (const edit of [{scenario:"other"},{criterion:"AC-99"},{control:"ci"},{subject:{...registration.subject,pr:99}}]) {
    Object.assign(registration,edit);
    assert.equal(open(),undefined);
    Object.assign(registration,original);
  }
  replace("previous",{ ...previous,revision:f.pr.head });
  assert.equal(open(),undefined);
  replace("previous",previous);
  replace("proposed",{ ...proposed,revision:f.pr.base });
  assert.equal(open(),undefined);
  replace("proposed",proposed);
  assert.ok(open());
  f.controls.denied.add("acceptance");
  assert.equal(open(),undefined);
});

test("#216 no partial, forged or executable comparison and no pass when the verified check failed",t => {
  const { open,replace,expected,proposed } = fixture(t);
  const row = proposed.rows[0];
  for (const rows of [proposed.rows.slice(0,2),[row,row,row],[row,...proposed.rows],
    [row,proposed.rows[1],{ ...row,id:"unrelated" }],
    [row,proposed.rows[1],{ ...proposed.rows[2],result:"Valid" }]]) {
    replace("proposed",{ ...proposed,rows });
    assert.equal(open(),undefined);
  }
  replace("proposed",proposed);
  for (const edit of [{ input:"0".repeat(64) },{ steps:[] },{ extra:"hidden" },{ goal:"<iframe>" },
    { goal:"https://private.example" },{ goal:"GH_TOKEN=PRIVATE_KEY" },{ path:"run\nthis" },
    { path:"a".repeat(301) },{ ux:{ ...expected.ux,error:"" } }]) {
    replace("expected",{ ...expected,...edit });
    assert.equal(open(),undefined);
  }
  replace("expected",expected);
  assert.ok(open());
  replace("expected",expected,{ authority:"builder" });
  assert.equal(open(),undefined);
});

test("#216 inherited restrictions and revocation during a read withhold the whole scenario",t => {
  const { open,replace,guide,shared,proposed,registration } = fixture(t,"de");
  assert.match(open()!.scenario.goal,/Straßen/);
  const read = guide.read;
  for (const id of ["input","expected","previous","proposed","acceptance"]) {
    guide.read = ref => {
      if (ref.id === registration.proposed.id) shared.blocked.add(id);
      return read(ref);
    };
    assert.equal(open(),undefined);
    shared.blocked.clear();
  }
  guide.read = read;
  const extra = { ...shared.registry.get("input")!,id:"ancestor" };
  shared.registry.set(extra.id,extra);
  replace("proposed",proposed,{ inputs:[registration.input,sourceRef(extra)] });
  assert.ok(open());
  shared.blocked.add(extra.id);
  assert.equal(open(),undefined);
  shared.blocked.clear();
  const live = shared.host.sources;
  shared.host.sources = (login,target) => ({
    ...live(login,target),
    current:r => ({ ...r,access:true,flags:r.id === extra.id ? {obligations:["isolated"]} : undefined }),
  });
  assert.equal(open(),undefined);
  shared.host.sources = live;
  guide.read = ref => ref.id === "previous" ? { ...proposed,revision:registration.subject.base } : read(ref);
  assert.equal(open(),undefined);
  guide.read = ref => {
    if (ref.id !== "proposed") return read(ref);
    const altered = { ...proposed,rows:proposed.rows.toReversed() };
    ref.fingerprint = fingerprint(altered);
    return altered;
  };
  assert.equal(open(),undefined);
  guide.read = () => { throw Error("private failure"); };
  assert.equal(open(),undefined);
});

test("#216 a combined response cannot retain a sibling finding revoked by the scenario provider",t => {
  const { shared,guide,finding } = fixture(t);
  assert.equal(shared.publish("sibling",{attempt:"other-build",findings:[{ ...roadImport(),key:"sibling" }]}).save(),"recorded");
  const review = shared.read("owner")!;
  const open = () => readScenario(shared.host,guide,"owner",shared.target,finding,review);
  assert.ok(open());
  const read = guide.read;
  guide.read = ref => { shared.blocked.add("sibling"); return read(ref); };
  assert.equal(open(),undefined);
  assert.equal(shared.read("owner")!.findings.length,1);
});

test("#216 current source handlers must confirm synthetic data, independent authorship and every obligation",t => {
  const { open,replace,proposed,expected,shared,registration } = fixture(t);
  // A registered capture service can differ from the check producer.
  replace("proposed",proposed,{authority:"capture-service"});
  assert.ok(open());
  replace("expected",expected,{authority:"capture-service"});
  assert.equal(open(),undefined);
  replace("expected",expected,{authority:"planner"});
  const record = shared.registry.get("previous")!;
  const live = shared.host.sources;
  for (const flags of [{categories:["customer" as const]},{destinations:["other"]},{audiences:[]},
    {deploymentRules:["isolated"]},{obligations:["no-storage"]}]) {
    shared.host.sources = (login,target) => ({ ...live(login,target),
      current:r => ({...r,access:true,flags:r.id === record.id ? flags : undefined}) });
    assert.equal(open(),undefined);
  }
  shared.host.sources = live;
  registration.previous.revision = "revision with spaces";
  assert.equal(open(),undefined);
});
