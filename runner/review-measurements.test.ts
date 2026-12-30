import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { measurementFixture } from "../admin/workspace-measurement-fixture.ts";
import { readPrEvidence } from "./pr-evidence.ts";
import { readMeasurements } from "./review-measurements.ts";
import { scopedReviewContext } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sourceRef,type ProvenanceRecord } from "./security-provenance.ts";

function fixture(t:TestContext) {
  const state = measurementFixture(t);
  const { f,shared,registration,measurements } = state;
  const target = { ...f.target(),revision:f.revision };
  const evidence = readPrEvidence(f.source,"owner",target)!;
  const context = scopedReviewContext(f.source,shared.host,"owner",target,evidence)!;
  const finding = context.view.findings[0];
  const open = (original?:string) => readMeasurements(context,measurements,"owner",evidence,finding.id,original);
  function repin(value:unknown,changes:Partial<ProvenanceRecord> = {}) {
    const id = "baseline-run";
    const row = { ...shared.registry.get(id)!,fingerprint:fingerprint(value),...changes };
    shared.registry.set(id,row);
    shared.originals.set(id,value);
    registration.baseline.performance = sourceRef(row);
  }
  return { ...state,evidence,context,finding,open,repin };
}

test("#217 only a current security or operations finding with the registered check and policy can compare",t => {
  const { registration,measurements,open,evidence,finding } = fixture(t);
  assert.ok(open());
  const { lookup } = measurements;
  const { requirement,subject } = registration;
  for (const change of [{ binding:"withdrawn" },{ key:"different" },{ control:"unknown" },
    { subject:{ ...subject,sourceId:"another-pr" } },{ subject:{ ...subject,base:subject.head } },
    { requirement:{ ...requirement,revision:requirement.revision+1 } }]) {
    measurements.lookup = (...args) => ({ ...lookup(...args)!,...change });
    assert.equal(open(),undefined);
  }
  measurements.lookup = lookup;
  evidence.restricted = true;
  assert.equal(open(),undefined);
  evidence.restricted = false;
  finding.perspectives = ["ui-ux"];
  assert.equal(open(),undefined);
});

test("#217 immutable captures reject swapped revisions, changed content, unexpected fields and expired originals",t => {
  const { open,shared,repin,baselineRun,proposedRun,registration } = fixture(t);
  const initial = open()!;
  const old = initial.baseline.performance;
  assert.ok("original" in old && old.original);
  const link = old.original;
  shared.originals.set("baseline-run",proposedRun);
  assert.deepEqual(open()!.baseline.performance,{state:"unavailable"});
  for (const [record,state] of [
    [proposedRun,"stale"],[{ ...baselineRun,expiresAt:Date.now()-1 },"stale"],
    [{ ...baselineRun,observedAt:Date.now()+60000 },"unavailable"],
    [{ ...baselineRun,log:"PRIVATE_LOG_SAMPLE" },"unavailable"],
    [{ ...baselineRun,value:{ ...baselineRun.value,raw:"PRIVATE_LOG_SAMPLE" } },"unavailable"],
    [{ ...baselineRun,state:"failed" },"unavailable"],
  ] as const) {
    repin(record);
    const response = open()!;
    assert.deepEqual(response.baseline.performance,{state});
    assert.doesNotMatch(JSON.stringify(response),/PRIVATE_LOG_SAMPLE/);
    assert.ok(response.metrics.every(m => !m.before && !("delta" in m)));
    assert.equal(open(link),undefined);
  }
  delete registration.baseline.performance;
  assert.equal(open()!.metrics[0].limitation,"missing");
});

test("#217 derived measurements inherit private source restrictions before a byte is read",t => {
  const { shared,measurements,baselineRun,repin,open } = fixture(t);
  const parent = shared.registry.get("baseline-scan")!;
  const read = measurements.read, calls:string[] = [];
  measurements.read = ref => { calls.push(ref.id); return read(ref); };
  repin(baselineRun,{ kind:"summary",inputs:[sourceRef(parent)] });
  assert.equal(open()!.metrics[0].delta,64);
  shared.blocked.add(parent.id);
  calls.length = 0;
  const result = open()!;
  assert.deepEqual(result.baseline.performance,{state:"restricted"});
  assert.ok(!calls.includes("baseline-run") && !calls.includes("baseline-scan"));
  shared.blocked.clear();
  for (const restriction of [{ categories:["customer" as const] },{ categories:["sensitive" as const] },
    { obligations:["operator-only"] },{ deploymentRules:["internal-only"] },{ destinations:["archive"] }]) {
    repin(baselineRun,{ handling:{ ...parent.handling,...restriction } });
    assert.deepEqual(open()!.baseline.performance,{state:"restricted"});
  }
});

test("#217 revoke a sibling, policy or review grant while reading the last capture",t => {
  const { shared,registration,measurements,open } = fixture(t);
  const { read } = measurements;
  const binding = registration.binding;
  for (const withdraw of [() => shared.blocked.add("baseline-run"),() => shared.blocked.add("effects"),
    () => shared.blocked.add("build"),() => { registration.binding = "changed"; },
    () => { shared.access.version = "revoked"; }]) {
    assert.ok(open());
    measurements.read = ref => {
      if (ref.id === "proposed-run") withdraw();
      return read(ref);
    };
    assert.equal(open(),undefined);
    measurements.read = read;
    registration.binding = binding;
    shared.blocked.clear();
  }
});
