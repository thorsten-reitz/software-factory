import assert from "node:assert/strict";
import { test } from "node:test";
import { engineeringDecision, recordTransition } from "./engineering-gates.ts";
import { reportAuthority, type ReportPolicy } from "./report-authority.ts";
import { reportPolicyFixture } from "./report-authority-fixture.ts";
import type { ReportEffect } from "./report-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { sourceRef } from "./security-provenance.ts";
import { checkoutFixture } from "./supervised-checkout-fixture.ts";

test("#247 review covers the exact linked file, all source grants, classifications and both project approvals", async t => {
  const { checkout, lease, issue, profile } = await checkoutFixture(t, "check");
  const { policy, controls } = reportPolicyFixture(checkout, lease);
  const attachment = { path: "docs/roads.md", commit: profile.commit, digest: digest(controls.attachmentContent) };
  const effect: ReportEffect = {
    key: fingerprint("question"), execution: lease.execution, identity: "checker", kind: "question",
    issue, target: fingerprint(issue), status: "question", from: "checking", attachment,
    audience: "public", destination: "github-issues", body: "Should roads sharing one endpoint count as connected?",
  };
  const authorise = (p = policy, e = effect) => reportAuthority(checkout, lease, p, e);
  const proof = authorise()!;
  assert.equal(proof.payload, fingerprint(effect));
  assert.doesNotMatch(JSON.stringify(proof), /PRIVATE|roads|checker/);
  assert.equal(authorise(policy, { ...effect, body: "Changed after review." }), undefined);
  controls.attachmentContent = "The file now has different bytes.";
  assert.equal(authorise(), undefined);
  controls.attachmentContent = "Public road example.";
  assert.equal(authorise({ ...policy, current: s => s.fingerprint === attachment.digest ?
    { ...s, access: false } : policy.current(s) }), undefined);
  assert.equal(authorise({ ...policy, current: s => s.fingerprint === attachment.digest ?
    { ...s, access: true, flags: { categories: ["customer"] } } : policy.current(s) }), undefined);

  function altered(change: (r: NonNullable<ReturnType<ReportPolicy["review"]>>) => void) {
    return authorise({ ...policy, review: e => {
      const r = policy.review(e)!;
      change(r);
      return r;
    } });
  }
  assert.equal(altered(({ sources }) => {
    sources[2].artifact = "scenarios";
    sources[0].inputs[1] = sourceRef(sources[2]);
  }), undefined);
  assert.equal(altered(({ disclosure }) => disclosure.pop()), undefined);
  for (const key of ["operation", "payloadDigest", "destination", "audience", "sourceRevision"])
    assert.equal(altered(({ disclosure }) => { delete disclosure[0].inputs[key]; }), undefined, key);
  assert.deepEqual(authorise(), proof);
});

test("#247 recording checks bind the exact PR, head and attempt without granting a live transition", async t => {
  const { checkout, lease, issue, profile } = await checkoutFixture(t, "accept");
  const pr = { ...issue, number: 44, type: "pr" as const, sourceId: "PR-44", base: profile.commit, head: "b".repeat(40) };
  const { policy, controls } = reportPolicyFixture(checkout, lease, pr);
  const effect: ReportEffect = {
    key: fingerprint("report"), execution: lease.execution, identity: "assessor", kind: "pr-comment",
    issue, pr, target: fingerprint(pr), status: "review", from: "accepting", audience: "public",
    destination: "github-pulls", body: "Ready for human review.",
  };
  const authorise = (e = effect) => reportAuthority(checkout, lease, policy, e);
  assert.ok(authorise());
  const gate = policy.gate(effect)!;
  assert.equal(engineeringDecision(gate, "publish"), undefined);
  assert.equal(recordTransition(gate, "publish"), "held");
  assert.equal(authorise({ ...effect, pr: { ...pr, head: "d".repeat(40) } }), undefined);
  assert.equal(authorise({ ...effect, execution: { ...lease.execution, attempt: "other" } }), undefined);
  assert.equal(authorise({ ...effect, destination: "github-issues" }), undefined);
  for (const flag of ["evidence", "allow", "enforced", "source", "expired", "stale", "disclosure", "restricted"] as const) {
    controls[flag] = !controls[flag];
    assert.equal(authorise(), undefined, flag);
    controls[flag] = !controls[flag];
  }
  assert.ok(authorise());
});
