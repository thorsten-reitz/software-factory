import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { deploymentEligibility, withSourceScopes } from "./deployment-eligibility.ts";
import { syntheticFacts } from "./deployment-facts-fixture.ts";
import { localBrief, localInputs, localTarget, type LocalBrief, type LocalReview } from "./local-brief.ts";
import { localBriefFixture } from "./local-brief-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Handling } from "./security-provenance.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";

test("#306 AC-1/2 two current contributors see the same portable package with distinct route confirmations", async t => {
  const f = await localBriefFixture(t);
  const owner = localBrief(f.briefHost, "owner"), second = localBrief(f.briefHost, "contributor");
  assert.ok(owner.ok && second.ok);
  assert.deepEqual(owner.brief, second.brief);
  assert.equal(owner.digest, fingerprint(owner.brief));
  assert.equal(second.digest, owner.digest);
  assert.notEqual(owner.confirmation, second.confirmation);
  assert.deepEqual(second, localBrief(f.briefHost, "contributor"));
  assert.equal(second.origin.handover, f.planPickup.decision.handover);
  assert.equal(second.brief.base, f.plan.head);
  assert.equal(second.brief.spec, f.plan.ref.path);
  assert.equal(second.brief.repo, f.issue.repo);
  assert.equal(second.brief.issue, f.issue.number);
  assert.deepEqual(second.route.destinations, ["anthropic-api", "anthropic-telemetry"]);
  assert.equal(second.route.device, "contributor-device");
  assert.doesNotMatch(JSON.stringify(second.brief), /off-engine|off-portal|PRIVATE_|off-east|claude|anthropic|device/i);
  assert.equal(f.received.length, 1); // The original #242 recording only.
  assert.deepEqual(f.starts, []);
  for (const actor of ["author", "partial", "auditor", "other", "OWNER"]) {
    assert.deepEqual(localBrief(f.briefHost, actor), { ok: false, reason: "access" });
  }
  f.reviews.delete("contributor");
  assert.deepEqual(localBrief(f.briefHost, "contributor"), { ok: false, reason: "access" });
  f.plan.head = "b".repeat(40);
  assert.equal(localBrief(f.briefHost, "owner").ok, false);
});

test("#306 AC-1 checks recipient-specific live access, device, model and onward destinations independently", async t => {
  const f = await localBriefFixture(t);
  const review = f.reviews.get("contributor")!;
  const read = () => localBrief(f.briefHost, "contributor");
  review.deviceApproved = false;
  assert.deepEqual(read(), { ok: false, reason: "device" });
  review.deviceApproved = true;
  review.serviceApproved = false;
  assert.deepEqual(read(), { ok: false, reason: "service" });
  review.serviceApproved = true;
  const original = f.host.sources.provenance;
  let flags: Partial<Handling> = {}, access = true;
  f.host.sources.provenance = scope => {
    const lineage = original(scope);
    return { ...lineage, current: row => {
      const live = lineage.current(row);
      if (!live || scope.login !== "contributor" || row.id !== f.example.id) return live;
      return { ...live, access, flags };
    } };
  };
  for (const omit of [review.route.device, ...review.route.destinations]) {
    flags = { destinations: f.example.handling.destinations.filter(d => d !== omit) };
    assert.deepEqual(read(), { ok: false, reason: omit === review.route.device ? "device" : "service" });
  }
  flags = { categories: ["internal"] };
  assert.deepEqual(read(), { ok: false, reason: "source" });
  flags = { obligations: ["no-export"] };
  assert.deepEqual(read(), { ok: false, reason: "source" });
  flags = { deploymentRules: ["unregistered"] };
  assert.deepEqual(read(), { ok: false, reason: "policy" });
  flags = {};
  access = false;
  assert.deepEqual(read(), { ok: false, reason: "source" });
  assert.ok(localBrief(f.briefHost, "owner").ok);
  access = true;
  assert.ok(read().ok);
});

test("#306 AC-1 direct sign-in cannot enforce a mandatory profile even with passing synthetic #302 facts", async t => {
  const f = await localBriefFixture(t);
  const { map, revision } = activeWorkspace(f.cfg), { repo, number } = f.issue;
  const review = f.reviews.get("owner")!, target = localTarget(review);
  const facts = syntheticFacts(target, f.now());
  const file = join(f.root, "local-placement.json");
  f.cfg.deploymentEligibility = { version: 1, file };
  const scopes = withSourceScopes(issueScope(map, revision, repo, number), [review.source]);
  const eu = "strict-eu/v1", self = "self-hosted/v1";
  for (const profiles of [[eu], [self], [eu, self]]) {
    const rule = { level: "work-item", id: policyWorkItem(repo, "file", review.source.id), profiles,
      ...(profiles.includes(self) && { selfOperator: facts.selfOperator }) };
    writeFileSync(file, JSON.stringify({ version: 1, rules: [rule], facts: [facts] }), { mode: 0o600 });
    assert.ok(deploymentEligibility(f.cfg, scopes, target, Date.now()).allowed);
    assert.deepEqual(localBrief(f.briefHost, "owner"), { ok: false, reason: "policy" });
  }
});

test("#306 AC-2/5 pin each contributor, receiver, account choice, approval and exact package", async t => {
  const f = await localBriefFixture(t);
  const original = f.reviews.get("owner")!;
  const before = localBrief(f.briefHost, "owner");
  assert.ok(before.ok);
  const edits: ((r: LocalReview) => void)[] = [
    r => { r.actor = "contributor"; },
    r => { r.route.model = "claude-other"; },
    r => { r.route.deployment = "new-deployment"; },
    r => { r.route.device = "contributor-device"; },
    r => { r.route.destinations.pop(); },
    r => { r.registration = fingerprint("different-configuration"); },
    r => { r.accountRevision = fingerprint("other-account"); },
    r => { Object.assign(r.route, { account: "api" }); },
    r => { Object.assign(r.route, { runtime: "other" }); },
    r => { Object.assign(r.route, { provider: "other" }); },
    r => { r.evidence.pop(); },
    r => { r.evidence[0].expiresAt = f.now(); },
    r => { r.evidence = f.plan.evidence; },
    r => { r.expires = f.now(); },
    r => { r.brief.objective = "Different objective"; },
    r => { r.brief.edits.push("src/other.cjs"); },
    r => { r.source = f.plan.outgoing; },
  ];
  for (const edit of edits) {
    const review = structuredClone(original);
    edit(review);
    f.reviews.set("owner", review);
    assert.equal(localBrief(f.briefHost, "owner").ok, false, String(edit));
  }
  original.accountRevision = fingerprint("other-account");
  for (const record of original.evidence)
    record.inputs = localInputs(original, f.planPickup.decision.handover, record.inputs.destination);
  f.reviews.set("owner", original);
  const after = localBrief(f.briefHost, "owner");
  assert.ok(after.ok);
  assert.equal(before.digest, after.digest);
  assert.notEqual(before.confirmation, after.confirmation);
});

test("#306 AC-2 reject unsafe bytes and extra fields even in an owner-approved public export", async t => {
  const marker = "ghp_" + "x".repeat(24);
  const edits: ((b: LocalBrief) => void)[] = [
    b => { Object.assign(b, { native: "marker" }); },
    b => { b.context.push("Example " + marker); },
    b => { b.acceptance.push("HIDDEN_TEST_MARKER"); },
    b => { b.decisions.push("copy the native transcript"); },
    b => { b.objective = "Roads\u202e"; },
    b => { b.verification.push("node --test && printenv"); },
    b => { b.edits.push(".env"); },
    b => { b.branch = "main"; },
  ];
  for (const edit of edits) {
    const f = await localBriefFixture(t, undefined, edit);
    const result = localBrief(f.briefHost, "owner");
    assert.deepEqual(result, { ok: false, reason: "source" });
  }
});
