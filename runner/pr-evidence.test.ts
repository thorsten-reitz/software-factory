import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { engineeringFacts, evidenceItem, importEngineeringEvidence } from "./engineering-evidence.ts";
import { prEvidenceHistory, readPrEvidence } from "./pr-evidence.ts";
import { prFixture } from "./pr-evidence-fixture.ts";
import { importPrCI, recordPrTransition } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";

test("#250 successful CI is bound to the exact run, attempt, subject and independent local proof", t => {
  const f = prFixture(t);
  const read = () => readPrEvidence(f.source, "auditor", f.target())!;
  const status = () => read().checks.find(c => c.control === "ci")!;
  assert.equal(f.local(), "recorded");
  assert.equal(read().review, true);
  assert.equal(status().result, "missing");
  assert.equal(status().name, "Road network");
  assert.equal(read().tested, false);
  const pending = f.result("", "in_progress");
  assert.equal(importPrCI(f.source), "recorded");
  assert.equal(status().result, "pending");
  assert.equal(read().next, "ci");
  f.rows.pop();
  const first = f.result("success");
  assert.equal(read().tested, false, "a source response without its own receipt cannot pass");
  assert.equal(status().raw, undefined);
  assert.equal(importPrCI(f.source), "recorded");
  assert.equal(read().tested, true);
  assert.equal(read().merge, pending.revision);
  assert.equal(status().url, first.url);
  assert.equal(status().startedAt, first.startedAt);
  assert.equal(status().observedAt, first.completedAt);
  assert.equal(status().raw, "success");
  assert.equal(status().revision, first.revision);
  assert.equal(status().attempt, first.attempt);
  const target = f.target();
  assert.equal(f.advance(), "recorded");
  assert.equal(readPrEvidence(f.source, "owner", target), undefined);
  assert.equal(read().tested, false);
  assert.equal(status().result, "stale");
  const current = f.result("success");
  f.rows.reverse();
  assert.equal(importPrCI(f.source), "recorded");
  assert.equal(read().tested, true);
  f.rows.push({ ...current, producer: "lookalike" });
  assert.equal(status().result, "unknown");
  assert.equal(read().tested, false);
  assert.equal(recordPrTransition(f.source, "release"), "held");
  f.rows.pop();
  assert.equal(read().tested, true);
  const history = prEvidenceHistory(f.source, "owner", f.target()).filter(c => c.kind === "check");
  assert.equal(history.filter(c => c.state === "success").length, 1);
  assert.ok(history.some(c => c.head === target.head && c.state === "stale"));
});

test("#250 reruns and rule changes do not resurrect superseded results or reuse a withdrawn assessment", t => {
  const f = prFixture(t);
  const read = () => readPrEvidence(f.source, "owner", f.target())!;
  f.local();
  for (const conclusion of ["skipped", "neutral", "cancelled", "failure", "success"]) {
    f.expected.id++;
    f.ci.attempt = String(Number(f.ci.attempt) + 1);
    f.result(conclusion);
    assert.equal(importPrCI(f.source), "recorded");
    assert.equal(read().tested, conclusion === "success");
    assert.equal(read().checks.find(c => c.kind === "check")!.result, conclusion);
  }
  assert.equal(read().gates.release, true);
  assert.equal(recordPrTransition(f.source, "tested"), "recorded");
  assert.equal(recordPrTransition(f.source, "tested"), "duplicate");
  f.originals.set("approval", "withdrawn");
  assert.equal(read().review, true);
  assert.equal(read().tested, true);
  assert.deepEqual(read().gates, { merge: false, release: false });
  assert.equal(recordPrTransition(f.source, "release"), "held");
  assert.equal(recordPrTransition(f.source, "merge"), "held");
  const decide = f.source.decide;
  f.controls.requirements = fingerprint("also require review to mark tested");
  f.source.decide = input => {
    const d = decide(input)!;
    if (input.operation === "tested") {
      d.rules = d.rules.map(r => r.control === "approval" ? { control: r.control, required: true } : r);
      d.outcome = "hold";
      d.reasons = ["review"];
      d.actions = ["verify"];
    }
    return d;
  };
  assert.equal(read().tested, false);
  assert.equal(read().review, true);
  f.source.decide = decide;
  f.originals.set("tests", "unavailable");
  assert.equal(read().tested, false);
  assert.equal(recordPrTransition(f.source, "tested"), "held");
});

test("#250 build receipts may precede the PR but cannot cross a tree, origin or build attempt", t => {
  const f = prFixture(t);
  f.local();
  const { origin, candidate } = f.context.change;
  const tests = f.first.rerun("tests", "success");
  tests.change = structuredClone({ origin, candidate });
  const narrow = { ...f.context, change: tests.change, checks: [tests.check] };
  assert.equal(importEngineeringEvidence({ ...f.first.host, current: () => narrow }), "recorded");
  f.result("success");
  importPrCI(f.source);
  const read = () => readPrEvidence(f.source, "owner", f.target())!;
  assert.equal(read().tested, true);
  assert.equal(engineeringFacts(f.first.host)?.facts.find(c => c.control === "tests")?.result, "stale");
  const tree = candidate!.tree;
  candidate!.tree = "a".repeat(40);
  assert.equal(read().checks.find(c => c.kind === "test")?.result, "stale");
  candidate!.tree = tree;
  const receipt = origin.receipt;
  origin.receipt = fingerprint("different handover receipt");
  assert.equal(read().checks.find(c => c.kind === "test")?.result, "stale");
  origin.receipt = receipt;
  const check = f.checks.find(c => c.kind === "test")!;
  check.execution = { ...check.execution, attempt: "another-build" };
  assert.equal(read().checks.find(c => c.kind === "test")?.result, "stale");
  assert.equal(read().tested, false);
});

test("#250 typed inapplicability is visible but a missing scan or optional CI is insufficient", t => {
  const f = prFixture(t);
  f.local();
  f.result("success");
  importPrCI(f.source);
  const read = () => readPrEvidence(f.source, "owner", f.target())!;
  const decide = f.source.decide;
  f.originals.set("scan", "missing");
  assert.equal(read().tested, false);
  f.source.decide = input => {
    const d = decide(input)!;
    if (input.operation === "tested") {
      d.rules = d.rules.map(r => r.control === "scan" ? { control: "scan", excluded: "outside-change", scope: d.scope } : r);
      d.outcome = "allow"; d.reasons = []; d.actions = [];
    }
    return d;
  };
  assert.equal(read().tested, true);
  assert.equal(read().checks.find(c => c.control === "scan")?.excluded, "outside-change");
  const exempt = f.source.decide;
  f.source.decide = input => {
    const d = exempt(input)!;
    d.rules = d.rules.map(r => r.control === "ci" ? { control: "ci", required: false } : r);
    return d;
  };
  assert.equal(read().tested, false);
  assert.equal(recordPrTransition(f.source, "tested"), "held");
});

test("#250 grant, visibility and check changes during resolution cannot reuse a prior decision", t => {
  const f = prFixture(t);
  f.local();
  f.result("success");
  importPrCI(f.source);
  const read = () => readPrEvidence(f.source, "owner", f.target());
  const original = f.source.read;
  let reads = 0;
  f.source.read = () => {
    if (++reads === 2) f.controls.denied.add("ci");
    return original();
  };
  const view = read()!;
  assert.ok(view.restricted && !view.checks.some(c => c.kind === "check"));
  f.controls.denied.clear();
  f.source.read = original;
  const decide = f.source.decide;
  f.source.decide = input => {
    if (input.operation === "release") f.controls.access = false;
    return decide(input);
  };
  assert.equal(read(), undefined);
  f.controls.access = true;
  assert.equal(recordPrTransition(f.source, "release"), "held");
  f.controls.access = true;
  f.source.decide = input => {
    if (input.operation === "merge") f.ci.attempt = String(Number(f.ci.attempt) + 1);
    return decide(input);
  };
  assert.equal(read(), undefined);
  f.ci.attempt = "1";
  assert.equal(recordPrTransition(f.source, "merge"), "held");
  assert.equal(read()?.tested, false);
});

test("#250 scope, privacy, reader freshness and route survive direct reads without creating effects", t => {
  for (const route of ["supervised", "legacy", "recording"] as const) {
    const f = prFixture(t, route);
    f.local();
    f.result("success");
    assert.equal(importPrCI(f.source), "recorded");
    const log = () => inspectHistory(f.cfg, evidenceItem(f.context.change)).rows;
    const before = log();
    const view = () => readPrEvidence(f.source, "auditor", f.target())!;
    assert.equal(view().route, route);
    assert.equal(view().tested, route === "supervised");
    assert.equal(view().head, f.pr.head);
    assert.equal(view().delivery?.id, f.delivery.id);
    assert.doesNotMatch(JSON.stringify(view()), /PRIVATE_|source-|app-1/);
    assert.equal(readPrEvidence(f.source, "partial", f.target()), undefined);
    assert.equal(readPrEvidence(f.source, "owner", { ...f.target(), project: "off-portal" }), undefined);
    assert.equal(readPrEvidence(f.source, "owner", { ...f.target(), repoId: "other" }), undefined);
    f.controls.denied.add("ci");
    f.hidden.add(fingerprint(f.originals.get("tests")));
    assert.equal(view().restricted, true);
    assert.equal(view().checks.some(c => c.control === "ci" || c.control === "tests"), false);
    assert.doesNotMatch(JSON.stringify(view()), /Road network|github-actions|actions\/runs|hiddenCount/);
    const history = prEvidenceHistory(f.source, "auditor", f.target());
    assert.ok(history.length);
    assert.ok(!history.some(c => c.kind === "check" || c.kind === "test"));
    f.controls.access = false;
    assert.equal(view(), undefined);
    assert.deepEqual(prEvidenceHistory(f.source, "auditor", f.target()), []);
    assert.deepEqual(log(), before);
    assert.equal(recordPrTransition(f.source, "merge"), "held");
    assert.equal(importPrCI(f.source), "held");
  }
});
