import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pipelineChannel } from "./artefact-channel.ts";
import type { Build, Destination, Requirement } from "./artefact-contract.ts";
import { fingerprint } from "./security-action-storage.ts";

const repoId = "OFF-SHARED", binding = fingerprint("release"), subject = fingerprint("package");
const build:Build = { repoId,digest:"sha256:" + fingerprint("bytes"),commit:"e".repeat(40),name:"PRIVATE.zip",
  id:100,workflowId:123,run:900,attempt:2,at:Date.now()-1000,expiresAt:Date.now()+60000 };
const expected:Requirement = { kind:"test",control:"roads",producer:"checks/primary" };
const target:Destination = { environment:"staging",target:"east",controller:"deploy",observer:"readback",approvers:["PRIVATE"] };
const protocol = "factory-artefact-reader/v1";
type Request = { protocol:string; nonce:string; expiresAt:number; op:string; repoId:string };

async function fixture(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),"sf-artefact-"));
  const path = process.platform === "win32" ? "\\\\.\\pipe\\sf-" + randomUUID() : join(dir,"test.sock");
  const requests:Request[] = [], paths:string[] = [];
  const source = { reply:(_r:Request):string | Buffer => "" };
  const server = createServer({allowHalfOpen:true},socket => {
    let text = "";
    socket.on("error",() => {});
    socket.on("data",chunk => {
      text += chunk;
      if (!text.endsWith("\n")) return;
      const request = JSON.parse(text);
      requests.push(request);
      socket.end(source.reply(request));
    });
  });
  t.after(() => { server.close(); rmSync(dir,{ recursive:true,force:true }); });
  server.listen(path);
  await once(server,"listening");
  const reader = pipelineChannel(pinned => {
    paths.push(pinned);
    return createConnection({path});
  });
  return { reader,requests,paths,source };
}

test("#284 local inspection routes only minimal lookups to separate read sockets",async t => {
  const { reader,requests,paths,source } = await fixture(t);
  const at = Date.now(),expiresAt = at + 60000;
  const proof = { ...expected,subject,digest:build.digest,reference:fingerprint("tests"),result:"passed",at,expiresAt };
  const { environment,observer } = target;
  const live = { repoId,binding,environment,observer,target:target.target,digest:build.digest,
    event:fingerprint("event"),sequence:42,at,expiresAt,reference:fingerprint("independent") };
  source.reply = ({nonce,op}) => JSON.stringify({ protocol,nonce,value:op === "check" ? proof :
    op === "attempts" ? [] : live }) + "\n";
  assert.deepEqual(await reader.check(subject,build,expected),proof);
  assert.deepEqual(await reader.attempts(target,repoId,binding),[]);
  assert.deepEqual(await reader.runtime(target,repoId,binding),live);
  await reader.check(subject,build,{ ...expected,producer:"second" });
  assert.deepEqual(paths,[["check",expected.producer],["attempts",target.controller],["runtime",observer],["check","second"]]
    .map(key => "/run/software-factory-artefacts/" + fingerprint(key) + ".sock"));
  const lookups = requests.map(({ nonce,expiresAt,protocol:version,...rest }) => {
    assert.equal(version,protocol);
    assert.ok(expiresAt > at && expiresAt <= Date.now()+2000);
    assert.match(nonce,/^[a-f0-9-]{36}$/);
    return rest;
  });
  assert.equal(new Set(requests.map(r => r.nonce)).size,4);
  assert.deepEqual(lookups[0],{ op:"check",repoId,subject,digest:build.digest,...expected });
  assert.deepEqual(lookups[1],{ op:"attempts",repoId,binding,environment,target:target.target,controller:target.controller });
  assert.deepEqual(lookups[2],{ op:"runtime",repoId,binding,environment,target:target.target,observer });
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE|approvers|credentials/);
  source.reply = ({nonce}) => JSON.stringify({ protocol,nonce,value:{ ...live,binding:fingerprint("other") } }) + "\n";
  assert.equal(await reader.runtime(target,repoId,binding),undefined);
  source.reply = ({nonce}) => JSON.stringify({ protocol,nonce,value:{ ...proof,producer:"wrong" } }) + "\n";
  assert.equal(await reader.check(subject,build,expected),undefined);
});

test("#284 invalid, replayed, oversized and missing replies cannot supply observations",async t => {
  const { reader,source,requests } = await fixture(t);
  const read = () => reader.attempts(target,repoId,binding);
  const answer = (nonce:string,value:unknown = []) => JSON.stringify({protocol,nonce,value}) + "\n";
  source.reply = ({nonce}) => answer(nonce);
  assert.deepEqual(await read(),[]);
  for (const reply of [
    () => answer(requests[0].nonce),({nonce}:Request) => answer(nonce).replace("v1","v2"),
    ({nonce}:Request) => answer(nonce) + answer(nonce),({nonce}:Request) => answer(nonce).trim(),
    ({nonce}:Request) => answer(nonce).padStart(256*1024+1),
    ({nonce}:Request) => answer(nonce,Array(129).fill({})),({nonce}:Request) => answer(nonce,{}),
    ({nonce}:Request) => answer(nonce,null),() => Buffer.from([255,10]),() => "",
  ]) {
    source.reply = reply;
    assert.equal(await read(),undefined);
  }
  const missing = pipelineChannel(() => { throw Error("unavailable"); });
  assert.equal(await missing.check(subject,build,expected),undefined);
  assert.equal(await missing.attempts(target,repoId,binding),undefined);
  assert.equal(await missing.runtime(target,repoId,binding),undefined);
});

test("#284 hung and trickling sockets share a fixed deadline across the watch",async t => {
  t.mock.timers.enable({ apis:["Date","setTimeout"],now:Date.now() });
  const opened:Socket[] = [];
  const reader = pipelineChannel(() => {
    const socket = new Socket();
    opened.push(socket);
    return socket;
  });
  const first = reader.check(subject,build,expected);
  t.mock.timers.tick(1900);
  opened[0].emit("data",Buffer.from("{"));
  t.mock.timers.tick(100);
  assert.equal(await first,undefined);
  assert.ok(opened[0].destroyed);
  t.mock.timers.tick(7900);
  const last = reader.attempts(target,repoId,binding);
  t.mock.timers.tick(100);
  assert.equal(await last,undefined);
  assert.ok(opened[1].destroyed);
  assert.equal(await reader.runtime(target,repoId,binding),undefined);
  assert.equal(opened.length,2);
});
