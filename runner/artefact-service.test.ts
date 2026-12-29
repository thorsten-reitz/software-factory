import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { performRollout, rolloutCoverage, rolloutItem } from "./artefact-boundary.ts";
import type { RolloutInput } from "./artefact-contract.ts";
import { rolloutBinding } from "./artefact-policy.ts";
import type { Config } from "./config.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { sessionStore } from "./workbench-session-store.ts";

function installation(t:TestContext) {
  const { root,cfg:initial,first:{ context:{ change } } } = engineeringFixture(t);
  const cfg:Config = initial;
  cfg.agentExecution!.deployment = change.origin.installation.deployment = "test";
  writeFileSync(join(root,"config.json"),JSON.stringify(cfg),{ mode:0o600 });
  const target = join(root,"staging"), candidate = join(root,"published.bin");
  mkdirSync(target,{ mode:0o700 });
  const store = sessionStore(cfg,"staging-approval");
  const record = () => assert.ok(store.append(store.read()?.version ?? 0,{ change,input },Date.now()));
  const version = (n:number) => JSON.stringify({ release:n,ready:true });
  function proposal(n:number, previous?:string, operation:RolloutInput["operation"]="deploy") {
    const bytes = version(n), hash = "sha256:" + digest(bytes), at = Date.now();
    writeFileSync(candidate,bytes,{ mode:0o600 });
    change.artefact = hash;
    const subject = fingerprint([change,n]);
    const input:RolloutInput = { operation,subject,digest:hash,
      previous,environment:"staging",target:"off-east",actor:"owner",policy:change.origin.policy,
      expiresAt:at+600000,approvers:["author"],evidence:fingerprint([subject,hash]),eligible:true,coverage:"enforced" };
    input.approval = { id:fingerprint(["decision",n,operation]),at,approved:true,
      binding:rolloutBinding(input),login:"author",expiresAt:input.expiresAt };
    return input;
  }
  const input = proposal(1);
  const rows = () => {
    const h = inspectHistory(cfg,rolloutItem(change,input));
    assert.equal(h.status,"verified");
    return h.rows;
  };
  let serial = 0;
  const request = (wrong = false) => ({ id:fingerprint(++serial),scope:rolloutBinding(input),
    digest:wrong ? "sha256:" + digest("wrong") : input.digest });
  const authority = { cfg,change,input };
  return { root,authority,input,rows,target,request,version,record,proposal,candidate };
}

test("#284 isolated staging rejects mismatches, promotes once and restores the previously observed package", { timeout:60000 }, async t => {
  const { root,authority,input,rows,target,request,version,record,proposal,candidate } = installation(t);
  const child = fork(new URL("./artefact-service-process.ts",import.meta.url),[root],{
    env:{ SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP },
    execArgv:["--preserve-symlinks","--preserve-symlinks-main"],
  });
  const client = async (message:object) => {
    const reply = once(child,"message");
    child.send(message);
    return (await reply)[0];
  };
  const count = () => readdirSync(target).length;
  const read = () => readFileSync(join(target,count()+".bin"));
  const coverage = () => rolloutCoverage(authority.cfg,authority.change,input);
  try {
    record();
    assert.equal(coverage(),"unavailable");
    assert.equal(await client({ ...request(),eligible:true }),"held");
    assert.equal(await client(request()),"held","no prevention proof");
    const events:string[] = [];
    for (const [i,n] of [1,2,1].entries()) {
      Object.assign(input,proposal(n,events.at(-1),i === 2 ? "rollback" : "deploy"));
      record();
      assert.equal(coverage(),"unavailable");
      assert.equal(await client(request(true)),"held");
      assert.equal(count(),i);
      assert.equal(rows().at(-1)?.reason,"verification");
      assert.equal(coverage(),"enforced");
      if (!i) {
        writeFileSync(candidate,"{}",{ mode:0o600 });
        assert.equal(await client(request()),"held","unverified candidate");
        writeFileSync(candidate,version(n),{ mode:0o600 });
        input.approval!.approved = false;
        record();
        assert.equal(await client(request()),"held","approval withdrawn");
        input.approval!.approved = true;
        record();
        assert.equal(count(),0);
      }
      const req = request();
      assert.equal(await client(req),"applied");
      assert.equal(await client(req),"duplicate");
      assert.equal(count(),i+1);
      const bytes = read(), event = bytes.subarray(0,64).toString();
      assert.equal(bytes.subarray(64).toString(),version(n));
      const log = rows().filter(r => r.attempt === req.id);
      assert.deepEqual(log.map(r => r.kind),["allowed","dispatch","observed"]);
      assert.ok(log.every(r => r.effect === event && r.rule === fingerprint(input.operation) &&
        r.parent === events.at(-1) && r.approval === input.approval!.id && r.scope === req.scope));
      assert.equal(log[2].result,digest(bytes.subarray(64)));
      events.push(event);
    }
    assert.equal(new Set(events).size,3);
    assert.doesNotMatch(JSON.stringify(rows()),/owner|author|staging|ready|off-east/);
  } finally {
    const done = once(child,"exit");
    child.disconnect();
    await done;
  }
});

test("#284 revocation before claim, partial rollout and lost confirmation never produce a second write", t => {
  const { authority,input,request,rows } = installation(t);
  let running:{ event:string;digest:string;partial:boolean } | undefined, writes = 0;
  const target = { observe:() => running,apply(event:string,digest:string) {
    writes++;
    running = { event,digest,partial:true };
  } };
  const resolve = () => authority;
  input.approval!.approved = false;
  assert.equal(performRollout(resolve,request(true),target),"held");
  assert.equal(rolloutCoverage(authority.cfg,authority.change,input),"unavailable");
  input.approval!.approved = true;
  assert.equal(performRollout(resolve,request(true),target),"held");
  let calls = 0;
  assert.equal(performRollout(() => {
    if (++calls === 2) input.approval!.approved = false;
    return authority;
  },request(),target),"held");
  assert.equal(rows().at(-1)?.reason,"changed");
  assert.equal(writes,0);
  input.approval!.approved = true;
  const req = request();
  assert.equal(performRollout(resolve,req,target),"uncertain");
  assert.equal(rows().at(-1)?.kind,"unknown");
  assert.equal(performRollout(resolve,request(),target),"held");
  running!.partial = false;
  assert.equal(performRollout(resolve,req,target),"duplicate");
  assert.deepEqual(rows().slice(-4).map(r => r.kind),["allowed","dispatch","unknown","observed"]);
  input.environment = "production";
  assert.equal(performRollout(resolve,request(),target),"held");
  assert.equal(writes,1);
});
