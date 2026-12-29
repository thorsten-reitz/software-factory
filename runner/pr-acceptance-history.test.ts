import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { acceptanceEvidence, acceptanceStore, type Acceptance } from "./acceptance-store.ts";
import { registerSession, sessionKey } from "./agent-limits.ts";
import { checkBuildFixture } from "./check-build-fixture.ts";
import type { Execution, Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { recordFossAccess } from "./foss-access.ts";
import { acceptanceHistory } from "./pr-acceptance-history.ts";
import { pullRevision } from "./publication-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue, queueKey, type Job } from "./supervised-queue.ts";
import { reportStore } from "./supervised-report-store.ts";
import { sessionStore } from "./workbench-session-store.ts";

// Original #249 journal shapes, regular #243 imports and confirmed #244
// pickups. Linux CI also runs the full two-head path with real containers.
function fixture(t: TestContext, mode = "accepted") {
  const f = checkBuildFixture(t,true,false,true);
  const { cfg,origin,publication:p,proof } = f, at = Date.now();
  const scope = { repo:origin.issue.repo,issue:origin.issue.number,owner:"owner" };
  const grantRevision = fingerprint("acl");
  const access = (project: string, result: "passed" | "failed") => recordFossAccess(cfg,"author",{
    repo:scope.repo, project, grantRevision, result, generation:f.revision, bindingRevision:f.revision,
    reference:project + "-" + result,
  });
  for (const project of origin.projects) access(project,"passed");
  const q = queue(cfg);
  function enqueue(execution: Execution, reference: string, stage?: string) {
    const decision = fingerprint(["reviewed",execution]);
    const job: Job = { execution, origin, decision, started:at, requested:at,
      previous:q.jobs.at(-1)?.execution.attempt, confirmed:{ at,reference,outcome:"passed" } };
    q.jobs.push(job);
    if (stage) {
      const key = sessionKey(execution.session);
      registerSession(cfg,{ ...scope,session:execution.session });
      assert.ok(sessionStore(cfg,key).append(0,fingerprint([queueKey,origin,decision,execution]),at));
      assert.ok(reportStore(cfg,execution).append(0,{ sequence:1,binding:decision,stage,progress:false,
        recipient:p.recipient,pull:fingerprint(pullRevision(p.pull!)),state:"published",effects:[] },at));
    }
  }
  enqueue({ phase:"check",session:randomUUID(),attempt:"check-1" },p.checked);
  enqueue(p.execution,p.reference!,"built");
  const execution: Execution = { phase:"accept",session:randomUUID(),attempt:"accept-1" };
  const scenario = fingerprint("PRIVATE_EXAMPLE"), worker = fingerprint("worker");
  const assessor = mode === "self" ? p.target.identity.toUpperCase() : p.assessor;
  const observation: Observation = { format:"factory-engineering-observation/v1", change:proof.original.change,
    check:{ control:"acceptance-S-1", kind:"acceptance", producer:assessor, execution, attempt:execution.attempt,
      run:fingerprint([execution,p.reference,scenario]),source:fingerprint([p.checked,worker,scenario]), revision:p.head },
    startedAt:at,observedAt:at,expiresAt:at+3600000,result:"success",raw:"matched",original:fingerprint("private reply") };
  const record: Acceptance = { origin:fingerprint(origin),execution,worker,assessor,builder:p.target.identity,
    publication:p.reference!,checked:p.checked,build:p.execution,limit:1,returns:0,startedAt:at,
    grantRevision,count:1,examples:[] };
  const store = acceptanceStore(cfg,execution);
  assert.ok(store.append(0,record,at));
  if (mode === "wrong-run") observation.check.run = fingerprint("wrong run");
  record.stage = "accepted";
  record.examples.push({ criterion:"PRIVATE_CRITERION",scenario,observation });
  if (mode !== "interrupted") assert.ok(store.append(1,record,at));
  if (mode !== "report-only")
    assert.equal(importEngineeringEvidence(acceptanceEvidence(cfg,"owner",record)),"recorded");
  enqueue(execution,fingerprint(record),"accepted");
  assert.ok(q.save());
  const read = (login = "auditor", visible = (_:string, _ref:string) => true) =>
    acceptanceHistory({ ...cfg },origin,p,login,visible);
  return { ...f,read,access,observation };
}

test("#282 distinguish witnessed build and independent acceptance, retain only authorised references", t => {
  const f = fixture(t), rows = f.read()!;
  assert.deepEqual(rows.map(r => [r.phase,r.actor,r.result]),[
    ["build","builder","built"],["accept","assessor","accepted"],
  ]);
  assert.equal(rows[1].specification,f.origin.specification.pin);
  assert.equal(rows[1].policy,f.origin.policy);
  assert.equal(rows[1].head,f.publication.head);
  assert.equal(rows[1].tree,f.publication.tree);
  assert.notEqual(rows[0].session,rows[1].session);
  assert.notEqual(rows[0].attempt,rows[1].attempt);
  assert.deepEqual(rows[1].references,[fingerprint(f.observation)]);
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|matched|acceptance-S-1/);
  assert.deepEqual(f.read(),rows);
  assert.equal(f.read("partial"),undefined);
  assert.equal(f.read("auditor",(_,ref) => ref !== rows[1].references[0]),undefined);
  let revoked = false;
  assert.equal(f.read("auditor",() => {
    if (!revoked) f.access(f.origin.projects[1],"failed");
    revoked = true;
    return true;
  }),undefined);
  assert.ok(revoked);
  assert.equal(f.read(),undefined);
});

test("#282 reject self reports, unlinked runs, partial checkpoints and report-only claims", t => {
  for (const mode of ["self","wrong-run","interrupted","report-only"])
    assert.equal(fixture(t,mode).read(),undefined,mode);
  const f = fixture(t), q = queue(f.cfg);
  q.jobs.at(-1)!.execution.session = f.publication.execution.session;
  assert.ok(q.save());
  assert.equal(f.read(),undefined);
});

test("#282 a #281 publication with no acceptance proves a build only", t => {
  const f = checkBuildFixture(t,true,true);
  const read = () => acceptanceHistory(f.cfg,f.origin,f.publication,"owner",() => true);
  const rows = read()!;
  assert.deepEqual(rows.map(r => r.result),["built"]);
  t.mock.method(Date,"now",() => rows[0].expiresAt + 10);
  assert.deepEqual(read(),rows,"retained proofs retain their original expiry");
  assert.equal(acceptanceHistory(f.cfg,f.second.context.change.origin,f.publication,"owner",() => true),undefined);
});
