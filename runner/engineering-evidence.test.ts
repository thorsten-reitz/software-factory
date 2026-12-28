import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendReceipt, inspectHistory, pruneHistory } from "./action-history.ts";
import { sessionKey } from "./agent-limits.ts";
import { operations, results, type Decision, type EngineeringHost, type Observation } from "./engineering-contract.ts";
import { engineeringFacts, engineeringHistory, evidenceItem, importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import { engineeringDecision, recordTransition } from "./engineering-gates.ts";
import { engineeringOrigin } from "./engineering-origin.ts";
import { executionItem } from "./execution-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { confirmHandover, previewHandover } from "./supervised-handover.ts";

const fact = (host: EngineeringHost, control: string) =>
  engineeringFacts(host)!.facts.find(f => f.control === control)!;
const rows = (host: EngineeringHost) => inspectHistory(host.load(), evidenceItem(host.current()!.change)).rows;
const recorded = (host: EngineeringHost) => assert.equal(importEngineeringEvidence(host), "recorded");

// The activation journal shares this private directory. Target the exact
// evidence checkpoint, independent of directory enumeration order.
function evidenceFile(host: EngineeringHost) {
  const key = evidenceItem(host.current()!.change);
  const id = fingerprint([fingerprint("workbench-session/v1"), key]);
  return join(host.load().dataDir, "workbench-sessions", id, "1.json");
}

test("#243 review and publish remain separate from tested, merge and release across equal issue and PR numbers", t => {
  const { first, second } = engineeringFixture(t);
  const { host, context, rerun } = first;
  assert.deepEqual(context.change.delivery, second.context.change.delivery);
  assert.equal(context.change.origin.issue.number, second.context.change.origin.issue.number);
  assert.equal(context.change.pr!.number, second.context.change.pr!.number);
  assert.equal(context.change.pr!.head, second.context.change.pr!.head);
  recorded(second.host);
  assert.equal(engineeringDecision(second.host, "release")?.outcome, "allow");
  assert.equal(fact(host, "ci").result, "missing");
  recorded(host);
  assert.deepEqual(operations.map(op => engineeringDecision(host, op)?.outcome),
    ["allow", "allow", "hold", "hold", "hold"]);
  const blocked = engineeringDecision(host, "release")!;
  assert.deepEqual([blocked.reasons, blocked.actions], [["evidence"], ["verify"]]);
  assert.equal(fact(host, "ci").result, "skipped");
  assert.equal(recordTransition(host, "release"), "held");
  assert.equal(rows(host).filter(r => r.kind === "allowed").length, 0);
  rerun("ci", "success");
  assert.equal(recordTransition(host, "release"), "held", "a new original still needs its own receipt");
  recorded(host);
  assert.equal(recordTransition(host, "release", blocked), "held");
  assert.equal(recordTransition(host, "release"), "recorded");
  assert.equal(recordTransition({ ...host }, "release"), "duplicate");
  const log = rows(host);
  assert.equal(log.filter(r => r.kind === "allowed").length, 1);
  assert.equal(log.find(r => r.kind === "allowed")!.session, sessionKey(context.execution.session));
  assert.ok(log.some(r => r.kind === "blocked"));
  assert.doesNotMatch(JSON.stringify(log), /PRIVATE|off-demo|scanner|owner|source-ci|run-ci/);
  assert.ok(log.every(r => r.correlation === context.change.origin.handover && r.parent === context.change.origin.receipt));
});

test("#243 retain original private results, merge SHA and distinct attempts behind authorised references", t => {
  const { first, second, cfg } = engineeringFixture(t);
  const { host, context, originals, hidden } = first;
  recorded(host);
  const history = rows(host);
  const { repo, number } = context.change.origin.issue;
  assert.deepEqual(inspectHistory(cfg, executionItem(repo, number)).rows, []);
  assert.equal(history[0].session, sessionKey(context.checks[0].execution.session));
  recorded(host);
  const links = engineeringHistory(host, "auditor");
  assert.equal(links.length, 6);
  const check = links.find(l => l.kind === "check")!;
  assert.equal(check.reference, fingerprint(originals.get("ci")));
  assert.equal(check.revision, context.change.pr!.merge);
  assert.equal(check.head, context.change.pr!.head);
  assert.equal(check.result, "skipped");
  const privateRows = JSON.parse(readFileSync(evidenceFile(host), "utf8")).value;
  assert.deepEqual(privateRows.map((e: { observation: Observation }) => e.observation), [...originals.values()]);
  assert.doesNotMatch(JSON.stringify(links), /PRIVATE|source-|scanner|run-ci|owner|off-east/);
  hidden.add(check.reference);
  assert.equal(engineeringHistory(host, "owner").length, 5);
  assert.ok(!JSON.stringify(engineeringHistory(host, "owner")).includes(check.reference));
  for (const login of ["partial", "stranger", "operator"]) assert.deepEqual(engineeringHistory(host, login), []);
  let reads = 0;
  engineeringHistory({ ...host, original: () => { reads++; return "missing"; } }, "partial");
  assert.equal(reads, 0);
  assert.deepEqual(rows(host), history, "replay and projection cause no new effects");
  recorded(second.host);
  assert.equal(engineeringHistory(second.host, "partial").length, 6);
  cfg.admin!.workspace!.enabled = false;
  assert.deepEqual(engineeringHistory(host, "owner"), []);
});

test("#243 all original result codes survive transport and only success satisfies a required control", t => {
  const { first: { host, rerun } } = engineeringFixture(t);
  for (const result of results) {
    const original = rerun("ci", result);
    recorded(host);
    const { reference, result: actual } = fact(host, "ci");
    assert.equal(reference, fingerprint(original));
    assert.equal(actual, result);
    assert.equal(engineeringDecision(host, "tested")?.outcome, result === "success" ? "allow" : "hold");
  }
  const history = engineeringHistory(host, "owner").filter(e => e.kind === "check");
  assert.deepEqual(history.map(r => r.result), [...results]);
  assert.ok(history.slice(0, -1).every(r => r.state === "stale"));
});

test("#243 an unavailable scanner keeps its last observation time, a withdrawn review blocks only dependent gates", t => {
  const { second: { host, originals } } = engineeringFixture(t);
  recorded(host);
  const release = engineeringDecision(host, "release")!;
  const scan = originals.get("scan") as Observation;
  originals.set("scan", "unavailable");
  const unavailable = fact(host, "scan");
  assert.equal(unavailable.observedAt, scan.observedAt);
  assert.equal(unavailable.result, "unknown");
  assert.equal(engineeringHistory(host, "owner").find(r => r.kind === "secret-scan")?.state, "unknown");
  assert.equal(recordTransition(host, "publish"), "held");
  assert.equal(engineeringDecision(host, "review")?.outcome, "allow");
  originals.set("scan", scan);
  originals.set("approval", "withdrawn");
  assert.equal(fact(host, "approval").result, "stale");
  assert.equal(engineeringDecision(host, "tested")?.outcome, "allow");
  assert.equal(recordTransition(host, "release", release), "held");
  assert.equal(recordTransition(host, "merge"), "held");
});

test("#243 a push supersedes the approval and the old head stays in history without restoring current status", t => {
  const { second: { host, context, originals, rerun } } = engineeringFixture(t);
  recorded(host);
  const old = engineeringDecision(host, "merge")!;
  const approval = originals.get("approval")!;
  const pr = context.change.pr!, oldHead = pr.head;
  pr.head = context.change.candidate!.commit = "e".repeat(40);
  pr.merge = "f".repeat(40);
  for (const c of context.checks) rerun(c.control, "success");
  assert.equal(fact(host, "approval").result, "stale");
  assert.equal(recordTransition(host, "merge", old), "held");
  recorded(host);
  const list = engineeringHistory(host, "owner");
  assert.equal(list.length, 12);
  assert.ok(list.filter(r => r.head === oldHead).every(r => r.state === "stale"));
  assert.equal(engineeringDecision(host, "merge")?.outcome, "allow");
  assert.equal(recordTransition(host, "merge", old), "held");
  originals.set("approval", approval);
  assert.equal(importEngineeringEvidence(host), "conflict");
  assert.equal(recordTransition(host, "merge"), "held");
});

test("#243 reject wrong source, foreign subject, unsupported version, short SHA and builder self-acceptance", t => {
  const { first, second } = engineeringFixture(t);
  const { host, originals, context } = second;
  const original = originals.get("ci") as Observation;
  for (const bad of [
    first.originals.get("ci")!, { ...original, format: "v2" }, { ...original, private: true },
    ...["source", "producer", "run", "attempt", "revision"].map(k =>
      ({ ...original, check: { ...original.check, [k]: "mismatch" } })),
  ]) {
    originals.set("ci", bad as Observation);
    assert.equal(importEngineeringEvidence(host), "conflict");
    assert.equal(fact(host, "ci").result, "stale");
  }
  assert.equal(engineeringHistory(host, "owner").length, 5);
  originals.set("ci", original);
  context.change.pr!.repoId = "OTHER";
  assert.equal(importEngineeringEvidence(host), "held");
  context.change.pr!.repoId = context.change.origin.issue.repoId;
  context.change.pr!.merge = "abcde12";
  assert.equal(importEngineeringEvidence(host), "held");
  context.change.pr!.merge = original.check.revision;
  context.builder = "assessor";
  assert.equal(recordTransition(host, "tested"), "held");
  assert.equal(importEngineeringEvidence(host), "held");
});

test("#243 pending can finish once, contradictory terminal reports cannot overwrite or resurrect that run", t => {
  const { first: { host, originals, rerun } } = engineeringFixture(t);
  const pending = rerun("ci", "pending");
  recorded(host);
  const pass = { ...pending, result: "success" as const, raw: "passed", original: fingerprint("passed") };
  originals.set("ci", pass);
  recorded(host);
  assert.equal(engineeringDecision(host, "tested")?.outcome, "allow");
  originals.set("ci", { ...pass, result: "failure", raw: "failed", original: fingerprint("failed") });
  assert.equal(importEngineeringEvidence(host), "conflict");
  originals.set("ci", pass);
  assert.equal(importEngineeringEvidence(host), "conflict");
  assert.equal(fact(host, "ci").result, "unknown");
  assert.equal(recordTransition(host, "tested"), "held");
  rerun("ci", "success");
  recorded(host);
  assert.equal(engineeringDecision(host, "tested")?.outcome, "allow");
  assert.ok(engineeringHistory(host, "owner").some(e => e.state === "conflict"));
});

test("#243 scoped exclusions and freshness cannot be replaced by an unrelated or cached allow", t => {
  const { first: { host, context } } = engineeringFixture(t);
  recorded(host);
  const decision = engineeringDecision(host, "review")!;
  const withDecision = (d: Decision) => ({ ...host, decide: () => d });
  const i = decision.rules.findIndex(r => r.control === "ci");
  assert.deepEqual(decision.rules[i], { control: "ci", scope: decision.scope, excluded: "outside-transition" });
  const sparse = structuredClone(decision);
  delete sparse.rules[i];
  for (const bad of [sparse, ...["operation", "scope", "policy", "evidence", "format"].map(k =>
    ({ ...decision, [k]: "other" })), { ...decision, expiresAt: Date.now() - 1 },
    { ...decision, issuedAt: Date.now() + 50000 }, ...["scope", "excluded"].map(k => {
      const bad = structuredClone(decision);
      Object.assign(bad.rules[i], { [k]: "" });
      return bad;
    })]) assert.equal(engineeringDecision(withDecision(bad), "review"), undefined);
  const lie = { ...engineeringDecision(host, "release")!, outcome: "allow" as const };
  assert.equal(recordTransition(withDecision(lie), "release"), "held");
  assert.equal(recordTransition({ ...host, decide: () => undefined }, "review"), "held");
  const monitored = withDecision({ ...decision, coverage: "observation-only" });
  assert.equal(recordTransition(monitored, "review"), "unenforced");
  assert.equal(recordTransition({ ...host, actor: "partial" }, "review"), "held");
  context.policy = fingerprint("updated");
  assert.equal(recordTransition(withDecision(decision), "review"), "held");
  assert.ok(!rows(host).some(r => r.kind === "allowed"));
});

test("#243 a pre-PR tree can support publication without implying a review, merge or deployment", t => {
  const { first: { host, context, originals } } = engineeringFixture(t);
  delete context.change.pr;
  delete context.change.candidate!.commit;
  delete context.change.delivery;
  delete context.change.artefact;
  const tree = context.change.candidate!.tree!;
  for (const check of context.checks) {
    check.revision = tree;
    const row = originals.get(check.control) as Observation;
    row.change = structuredClone(context.change);
    row.check = structuredClone(check);
  }
  recorded(host);
  assert.equal(recordTransition(host, "publish"), "recorded");
  assert.equal(recordTransition(host, "review"), "held");
  assert.equal(recordTransition(host, "merge"), "held");
  assert.ok(engineeringHistory(host, "owner").every(r => r.revision === tree && !r.pr && !r.head));
});

test("#243 proof expires independently of the gate decision and a lost shared grant prevents retry", t => {
  const { cfg, draft, publish, first: { host, context, originals, rerun } } = engineeringFixture(t);
  const scan = originals.get("scan") as Observation;
  scan.expiresAt = scan.observedAt + 1;
  recorded(host);
  assert.equal(fact(host, "scan").result, "stale");
  assert.equal(recordTransition(host, "publish"), "held");
  rerun("scan", "success");
  recorded(host);
  const approved = engineeringDecision(host, "publish")!;
  assert.equal(approved.outcome, "allow");
  cfg.allowedUsers = [];
  assert.equal(recordTransition(host, "publish", approved), "held");
  cfg.allowedUsers = ["owner"];
  assert.equal(recordTransition(host, "publish", approved), "recorded");
  draft.memberships = draft.memberships.filter(m =>
    m.login !== "owner" || m.project !== context.change.origin.projects[1]);
  publish();
  assert.deepEqual(engineeringHistory(host, "owner"), []);
  assert.equal(recordTransition(host, "review"), "held");
});

test("#243 a withdrawal during the decision invalidates the direct operation before the claim", t => {
  const { second: { host, originals, rerun } } = engineeringFixture(t);
  recorded(host);
  const racing = { ...host, decide(input: Parameters<EngineeringHost["decide"]>[0]) {
    const allow = host.decide(input);
    originals.set("approval", "withdrawn");
    return allow;
  } };
  assert.equal(recordTransition(racing, "release"), "held");
  rerun("approval", "success");
  recorded(host);
  assert.equal(recordTransition(host, "release"), "recorded");
});

test("#243 same commit on a recording or Legacy run cannot stand in for supervised evidence", async t => {
  const f = engineeringFixture(t);
  assert.equal(await confirmHandover(f.host, previewHandover(f.host).confirmation!), "confirmed");
  const { host, context, rerun } = f.first;
  context.change.origin = engineeringOrigin(f.cfg, f.plan.ref, f.producer)!;
  for (const route of ["recording", "legacy"] as const) {
    context.change.origin.route = route;
    for (const check of context.checks) rerun(check.control, "success");
    recorded(host);
    const forced = { ...host, decide: (q: Parameters<EngineeringHost["decide"]>[0]) =>
      ({ ...host.decide(q)!, outcome: "allow" as const }) };
    assert.equal(recordTransition(forced, "tested"), "held");
  }
  assert.deepEqual(new Set(engineeringHistory(host, "owner").map(r => r.route)), new Set(["recording", "legacy"]));
  assert.equal(f.received.length, 1);
});

test("#243 private snapshot loss, contradictory receipts and retention never restore a passing result", t => {
  for (const damage of ["snapshot", "receipt", "pruned"]) {
    const { cfg, second: { host } } = engineeringFixture(t);
    recorded(host);
    if (damage === "snapshot") {
      unlinkSync(evidenceFile(host));
    } else if (damage === "receipt") {
      const { sequence, ...row } = rows(host)[0];
      appendReceipt(cfg, { ...row, result: fingerprint("failure") });
      appendReceipt(cfg, row);
    } else {
      cfg.actionHistoryDays = 1;
      assert.ok(pruneHistory(cfg, Date.now() + 86400001) > 0);
    }
    assert.equal(recordTransition(host, "release"), "held");
    assert.equal(importEngineeringEvidence(host), "held");
    assert.deepEqual(engineeringHistory(host, "owner"), []);
  }
});
