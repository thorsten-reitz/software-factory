import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { say } from "./change-requirements-rules.ts";
import type { Config } from "./config.ts";
import { evidenceItem, importEngineeringEvidence } from "./engineering-evidence.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { transitionService } from "./transition-boundary.ts";
import type { TransitionPlan } from "./transition-policy.ts";

test("#283 independent client cannot release until a local check passes and approval is current", { timeout:60000 }, async t => {
  const { root, cfg:initial, context, local, originals, first:{ host,rerun } } = prFixture(t);
  const cfg: Config = initial;
  cfg.agentExecution!.deployment = context.change.origin.installation.deployment = "test";
  writeFileSync(join(root,"config.json"),JSON.stringify(cfg),{ mode:0o600 });
  const target = join(root,"target"), candidate = join(root,"candidate.json");
  mkdirSync(target,{ mode:0o700 });
  const payload = JSON.stringify({ roads:[[1,2,1],[3,4,3]] });
  writeFileSync(candidate,payload,{ mode:0o600 });
  context.effect = digest(payload);
  context.change.artefact = "sha256:" + context.effect;
  assert.equal(local(),"recorded");
  rerun("ci","skipped");
  assert.equal(importEngineeringEvidence(host),"recorded");

  const control = fingerprint("OFF-release-integrity");
  const plan: TransitionPlan = {
    inventory:{ complete:true, ref:fingerprint("OFF-release"), policy:context.policy, controls:[{
      control, operation:"release", classification:"required", source:"OFF", revision:"1",
      requirement:say("Check package","Paket prüfen"), reason:say("Release","Freigabe"),
      role:say("Engineering","Entwicklung"), next:say("Verify the roads","Straßen prüfen"),
    }] },
    bindings:[{ control, checks:["ci"] }], expiresAt:Date.now() + 3600000,
    coverage:{ release:{ mode:"enforced" } },
  };
  // Private receiver state is separate from the independent client's IPC.
  const update = () => writeFileSync(join(root,"receiver.json"),
    JSON.stringify({ context, originals:Object.fromEntries(originals), plan }),{ mode:0o600 });
  update();
  const receipts = () => {
    const history = inspectHistory(cfg,evidenceItem(context.change));
    assert.equal(history.status,"verified");
    return history.rows.filter(r => r.service === transitionService);
  };
  const child = fork(new URL("./transition-service-process.ts",import.meta.url),[root],{
    env:{ SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP },
    execArgv:["--preserve-symlinks","--preserve-symlinks-main"],
  });
  const client = async (message: object | "preview") => {
    const reply = once(child,"message");
    child.send(message);
    return (await reply)[0];
  };
  try {
    const { subject,outcome } = await client("preview");
    assert.equal(outcome,"hold");
    const request = (id:number) => ({ id:fingerprint(["release",id]),subject });
    assert.equal(await client({ ...request(1),outcome:"allow" }),"held");
    assert.deepEqual(receipts(),[]);
    assert.equal(await client(request(1)),"held");
    assert.deepEqual(readdirSync(target),[]);
    const [denied] = receipts();
    assert.equal(denied.kind,"blocked");
    assert.equal(denied.request,fingerprint([transitionService,request(1).id]));
    // Only a witnessed rejection with an empty target qualifies this
    // disposable installation. Skipped CI must still block after that.
    plan.coverage.release!.proof = fingerprint(denied);
    update();
    assert.deepEqual(await client("preview"),{ subject,outcome:"hold",reasons:["skipped"] });
    assert.equal(await client(request(2)),"held");
    assert.deepEqual(readdirSync(target),[]);

    const startedAt = Date.now(), bytes = readFileSync(candidate);
    const passed = digest(bytes) === context.effect &&
      JSON.parse(bytes.toString()).roads.every((r:number[]) => r.length > 2 && r[0] === r.at(-1));
    const result = rerun("ci",passed ? "success" : "failure");
    result.startedAt = startedAt;
    result.observedAt = Date.now();
    result.original = fingerprint([result.check,digest(bytes),passed]);
    update();
    assert.equal((await client("preview")).outcome,"hold","unwitnessed pass");
    assert.equal(importEngineeringEvidence(host),"recorded");
    assert.deepEqual(await client("preview"),{ subject,outcome:"allow",reasons:[] });
    const previewed = request(3);
    originals.set("approval","withdrawn");
    update();
    assert.equal(await client(previewed),"held");
    assert.deepEqual(readdirSync(target),[]);
    rerun("approval","success");
    assert.equal(importEngineeringEvidence(host),"recorded");
    update();
    assert.equal(await client(previewed),"held","denied request stays denied");
    assert.equal(await client(request(4)),"applied");
    assert.equal(await client(request(4)),"duplicate");
    assert.deepEqual(readdirSync(target),["release.json"]);
    assert.equal(readFileSync(join(target,"release.json"),"utf8"),payload);
    const rows = receipts();
    assert.deepEqual(rows.map(r => r.kind),["blocked","blocked","blocked","allowed","dispatch","observed"]);
    assert.deepEqual(rows[0],denied);
    assert.notEqual(rows[1].evidence,rows[3].evidence);
    assert.ok(rows.every(r => r.descriptor === subject && r.payload === context.effect && r.policy === context.policy));
    assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|roads|owner|release\.json/);
  } finally {
    const done = once(child,"exit");
    child.disconnect();
    await done;
  }
});
