import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { historyStatus } from "./action-history.ts";
import { importPrCI, prSnapshot } from "./pr-source.ts";
import { readReview } from "./review-findings.ts";
import { reviewFixture, roadImport } from "./review-findings-fixture.ts";
import { indexReview, reviewIndex } from "./review-journal.ts";
import { reviewScope } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";

test("#213 shared identity, separate repositories, independent accounts and replay after a lost reply",t => {
  const { f,shared,other } = reviewFixture(t);
  const build = shared.publish("first");
  assert.equal(build.save(),"recorded");
  const before = historyStatus(f.cfg);
  assert.equal(build.save(),"replayed");
  assert.deepEqual(historyStatus(f.cfg),before);
  assert.equal(other.publish("first").save(),"recorded");
  const one = shared.read()!, two = other.read()!;
  assert.equal(one.pr,two.pr);
  assert.equal(one.synthetic,false,"the fixture models the supervised staging route");
  assert.equal(one.findings.length,1);
  const row = one.findings[0];
  assert.deepEqual(row.perspectives.sort(),["product-delivery-domain","ui-ux"]);
  assert.notEqual(row.id,two.findings[0].id);
  assert.equal(row.accounts[0].reported,"passed");
  assert.equal(row.accounts[0].evidenceState,"missing");
  assert.equal(one.applicability.filter(r => r.status === "recommended").length,2);
  assert.equal(shared.publish("second",{ phase:"acceptance",producer:"verifier",attempt:"accept-2",
    findings:[{ ...roadImport(),result:"failed",checked:"An endpoint was discarded." }] }).save(),"recorded");
  const result = shared.read()!;
  assert.equal(result.findings.length,1);
  assert.equal(result.findings[0].id,row.id);
  assert.ok(result.findings[0].conflict);
  assert.deepEqual(result.findings[0].accounts.map(a => [a.phase,a.producer,a.attempt,a.reported]),
    [["build","builder","build-1","passed"],["acceptance","verifier","accept-2","failed"]]);
  assert.equal(new Set(result.findings[0].accounts.map(a => a.source)).size,2);
  assert.deepEqual(other.read(),two);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|sourceId|repoId|recordDigest|hiddenCount|approval/);
});

test("#213 the original tested merge can contradict a report without conferring assessment authority",t => {
  const { f,shared } = reviewFixture(t);
  f.local();
  f.result("failure");
  assert.equal(importPrCI(f.source),"recorded");
  shared.host.engineering = f.source;
  const original = prSnapshot(f.source)!.host.original(f.ci);
  const ref = { control:f.ci.control,revision:f.ci.revision,reference:fingerprint(original) };
  const row = shared.publish("ci-report",{ findings:[{ ...roadImport(),evidence:[ref] }] });
  assert.equal(row.save(),"recorded");
  const unchanged = historyStatus(f.cfg);
  const view = shared.read()!;
  const finding = view.findings[0], check = finding.accounts[0].evidence[0];
  assert.ok(finding.conflict);
  assert.deepEqual([check.state,check.result,check.revision],["verified","failure",f.pr.merge]);
  assert.notEqual(check.revision,view.head);
  assert.doesNotMatch(JSON.stringify(view),new RegExp(ref.reference + "|PRIVATE_|session|approved"));
  f.controls.denied.add("ci");
  assert.deepEqual(shared.read()!.findings,[]);
  assert.deepEqual(historyStatus(f.cfg),unchanged);
});

test("#213 a head or base change leaves only authorised history and changes no other repository",t => {
  const { f,shared,other } = reviewFixture(t);
  const { target,access,mapping } = shared;
  assert.equal(shared.publish("old").save(),"recorded");
  assert.equal(other.publish("other").save(),"recorded");
  const before = other.read(), first = shared.read()!.findings[0];
  for (const [key,sha] of [["head","d"],["base","e"]] as const) {
    const old = structuredClone(target);
    target.subject[key] = sha.repeat(40);
    assert.equal(readReview(shared.host,"auditor",old),undefined);
    assert.equal(shared.read(),undefined,"do not reuse an applicability decision from another revision");
    mapping.binding = reviewScope(f.cfg,"owner",target,access)!.binding;
    const view = shared.read()!;
    assert.ok(view.findings.every(row => row.stale && row.accounts.every(a => a.evidenceState === "stale")));
    assert.equal(view.findings[0].id,first.id);
    assert.ok(view.applicability.every(r => r.status === "available"));
    shared.controls.retained = false;
    assert.deepEqual(shared.read()!.findings,[]);
    shared.controls.retained = true;
    assert.equal(shared.publish("new-" + key).save(),"recorded");
    const current = shared.read()!.findings.filter(r => !r.stale);
    assert.equal(current.length,1);
    assert.notEqual(current[0].id,first.id);
    assert.deepEqual(other.read(),before);
  }
});

test("#213 unsupported reports, wrong producer and mismatched commits are isolated from valid originals",t => {
  const { f,shared } = reviewFixture(t);
  const { target,access } = shared;
  const good = shared.publish("good");
  assert.equal(good.save(),"recorded");
  const original = shared.read();
  const wrong = shared.publish("wrong",{ subject:{...target.subject,head:"9".repeat(40)} });
  assert.equal(wrong.save(),"invalid");
  assert.equal(indexReview(f.cfg,target,access,{ ...good.pin,origin:{ ...good.pin.origin,producer:"forged" } },good.report),"invalid");
  assert.equal(indexReview(f.cfg,target,access,good.pin,{ ...good.report,format:"factory-review/v2" }),"invalid");
  assert.equal(indexReview(f.cfg,{ ...target,generation:"prior" },access,good.pin,good.report),"invalid");
  assert.equal(indexReview(f.cfg,{ ...target,project:"other" },access,good.pin,good.report),"invalid");
  assert.equal(indexReview(f.cfg,target,access,good.pin,{ ...good.report,required:true }),"invalid");
  assert.equal(indexReview(f.cfg,target,access,good.pin,{ ...good.report,findings:[{...roadImport(),result:"failed"}] }),"invalid");
  const lost = shared.publish("lost");
  assert.equal(lost.save(),"recorded");
  shared.originals.set("lost",{ ...lost.report,format:"future-report" });
  assert.deepEqual(shared.read(),original);
  shared.originals.set("lost",{ ...lost.report,subject:wrong.report.subject });
  assert.deepEqual(shared.read(),original);
  assert.equal(reviewIndex(f.cfg,target,access).version,2);
  assert.deepEqual(shared.read("partial"),undefined);
  assert.deepEqual(shared.read("operator"),undefined);
  for (const change of [{ project:"other" },{ generation:"prior" },{ revision:"prior" },
    { subject:{...target.subject,sourceId:"other"} },{ subject:{...target.subject,repoId:"other"} }])
    assert.equal(readReview(shared.host,"owner",{ ...target,...change }),undefined);
});

test("#213 restrictions on any input hide the entire account, including its contribution to conflicts and recommendations",t => {
  const { shared } = reviewFixture(t);
  const visible = shared.publish("visible");
  assert.equal(visible.save(),"recorded");
  const original = shared.read();
  const parent = shared.publish("hidden-input");
  const privateReport = shared.publish("private-source",{
    producer:"PRIVATE_ACTOR",phase:"acceptance",findings:[{ ...roadImport(),perspectives:["security-data-protection"],
      checked:"PRIVATE_OBSERVATION",result:"failed" }],
  },parent.row);
  assert.equal(privateReport.save(),"recorded");
  assert.equal(shared.read()!.findings[0].conflict,true);
  shared.blocked.add("hidden-input");
  assert.deepEqual(shared.read(),original);
  shared.blocked.clear();
  parent.row.handling.destinations = ["other"];
  assert.deepEqual(shared.read(),original);
  parent.row.handling.destinations = ["review"];
  shared.controls.after = () => { shared.blocked.add("visible"); };
  assert.equal(shared.read(),undefined,"do not deliver a response interrupted by revocation");
  shared.controls.after = () => {};
  shared.blocked.clear();
  const logs:string[] = [];
  for (const method of ["error","log","warn"] as const) t.mock.method(console,method,(...args:unknown[]) => logs.push(String(args)));
  shared.controls.after = () => { throw Error("PRIVATE_OBSERVATION"); };
  assert.equal(shared.read(),undefined);
  assert.deepEqual(logs,[]);
  shared.controls.after = () => { shared.controls.available = false; };
  assert.equal(shared.read(),undefined);
  shared.controls.available = true;
  shared.controls.after = () => {};
  assert.ok(shared.read()?.findings[0].conflict);
});

test("#213 a last-read revocation prevents release even when both report reads returned identical bytes",t => {
  const { shared } = reviewFixture(t);
  assert.equal(shared.publish("first").save(),"recorded");
  let reads = 0;
  shared.controls.after = () => { if (++reads === 2) shared.blocked.add("first"); };
  assert.equal(shared.read(),undefined);
  assert.equal(reads,2);
  assert.deepEqual(shared.read()!.findings,[]);
  shared.blocked.clear();
  assert.equal(shared.read()!.findings.length,1);
});

test("#213 inherited deployment restrictions and handling obligations require positive confirmation before reading",t => {
  const { shared } = reviewFixture(t);
  const parent = shared.publish("private-input");
  assert.equal(shared.publish("derived",{},parent.row).save(),"recorded");
  const sources = shared.host.sources;
  let eligible = false, reads = 0;
  shared.controls.after = () => { reads++; };
  for (const flags of [{ deploymentRules:["strict-eu"] },{ obligations:["restricted"] }]) {
    const install = (confirm:boolean) => {
      shared.host.sources = (login,target) => {
        const live = sources(login,target);
        return { ...live,
          current:row => row.id === parent.row.id ? { ...live.current(row)!,flags } : live.current(row),
          satisfies:confirm ? handling => eligible && !!(handling.deploymentRules?.includes("strict-eu") ||
            handling.obligations.includes("restricted")) : undefined,
        };
      };
    };
    reads = 0;
    install(false);
    assert.deepEqual(shared.read()!.findings,[]);
    install(true);
    assert.deepEqual(shared.read()!.findings,[]);
    assert.equal(reads,0);
    eligible = true;
    assert.equal(shared.read()!.findings.length,1);
    eligible = false;
  }
});

test("#213 only a current scoped policy mapping requires or excludes a perspective",t => {
  const { shared } = reviewFixture(t);
  const { mapping,scope } = shared;
  assert.ok(scope.decision.policyReady && !scope.decision.ready);
  const measure = scope.decision.checks[0].measure;
  const required = { perspective:"security-data-protection" as const,kind:"required" as const,
    reason:"Inspect the changed permission check.",measure };
  const excluded = { perspective:"ui-ux" as const,kind:"excluded" as const,reason:"Only the import API changed." };
  mapping.rules = [required,excluded];
  const page = shared.read()!;
  assert.deepEqual(page.findings,[]);
  assert.deepEqual(page.applicability.find(r => r.status === "required"),{
    perspective:required.perspective,status:"required",reason:required.reason,policyRevision:scope.policyRevision,
  });
  assert.deepEqual(page.applicability.find(r => r.perspective === "ui-ux")?.exclusion,
    { binding:scope.binding,reason:excluded.reason });
  mapping.rules = [{...excluded,reason:" "}];
  assert.equal(shared.read(),undefined);
  mapping.rules = [required,{ ...excluded,perspective:required.perspective }];
  assert.equal(shared.read(),undefined);
  mapping.rules = [{ ...required,measure:{...measure,revision:measure.revision+1} }];
  assert.equal(shared.read(),undefined);
  mapping.rules = [required];
  mapping.policyRevision = fingerprint("old");
  assert.equal(shared.read(),undefined);
});

test("#213 a recording stays separate from supervised review and a damaged checkpoint cannot be overwritten",t => {
  const { f,shared } = reviewFixture(t);
  shared.access.route = "recording";
  shared.mapping.binding = reviewScope(f.cfg,"owner",shared.target,shared.access)!.binding;
  const sample = shared.publish("sample");
  assert.equal(sample.save(),"recorded");
  assert.equal(shared.read()!.synthetic,true);
  const root = join(f.cfg.dataDir!,"workbench-sessions");
  const slots = readdirSync(root).map(dir => join(root,dir,"1.json")).filter(path =>
    JSON.parse(readFileSync(path,"utf8")).value.pins?.[0]?.source?.recordDigest === sample.pin.source.recordDigest);
  assert.equal(slots.length,1);
  const [checkpoint] = slots;
  const bytes = readFileSync(checkpoint);
  assert.doesNotMatch(bytes.toString(),/Flag disconnected|PRIVATE_SOURCE|road-import|uncertainty|claims/);
  writeFileSync(checkpoint,"{");
  assert.equal(shared.read(),undefined);
  assert.equal(sample.save(),"unavailable");
  assert.equal(readFileSync(checkpoint,"utf8"),"{");
  writeFileSync(checkpoint,bytes);
  assert.equal(sample.save(),"replayed");
  assert.equal(shared.read()!.findings.length,1);
  shared.access.route = "supervised";
  shared.mapping.binding = shared.scope.binding;
  assert.deepEqual(shared.read()!.findings,[]);
});

test("#213 legacy PRs have no invented evidence or recommendations",t => {
  const { f,shared } = reviewFixture(t);
  shared.access.route = "legacy";
  delete shared.access.issue;
  const scope = reviewScope(f.cfg,"owner",shared.target,shared.access)!;
  assert.notEqual(scope.decision.workItem,shared.scope.decision.workItem);
  shared.mapping.binding = scope.binding;
  shared.mapping.policyRevision = scope.policyRevision;
  shared.host.sources = () => { throw Error("No source service installed"); };
  const view = shared.read()!;
  assert.equal(view.route,"legacy");
  assert.deepEqual(view.findings,[]);
  assert.ok(view.applicability.length === 4 && view.applicability.every(p => p.status === "available"));
  assert.equal(shared.publish("cannot-upgrade").save(),"invalid");
});
