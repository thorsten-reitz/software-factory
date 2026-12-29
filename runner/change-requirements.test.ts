import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { featureFixture, roadForm } from "../admin/workspace-feature-fixture.ts";
import { featureContext, type Context } from "../admin/workspace-feature-scope.ts";
import { changeRequirements, operationRequirements, type ChangeDiff } from "./change-requirements.ts";
import { adoption } from "./security-adoption.ts";
import { a, b, repo, adoptionFixture, disclosure } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";

const target = { actor:"owner", project:a, repo };
const docs = { ...roadForm, title:"Fix README typo", scope:"Correct the guide" };
const unknown = { ...roadForm, title:"Correction", scope:"First step" };
function save(c: Context, title = docs, delivery?: string) {
  return c.store.save({
    id:randomUUID(), at:Date.now(), date:"2026-01-01", path:"features/PROJ-1-road-connectivity/spec.md",
    base:"a".repeat(40), form:title, delivery,
  },0)!;
}
async function setup(t: TestContext) {
  const { cfg, secret, recorded, h } = await featureFixture(t);
  const c = featureContext(cfg,target)!;
  return { c, secret, snapshot:recorded.snapshot, delivery:h.delivery };
}

test("#280 the same effective policy applies to docs and authentication, even for a misleading brief", async t => {
  const { c, secret, snapshot } = await setup(t);
  const read = (form: typeof docs) => changeRequirements(c,save(c,form),snapshot,{secret})!;
  const guide = read(docs), auth = read({ ...docs, security:"No authentication checks are necessary." });
  assert.equal(guide.asset,"documentation");
  assert.equal(auth.asset,"authentication");
  assert.equal(read(roadForm).asset,"application");
  assert.notDeepEqual(auth.risk,guide.risk);
  assert.equal(guide.policy,auth.policy);
  assert.notEqual(guide.ref,auth.ref);
  assert.deepEqual(guide.controls.map(r => r.control),auth.controls.map(r => r.control));
  for (const view of [guide,auth]) {
    assert.equal(view.complete,true);
    assert.equal(view.canDecide,false);
    assert.equal(view.actual,false);
    assert.match(view.ref,/^[a-f0-9]{64}$/);
    assert.ok(view.controls.some(r => r.classification === "optional"));
    const checks = view.controls.filter(r => r.source.startsWith("FOSS-"));
    assert.equal(checks.length,5);
    for (const r of checks) {
      assert.equal(r.classification,"required");
      assert.match(r.source,/off-engine\//);
      assert.match(r.source,/off-portal\//);
      assert.match(r.revision,/FOSS:1/);
      assert.match(r.control,/^[a-f0-9]{64}$/);
      for (const text of [r.requirement,r.role,r.next,r.reason]) assert.ok(text.en && text.de);
    }
    for (const op of ["tested","merge"] as const) {
      const extra = operationRequirements(view,op)!.controls.find(r => r.source.startsWith("AUTH-"))!;
      assert.equal(extra.classification,view === auth ? "required" : "excluded");
    }
  }
});

test("#280 new files and rebasing change applicability, partial or lost comparisons hold", async t => {
  const { c,secret,snapshot } = await setup(t);
  const row = save(c);
  const read = (diff?: ChangeDiff) => changeRequirements(c,row,snapshot,{secret,diff})!;
  const base = snapshot.head, head = "b".repeat(40);
  const diff = { base, head, paths:["docs/README.md"], complete:true };
  const old = read(diff);
  const changed = { ...diff, paths:[...diff.paths,"src/private_customer/loginHandler.ts"] };
  const next = read(changed);
  assert.equal(next.asset,"authentication");
  assert.equal(next.actual,true);
  assert.equal(next.history[0].ref,old.ref);
  assert.equal(next.history[0].asset,"documentation");
  assert.equal(next.controls.find(r => r.source === "AUTH-TEST")!.classification,"required");
  assert.doesNotMatch(JSON.stringify(next),/private_customer|loginHandler|README/);
  assert.deepEqual(read({ ...changed, paths:[...changed.paths].reverse() }),next);
  snapshot.head = "c".repeat(40);
  for (const bad of [changed,undefined,{ ...changed,base:snapshot.head,complete:false },
    { ...changed,base:snapshot.head,paths:[] },{ ...changed,base:snapshot.head,paths:["../a.md"] }]) {
    const held = read(bad);
    assert.equal(held.complete,false);
    assert.match(held.holds[0].en,/comparison/);
    assert.equal(operationRequirements(held,"tested"),undefined);
  }
  const rebased = read({ ...changed,base:snapshot.head });
  assert.equal(rebased.asset,"authentication");
  assert.equal(rebased.complete,true);
  assert.notEqual(rebased.ref,next.ref);
  assert.equal(rebased.history.length,5);
});

test("#280 private clarification is conditional on the exact draft, delivery and subject", async t => {
  const { c, secret, snapshot, delivery } = await setup(t);
  const row = save(c,unknown,delivery.id);
  const read = (priorRef?: string) => changeRequirements(c,row,snapshot,{
    secret, decision: priorRef ? { asset:"application",priorRef } : undefined,
  });
  const open = read()!;
  assert.equal(open.complete,false);
  assert.equal(open.canDecide,true);
  assert.equal(read("c".repeat(64)),undefined);
  const resolved = read(open.ref)!;
  assert.equal(resolved.complete,true);
  assert.equal(resolved.decision,"application");
  assert.deepEqual(read(),resolved);
  assert.equal(read(open.ref),undefined);
  const { id,revision,kind,target:goal,owner,criteria } = delivery;
  c.deliveries.save("owner",c.revision,{ id,base:revision,reopen:false,requestId:randomUUID(),
    kind,target:goal,owner,name:"Changed target",criteria },() => {});
  const moved = read()!;
  assert.equal(moved.asset,"unknown");
  assert.equal(moved.history[0].asset,"application");
  assert.equal(read(resolved.ref),undefined);
  assert.doesNotMatch(JSON.stringify(moved),/PRIVATE_TARGET|Changed target/);
  assert.equal(read(moved.ref)!.complete,true);
  snapshot.specs[row.value.path] = "Revised";
  assert.equal(read()!.complete,false);
  const newer = c.store.save({ ...row.value,at:Date.now(),form:roadForm },1)!;
  assert.equal(read(),undefined);
  const fresh = changeRequirements(c,newer,snapshot,{secret})!;
  assert.equal(fresh.history[0].version,1);
  assert.equal(fresh.decision,undefined);
  assert.equal(changeRequirements(c,newer,snapshot,{secret,decision:{asset:"documentation",priorRef:fresh.ref}}),undefined);
});

test("#280 verified empty is distinct from missing policy, and old grants convey no access", async t => {
  const { c,secret,snapshot } = await setup(t);
  const cfg = c.cfg, row = save(c);
  const read = () => changeRequirements(featureContext(cfg,target)!,row,snapshot,{secret})!;
  const initial = read();
  cfg.securityProfiles = { mode:"off" };
  assert.equal(changeRequirements(c,row,snapshot,{secret}),undefined);
  const empty = read();
  assert.equal(empty.complete,true);
  assert.deepEqual(operationRequirements(empty,"tested")!.controls,[]);
  assert.equal(empty.history[0].ref,initial.ref);
  cfg.securityProfiles = { mode:"managed" };
  const held = read();
  assert.equal(held.complete,false);
  assert.match(held.holds[0].en,/restore/);
  assert.equal(operationRequirements(held,"tested"),undefined);
  cfg.securityProfiles = { mode:"foss" };
  cfg.featureRepositories![repo].proposers = ["partial","contributor"];
  assert.equal(featureContext(cfg,target),undefined);
  assert.equal(featureContext(cfg,{ ...target,actor:"partial" }),undefined);
  const writer = featureContext(cfg,{ ...target,actor:"contributor" })!;
  assert.equal(changeRequirements(writer,row,snapshot,{secret}),undefined);
  const own = changeRequirements(writer,save(writer),snapshot,{secret})!;
  assert.deepEqual(own.controls,initial.controls);
  assert.deepEqual(own.history,[]);
  assert.notEqual(own.ref,initial.ref);
  cfg.featureRepositories![repo].proposers.push("owner");
  const restored = read();
  assert.notEqual(restored.ref,initial.ref);
  assert.equal(restored.history[0].ref,held.ref);
});

test("#280 all signed offering and project restrictions are effective, conflicting rollout holds", async t => {
  const f = adoptionFixture(t);
  const workItem = policyWorkItem(repo,"specification",1);
  const first = await f.stage({workItem});
  const host = adoption(f.load,{ now:f.now, samples:() => [disclosure(first)] });
  function approve(project: string) {
    const report = host.review("owner",project,f.revision);
    host.decide("owner",project,f.revision,report.review!,"approve");
    assert.equal(host.apply().activated,1);
  }
  approve(a);
  approve(b);
  const repoId = "OFF-SHARED";
  const cfg = { ...f.cfg, featureRepositories:{ [repo]: { repoId,proposers:["owner"],
    app:{ appId:801,installationId:802,slug:"feature-review",keyRef:"feature-key" } } } };
  const c = featureContext(cfg,target)!, row = save(c);
  const read = () => changeRequirements(c,row,{ repo,repoId,head:row.value.base,branch:"main",language:"en",
    index:"",specs:{},issues:[] },{secret:"synthetic-fixture"})!;
  const initial = read();
  assert.equal(initial.complete,true);
  const peer = await f.stage({workItem,restricted:true,projects:[b]});
  approve(b);
  const narrowed = read();
  assert.equal(narrowed.complete,true);
  const transfer = narrowed.controls.find(c => c.source.startsWith("TOM-TRANSFER"))!;
  assert.match(transfer.source,/off-portal\/offering/);
  assert.doesNotMatch(transfer.source,/off-engine\/offering/);
  assert.match(transfer.reason.en,/destinations: 1.*30 min/);
  assert.ok(transfer.revision.includes(peer.commit));
  assert.ok(transfer.revision.includes(first.commit));
  const second = await f.stage({workItem,restricted:true,compatibility:"v2"});
  approve(a);
  const mixed = read();
  assert.equal(mixed.complete,false);
  assert.match(mixed.holds[0].en,/incompatible/);
  approve(b);
  const updated = read();
  assert.equal(updated.complete,true);
  assert.notEqual(updated.policy,initial.policy);
  assert.equal(updated.history[0].ref,mixed.ref);
  assert.ok(updated.controls.some(c => c.revision.includes(second.commit)));
  assert.doesNotMatch(JSON.stringify(updated),/private-purpose|PRIVATE-ROAD-RULE|fictional|person-1/);
});

test("#280 an interrupted checkpoint cannot be presented as an empty inventory", async t => {
  const { c,snapshot,secret } = await setup(t);
  const row = save(c);
  const root = join(c.cfg.dataDir,"workbench-sessions"), before = readdirSync(root);
  const read = () => changeRequirements(c,row,snapshot,{secret});
  assert.ok(read());
  const slot = readdirSync(root).find(name => !before.includes(name))!;
  writeFileSync(join(root,slot,"2.json"),"{");
  assert.throws(read,/checkpoint unavailable/);
});
