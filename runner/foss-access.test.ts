import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyStatus, pruneHistory } from "./action-history.ts";
import { readFossAccess, recordFossAccess } from "./foss-access.ts";
import { a, adoptionFixture, b, ra, rb, repo } from "./security-adoption-fixture.ts";
import { resolvePolicy, type PolicyScope } from "./security-policy.ts";
import { policyWorkItem } from "./security-work-item.ts";

const grantRevision = "a".repeat(64);
const start = Date.UTC(2026, 2, 1), day = 86_400_000;
function fixture(t: TestContext) {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, securityProfiles: { mode: "foss" as const }, policySources: {} };
  const scope: PolicyScope = {
    revision: f.revision, organisation: f.draft.organisation.id, repo, workItem: policyWorkItem(repo, "issue", 42),
    projects: f.draft.projects.filter(p => p.repositories.includes(repo)).map(p => ({ ...p, owners: ["owner", "author"] })),
  };
  const review = {
    project: a, generation: f.revision, repo, bindingRevision: f.revision, grantRevision,
    reference: "ACCESS-1", result: "passed" as const,
  };
  const ready = (now: number, grant = grantRevision) => resolvePolicy(scope, "review-access", {
    now, inputs: { resource: repo, grantRevision: grant }, evidence: readFossAccess(cfg, scope, grant, now),
  }, cfg.securityProfiles).ready;
  return { ...f, cfg, scope, review, ready };
}

test("FOSS needs a current access review per linked project, expiring at exactly 90 days", t => {
  const { cfg, scope, review, ready } = fixture(t);
  assert.equal(ready(start), false);
  recordFossAccess(cfg, "Owner", review, start);
  assert.equal(ready(start), false);
  recordFossAccess(cfg, "author", { ...review, project: b, reference: "ACCESS-2" }, start + day);
  assert.equal(ready(start + 90 * day - 1), true);
  recordFossAccess(cfg, "owner", review, start + 90 * day); // replay cannot refresh
  assert.equal(ready(start + 90 * day), false);
  recordFossAccess(cfg, "owner", { ...review, reference: "ACCESS-3" }, start + 90 * day);
  assert.equal(ready(start + 90 * day), true);
  const next = { ...scope, workItem: policyWorkItem(repo, "issue", 43) };
  assert.deepEqual(readFossAccess(cfg, next, grantRevision, start + 90 * day).map(e => e.workItem), [next.workItem, next.workItem]);
  assert.deepEqual(readFossAccess(cfg, { ...next, repo: ra, projects: [scope.projects[0]] }, grantRevision, start + 90 * day), []);
});

test("an external grant change requires fresh reviews for every project even with an unchanged map", t => {
  const { cfg, scope, review, ready } = fixture(t);
  const next = "b".repeat(64);
  for (const project of [a, b]) recordFossAccess(cfg, "owner", { ...review, project }, start);
  assert.equal(ready(start), true);
  for (const bad of ["", scope.revision, "A".repeat(64), undefined as unknown as string]) {
    assert.throws(() => recordFossAccess(cfg, "owner", { ...review, grantRevision: bad }, start));
    assert.deepEqual(readFossAccess(cfg, scope, bad, start), []);
  }
  assert.equal(ready(start + 1, next), false);
  assert.throws(() => recordFossAccess(cfg, "owner", { ...review, grantRevision: next }, start + 1));
  const refreshed = { ...review, grantRevision: next, reference: "ACCESS-2" };
  recordFossAccess(cfg, "owner", refreshed, start + 1);
  assert.equal(ready(start + 1, next), false);
  assert.equal(ready(start + 1), false); // no fallback to the older ACL
  recordFossAccess(cfg, "owner", { ...refreshed, project: b }, start + 1);
  assert.equal(ready(start + 1, next), true);
  assert.deepEqual(readFossAccess(cfg, scope, grantRevision, start + 1), []);
});

test("failed reviews supersede passes and win ties, even after replay", t => {
  const { cfg, scope, review } = fixture(t);
  recordFossAccess(cfg, "owner", review, start);
  assert.throws(() => recordFossAccess(cfg, "owner", { ...review, result: "failed" }, start + 1));
  recordFossAccess(cfg, "owner", { ...review, reference: "ACCESS-2", result: "failed" }, start + 1);
  assert.deepEqual(readFossAccess(cfg, scope, grantRevision, start + 1), []);
  recordFossAccess(cfg, "owner", { ...review, reference: "ACCESS-3" }, start + 1);
  recordFossAccess(cfg, "owner", review, start + 2);
  assert.deepEqual(readFossAccess(cfg, scope, grantRevision, start + 2), []);
  recordFossAccess(cfg, "owner", { ...review, reference: "ACCESS-4" }, start + 3);
  assert.equal(readFossAccess(cfg, scope, grantRevision, start + 3).length, 1);
});

test("the authenticated owner, repository, generation and binding revision must match the active workspace", t => {
  const { cfg, scope, review, draft, publish } = fixture(t);
  for (const login of ["partial", "auditor", "contributor", "operator"])
    assert.throws(() => recordFossAccess(cfg, login, review, start));
  for (const changes of [{ generation: "old" }, { bindingRevision: "old" }, { repo: rb }, { reference: "" },
                         { reviewer: "owner" }, { at: start }, { result: "pending" }])
    assert.throws(() => recordFossAccess(cfg, "owner", { ...review, ...changes } as typeof review, start));
  assert.equal(historyStatus(cfg).sequence, 0);
  recordFossAccess(cfg, "owner", review, start);
  assert.deepEqual(readFossAccess(cfg, { ...scope, projects: [scope.projects[0]] }, grantRevision, start), []);
  draft.memberships = draft.memberships.filter(m => m.login !== "owner" || m.project !== a);
  const revision = publish();
  assert.deepEqual(readFossAccess(cfg, scope, grantRevision, start), []);
  assert.deepEqual(readFossAccess(cfg, { ...scope, revision }, grantRevision, start), []);
  assert.throws(() => recordFossAccess(cfg, "author", review, start));
  const current = { ...review, bindingRevision: revision, reference: "ACCESS-2" };
  assert.throws(() => recordFossAccess(cfg, "owner", current, start));
  recordFossAccess(cfg, "author", current, start);
  assert.equal(readFossAccess(cfg, { ...scope, revision }, grantRevision, start).length, 1);
});

test("review receipts protect private identifiers and fail closed on tampering", t => {
  const { cfg, scope, review } = fixture(t);
  recordFossAccess(cfg, "owner", review, start);
  const path = join(cfg.dataDir, "action-events", "000000000000001.json");
  const raw = readFileSync(path, "utf8");
  for (const value of ["owner", repo, a, b, review.reference, review.bindingRevision, review.grantRevision])
    assert.ok(!raw.includes(value));
  writeFileSync(path, raw.replace("approved", "refused"));
  assert.throws(() => readFossAccess(cfg, scope, grantRevision, start));
  assert.throws(() => recordFossAccess(cfg, "owner", { ...review, reference: "ACCESS-2" }, start));
});

test("shorter protected history retention cannot resurrect a pruned access review", t => {
  const { cfg, scope, review } = fixture(t);
  cfg.actionHistoryDays = 1;
  recordFossAccess(cfg, "owner", review, start);
  assert.equal(readFossAccess(cfg, scope, grantRevision, start)[0].expiresAt, start + day);
  assert.equal(pruneHistory(cfg, start + day), 1);
  recordFossAccess(cfg, "owner", review, start + day);
  assert.deepEqual(readFossAccess(cfg, scope, grantRevision, start + day), []);
});
