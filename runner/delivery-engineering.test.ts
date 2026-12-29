import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { pollOriginalChecks } from "./check-collector.ts";
import { deliveryEngineeringFixture } from "./delivery-engineering-fixture.ts";
import { deliveryEngineering, type DeliveryEngineering } from "./delivery-engineering.ts";
import { historyFixture } from "./pr-history-fixture.ts";

type Fixture = Awaited<ReturnType<typeof deliveryEngineeringFixture>>;
const read = (f:Fixture) => deliveryEngineering(f.cfg,f.scope,f.item,f.head)!;
const get = (p:DeliveryEngineering,code:string) => p.rows.find(r => r.code === code)!;
const matrix = (p:DeliveryEngineering) => p.rows.filter(r => r.subject.name.startsWith("Checks (Java"));

test("#285 supervised chain from the witnessed specification through acceptance, tested merge and actual merge", async t => {
  const f = await deliveryEngineeringFixture(t);
  const before = () => readFileSync(join(f.cfg.dataDir,"action-position"),"utf8"), at = before();
  const open = read(f);
  assert.equal(open.synthetic,true);
  assert.equal(open.handover,true);
  assert.equal(open.fossRevision,"FOSS:1");
  assert.equal(open.specification,f.change.origin.specification.commit);
  assert.equal(open.policy,f.change.origin.policy);
  assert.equal(get(open,"handover").fact?.record,f.change.origin.receipt);
  assert.deepEqual(open.evidence,f.view());
  assert.deepEqual(open.evidence.history!.attempts.map(a => a.result),["built","accepted"]);
  assert.equal(get(open,"acceptance").fact?.result,"passed");
  assert.equal(get(open,"approval").fact?.result,"passed");
  assert.equal(get(open,"merge").fact,undefined);
  assert.ok(open.rows.every(r => r.subject.revision === f.head && r.subject.delivery === f.scope.plan.id));
  assert.equal(matrix(open).length,2);
  assert.ok(matrix(open).every(r => r.fact?.result === "passed"));
  assert.ok(open.evidence.checks.filter(c => c.kind === "check").every(c => c.revision === f.watch.merge));
  assert.equal(open.current(),true);
  assert.equal(before(),at);
  assert.equal(await f.land(),"ready");
  assert.equal(open.current(),false);
  const landed = read(f);
  assert.notEqual(landed.pin,open.pin);
  assert.equal(get(landed,"merge").fact?.result,"merged");
  assert.equal(landed.evidence.history?.landed?.commit,f.merge.commit);
  assert.notEqual(f.merge.commit,f.watch.merge);
  assert.ok(landed.rows.every(r => r.fact));
  assert.deepEqual(matrix(landed).map(r => r.fact?.record),matrix(open).map(r => r.fact?.record));
  assert.deepEqual(landed.evidence.gates,{ merge:false,release:false });
  assert.equal(landed.evidence.tested,false);
  assert.doesNotMatch(JSON.stringify(landed),/PRIVATE|nodeId|REVIEWER-1|session|Bearer/);
  unlinkSync(f.file);
  assert.equal(await pollOriginalChecks(f.cfg),"unavailable");
  assert.equal(landed.current(),false);
  const unavailable = read(f);
  assert.equal(unavailable.evidence.history?.landed?.commit,f.merge.commit);
  assert.ok(unavailable.rows.every(r => !r.fact));
  await f.poll();
  assert.equal(read(f).pin,landed.pin);
});

test("#285 approval withdrawal and a new head preserve permitted history without reusing earlier passes", async t => {
  const f = await deliveryEngineeringFixture(t);
  const first = read(f);
  f.reviews.dismiss(f.reviews.reviews[0]);
  await f.poll();
  assert.equal(first.current(),false);
  const dismissed = read(f);
  assert.equal(get(dismissed,"approval").fact,undefined);
  assert.equal(get(dismissed,"approval").raw,"dismissed");
  assert.equal(get(dismissed,"acceptance").fact?.result,"passed");
  assert.deepEqual(first.rows.map(r => r.code),dismissed.rows.map(r => r.code));
  f.reviews.pull.head.sha = "f".repeat(40);
  await f.poll();
  const moved = read(f);
  assert.equal(moved.evidence.history?.currentHead,f.reviews.pull.head.sha);
  assert.equal(moved.evidence.history?.revisions[0].head,f.head);
  assert.ok(moved.rows.every(r => !r.fact));
  assert.equal(deliveryEngineering(f.cfg,f.scope,f.item,f.reviews.pull.head.sha),undefined);
});

test("#285 a new CI attempt cannot borrow a previous pass when the PR closes", async t => {
  const f = await deliveryEngineeringFixture(t);
  const first = read(f);
  f.ci.run.run_attempt++;
  assert.equal(await f.poll(),"unavailable");
  const missing = read(f);
  assert.deepEqual(matrix(missing).map(r => r.code),matrix(first).map(r => r.code));
  assert.ok(matrix(missing).every(r => !r.fact && r.observedAt));
  await f.land();
  assert.ok(matrix(read(f)).every(r => !r.fact));
});

test("#285 exact subject, assessment, repository membership and retained grants are required throughout a read", async t => {
  const f = await deliveryEngineeringFixture(t);
  const { cfg,scope,item,head } = f;
  for (const patch of [{ repo:"off-demo/engine" },{ repoId:"OFF-ENGINE" },{ sourceId:"other" },{ number:13 }])
    assert.equal(deliveryEngineering(cfg,scope,{ ...item,...patch },head),undefined);
  for (const patch of [{ login:"partial" },{ login:"stranger" },{ project:"other" },{ generation:"previous" },
      { revision:"stale" },{ plan:{ ...scope.plan,revision:scope.plan.revision+1 } }])
    assert.equal(deliveryEngineering(cfg,{ ...scope,...patch },item,head),undefined);
  const authorised = read(f);
  assert.equal(authorised.grant("partial"),false);
  assert.equal(authorised.grant("owner"),true);
  f.watch.history!.readers = ["owner"];
  f.write();
  assert.equal(authorised.current(),false);
  assert.equal(authorised.grant("auditor"),false);
  assert.equal(read(f),undefined);
  f.watch.history!.readers.push("auditor");
  f.write();
  const restored = read(f);
  unlinkSync(join(cfg.dataDir,"agent-limits",f.history()!.attempts.at(-1)!.session,"session.json"));
  assert.equal(restored.current(),false);
  assert.equal(restored.grant("owner"),false);
  assert.equal(read(f),undefined);
});

test("#285 an unwitnessed origin or recording cannot attest a supervised handover", async t => {
  for (const route of ["recording","supervised"] as const) {
    const f = historyFixture(t,"v1.0.0",row => { row.first.context.change.origin.route = route; });
    assert.equal(await f.poll(),"ready");
    const { project,generation } = f.change.origin;
    const plan = deliveryStore(f.cfg.dataDir,project,generation).detail(f.change.delivery!.id)!;
    const scope = { project,generation,plan,login:"auditor",revision:activeWorkspace(f.cfg).revision };
    const result = deliveryEngineering(f.cfg,scope,f.change.pr,f.target.head)!;
    assert.equal(result.evidence.route,route);
    assert.equal(result.handover,false);
    assert.equal(result.fossRevision,undefined);
    assert.ok(result.rows.every(r => !r.fact));
    f.watch.origin.route = "legacy";
    f.write();
    assert.equal(deliveryEngineering(f.cfg,scope,f.change.pr,f.target.head),undefined);
  }
});
