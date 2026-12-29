import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { guidedViews } from "../scripts/workspace-guided-demo.ts";
import { guidedFixture } from "./guided-fixture.ts";
import { guidedPreview, guidedStores, permissions, requestGuided } from "./guided-state.ts";
import { visibleRehearsal } from "./rehearsal-record.ts";
import { stagingFixture } from "./staging-fixture.ts";

for (const mode of ["normal","lost"])
test("#288 demo links preserve one run and keep request confirmation private · "+mode,async t => {
  const f = guidedFixture(t);
  const {servers,ports} = await guidedViews(f,0,mode);
  t.after(() => { servers.forEach(s => s.close()); });
  const [owner,author,contributor] = ports;
  const path = "/workspace/rehearsals?run="+f.source.run;
  // Invoke the loopback servers' HTTP handlers in process. No client
  // connection is needed on machines that disallow local networking.
  function call(port:number,body?:object,token?:string,query=""):Promise<Response> {
    const host = "127.0.0.1:"+port;
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []),{
      url:path+query,method:body ? "POST" : "GET",
      headers:{host,origin:"http://"+host,"x-forwarded-user":"owner","x-csrf-token":token,"content-type":"application/json"},
    });
    return new Promise(resolve => {
      servers[ports.indexOf(port)].emit("request",req,{
        writeHead(status:number,headers:HeadersInit) {
          return {end:(bytes?:Buffer) => resolve(new Response(bytes,{status,headers}))};
        },
      });
    });
  }
  const installed = await f.handler()(new Request("https://"+f.cfg.admin.domain+path,{
    headers:{"x-forwarded-user":"owner"},
  }));
  assert.equal(installed.status,200);
  const real = await installed.json();
  assert.equal(real.demoPorts,undefined);
  assert.equal(real.demoPending,undefined);
  assert.equal(new Set(ports).size,3);
  for (const [login,port] of Object.entries({owner,author,contributor})) {
    const response = await call(port);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const view = await response.json();
    assert.equal(view.login,login);
    assert.equal(view.record.run,f.source.run);
    assert.deepEqual(view.demoPorts,{owner,author,contributor});
    assert.deepEqual(view.guided.roles,login === "owner" ? ["operator","owner"] :
      login === "author" ? ["reviewer"] : ["consultant"]);
    assert.equal(view.guided.operations.includes("request"),login === "owner");
    assert.equal((await call(port,undefined,undefined,"&demoPorts=1")).status,400);
  }
  const initial = await (await call(owner)).json();
  const requestId = randomUUID();
  const requested = await call(owner,{action:"guide",operation:"request",rollback:true,requestId,
    base:initial.version,subject:initial.overview.version,confirmation:initial.guided.confirmation},initial.token);
  assert.equal(requested.status,mode === "lost" ? 503 : 200);
  const saved = await (await call(owner)).json();
  assert.deepEqual(saved.demoPorts,{owner,author,contributor});
  assert.equal(saved.guided.ownRequestId,requestId);
  assert.deepEqual(saved.guided.missing,permissions);
  assert.equal(guidedStores(f.cfg,f.source.run).requests.read()?.version,1);
  const handoff = await (await call(author)).json();
  assert.equal(handoff.guided.ownRequestId,undefined);
  assert.equal(handoff.guided.status,"approve");
  assert.deepEqual(handoff.guided.operations,[]);
  assert.equal(handoff.demoPending,undefined);
  const now = Date.now();
  assert.ok(guidedStores(f.cfg,f.source.run).work.append(0,{startedAt:now,finishedAt:now,stopped:"failed"},now));
  const timing = await (await call(contributor)).json();
  assert.deepEqual(timing.demoPending,["owner","author","contributor"]);
  const confirmed = await call(contributor,{action:"confirmEffort",requestId:randomUUID(),
    base:timing.version,subject:timing.overview.version,totals:timing.effort.own},timing.token);
  assert.equal(confirmed.status,200);
  assert.deepEqual((await confirmed.json()).demoPending,["owner","author"]);
  assert.deepEqual((await (await call(author)).json()).demoPending,["owner","author"]);
});

test("#288 a separate operator hands the request to the assigned project owner",t => {
  const {cfg,source:{run}} = stagingFixture(t,"v0.6.2",s => {
    s.guidance = {provider:"synthetic",model:"recording",maxCalls:16,maxCostCents:0,
      assistant:"recording-assistant",publisher:"recording-publisher",observer:"recording-observer"};
    s.actors.operator = "contributor";
    s.actors.consultant = "owner";
  });
  cfg.admin.users.push("contributor");
  const view = (login:string) => visibleRehearsal(cfg,login,run)!;
  const preview = (login:string) => guidedPreview(cfg,view(login))!;
  const send = (login:string,operation:string) => requestGuided(cfg,view(login),
    {operation,requestId:randomUUID(),confirmation:preview(login).confirmation,
      ...operation === "request" ? {rollback:true} : {}},()=>true);
  assert.deepEqual(preview("contributor").roles,["operator"]);
  assert.equal(send("contributor","request"),200);
  const id = preview("contributor").ownRequestId;
  assert.ok(id);
  assert.equal(preview("owner").ownRequestId,undefined);
  assert.equal(preview("contributor").actor,"owner");
  assert.deepEqual(preview("contributor").tasks,[]);
  assert.equal(send("contributor","provider"),403);
  assert.deepEqual(preview("owner").tasks,["grants"]);
  assert.deepEqual(preview("owner").operations,permissions);
  assert.equal(send("owner","provider"),200);
  assert.equal(preview("contributor").ownRequestId,id);
});
