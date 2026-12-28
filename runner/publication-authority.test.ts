import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { registerSession } from "./agent-limits.ts";
import { checkoutAuthority } from "./checkout-scope.ts";
import type { Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { publicationAuthority, type PublicationPolicy } from "./publication-authority.ts";
import { publicationPolicyFixture } from "./publication-authority-fixture.ts";
import { publicationEffects, pullRevision, type PublishedPull } from "./publication-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sourceRef } from "./security-provenance.ts";
import { check, checkoutFixture, code, edit, spec } from "./supervised-checkout-fixture.ts";

// Deterministic policy vectors for hosts without Docker. The integration
// test separately verifies the real scanner, tests and Git objects.
async function fixture(t: TestContext, rework = false) {
  const f = await checkoutFixture(t, "build", profile => {
    const { handling } = profile.files.find(f => f.path === code)!.source;
    handling.destinations.push("local-git", "github-branch");
    handling.audiences.push("public");
    const link = profile.files.find(f => f.path === spec)!.source.handling;
    link.destinations.push("github-pulls");
    link.audiences.push("public");
    profile.build = { brief: fingerprint("brief"), scanner: fingerprint("scanner"), timeoutMs: 10000,
      image: "sha256:" + fingerprint("image"), setup: fingerprint("setup"), checks: [{ name: "roads", path: check }] };
  });
  const { lease, profile, checkout, cfg, issue } = f, { execution } = lease;
  registerSession(cfg, { session: execution.session, repo: issue.repo, issue: issue.number, owner: "owner" });
  const { origin } = checkoutAuthority(checkout, lease)!;
  const tree = "c".repeat(40), at = Date.now(), headRef = "factory/" + issue.number;
  const prior: PublishedPull | undefined = rework ? {
    repo: issue.repo, repoId: issue.repoId, type: "pr", number: 67, sourceId: "PULL-67",
    base: profile.commit, head: "d".repeat(40), baseRef: "main", headRef,
    open: true, author: "builder", title: "First revision", body: "Original",
  } : undefined;
  const { push, commit, pull } = publicationEffects(origin, {
    report: { issue, revision: fingerprint("task"), audience: "public", pr: prior && pullRevision(prior),
      identities: { check: "checker", build: "builder", accept: "assessor" } },
    baseRef: "main", headRef, rules: fingerprint("rules"), scan: "candidate", at: Math.floor(at / 1000),
  }, execution, prior?.head ?? profile.commit, tree, { [code]: edit.content }, prior)!;
  function seed(head?: string) {
    const change = { origin, candidate: { tree, ...(head && { commit: head }) } };
    const rows: Observation[] = ["secret-scan", "roads"].map((control, i) => ({
      format: "factory-engineering-observation/v1", change, result: "success", raw: "success",
      check: { control, kind: i ? "test" : "secret-scan", producer: "engineering-verifier",
        revision: head ?? tree, execution, attempt: execution.attempt, run: fingerprint([change, control]), source: control },
      startedAt: at, observedAt: at, expiresAt: at + 3600000, original: fingerprint([execution, change, control]),
    }));
    assert.equal(importEngineeringEvidence({
      load: () => cfg, actor: "owner", visible: () => false, decide: () => undefined,
      original: c => rows.find(o => o.check.control === c.control) ?? "missing",
      current: () => ({ change, execution, checks: rows.map(o => o.check), policy: origin.policy,
        actor: origin.actor, builder: "engineering-worker", effect: fingerprint(change) }),
    }), "recorded");
    return rows;
  }
  const { controls, policy } = publicationPolicyFixture(checkout, lease);
  return { commit, push, pull, treeProof: seed(), headProof: seed(push.head), controls, policy, review: f.review,
    permit: (effect: typeof push, rows: Observation[], p: PublicationPolicy = policy) =>
      publicationAuthority(checkout, lease, p, effect, rows) };
}

test("#248 the publication gate requires every original observation for this operation and revision", async t => {
  const { commit, push, pull, treeProof, headProof, controls, policy, permit } = await fixture(t);
  assert.ok(permit(commit, treeProof));
  assert.equal(permit(push, treeProof), undefined);
  controls.blocked = "push";
  assert.equal(permit(push, headProof), undefined);
  controls.blocked = undefined;
  assert.ok(permit(push, headProof));
  assert.ok(permit(pull, headProof));
  assert.equal(permit(pull, headProof, { ...policy, review(effect) {
    const r = policy.review(effect)!;
    const [root, details] = r.sources;
    root.inputs = [sourceRef(details)];
    return { ...r, sources: [root, details] };
  } }), undefined);
  assert.equal(permit(pull, headProof.slice(1)), undefined);
  assert.equal(permit(pull, [{ ...headProof[0], original: fingerprint("forgery") }, headProof[1]]), undefined);
  assert.equal(permit(pull, headProof, { ...policy, decide(effect, input) {
    const decision = policy.decide(effect, input)!;
    decision.rules[0] = { control: "secret-scan", excluded: "outside-transition", scope: input.scope };
    return decision;
  } }), undefined);
  assert.equal(permit({ ...pull, body: "Different public link" }, headProof), undefined);
  assert.equal(permit({ ...commit, metadata: { ...commit.metadata!, at: 42 } }, treeProof), undefined);
  assert.equal(permit({ ...push, changes: { [code]: "Changed implementation" } }, headProof), undefined);
});

test("#248 rework requires fresh authorisation for the specific PR and linked specification", async t => {
  const { pull, policy, controls, headProof, permit } = await fixture(t, true);
  assert.equal(pull.kind, "update");
  controls.blocked = "update";
  assert.equal(permit(pull, headProof), undefined);
  controls.blocked = undefined;
  assert.ok(permit(pull, headProof));
  assert.equal(permit({ ...pull, prior: { ...pull.prior!, number: 68 } }, headProof), undefined);
  assert.equal(permit(pull, headProof, { ...policy, current: s => s.revision === pull.base ?
    { ...s, access: false } : policy.current(s) }), undefined);
  controls.audience = "external";
  assert.equal(permit(pull, headProof), undefined);
});

test("#248 a reviewed patch cannot drop or declassify the original file or act on a stale approval", async t => {
  const { push, policy, controls, headProof, permit, review } = await fixture(t);
  const proof = permit(push, headProof)!;
  assert.equal(proof.payload, fingerprint(push));
  assert.doesNotMatch(JSON.stringify(proof), /roads|builder|module.exports/);
  for (const flag of ["restricted", "expired", "evidence", "disclosure", "stale", "source", "enforced"] as const) {
    controls[flag] = !controls[flag];
    assert.equal(permit(push, headProof), undefined, flag);
    controls[flag] = !controls[flag];
  }
  assert.equal(permit(push, headProof, { ...policy, review(effect) {
    const r = policy.review(effect)!;
    const [root, details, file] = r.sources;
    // Try to pass the same content as an unrelated public source.
    file.kind = "source";
    file.inputs = [];
    root.inputs = [sourceRef(details), sourceRef(file)];
    return { ...r, sources: [root, details, file] };
  } }), undefined);
  assert.equal(permit(push, headProof, { ...policy, current: s => s.revision === push.base ?
    { ...s, access: false } : policy.current(s) }), undefined);
  assert.deepEqual(permit(push, headProof), proof);
  review("off-portal", "failed");
  assert.equal(permit(push, headProof), undefined, "every project sharing the repository must still grant access");
});
