import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { acceptanceEvidence, acceptanceStore, type Acceptance } from "./acceptance-store.ts";
import { historyStatus } from "./action-history.ts";
import { registerSession } from "./agent-limits.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import { recordFossAccess } from "./foss-access.ts";
import { historyFixture } from "./pr-history-fixture.ts";
import type { PrSource } from "./pr-source.ts";
import { publicationEffects } from "./publication-effects.ts";
import { publicationObservation } from "./publication-observation.ts";
import { recordingPublication, sendPublication } from "./publication-receiver.ts";
import { publicationStore, type PublicationRecord } from "./publication-store.ts";
import { reviewedAcceptance, retainedAcceptance } from "./review-acceptance.ts";
import { reviewEvidence } from "./review-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";
import type { ReportPlan } from "./supervised-report-event.ts";
import { registerAcceptance } from "./transition-history-fixture.ts";

// Use the recording receiver and the actual witnessed #248 and #249
// shapes. The synthetic mismatch is independent of any supplied report.
function fixture(t: TestContext, mode = "rework") {
  const { cfg, first, revision } = engineeringFixture(t);
  cfg.maxReworks = 1;
  const { execution, change, checks } = first.context, { origin } = change;
  origin.route = "recording";
  const { issue } = origin, build = checks[0].execution, at = Date.now();
  const grantRevision = fingerprint("grants");
  const access = (project: string, result: "passed" | "failed") => recordFossAccess(cfg,"author",{
    project, result, grantRevision, repo: issue.repo, generation:revision, bindingRevision:revision,
    reference:project + "-" + result,
  });
  for (const project of origin.projects) access(project,"passed");
  registerSession(cfg,{ repo: issue.repo, issue: issue.number, session: execution.session, owner: "owner" });
  const identities = { check:"checker", build:"builder", accept:"assessor" };
  const { target, commit, push, pull } = publicationEffects(origin, {
    report: { issue, identities, revision:fingerprint("reviewed issue"), audience:"public" },
    baseRef:"main", headRef:"factory/43", rules:fingerprint("rules"), scan:"candidate", at:Math.floor(at/1000),
  }, build, origin.specification.commit, change.candidate!.tree!, { "roads.js":"PRIVATE_PATCH" })!;
  const { receiver, state } = recordingPublication(target);
  sendPublication(receiver,push,() => true);
  sendPublication(receiver,pull,() => true);
  const p: PublicationRecord = { target, execution:build, origin:fingerprint(origin), binding:fingerprint(target),
    head:pull.head, tree:pull.tree, parent:pull.parent, pull:state.pulls[0], recipient:fingerprint(identities),
    assessor:identities.accept, checked:fingerprint("brief"), reference:fingerprint(state.writes),
    rows:[commit,push,pull].map((effect,i) => {
      const payload = fingerprint(effect);
      return { kind: effect.kind, key:effect.key, payload,
        intent:{ at,payload,actor:origin.actor,scope:fingerprint("scope"),policy:origin.policy,evidence:fingerprint("proof") },
        observed:{ at,reference:state.writes[i-1]?.reference ?? fingerprint(commit) } };
    }),
  };
  assert.ok(publicationStore(cfg,build).append(0,p,at));
  const proof = publicationObservation({ cfg, origin, actor:"owner" },p,p.rows[2])!;
  assert.equal(importEngineeringEvidence(proof.host),"recorded");
  const q = queue(cfg);
  q.jobs.push({ execution:build,origin,decision:fingerprint("build"),requested:at,started:at,
    confirmed:{ at, reference:p.reference!, outcome:"passed" } },
    { execution,origin,decision:fingerprint("accept"),requested:at,started:at,previous:build.attempt });
  assert.ok(q.save());
  const worker = fingerprint("worker"), scenario = fingerprint("PRIVATE_LOOP");
  const record: Acceptance = { execution, build, worker, grantRevision, origin:p.origin, publication:p.reference!,
    assessor:mode === "self" ? "BUILDER" : p.assessor, builder:p.target.identity, limit:1, returns:0,
    count:1, checked:p.checked, startedAt:at, examples:[] };
  const journal = acceptanceStore(cfg,execution);
  assert.ok(journal.append(0,record,at));
  record.stage = "rework";
  const check = { execution, kind:"acceptance" as const, producer:record.assessor, control:"acceptance-S-1",
    source:fingerprint([p.checked,worker,scenario]), run:fingerprint([execution,p.reference,scenario]),
    revision:p.head, attempt:mode === "other-attempt" ? "other" : execution.attempt };
  record.examples.push({ scenario, criterion:"AC-1", observation:{ format:"factory-engineering-observation/v1",
    check, change:proof.original.change, observedAt:at, startedAt:at, expiresAt:at+3600000,
    result:"failure", raw:"mismatch", original:fingerprint("PRIVATE_REPLY") } });
  assert.ok(journal.append(1,record,at));
  if (mode !== "unwitnessed") assert.equal(importEngineeringEvidence(acceptanceEvidence(cfg,"owner",record)),"recorded");
  const plan: ReportPlan = { origin, execution, pr:proof.original.change.pr!, stage:"rework", sequence:1,
    language:"en", summary:"Check the road network again." };
  return { cfg, state, plan, record, access, read:() => reviewedAcceptance(cfg,plan,receiver) };
}

test("#214 a supervised counterexample keeps its actual attempt, tested head and private original", t => {
  const f = fixture(t);
  const before = historyStatus(f.cfg), view = f.read();
  assert.deepEqual(view,{ builder:"builder", producer:"assessor", stage:"rework",
    checks:[{ criterion:"AC-1", scenario:"S-1", result:"failure", ref:{ control:"acceptance-S-1",
      revision:f.plan.pr!.head, reference:fingerprint(f.record.examples[0].observation) } }] });
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|mismatch|session|worker/);
  assert.deepEqual(f.read(),view);
  assert.deepEqual(historyStatus(f.cfg),before);
  assert.equal(f.state.writes.length,2);
  f.plan.stage = "accepted";
  assert.equal(f.read(),undefined);
  f.plan.stage = "rework";
  const pr = f.plan.pr!;
  f.plan.pr = { ...pr, sourceId:"replacement" };
  assert.equal(f.read(),undefined);
  f.plan.pr = pr;
  f.state.head = "9".repeat(40);
  assert.equal(f.read(),undefined);
  f.state.head = f.plan.pr!.head;
  assert.deepEqual(f.read(),view);
  f.access(f.plan.origin.projects[1],"failed");
  assert.equal(f.read(),undefined);
});

test("#214 refuse self-reports, missing witness, wrong attempt or a superseded acceptance", t => {
  for (const mode of ["self","unwitnessed","other-attempt"]) assert.equal(fixture(t,mode).read(),undefined,mode);
  const f = fixture(t), q = queue(f.cfg);
  const previous = q.jobs.at(-1)!;
  previous.confirmed = { at:Date.now(), reference:fingerprint(f.record), outcome:"passed" };
  assert.ok(q.save());
  assert.equal(f.read(),undefined,"a mismatch cannot become a confirmed pass");
  const corrected = queue(f.cfg);
  corrected.jobs.at(-1)!.confirmed!.outcome = "rework";
  assert.ok(corrected.save());
  assert.equal(f.read()?.stage,"rework");
  const next = queue(f.cfg);
  next.jobs.push({ ...previous, confirmed:undefined, execution:{ ...previous.execution,attempt:"later" } });
  assert.ok(next.save());
  assert.equal(f.read(),undefined);
});

test("#214 the installed PR reader resolves only the authorised acceptance original", async t => {
  const f = historyFixture(t);
  const { observation } = registerAcceptance(f);
  assert.equal(await f.poll(),"ready");
  const source = f.source(), { control, revision } = observation.check, base = f.change.pr!.base;
  const ref = { control, revision, reference:fingerprint(observation) };
  const read = (patch:Partial<PrSource> = {}, actor = "auditor") =>
    reviewEvidence({ ...source, ...patch },actor,f.target,base,ref);
  const before = historyStatus(f.cfg);
  const actual = read();
  assert.deepEqual(actual,{ kind:"acceptance", state:"verified", result:"success", route:"supervised",
    synthetic:true, control, revision, observedAt:observation.observedAt });
  assert.doesNotMatch(JSON.stringify(actual),/PRIVATE|reference|matched|session|worker/);
  assert.equal(read({},"partial"),undefined);
  assert.equal(read({ history:undefined }),undefined);
  assert.equal(read({ visible:() => false }),undefined);
  assert.equal(retainedAcceptance(source,"auditor",f.target,"e".repeat(40),ref),undefined);
  assert.equal(retainedAcceptance(source,"auditor",f.target,base,{ ...ref,control:"acceptance-S-2" }),undefined);
  const grant = source.history!("auditor")!;
  let reads = 0;
  assert.equal(read({ history:() => ++reads === 1 ? grant : undefined }),undefined);
  grant.attempts.at(-1)!.actor = "builder";
  assert.equal(read({ history:() => grant }),undefined);
  assert.deepEqual(historyStatus(f.cfg),before);
  const clock = t.mock.method(Date,"now",() => observation.expiresAt);
  const expired = read();
  assert.equal(expired?.state,"stale");
  assert.equal(expired?.result,undefined);
  clock.mock.restore();
  f.watch.history!.readers = ["owner"];
  f.write();
  assert.equal(read(),undefined);
  assert.equal(retainedAcceptance(f.source(),"auditor",f.target,base,ref),undefined);
});
