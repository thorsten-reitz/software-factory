import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { historyStatus } from "../runner/action-history.ts";
import { loadConfig } from "../runner/config.ts";
import { historyFixture } from "../runner/pr-history-fixture.ts";
import { importPrCI, prSnapshot } from "../runner/pr-source.ts";
import { reviewFixture, roadImport } from "../runner/review-findings-fixture.ts";
import { reviewScope } from "../runner/review-policy.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { perspectiveReview } from "./workspace-perspective-review.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { activeWorkspace } from "./workspace-store.ts";

function fixture(t:TestContext) {
  const { f,shared,other } = reviewFixture(t);
  f.local();
  f.result("failure");
  assert.equal(importPrCI(f.source),"recorded");
  const { project,revision,generation } = shared.target;
  const target = { ...f.target(),project,revision,generation,repoId:f.pr.repoId,issue:shared.access.issue };
  const sources:QueueSources = { prEvidence:() => f.source,reviewReports:() => shared.host };
  const read = (actor = "auditor",locator = target) => perspectiveReview(f.cfg,sources,actor,locator);
  return { f,shared,other,target,sources,read };
}

test("#215 a shared finding keeps its evidence and independent applicability without exposing private references",t => {
  const { f,shared,read } = fixture(t);
  const measure = shared.scope.decision.checks[0].measure;
  shared.mapping.rules = [
    { kind:"required",perspective:"security-data-protection",measure,reason:"Check protected imports." },
    { kind:"excluded",perspective:"architecture-engineering-operations",reason:"No operational impact." },
  ];
  const original = prSnapshot(f.source)!.host.original(f.ci);
  const ref = { reference:fingerprint(original),control:f.ci.control,revision:f.ci.revision };
  assert.equal(shared.publish("private-report",{ attempt:"PRIVATE_ATTEMPT",findings:[{ ...roadImport(),
    evidence:[ref],request:"Inspect the warning. GH_TOKEN=PRIVATE_TOKEN" }] }).save(),"recorded");
  const before = historyStatus(f.cfg);
  const result = read();
  assert.equal(result.state,"available");
  assert.equal(result.applicability.length,4);
  assert.equal(result.applicability.filter(r => r.status === "recommended").length,2);
  assert.equal(result.applicability.find(r => r.status === "required")?.policyRevision,shared.scope.policyRevision);
  assert.equal(result.findings.length,1);
  const [row] = result.findings;
  assert.equal(row.perspectives.length,2);
  assert.ok(row.conflict);
  assert.equal(row.verification,"untested");
  const [account] = row.accounts;
  assert.equal(account.change,roadImport().change);
  assert.equal(account.checked,roadImport().checked);
  assert.equal(account.evidence[0].revision,f.pr.merge);
  assert.equal(account.evidence[0].state,"verified");
  assert.equal(account.evidence[0].result,"failure");
  assert.equal(account.evidence[0].url,f.rows[0].url);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-report|recordDigest|binding|repoId|sourceId|hiddenCount/);
  // A permitted CI check can expose its run attempt. Private report
  // attempts must never appear in the comparison sent to the browser.
  const { evidence,...comparison } = result;
  assert.ok(evidence?.checks.some(c => c.attempt));
  assert.doesNotMatch(JSON.stringify(comparison),/attempt/);
  assert.ok(!JSON.stringify(result).includes(ref.reference));
  f.controls.denied.add("ci");
  assert.equal(read().state,"restricted");
  assert.deepEqual(read().findings,[]);
  assert.deepEqual(historyStatus(f.cfg),before);
});

test("#215 only the exact current actor and PR can read a report, including a drill-down after revocation",t => {
  const { f,shared,other,target,sources,read } = fixture(t);
  const empty = read();
  assert.equal(empty.state,"missing");
  assert.equal(shared.publish("original").save(),"recorded");
  shared.blocked.add("original");
  assert.deepEqual(read(),empty);
  shared.blocked.clear();
  assert.equal(read().findings.length,1);
  for (const actor of ["partial","outsider"]) assert.equal(read(actor).state,"unavailable");
  for (const edit of [{ sourceId:"other" },{ repoId:"other" },{ project:"other" },{ generation:"expired" },
    { revision:"old" },{ head:"d".repeat(40) },{ issue:19 },{ pr:99 }])
    assert.deepEqual(read("owner",{ ...target,...edit }).findings,[]);
  sources.reviewReports = () => other.host;
  assert.deepEqual(read().findings,[]);
  sources.reviewReports = () => { throw Error("PRIVATE_DETAILS"); };
  assert.equal(read().state,"unavailable");
  sources.reviewReports = () => shared.host;
  shared.controls.after = () => { f.controls.access = false; };
  assert.deepEqual(read().findings,[]);
  f.controls.access = true;
  shared.controls.after = () => {};
  assert.equal(read().state,"available");
  assert.equal(perspectiveReview(f.cfg,{},"owner",target).state,"missing");
});

test("#215 earlier findings require a separate grant and never count for the new revision",t => {
  const { f,shared,target,read } = fixture(t);
  assert.equal(shared.publish("early").save(),"recorded");
  f.advance();
  shared.target.subject.head = target.head = f.pr.head;
  shared.mapping.binding = reviewScope(f.cfg,"owner",shared.target,shared.access)!.binding;
  const history = read();
  assert.equal(history.state,"stale");
  assert.equal(history.findings[0].stale,true);
  assert.equal(history.findings[0].verification,"untested");
  assert.equal(history.findings[0].accounts[0].evidenceState,"stale");
  assert.ok(history.applicability.every(a => a.status === "available"));
  shared.controls.retained = false;
  assert.equal(read().state,"missing");
  assert.deepEqual(read().findings,[]);
});

test("#215 merged PRs reopen the retained grant before offering review details",async t => {
  const f = historyFixture(t);
  await f.poll();
  await f.land();
  const cfg = loadConfig(f.path);
  const locator = { ...f.target,project:f.change.origin.project,revision:activeWorkspace(cfg).revision };
  const read = (terminal:"closed"|"merged") => perspectiveReview(loadConfig(f.path),{},"auditor",{ ...locator,terminal });
  assert.equal(read("closed").base,undefined);
  assert.equal(read("merged").base,f.change.pr!.base);
  f.watch.history!.readers = ["owner"];
  f.write();
  assert.equal(read("merged").base,undefined);
});
