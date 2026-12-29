import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { acceptanceEvidence, acceptanceStore, type Acceptance } from "./acceptance-store.ts";
import { registerSession, registration, sessionKey } from "./agent-limits.ts";
import type { Execution, Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { executionItem, saveRun } from "./execution-scope.ts";
import { recordFossAccess } from "./foss-access.ts";
import type { historyFixture } from "./pr-history-fixture.ts";
import { publicationStore } from "./publication-store.ts";
import { pullRevision } from "./publication-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";
import { reportStore } from "./supervised-report-store.ts";

export function registerAcceptance(f:ReturnType<typeof historyFixture>) {
  const { cfg,watch } = f, { origin,execution:build } = watch;
  const p = publicationStore(cfg,build).read()!.value, { repo,number:issue } = origin.issue;
  const revision = origin.generation, grantRevision = fingerprint("repository access"), at = Date.now();
  for (const project of origin.projects) recordFossAccess(cfg,"author",{
    repo,project,grantRevision,result:"passed",generation:revision,bindingRevision:revision,reference:project,
  });
  const jobs = queue(cfg);
  function enqueue(execution:Execution, reference:string, stage?:"built" | "accepted") {
    const id = fingerprint(execution), session = sessionKey(execution.session);
    jobs.jobs.push({ execution,origin,decision:id,started:at,requested:at,previous:jobs.jobs.at(-1)?.execution.attempt,
      confirmed:{ at,reference,outcome:"passed" } });
    if (!stage) return;
    registerSession(cfg,{ session:execution.session,repo,issue,owner:watch.actor });
    saveRun(cfg,{ id,session,mode:"initial",at,repo:fingerprint(repo),item:executionItem(repo,issue),
      project:fingerprint(origin.project),principal:origin.actor,checkpoint:id,plan:id,correlation:id,attempt:id,
      authority:{ actor:origin.actor,service:id,projects:origin.projects.map(fingerprint) },
      registration:fingerprint(registration(cfg,session)),limits:[],
      steps:[{ route:"model",operation:"model",effect:id,request:id,basis:id }] });
    assert.ok(reportStore(cfg,execution).append(0,{ sequence:1,binding:id,stage,progress:false,
      recipient:p.recipient,pull:fingerprint(pullRevision(p.pull!)),state:"published",effects:[] },at));
  }
  enqueue({ phase:"check",session:randomUUID(),attempt:"check-1" },p.checked);
  enqueue(build,p.reference!,"built");
  const execution:Execution = { phase:"accept",session:randomUUID(),attempt:"accept-1" };
  const scenario = fingerprint("private example"), worker = fingerprint("worker"), expiresAt = at + 60000;
  const observation:Observation = {
    format:"factory-engineering-observation/v1",
    change:{ origin,candidate:f.change.candidate,pr:pullRevision(p.pull!) },
    check:{ control:"acceptance-S-1",kind:"acceptance",producer:p.assessor,execution,attempt:execution.attempt,
      run:fingerprint([execution,p.reference,scenario]),source:fingerprint([p.checked,worker,scenario]),revision:p.head },
    startedAt:at,observedAt:at,expiresAt,result:"success",raw:"matched",original:fingerprint("private reply"),
  };
  const record:Acceptance = { origin:fingerprint(origin),execution,worker,assessor:p.assessor,builder:p.target.identity,
    publication:p.reference!,checked:p.checked,build,limit:1,returns:0,startedAt:at,grantRevision,count:1,examples:[] };
  const store = acceptanceStore(cfg,execution);
  assert.ok(store.append(0,record,at));
  record.stage = "accepted";
  record.examples.push({ criterion:"example",scenario,observation });
  assert.ok(store.append(1,record,at));
  assert.equal(importEngineeringEvidence(acceptanceEvidence(cfg,watch.actor,record)),"recorded");
  enqueue(execution,fingerprint(record),"accepted");
  assert.ok(jobs.save());
  return {observation,expiresAt};
}
