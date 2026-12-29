import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { contributionStore } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Attempt, Pipeline, PipelineReaders, Proof, Runtime } from "./artefact-contract.ts";
import { pipelineFixture } from "./artefact-github-fixture.ts";
import { pipelineScope } from "./artefact-observations.ts";
import { rolloutBinding } from "./artefact-policy.ts";
import { deliveryArtefacts } from "./artefact-readers.ts";
import { readArtefacts } from "./artefact-store.ts";
import { pollOriginalChecks } from "./check-collector.ts";
import { checkScope } from "./check-scope.ts";
import { historyFixture } from "./pr-history-fixture.ts";
import { observeMerge } from "./pr-merge.ts";
import { fingerprint } from "./security-action-storage.ts";
import { registerAcceptance } from "./transition-history-fixture.ts";

async function installation(t:TestContext, rerun = false) {
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  const f = historyFixture(t,"v1.2.3");
  const { cfg,change,watch,merge,ci,target:{ repo,repoId,pr } } = f;
  registerAcceptance(f);
  const pipeline:Pipeline = { workflowId:77,path:".github/workflows/package.yml",tag:"v1.2.3",target:"v1.2.3",
    name:"roads.zip",checks:[
      ...(["test","inventory","vulnerability","provenance"] as const).map(kind =>
        ({ kind,control:kind,producer:"trusted-" + kind })),
      ...f.inventory.controls.filter(c => ["merge","release"].includes(c.operation) && c.classification === "required")
        .map(c => ({ kind:"gate" as const,control:c.control,producer:"authority" })),
    ],environments:(["staging","production"] as const).map(environment => ({
      environment,target:"off-" + environment,controller:"argocd",observer:"runtime",approvers:["reviewer"],
    })) };
  watch.pipeline = pipeline;
  f.write();
  assert.equal(await f.poll(),"ready");
  if (rerun) {
    ci.run.run_attempt++;
    ci.responses.set(ci.jobPath.replace("attempts/2","attempts/3"),{ total_count:0,jobs:[] });
    await f.poll();
  }
  const mergedAt = now+1000, commit = merge.commit;
  merge.pull.merged_at = new Date(mergedAt).toISOString();
  now += 5000;
  const github = pipelineFixture({ ...pipeline,repo,repoId,commit,mergedAt,branch:"main" });
  for (const [k,v] of [...merge.responses,...github.responses]) ci.responses.set(k,v);
  const landed = await observeMerge(change,"main",merge.get);
  assert.equal(landed.state,"merged");
  const { binding } = pipelineScope(checkScope(cfg,f.id)!,landed)!;
  const { build } = github, subject = fingerprint(["package/v1",binding,build]);
  const proofs:Proof[] = pipeline.checks.map(c => ({ ...c,subject,digest:build.digest,reference:fingerprint([c,subject]),
    at:build.at+50,expiresAt:now+60000,result:"passed" }));
  const attempts:Attempt[] = [];
  function deploy(patch:Partial<Attempt> = {}) {
    const event:Attempt = { binding,id:fingerprint(attempts.length),repoId,environment:"staging",target:"off-staging",
      controller:"argocd",operation:"deploy",actor:"owner",subject,digest:build.digest,at:now-100,status:"succeeded",...patch };
    event.approval = { id:fingerprint(["review",event.id]),login:"reviewer",approved:true,at:event.at-100,expiresAt:now+30000,
      binding:rolloutBinding({ ...event,policy:change.origin.policy }) };
    attempts.push(event);
    return event;
  }
  const first = deploy();
  let sequence = 0;
  function observe(event:Attempt):Runtime {
    return { binding,repoId,observer:"runtime",environment:event.environment,target:event.target,event:event.id,
      digest:event.digest,sequence:++sequence,at:now,expiresAt:now+20000,reference:fingerprint(["runtime",sequence]) };
  }
  const live = observe(first);
  const readers:PipelineReaders = {
    async check(_subject,_build,c) { return proofs.find(o => o.control === c.control); },
    async attempts() { return attempts; },
    async runtime() { return live; },
  };
  const tick = (ms = 1000) => { now += ms; };
  const poll = () => { f.record(); return pollOriginalChecks(cfg,readers); };
  const read = (login = "owner") => readArtefacts(cfg,login,repoId,pr)!;
  return { ...f,github,binding,proofs,subject,first,deploy,observe,live,readers,tick,poll,read };
}

test("#284 verified release and observed staging are distinct from production, old readers and permission",async t => {
  const f = await installation(t);
  await f.poll();
  const r = f.read(), { view } = r, { digest } = f.github.build;
  assert.equal(r.subject,f.subject);
  assert.equal(view.packaging,"verified",JSON.stringify(view));
  assert.equal(view.publication,"verified",JSON.stringify(view));
  assert.deepEqual([view.tested,view.published,view.environments[0].running],[digest,digest,digest]);
  assert.deepEqual(view.environments.map(e => e.state),["verified","unknown"],JSON.stringify(view));
  assert.equal(r.expiresAt,f.live.expiresAt);
  assert.equal(view.environments[0].approval?.actor,"reviewer");
  assert.ok(r.decisions.every(d => d.outcome === "hold" && d.coverage === "observation-only"));
  assert.equal(f.history()!.packaging,"unknown");
  assert.equal(f.history()!.deployment,"unknown");
  const page = f.view()!;
  assert.deepEqual(page.artefacts,view);
  assert.equal(page.gates.release,false);
  assert.equal(page.coverage?.deploy,"observation-only");
  assert.doesNotMatch(JSON.stringify(page.artefacts),/PRIVATE|reference|original|binding|session|trusted-/);
  assert.equal(f.read("partial"),undefined);
  assert.equal(readArtefacts(f.cfg,"owner","unrelated",f.target.pr),undefined);
});

test("#284 wrong inventory, scanner outage, later failure and older passing result cannot verify a release",async t => {
  const f = await installation(t);
  await f.poll();
  const [test,inventory,vulnerability,provenance] = f.proofs;
  const reference = f.read().original, old = { ...vulnerability };
  const original = f.readers.check;
  f.readers.check = async (...args) => {
    const c = args[2];
    if (c.kind === "vulnerability") throw Error("PRIVATE");
    if (c.kind === "inventory") return { ...inventory,digest:"sha256:" + fingerprint("wrong") };
    if (c.kind === "provenance") return { ...provenance,producer:"untrusted" };
    return original(...args);
  };
  await f.poll();
  const outage = f.read();
  assert.equal(outage.view.tested,test.digest);
  assert.equal(outage.view.packaging,"unknown");
  assert.equal(outage.view.publication,"unknown");
  assert.deepEqual(outage.view.reasons,["inventory","vulnerability","provenance"]);
  assert.equal(outage.view.last?.vulnerability,old.at);
  assert.notEqual(outage.original,reference);
  f.readers.check = original;
  Object.assign(vulnerability,{ result:"failed",at:old.at+1,reference:fingerprint("failed") });
  await f.poll();
  assert.equal(f.read().view.publication,"held");
  Object.assign(vulnerability,old);
  await f.poll();
  assert.equal(f.read().view.packaging,"unknown");
  Object.assign(vulnerability,{ at:old.at+2,reference:fingerprint("new pass") });
  await f.poll();
  assert.equal(f.read().view.publication,"verified");
});

test("#284 a mutable tag or a new build of the same bytes cannot inherit approval or test results",async t => {
  const f = await installation(t);
  await f.poll();
  const g = f.github;
  g.ref.object.sha = "c".repeat(40);
  await f.poll();
  assert.equal(f.read().view.published,undefined);
  assert.equal(f.read().view.last?.publication,g.publication.at);
  g.ref.object.sha = g.build.commit;
  g.run.id++;
  g.artifact.workflow_run.id = g.run.id;
  f.ci.responses.set(g.artifactPath.replace("1023","1024"),g.responses.get(g.artifactPath));
  await f.poll();
  const rebuilt = f.read();
  assert.notEqual(rebuilt.subject,f.subject);
  assert.equal(rebuilt.view.built,g.build.digest);
  assert.equal(rebuilt.view.tested,undefined);
  assert.equal(rebuilt.view.publication,"unknown");
  g.run.id--;
  g.artifact.workflow_run.id = g.run.id;
  await f.poll();
  assert.equal(f.read().view.built,undefined);
});

test("#284 retain partial and failed attempts, verify readback of a linked rollback and reject replay",async t => {
  const f = await installation(t);
  await f.poll();
  const env = () => f.read().view.environments[0];
  assert.equal(env().state,"verified");
  f.tick();
  f.deploy({status:"failed"});
  f.tick();
  const partial = f.deploy({status:"partial"});
  Object.assign(f.live,f.observe(partial));
  await f.poll();
  assert.equal(env().state,"held");
  f.tick();
  const other = f.deploy({ subject:fingerprint("other"),digest:"sha256:" + fingerprint("other bytes"),previous:f.first.id });
  Object.assign(f.live,f.observe(other));
  await f.poll();
  assert.equal(env().running,other.digest);
  assert.ok(env().reasons.includes("mismatch"));
  f.tick();
  const rollback = f.deploy({ operation:"rollback",previous:other.id });
  Object.assign(f.live,f.observe(rollback));
  await f.poll();
  const restored = env();
  assert.equal(restored.state,"verified");
  assert.equal(restored.running,f.first.digest);
  assert.equal(restored.attempts.at(-1)?.previous,other.at);
  assert.deepEqual(restored.attempts.map(a => a.status),["succeeded","failed","partial","succeeded","succeeded"]);
  await f.poll();
  const replay = env();
  assert.equal(replay.state,"unknown");
  assert.equal(replay.running,undefined);
  assert.equal(replay.at,restored.at);
  f.tick(31000);
  Object.assign(f.live,f.observe(rollback));
  await f.poll();
  assert.ok(env().reasons.includes("approval"));
  assert.equal(env().state,"held");
});

test("#284 an unavailable or interrupted read preserves timing only and rechecks access",async t => {
  const f = await installation(t);
  const { project,generation } = f.change.origin, revision = activeWorkspace(f.cfg).revision;
  const plan = deliveryStore(f.cfg.dataDir,project,generation).detail(f.change.delivery!.id)!;
  const links = contributionStore(f.cfg.dataDir,project,generation);
  const sourceRevision = f.target.head;
  links.save("owner",revision,plan.id,{ ...f.change.pr!,sourceRevision },{
    requestId:randomUUID(),base:0,action:"link",sourceRevision,planRevision:plan.revision,
  },() => plan.revision);
  const contribution = () => deliveryArtefacts(f.cfg,{ login:"auditor",project,generation,plan,revision })[0];
  await f.poll();
  const prior = f.read();
  assert.deepEqual(contribution().rows.map(r => r.fact?.result),["published","deployed",undefined]);
  unlinkSync(f.file);
  assert.equal(await pollOriginalChecks(f.cfg,f.readers),"unavailable");
  const lost = f.read().view;
  assert.equal(lost.packaging,"unknown");
  assert.equal(lost.published,undefined);
  assert.equal(lost.environments[0].running,undefined);
  assert.equal(lost.environments[0].at,prior.view.environments[0].at);
  const missing = contribution();
  assert.equal(missing.view.environments[0].at,prior.view.environments[0].at);
  assert.ok(missing.rows.every(r => !r.fact));
  f.tick();
  Object.assign(f.live,f.observe(f.first));
  await f.poll();
  assert.equal(f.read().view.environments[0].state,"verified");
  const source = f.source();
  f.readers.runtime = async () => {
    f.watch.history!.readers = ["owner"];
    f.write();
    return f.live;
  };
  assert.equal(await f.poll(),"unavailable");
  assert.equal(source.artefacts?.("auditor"),undefined);
  assert.equal(f.read("auditor"),undefined);
  assert.equal(contribution(),undefined);
  assert.equal(f.read().view.publication,"unknown");
});

test("#284 withdrawn PR review or an incomplete rerun holds publication even with matching package evidence",async t => {
  const f = await installation(t);
  f.reviews.dismiss(f.reviews.reviews[0]);
  await f.poll();
  const r = f.read().view;
  assert.equal(r.publication,"held");
  assert.ok(r.reasons.includes("engineering"));
  assert.equal(r.environments[0].state,"held");
  const rerun = await installation(t,true);
  await rerun.poll();
  assert.ok(rerun.read().view.reasons.includes("engineering"));
});

test("#284 isolate another delivery on the same repository and refuse an unlinked restoration",async t => {
  const f = await installation(t);
  const other = fingerprint("another delivery");
  f.live.binding = f.first.binding = other;
  await f.poll();
  const first = f.read().view.environments[0];
  assert.deepEqual(first.attempts,[]);
  assert.equal(first.running,undefined);
  f.tick();
  f.live.binding = f.first.binding = f.binding;
  const rollback = f.deploy({ operation:"rollback",previous:f.first.id });
  Object.assign(f.live,f.observe(rollback));
  await f.poll();
  const env = f.read().view.environments[0];
  assert.equal(env.state,"held");
  assert.ok(env.reasons.includes("rollback"));
});
