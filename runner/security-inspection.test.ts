import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Catalogue } from "./security-catalogue.ts";
import type { Evidence } from "./security-evidence.ts";
import { inspectPolicy } from "./security-inspection.ts";
import { resolvePolicy, type PolicyScope, type PolicyInputs, type ProjectRevision } from "./security-policy.ts";

const now = Date.UTC(2027, 0, 1);
const managed = { mode: "managed" } as const;
const canary = "private-" + randomUUID();
const scope: PolicyScope = {
  revision: "map-1", organisation: "org-" + canary, repo: "sample/engine", workItem: "issue:42",
  projects: ["a", "b"].map(id => ({
    id, offerings: [canary], repositories: ["sample/engine", "acme/" + canary], owners: [canary],
  })),
};

function fixture() {
  const doc: Catalogue = JSON.parse(readFileSync(new URL("./security-catalogue/open-source.example.json", import.meta.url), "utf8"));
  doc.usage = "proposal"; // synthetic host review for this fixture only
  const pin = (id: string) => ({ id, revision: 1 });
  const inputs = {
    sourceRevision: "1".repeat(40), artefactDigest: "sha256:" + "2".repeat(64), payloadDigest: "3".repeat(64),
    destination: "example-review-space", provider: "example-assistant", changeVerification: "ci", audience: canary,
    resource: canary, grantRevision: canary,
  };
  const revisions: ProjectRevision[] = scope.projects.map(({ id, offerings }) => ({
    project: id, revision: id.repeat(40), bindingRevision: scope.revision, source: canary,
    ismsApproved: true, ownerApproved: true, active: true, effectiveAt: now, expiresAt: now + 90 * 86_400_000,
    catalogues: [doc],
    plan: {
      profiles: [{ ...pin("BASE"), name: canary, description: canary, requires: [], measures: [pin("TOM-TRANSFER")] }],
      organisation: { id: scope.organisation, profiles: [pin("BASE")] },
      offerings: offerings.map(id => ({ id, profiles: [pin("BASE")] })),
      projects: [{ id, offerings, ownerRef: "project.owner", profiles: [pin("OPEN-SOURCE")],
        workItems: [{ id: scope.workItem!, profiles: [pin("BASE")] }] }],
    },
  }));
  const evidence: Evidence[] = revisions.flatMap(r => doc.measures.filter(m => ["send", "verify-change"].includes(m.action))
    .map(m => ({
      project: r.project, projectRevision: r.revision, bindingRevision: scope.revision, repo: scope.repo, workItem: scope.workItem,
      kind: m.rule.type, measure: pin(m.id), result: "passed" as const, at: now, source: m.verification.evidenceSource,
      inputs: { ...inputs }, ...(m.rule.type === "manual-review" && { reviewer: canary }),
    })));
  return { now, inputs, revisions, evidence, doc };
}

test("#166 OFF inspection matches the policy service, distinguishes proof from adoption and release", () => {
  const data = fixture();
  for (const action of ["send", "review-access", "verify-change", "release"] as const) {
    for (const preview of [false, true]) {
      const result = resolvePolicy(scope, action, data, managed, preview);
      const shown = inspectPolicy(scope, action, data, managed, preview);
      assert.deepEqual(shown.constraints, result.constraints);
      assert.deepEqual(shown.reasons, result.reasons);
      assert.equal(shown.policyRevision, result.policyRevision);
      assert.equal(shown.ready, result.ready);
      assert.deepEqual(shown.checks.map(c => c.measure), result.checks.map(c => c.measure));
      assert.deepEqual(shown.checks.map(c => c.verified), result.checks.map(c => c.verified));
      assert.ok(!JSON.stringify(shown).includes(canary));
      if (preview) {
        assert.equal(shown.status, "preview");
        assert.ok(!shown.offline && !shown.policyReady && !shown.projects.some(p => p.current));
      }
    }
  }
  const disclosure = inspectPolicy(scope, "send", data, managed);
  assert.equal(disclosure.status, "verified");
  assert.deepEqual(disclosure.bindings, { sourceRevision: data.inputs.sourceRevision, payloadDigest: data.inputs.payloadDigest });
  assert.deepEqual([...new Set(disclosure.checks[0].origins.map(o => o.level))],
    ["organisation", "offering", "project", "work-item"]);
  assert.equal(disclosure.checks[0].reviewerRole, "owner");
  assert.equal(disclosure.checks[0].expected, "approved");
  assert.equal(disclosure.refreshAt, now + 60 * 60_000);
  const access = inspectPolicy(scope, "review-access", data, managed);
  assert.equal(access.status, "unverified");
  assert.deepEqual(access.bindings, {});
  assert.deepEqual(access.checks[0].records, []);
  const release = inspectPolicy(scope, "release", data, managed);
  assert.equal(release.status, "unverified");
  assert.deepEqual(release.bindings, { sourceRevision: data.inputs.sourceRevision, artefactDigest: data.inputs.artefactDigest });
  const [change, approval] = release.checks;
  assert.equal(change.expected, "passed");
  assert.deepEqual(change.records, [{ project: "a", at: now }, { project: "b", at: now }]);
  assert.ok(change.verified && !approval.verified && !release.ready);
});

test("#166 only display matching evidence and the earliest applicable expiry, including same-time failures", () => {
  const data = fixture();
  const inspect = () => inspectPolicy(scope, "send", data, managed);
  const first = data.evidence[0];
  data.evidence.push({ ...first, expiresAt: now + 5000 });
  const read = inspect();
  assert.equal(read.refreshAt, now + 5000);
  assert.deepEqual(read.checks[0].records[0], { project: "a", at: now, expiresAt: now + 5000 });
  data.evidence.reverse();
  assert.deepEqual(inspect(), read);
  data.now = now + 5000;
  assert.deepEqual(inspect().checks[0].unverified, ["a"]);
  assert.deepEqual(inspect().checks[0].records.map(r => r.project), ["b"]);
  data.now = now;
  data.evidence.push({ ...first, result: "failed" });
  assert.equal(inspect().status, "unverified");
  data.inputs.payloadDigest = "4".repeat(64);
  assert.deepEqual(inspect().checks[0].records, []);
});

test("#166 shared-resource adoption, mandatory updates, immediate withdrawal and offline editing stay distinct", () => {
  const data: PolicyInputs = fixture();
  const read = () => inspectPolicy(scope, "send", data, managed);
  const b = data.revisions![1];
  b.ownerApproved = false;
  assert.equal(read().status, "blocked");
  assert.ok(read().sharedHold);
  assert.deepEqual(read().projects.map(p => p.current), [true, false]);
  b.ownerApproved = true;
  b.compatibility = "v2";
  assert.ok(read().sharedHold && read().projects.every(p => p.current));
  assert.ok(read().reasons.includes("incompatible-revisions"));
  delete b.compatibility;
  const notice = { type: "require", revision: canary, project: "a", effectiveAt: now + 10, action: "send" } as const;
  data.notices = [notice, { ...notice, project: canary }, { ...notice, repo: "other/work" }, { ...notice, action: "release" }];
  assert.deepEqual(read().notices, [{ project: "a", type: "require", effectiveAt: now + 10 }]);
  assert.equal(read().refreshAt, now + 10);
  data.now = now + 10;
  assert.ok(read().reasons.includes("update-required"));
  assert.ok(read().offline);
  data.notices.push({ ...notice, type: "withdraw", project: "b", action: undefined, revision: b.revision });
  assert.ok(read().reasons.includes("withdrawn") && !read().offline);
  assert.ok(!JSON.stringify(read()).includes(canary));
  data.notices = [];
  b.expiresAt = data.now;
  assert.ok(read().reasons.includes("expired"));
  assert.equal(read().status, "blocked");
  data.revisions!.pop();
  assert.equal(read().status, "unavailable");
  assert.equal(inspectPolicy(scope, "send", data, { mode: "off" }).status, "off");
});

test("#166 suppress private IDs, assignments, text and input values even on a conflicting policy", () => {
  const data = fixture();
  const m = data.doc.measures[0];
  m.id = data.doc.profile.measures[0].id = canary;
  m.purpose = m.enforcementPoint = m.expectedResult = m.verification.method = m.verification.evidenceSource = canary;
  m.source.id = canary;
  if (m.rule.type === "manual-review") m.rule.procedure = canary;
  m.rule.parameters!.allowedDestinations = [canary];
  m.rule.parameters!.allowedProviders!.push(canary);
  m.inputs.push(canary);
  m.verification.validity.boundTo.push(canary);
  for (const row of data.revisions) {
    row.revision = canary;
    const assignment = row.plan.profiles[0].measures[0];
    assignment.id = canary;
    assignment.narrow = { allowedProviders: [row.project === "a" ? canary : "example-assistant"] };
  }
  data.inputs.sourceRevision = data.inputs.payloadDigest = canary;
  const shown = inspectPolicy(scope, "send", data, managed);
  assert.equal(shown.status, "blocked");
  assert.deepEqual(shown.constraints.allowedProviders, []);
  assert.ok(shown.conflicts.some(c => c.reason === "empty-provider-set"));
  assert.ok(shown.offline);
  assert.match(shown.checks[0].measure.id, /^TOM-[a-f0-9]+$/);
  assert.deepEqual(shown.bindings, {});
  assert.ok(!JSON.stringify(shown).includes(canary));
});

test("#166 only approved bilingual display wording for the exact pin agreed across projects can be shown", () => {
  const data = fixture();
  const words = { en: "Check the recipient before sharing.", de: "Empfänger vor der Weitergabe prüfen." };
  const read = (preview = false) => inspectPolicy(scope, "send", data, managed, preview).checks[0].display;
  const label = () => ({ ...words, measure: { id: "TOM-TRANSFER", revision: 1 }, privateField: canary });
  const [a, b] = data.revisions;
  a.display = [label()];
  assert.equal(read(), undefined);
  b.display = [label()];
  assert.deepEqual(read(), words);
  b.ownerApproved = false;
  assert.equal(read(), undefined);
  assert.deepEqual(read(true), words);
  b.ismsApproved = false;
  assert.equal(read(true), undefined);
  b.ownerApproved = b.ismsApproved = true;
  for (const candidate of [
    { ...label(), measure: { id: "TOM-TRANSFER", revision: 2 } },
    { ...label(), measure: { id: "TOM-OTHER", revision: 1 } },
    { ...label(), de: "Anderer Text" },
  ]) {
    b.display = [candidate];
    assert.equal(read(), undefined);
  }
  a.display = b.display = [{ ...label(), en: "https://example.invalid" }];
  assert.equal(read(), undefined);
  a.display = b.display = [label()];
  const changed = structuredClone(data.doc);
  changed.measures[0].purpose = canary;
  b.catalogues = [changed];
  assert.equal(read(), undefined);
});
