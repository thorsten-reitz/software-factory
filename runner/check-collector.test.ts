import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installedCheckSource, pollOriginalChecks } from "./check-collector.ts";
import { installedFixture } from "./check-collector-fixture.ts";
import { checkScope } from "./check-scope.ts";
import { loadConfig } from "./config.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { prEvidenceHistory, readPrEvidence } from "./pr-evidence.ts";

function reader(f: ReturnType<typeof installedFixture>) {
  const { repoId,pr } = f.target;
  const source = () => installedCheckSource(loadConfig(f.path),repoId,pr)!;
  const read = (login = "auditor") => readPrEvidence(source(),login,f.target);
  const history = (login = "auditor") => prEvidenceHistory(source(),login,f.target);
  const ci = () => read()!.checks.filter(c => c.kind === "check");
  return { source,read,history,ci };
}

test("#281 installed collector joins the assessed matrix and witnessed local checks, restart is read-only", async t => {
  const f = installedFixture(t);
  const r = reader(f);
  assert.ok(checkScope(f.cfg,f.id));
  assert.deepEqual(r.ci().map(c => c.result),["unknown","unknown"]);
  assert.equal(await pollOriginalChecks(loadConfig(f.path)),"ready");
  const view = r.read()!;
  assert.equal(view.tested,false);
  assert.ok(view.checks.some(c => c.kind === "secret-scan" && c.result === "success"));
  assert.deepEqual(r.ci().map(c => [c.result,c.revision,c.attempt]),[
    ["success",f.watch.merge,"2"],["success",f.watch.merge,"2"],
  ]);
  const before = r.history();
  assert.equal(before.filter(c => c.kind === "check").length,2);
  assert.ok(before.every(c => c.reference.length === 64));
  assert.doesNotMatch(JSON.stringify([view,before]),/PRIVATE|Bearer|recorded-actions/);
  assert.equal(await pollOriginalChecks(loadConfig(f.path)),"ready");
  assert.deepEqual(r.history(),before);
  assert.equal(r.read("partial"),undefined);
  assert.equal(r.read("unknown"),undefined);
  assert.deepEqual(r.history("partial"),[]);
  const unrelated = structuredClone(f.original);
  unrelated.check.control = "private-review";
  unrelated.check.run = "different-run";
  unrelated.change.candidate!.tree = "e".repeat(40);
  assert.equal(importEngineeringEvidence({ ...f.buildHost, original:() => unrelated,
    current:() => ({ ...f.buildHost.current()!,change:unrelated.change,checks:[unrelated.check] }) }),"recorded");
  assert.ok(!r.history().some(row => row.reference === fingerprint(unrelated)));
  assert.deepEqual(r.history(),before);
});

test("#281 documentation-only jobs report skipped steps. Missing, failed and interrupted reads recover independently", async t => {
  const f = installedFixture(t,true), r = reader(f);
  const { ci,cfg } = f;
  for (const job of ci.jobs) job.steps[1].conclusion = "skipped";
  f.record();
  assert.equal(await pollOriginalChecks(cfg),"ready");
  assert.equal(f.inventory.asset,"documentation");
  const [first,second] = r.ci();
  assert.equal(first.raw,"skipped");
  assert.equal(second.result,"skipped");
  assert.match(first.name!,/Checks \(Java 21\) · Run all checks/);
  const app = ci.checks[0].app;
  app.id++;
  f.record();
  assert.equal(await pollOriginalChecks(cfg),"unavailable");
  const [denied,other] = r.ci();
  assert.equal(denied.result,"unknown");
  assert.equal(denied.observedAt,first.observedAt);
  assert.equal(denied.raw,undefined);
  assert.equal(denied.url,undefined);
  assert.deepEqual(other,second);
  app.id--;
  const page = ci.responses.get(ci.runPath);
  ci.responses.set(ci.runPath,{ total_count:0,workflow_runs:[] });
  f.record();
  await pollOriginalChecks(cfg);
  assert.ok(r.ci().every(c => c.required && c.result === "missing"));
  ci.responses.set(ci.runPath,page);
  f.record();
  await pollOriginalChecks(cfg);
  const key = checkScope(cfg,f.id)!.key;
  writeFileSync(join(cfg.dataDir,"checks-" + key + ".json"),"{}");
  assert.ok(r.ci().every(c => c.result === "unknown" && c.observedAt === first.observedAt));
  unlinkSync(f.file);
  assert.equal(await pollOriginalChecks(cfg),"unavailable");
  assert.ok(r.ci().every(c => c.result === "unknown"));
  f.record();
  assert.equal(await pollOriginalChecks(loadConfig(f.path)),"ready");
  assert.deepEqual(r.ci(),[first,second]);
});

test("#281 pending completes once. A terminal contradiction is held across restarts and a fresh attempt can recover", async t => {
  const f = installedFixture(t), r = reader(f), { ci,cfg } = f;
  const job = ci.jobs[0], check = ci.checks[0];
  const completed = job.completed_at;
  // Each matrix job retains its own last observation during an outage.
  const second = Date.parse(completed!) + 1;
  ci.jobs[1].completed_at = new Date(second).toISOString();
  const result = (status:string,conclusion:string | null) => {
    Object.assign(job,{ status,conclusion,completed_at:conclusion ? completed : null });
    Object.assign(check,{ status,conclusion });
    f.record();
    return pollOriginalChecks(cfg);
  };
  await result("in_progress",null);
  assert.equal(r.ci()[0].result,"pending");
  await result("completed","success");
  assert.equal(r.ci()[0].result,"success");
  await result("queued",null);
  assert.equal(r.ci()[0].result,"stale");
  assert.equal(await result("completed","success"),"ready");
  assert.equal(r.ci()[0].result,"success");
  assert.equal(await result("completed","failure"),"conflict");
  assert.equal(await result("completed","success"),"conflict");
  assert.equal(r.ci()[0].result,"unknown");
  assert.ok(r.history().some(c => c.state === "conflict"));
  const old = structuredClone(ci.responses);
  ci.run.run_attempt++;
  f.record();
  assert.equal(await pollOriginalChecks(cfg),"unavailable");
  assert.equal(r.ci()[1].observedAt,second);
  assert.equal(r.ci()[1].result,"unknown");
  for (const j of ci.jobs) j.run_attempt++;
  ci.responses.set(ci.jobPath.replace("/attempts/2/","/attempts/3/"),ci.responses.get(ci.jobPath));
  assert.equal(await result("completed","cancelled"),"ready");
  assert.equal(r.ci()[0].result,"cancelled");
  assert.equal(r.ci()[0].attempt,"3");
  writeFileSync(f.file,JSON.stringify(Object.fromEntries(old)));
  await pollOriginalChecks(loadConfig(f.path));
  assert.ok(r.ci().every(c => c.result === "stale"));
  f.record();
  await pollOriginalChecks(cfg);
  assert.equal(r.ci()[0].result,"cancelled");
  ci.pull.head.sha = "f".repeat(40);
  f.record();
  await pollOriginalChecks(cfg);
  assert.ok(r.ci().every(c => c.result === "stale"));
  assert.ok(r.history().some(c => c.result === "cancelled" && c.state === "stale"));
});

test("#281 recheck the live host grant, pinned inventory and workspace even during collection", async t => {
  const f = installedFixture(t), r = reader(f);
  const { cfg,watch,target } = f;
  const prior = r.source();
  const running = pollOriginalChecks(cfg);
  watch.readers = ["owner"];
  f.write();
  assert.equal(await running,"unavailable");
  assert.equal(readPrEvidence(prior,"auditor",target),undefined);
  assert.equal(r.read("auditor"),undefined);
  assert.ok(r.read("owner")!.checks.filter(c => c.kind === "check").every(c => c.result === "unknown"));
  assert.equal(await pollOriginalChecks(cfg),"ready");
  assert.deepEqual(r.history("auditor"),[]);
  const pin = watch.ref;
  watch.ref = "f".repeat(64);
  f.write();
  assert.equal(r.source(),undefined);
  watch.ref = pin;
  f.write();
  assert.ok(r.source());
  f.assess(["src/auth/login.ts"]);
  assert.equal(r.source(),undefined);
  assert.equal(await pollOriginalChecks(cfg),"unavailable");
  delete cfg.checkEvidence;
  f.write();
  assert.equal(await pollOriginalChecks(cfg),"unavailable");
});

test("#281 job pins survive reordered or reduced matrices and changed lifetimes", async t => {
  const f = installedFixture(t), r = reader(f);
  assert.equal(await pollOriginalChecks(f.cfg),"ready");
  f.settings.ttlMs /= 2;
  f.write();
  assert.equal(await pollOriginalChecks(f.cfg),"ready");
  assert.ok(r.ci().every(c => c.result === "success"));
  f.ci.run.run_attempt++;
  f.record();
  assert.equal(await pollOriginalChecks(f.cfg),"unavailable");
  f.ci.run.run_attempt--;
  f.record();
  const matrix = f.watch.jobs;
  f.watch.jobs = [matrix[1]];
  f.write();
  await pollOriginalChecks(f.cfg);
  assert.deepEqual(r.ci().map(c => c.result),["stale"]);
  f.watch.jobs = matrix.reverse();
  f.write();
  f.ci.run.run_attempt++;
  f.ci.jobs.forEach(j => j.run_attempt++);
  f.ci.responses.set(f.ci.jobPath.replace("/attempts/2/","/attempts/3/"),f.ci.responses.get(f.ci.jobPath));
  f.record();
  assert.equal(await pollOriginalChecks(f.cfg),"ready");
  assert.ok(r.ci().every(c => c.result === "success" && c.attempt === "3"));
});

test("#281 incomplete registrations, unreviewed steps, missing requirements and mismatched deployment stay unavailable", async t => {
  const f = installedFixture(t), r = reader(f);
  for (const edits of [
    { jobs:[] },{ jobs:[{ ...f.watch.jobs[0],control:"unregistered" }] },
    { jobs:[{ ...f.watch.jobs[0],steps:[] }] }, { merge:undefined }, { expiresAt:Date.now()-1 },
  ]) {
    f.settings.watches = [{ ...f.watch,...edits }];
    f.write();
    assert.equal(r.source(),undefined);
  }
  f.settings.watches = [f.watch];
  f.settings.provider = "github-actions";
  f.write();
  assert.equal(r.source(),undefined);
});
