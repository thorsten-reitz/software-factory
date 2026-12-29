import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspectHistory, pruneHistory } from "./action-history.ts";
import type { EngineeringHost } from "./engineering-contract.ts";
import { evidenceItem, importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { performTransition, transitionService, transitionSubject } from "./transition-boundary.ts";

function fixture(t: TestContext) {
  const f = engineeringFixture(t), { host, context } = f.second;
  assert.equal(importEngineeringEvidence(host), "recorded");
  const request = (n: number) => ({ id: fingerprint(n), subject: transitionSubject(context, "release") });
  const observed: string[] = [];
  const target = {
    observe: () => observed.at(-1),
    apply: () => { observed.push(context.effect); },
  };
  const log = () => inspectHistory(f.cfg, evidenceItem(context.change)).rows.filter(r => r.service === transitionService);
  const perform = (n: number, resolver: () => EngineeringHost | undefined = () => host) =>
    performTransition(resolver, "release", request(n), target);
  return { ...f, ...f.second, request, observed, target, log, perform };
}

test("#283 only a fresh request can follow a denial, and each exact effect is claimed once", t => {
  const { host, log, perform, observed, context, rerun } = fixture(t);
  const denied = { ...host, decide: input => ({ ...host.decide(input)!, coverage:"observation-only" as const }) } satisfies EngineeringHost;
  assert.equal(perform(1, () => denied),"held");
  assert.equal(perform(1),"held");
  assert.deepEqual(observed,[]);
  assert.equal(perform(2),"applied");
  assert.equal(perform(2),"duplicate");
  rerun("ci","success");
  assert.equal(importEngineeringEvidence(host),"recorded");
  assert.equal(perform(3),"duplicate");
  assert.deepEqual(observed,[context.effect]);
  const receipts = log();
  assert.deepEqual(receipts.map(r => r.kind),["blocked","allowed","dispatch","observed"]);
  assert.equal(receipts[0].reason,"unavailable","monitoring alone cannot establish enforcement");
  assert.ok(receipts.every(r => r.descriptor === transitionSubject(context,"release") &&
    r.rule === fingerprint(["release",context.change.origin.installation])));
  assert.doesNotMatch(JSON.stringify(receipts),/PRIVATE|scanner|off-demo|owner/);
});

test("#283 a missing enforcement proof cannot certify its own boundary", t => {
  const { host, perform, observed, log, originals } = fixture(t);
  const gate: EngineeringHost = { ...host, decide(q) {
    const decision = host.decide(q)!;
    return { ...decision, coverage:"observation-only", outcome:"hold",
      reasons:["enforcement-unverified",...decision.reasons], actions:["verify-boundary"] };
  } };
  assert.equal(perform(1,() => gate),"held");
  originals.set("approval","withdrawn");
  assert.equal(perform(2,() => gate),"held");
  assert.deepEqual(log().map(r => [r.kind,r.reason]),[["blocked","unavailable"],["blocked","verification"]]);
  assert.deepEqual(observed,[]);
});

test("#283 recheck at the effect catches revoked access, policy, head and source changes", t => {
  for (const change of ["access","head","policy","rerun","withdrawn","unavailable","changed-effect"]) {
    const { host, cfg, context, originals, rerun, perform, log, observed } = fixture(t);
    let reads = 0;
    const resolve = () => {
      if (++reads === 2) {
        if (change === "access") cfg.allowedUsers = [];
        if (change === "policy") context.policy = fingerprint("different");
        if (change === "head") context.change.pr!.head = context.change.candidate!.commit = "e".repeat(40);
        if (change === "withdrawn") originals.set("approval","withdrawn");
        if (change === "changed-effect") context.effect = fingerprint("another effect");
        if (change === "unavailable") return;
        if (change === "rerun") {
          rerun("ci","success");
          assert.equal(importEngineeringEvidence(host),"recorded");
        }
      }
      return host;
    };
    assert.equal(perform(1,resolve),"held",change);
    assert.deepEqual(observed,[]);
    assert.deepEqual(log().map(r => r.kind),["allowed","blocked"]);
  }
});

test("#283 even the final decision callback cannot preserve an approval it just withdrew", t => {
  const { perform, host, originals, observed } = fixture(t);
  let count = 0;
  assert.equal(perform(1,() => ({ ...host, decide(q) {
    const decision = host.decide(q);
    if (++count === 2) originals.set("approval","withdrawn");
    return decision;
  } })),"held");
  assert.equal(count,2);
  assert.deepEqual(observed,[]);
});

test("#283 an interrupted dispatch reconciles only the exact observation and never sends twice", t => {
  const { cfg, perform, target, context, observed, log } = fixture(t);
  let calls = 0;
  target.apply = () => { calls++; throw Error("lost response"); };
  assert.equal(perform(1),"uncertain");
  assert.equal(perform(1),"uncertain");
  observed.push(fingerprint("unrelated"));
  assert.equal(perform(2),"uncertain");
  assert.deepEqual(log().map(r => r.kind),["allowed","dispatch"]);
  observed.push(context.effect);
  assert.equal(perform(1),"duplicate");
  assert.deepEqual(log().map(r => r.kind),["allowed","dispatch","observed"]);
  cfg.actionHistoryDays = 1;
  assert.ok(pruneHistory(cfg,Date.now()+86400001));
  assert.equal(perform(3),"uncertain");
  assert.equal(calls,1);
});

test("#283 no outward write for untrusted callers, supplied claims, stale subjects or damaged history", t => {
  const { cfg, host, target, request, observed, perform } = fixture(t);
  assert.equal(perform(1,() => ({ ...host, actor:"partial" })),"held");
  const extra = { ...request(2), allow:true };
  assert.equal(performTransition(() => host,"release",extra,target),"held");
  assert.equal(performTransition(() => host,"merge",request(3),target),"held");
  unlinkSync(join(cfg.dataDir,"action-position"));
  assert.equal(perform(4),"held");
  assert.deepEqual(observed,[]);
});
