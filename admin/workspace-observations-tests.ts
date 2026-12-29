import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { readObservation, validObservation, writeObservation, type ObservationScope } from "./workspace-observations.ts";
import { perspectiveFixture } from "./workspace-perspective-fixture.ts";

function fixture(t:TestContext) {
  const { cfg,shared } = perspectiveFixture(t);
  const scope:ObservationScope = {
    ...shared.target,actor:"owner",policyRevision:shared.scope.policyRevision,binding:shared.scope.binding,
    scenario:"network",criterion:"AC-2",versions:{ input:"roads-v1",expected:"spec-v2",previous:"base-v3",proposed:"head-v4" },
    evidence:[fingerprint("capture")],records:["road","gap","bridge"],
  };
  const dir = cfg.dataDir, folder = join(dir,"workspace-observations");
  const { version } = readObservation(dir,scope);
  const attempt = { version,result:"mismatch",record:"bridge",note:"The bridge crossing should have no junction." };
  const save = (input:unknown = attempt) => writeObservation(dir,scope,input);
  const path = () => join(folder,readdirSync(folder)[0]);
  return { cfg,scope,dir,folder,attempt,save,path };
}

test("#216 an observation binds the current actor and inputs without approving a gate or disclosing another revision",t => {
  const { cfg,scope,dir,folder,attempt,save,path } = fixture(t);
  const before = historyStatus(cfg);
  const result = save();
  assert.equal(result.conflict,false);
  assert.deepEqual(readObservation(dir,{ ...scope,actor:"OWNER" }),{ version:result.version,observation:result.observation });
  assert.deepEqual(Object.keys(result.observation!).sort(),["actor","at","note","record","result"]);
  assert.equal(result.observation?.actor,scope.actor);
  assert.equal(result.observation?.result,"mismatch");
  assert.equal(result.observation?.record,"bridge");
  assert.equal(result.observation?.note,attempt.note);
  assert.ok(result.observation!.at > 0);
  assert.deepEqual(JSON.parse(readFileSync(path(),"utf8")).scope,scope);
  if (process.platform !== "win32") assert.equal(statSync(path()).mode & 0o777,0o600);
  for (const change of [{ actor:"frontend" },{ policyRevision:fingerprint("new-policy") },
    { generation:randomUUID() },{ revision:randomUUID() },{ binding:fingerprint("changed-grant") },
    { scenario:"replacement" },{ evidence:[] },{ subject:{ ...scope.subject,head:"c".repeat(40) } },
    ...Object.keys(scope.versions).map(key => ({ versions:{ ...scope.versions,[key]:"new" } }))]) {
    const changed = { ...scope,...change };
    const fresh = readObservation(dir,changed);
    assert.equal(fresh.observation,undefined);
    assert.notEqual(fresh.version,attempt.version);
    assert.deepEqual(writeObservation(dir,changed,attempt),{ ...fresh,conflict:true });
  }
  assert.equal(readdirSync(folder).length,1);
  assert.deepEqual(historyStatus(cfg),before);
});

test("#216 retry after an interrupted observation preserves the original time and subsequent edits",t => {
  const { attempt,save,path } = fixture(t);
  const first = save();
  assert.deepEqual(save(),first);
  const second = save({ ...attempt,version:first.version,result:"blocked",note:"Vorschau abgelaufen." });
  assert.equal(second.conflict,false);
  assert.deepEqual(save(),{ ...second,conflict:true });
  assert.equal(save({ ...attempt,result:"matched" }).conflict,true);
  const third = save({ ...attempt,version:second.version });
  assert.equal(third.conflict,false);
  assert.notEqual(third.version,first.version);
  assert.deepEqual(JSON.parse(readFileSync(path(),"utf8")).history,[first.observation,second.observation,third.observation]);
});

test("#216 reject unscoped observations, secrets and forged decisions and preserve damaged history",t => {
  const { scope,dir,folder,attempt,save,path } = fixture(t);
  for (const invalid of [null,[],{}, { ...attempt,record:"unlisted" },{ ...attempt,actor:"other" },
    { ...attempt,result:"approved" },{ ...attempt,approval:true },{ ...attempt,evidence:[] },{ ...attempt,version:"old" },
    ...["","   ","x".repeat(501),"\ud800","\u0000","https://internal.example.org","//example.org",
      "email@example.org","@user","GH_TOKEN=not_a_real_token","Bearer FAKE_TOKEN"].map(note => ({ ...attempt,note }))]) {
    assert.equal(validObservation(invalid,scope),false);
    assert.throws(() => save(invalid));
  }
  assert.throws(() => readObservation(dir,{ ...scope,actor:"../escape" }));
  assert.throws(() => readObservation(dir,{ ...scope,evidence:["unconfirmed"] }));
  assert.ok(!readdirSync(dir).includes("workspace-observations"));
  save();
  const file = path();
  const original = JSON.parse(readFileSync(file,"utf8"));
  assert.equal(join(folder,readdirSync(folder)[0]),file);
  for (const damaged of ["{",JSON.stringify({ ...original,approval:true }),
    JSON.stringify({ ...original,scope:{ ...scope,binding:fingerprint("other") } })]) {
    writeFileSync(file,damaged);
    assert.throws(() => readObservation(dir,scope));
    assert.throws(() => save());
    assert.equal(readFileSync(file,"utf8"),damaged);
  }
});
