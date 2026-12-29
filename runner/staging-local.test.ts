import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync,
  rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint } from "./security-action-storage.ts";
import { stagingSteps, type StagingCommand, type StagingProfile, type StagingStep } from "./staging-contract.ts";
import { stagingLocal } from "./staging-local.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";

function fixture(t:TestContext, version = "v0.6.2") {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()),"sf-staging-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const profile:StagingProfile = {
    id:"off-staging",revision:1,provider:"local",project:"off-engine",target:"staging-off",repo:"off-demo/shared",
    boundary:"offline",fixture:"synthetic",credential:"recording",policy:fingerprint("FOSS"),
    baseline:imageFixture(version).installed,candidate:imageFixture().installed,requiredCI:["isolation"],
    maxCostCents:0,maxMinutes:10,storageMiB:1,expiresAt:Date.now()+600000,
  };
  const run = randomUUID(), owner = fingerprint([run,profile]);
  const command = (step:StagingStep):StagingCommand => ({
    profile,run,owner,step,id:fingerprint([owner,step]),expiresAt:Date.now()+60000,
  });
  const apply = async (step:StagingStep) => {
    const cmd = command(step);
    assert.equal(await stagingLocal(root).inspect(cmd),"absent",step);
    const row = await stagingLocal(root).apply(cmd);
    assert.ok(typeof row === "object",step + " " + row);
    assert.equal(row.step,step);
    assert.equal(row.costCents,0);
    assert.deepEqual(await stagingLocal(root).inspect(command(step)),row);
    assert.deepEqual(await stagingLocal(root).apply(command(step)),row);
    return row;
  };
  return {root,profile,run,command,apply,host:join(root,run,"instance")};
}

for (const tag of ["v0.6.0","v0.6.2"]) test("#287 local upgrade and rollback from " + tag + " survive a lost reply at every step",async t => {
  const {root,run,profile,apply,host} = fixture(t,tag);
  assert.deepEqual((await apply("preflight")).images,profile.baseline);
  const start = await apply("provision");
  assert.deepEqual(start.images,profile.baseline);
  assert.equal(start.state?.protectedPickups,0);
  assert.equal((await apply("hold")).held,true);
  assert.equal((await apply("drain")).drained,true);
  const copy = await apply("backup");
  assert.ok(copy.backup && copy.backupSequence);
  for (const step of ["upgrade","restart","observe"] as const) {
    const result = await apply(step);
    assert.deepEqual(result.images,profile.candidate);
    assert.deepEqual(result.state,start.state);
    assert.equal(result.held,true);
  }
  const restored = await apply("restore");
  assert.equal(restored.restored,copy.backup);
  assert.equal(restored.backupSequence,copy.backupSequence);
  assert.deepEqual(restored.state,start.state);
  assert.ok(existsSync(join(host,"restored","data",".activation")));
  const rollback = await apply("rollback");
  assert.deepEqual(rollback.images,profile.baseline);
  assert.ok(rollback.held && rollback.denied && rollback.paused);
  assert.deepEqual(rollback.state,start.state);
  const legacy = await apply("legacy");
  assert.deepEqual(legacy.state,{...start.state,legacyPickups:1});
  assert.ok(legacy.denied && legacy.paused);
  assert.ok((await apply("fence")).fenced);
  assert.ok((await apply("revoke")).revoked && !existsSync(join(host,"temporary")));
  assert.ok((await apply("remove")).removed && !existsSync(host));
  assert.ok(existsSync(join(root,run,"restore.json")));
});

test("#287 wrong credentials, a production target, unrecognised CI and mixed images never allocate a recording", async t => {
  const {root,profile,command} = fixture(t);
  const changed = structuredClone(profile.candidate);
  changed.runner.digest = "sha256:" + "0".repeat(64);
  for (const change of [{credential:"live"},{target:"production"},{requiredCI:["absent"]},{candidate:changed},
      {boundary:"external"},{maxCostCents:1},{expiresAt:Date.now()-1}]) {
    const cmd = {...command("preflight"),profile:{...profile,...change}};
    assert.equal(await stagingLocal(root).apply(cmd),"failed");
  }
  assert.deepEqual(readdirSync(root),[]);
});

test("#287 corrupted recovery stays fenced and a foreign run directory is never deleted", async t => {
  const {root,host,apply,command} = fixture(t);
  for (const step of stagingSteps.slice(0,stagingSteps.indexOf("restore"))) await apply(step);
  writeFileSync(join(host,"snapshot"),"changed");
  assert.equal(await stagingLocal(root).apply(command("restore")),"uncertain");
  assert.equal(await stagingLocal(root).inspect(command("restore")),"uncertain");
  assert.equal(await stagingLocal(root).apply(command("rollback")),"uncertain");
  await apply("fence");
  await apply("revoke");
  const provider = stagingLocal(root);
  assert.equal(await provider.apply({...command("remove"),owner:fingerprint("another")}),"foreign");
  renameSync(host,host+"-original");
  mkdirSync(host,{mode:0o700});
  copyFileSync(join(host+"-original","binding"),join(host,"binding"));
  assert.equal(await provider.apply(command("remove")),"foreign");
  assert.ok(existsSync(host));
});

test("#287 cancellation fences late submissions and keeps archived receipts on an empty or expired host",async t => {
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  for (const provision of [false,true]) {
    const {root,apply,command,host,profile} = fixture(t);
    if (provision) {
      await apply("preflight");
      await apply("provision");
    }
    await apply("fence");
    assert.equal(await stagingLocal(root).apply(command(provision ? "hold" : "preflight")),"failed");
    t.mock.timers.tick(600001);
    assert.ok(Date.now() > profile.expiresAt);
    await apply("revoke");
    await apply("remove");
    assert.ok(!existsSync(host));
    assert.ok((await stagingLocal(root).inspect(command("fence"))) instanceof Object);
  }
});
