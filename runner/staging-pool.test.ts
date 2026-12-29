import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fingerprint as pin } from "./security-action-storage.ts";
import { stagingSteps, type StagingCommand, type StagingProfile, type StagingStep, type StagingReceipt } from "./staging-contract.ts";
import { observedPool, type PoolRequest } from "./staging-pool-operations.ts";
import { poolFrame } from "./staging-pool.ts";
import { verifyReceipt } from "./staging-receipts.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import type { ImageSet } from "./supervised-compatibility.ts";

const canary = "RAW_OBSERVER_DIAGNOSTICS";
function components(set:ImageSet) {
  return Object.fromEntries(Object.entries(set).map(([role,component]) => [role,{
    id:component.digest, selected:component.digest, running:true, runningImage:component.digest, pickupImage:component.digest,
    labels:{"org.opencontainers.image.version":component.version, "org.opencontainers.image.revision":component.commit,
      "software-factory.report":component.protocol, unrelated:canary},
  }]));
}

// Two simulated pool endpoints. The writer may lie, time out or lose a
// response. Only the independent read model can establish a receipt.
function fixture(baseline = "v0.6.2") {
  const p:StagingProfile = {
    id:"east",revision:1,provider:"pool",project:"roads",target:"staging-east",repo:"off-demo/disposable",
    boundary:"isolated-east",fixture:"synthetic-roads",credential:"staging-east-key",policy:pin("policy"),
    baseline:imageFixture(baseline).reviewed,candidate:imageFixture().reviewed,requiredCI:["isolation"],
    maxCostCents:300,maxMinutes:15,storageMiB:1024,expiresAt:Date.now()+3600000,
  };
  const run = randomUUID(), owner = pin(run), uid = pin(["slot",run]);
  const make = (step:StagingStep):StagingCommand => ({step,profile:p,run,owner,id:pin([step,owner]),expiresAt:Date.now()+60000});
  const received:PoolRequest[] = [], effects:StagingStep[] = [];
  const completed = new Map<string,number>();
  const grant = {profile:pin(p),mode:"active"};
  const policy = { protocol:"factory-staging-pool/v1",profiles:[grant] };
  const pool = {
    lose:false,ignore:false,busy:false,phase:0,fenced:false,revoked:false,occupied:false,
    transform: (r:Record<string,unknown>) => r,
    async exchange(req:PoolRequest) {
      received.push(req);
      if (req.ifVersion) {
        assert.equal(req.ifVersion,pin(pool.phase));
        assert.equal(req.profile,grant.profile);
        assert.ok(!completed.has(req.id));
        if (pool.ignore) return {confirmed:true};
        pool.phase++;
        if (req.step === "provision") pool.occupied = true;
        if (req.step === "fence") pool.fenced = true;
        if (req.step === "revoke") pool.revoked = true;
        if (req.step === "remove") pool.occupied = false;
        completed.set(req.id,Date.now());
        effects.push(req.step);
        if (pool.lose) throw Error(canary);
        return {message:canary};
      }
      const upgraded = ["restart","observe","restore"].includes(req.step);
      return pool.transform({
        request:pin(req),observedAt:Date.now(),version:pin(pool.phase),status:pool.busy ? "pending" :
          completed.has(req.id) ? "confirmed" : "absent",
        target:p.target,boundary:p.boundary,repo:p.repo,policy:p.policy,credential:p.credential,fixture:p.fixture,
        deployment:"staging",synthetic:true,isolated:true,allowed:true,storageMiB:2048,estimatedCents:120,costCents:0,
        recovery:true,ci:[{name:"isolation",commit:p.candidate.runner.commit,result:"success",reference:pin("ci")}],
        slot:pool.occupied ? {owner,run,profile:pin(p),uid} : null,allocated:uid,
        fenced:pool.fenced,revoked:pool.revoked,inflight:0,removed:!pool.occupied,
        at:completed.get(req.id),reference:pin([req.step,req.id]),installed:components(upgraded ? p.candidate : p.baseline),
        staged:components(p.candidate),diagnostic:canary,held:true,drained:true,backup:pin("archive"),backupSequence:3,
        restored:pin("archive"),promoted:false,running:0,unknown:0,pruned:0,paused:true,denied:true,
        state:{queue:pin("q"),sessions:pin("s"),reservations:pin("r"),reports:pin("t"),approvals:pin("a"),
          grants:pin("g"),witness:pin("w"),legacyPickups:Number(req.step === "legacy"),protectedPickups:0,log:canary},
      });
    },
  };
  const adapter = () => observedPool({approvals:() => policy, exchange:pool.exchange});
  return {p,make,policy,pool,grant,effects,received,adapter};
}

for (const baseline of ["v0.6.0","v0.6.2"])
test("#287 pool reconciles lost replies and independently checks the round trip from "+baseline, async () => {
  const {adapter,make,pool,p,effects,received} = fixture(baseline);
  const {owner,run} = make("preflight");
  const plan = {profile:p,owner,run,scope:pin("scope"),actor:"operator",requestedAt:Date.now(),deadline:p.expiresAt,
    requestId:randomUUID()};
  const receipts:StagingReceipt[] = [];
  pool.lose = true;
  for (const step of stagingSteps) {
    const out = await adapter().apply(make(step));
    assert.ok(typeof out !== "string",step);
    assert.equal(out.step,step);
    assert.equal(out.reference,pin([step,make(step).id]));
    assert.equal(verifyReceipt(plan,make(step),receipts,out,Date.now()),undefined);
    receipts.push(out);
    if (step === "observe") assert.deepEqual(out.images,p.candidate);
    if (step === "legacy") assert.deepEqual(out.images,p.baseline);
    if (step === "restore") assert.equal(out.restored,pin("archive"));
    assert.doesNotMatch(JSON.stringify(out),new RegExp(canary));
    // The controller restarts and obtains a new invocation deadline.
    const again = await adapter().apply(make(step));
    assert.ok(typeof again !== "string");
    assert.equal(again.reference,out.reference);
  }
  assert.deepEqual(effects,stagingSteps);
  assert.equal(pool.occupied,false);
  assert.doesNotMatch(JSON.stringify(received),/staging-east|off-demo|policy|credential|synthetic-roads/);
});

test("#287 no dispatch if the admission grant, observed scope or preflight is wrong", async () => {
  const bad = [{deployment:"production"},{target:"staging-west"},{repo:"off-demo/live"},{synthetic:false},
    {boundary:"other"},{policy:pin("revoked")},{isolated:false},{credential:"other"},{allowed:false},
    {storageMiB:1},{estimatedCents:301},{costCents:301},{recovery:false},{ci:[]},
    {ci:[{name:"isolation",commit:"a".repeat(40),result:"success",reference:pin("ci")}]},
    {observedAt:Date.now()-60000},{request:pin("stale")},{installed:{}},{staged:{}}];
  for (const changes of bad) {
    const {adapter,pool,make,effects} = fixture();
    pool.transform = raw => ({...raw,...changes});
    const out = await adapter().apply(make("provision"));
    assert.ok(typeof out === "string" && out !== "absent");
    assert.equal(effects.length,0);
  }
  const {adapter,grant,policy,make,received,p} = fixture();
  for (const profile of [{...p,target:"production"},{...p,credential:"staging-wrong"},{...p,maxMinutes:30}])
    assert.equal(await adapter().apply({...make("preflight"),profile}),"failed");
  policy.profiles.push(grant);
  assert.equal(await adapter().apply(make("preflight")),"failed");
  assert.equal(received.length,0);
});

test("#287 a stale pool response, a changed approval and unconfirmed dispatch never count as success", async () => {
  const {adapter,pool,make,grant,effects} = fixture();
  pool.transform = r => { grant.mode = "retiring"; return r; };
  assert.equal(await adapter().apply(make("provision")),"failed");
  grant.mode = "active";
  pool.transform = r => r;
  pool.ignore = true;
  assert.equal(await adapter().apply(make("provision")),"uncertain");
  pool.busy = true;
  assert.equal(await adapter().apply(make("provision")),"waiting");
  assert.equal(effects.length,0);
});

test("#287 a passing tag cannot hide a different running image, missing labels or a promoted restore", async () => {
  const {adapter,pool,make,p} = fixture();
  pool.occupied = true;
  const wrong = components(p.candidate);
  wrong.runner.runningImage = p.baseline.runner.digest;
  pool.transform = r => ({...r,installed:wrong});
  assert.equal(await adapter().apply(make("observe")),"uncertain");
  wrong.runner.runningImage = p.candidate.runner.digest;
  wrong.admin.labels["software-factory.report"] = "2";
  assert.equal(await adapter().inspect(make("observe")),"uncertain");
  pool.transform = r => ({...r,promoted:true});
  assert.equal(await adapter().apply(make("restore")),"uncertain");
});

test("#287 retirement requires immutable ownership, fencing, revocation and zero inflight operations", async () => {
  const {adapter,pool,grant,make,effects} = fixture();
  pool.occupied = true;
  grant.mode = "retiring";
  assert.equal(await adapter().apply(make("upgrade")),"failed");
  assert.equal(await adapter().apply(make("revoke")),"uncertain");
  await adapter().apply(make("fence"));
  await adapter().apply(make("revoke"));
  for (const changes of [{inflight:1},{fenced:false},{revoked:false},{allocated:pin("foreign")},
      {slot:{owner:pin("different")}}]) {
    pool.transform = r => ({...r,...changes});
    const result = await adapter().apply(make("remove"));
    assert.ok(result === "uncertain" || result === "foreign");
  }
  assert.deepEqual(effects,["fence","revoke"]);
  pool.transform = r => r;
  assert.ok(typeof await adapter().apply(make("remove")) === "object");
  assert.equal(pool.occupied,false);
});

test("#287 a retiring profile can reconcile an interrupted effect without opening new work", async () => {
  const {adapter,pool,grant,make,effects} = fixture();
  const provider = adapter();
  const before = await provider.apply(make("provision"));
  assert.ok(typeof before === "object");
  grant.mode = "retiring";
  await provider.apply(make("fence"));
  await provider.apply(make("revoke"));
  pool.transform = r => ({...r,allowed:false});
  assert.deepEqual(await provider.inspect(make("provision")),before);
  assert.equal(await provider.inspect(make("hold")),"absent");
  assert.equal(await provider.apply(make("hold")),"failed");
  grant.mode = "active";
  assert.equal(await provider.apply(make("hold")),"failed");
  assert.deepEqual(effects,["provision","fence","revoke"]);
});

test("#287 Linux pool transport bounds a private one-frame exchange",{skip:process.platform !== "linux"},async t => {
  const dir = mkdtempSync(join(tmpdir(),"sf-pool-"));
  const path = join(dir,"test.sock");
  const {pool,make,policy} = fixture();
  let malformed = "";
  const server = createServer({allowHalfOpen:true},socket => {
    let body = "";
    socket.on("data",chunk => body += chunk);
    socket.on("error",() => {});
    socket.on("end",async () => {
      const reply = await pool.exchange(JSON.parse(body));
      socket.end(malformed || JSON.stringify(reply)+"\n");
    });
  });
  t.after(() => { server.close(); rmSync(dir,{force:true,recursive:true}); });
  server.listen(path);
  await once(server,"listening");
  const provider = observedPool({approvals:() => policy,exchange:req => poolFrame(createConnection({path}),req)});
  assert.ok(typeof await provider.apply(make("preflight")) === "object");
  for (malformed of ["{}\n{}\n","x".repeat(65537)+"\n"]) assert.equal(await provider.inspect(make("preflight")),"uncertain");
});
