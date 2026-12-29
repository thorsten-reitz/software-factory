import assert from "node:assert/strict";
import { test } from "node:test";
import {
  perspectives, validPerspective, validReviewReport, validReviewSubject, type ReviewReport,
} from "./review-contract.ts";

const now = Date.UTC(2026, 11, 29);
function report(): ReviewReport {
  return {
    format: "factory-review/v1",
    subject: { repo: "off/roads", repoId: "R_1", pr: 7, sourceId: "PR_7", base: "a".repeat(40), head: "b".repeat(40) },
    producer: "independent-verifier", phase: "acceptance", observedAt: now, attempt: "attempt-2", run: "151",
    findings: [{
      key: "road-import", perspectives: ["ui-ux", "product-delivery-domain"],
      change: "The importer highlights gaps.", relevance: "A consultant must decide whether to keep a partial result.",
      checked: "Imported two road segments.", uncertainty: "The rural example is still untested.",
      request: "Check the second segment.", result: "failed",
      claims: [
        { kind: "fact", text: "The second segment was skipped." },
        { kind: "estimate", text: "About one kilometre is missing." },
        { kind: "assumption", text: "The two segments share a junction." },
        { kind: "judgement", text: "The message is hard to understand." },
      ],
      files: ["src/Import.ts", ".github/workflows/roads.yml"], criteria: ["AC-2"], examples: ["gap-2"],
      evidence: [{ reference: "d".repeat(64), control: "check-2", revision: "c".repeat(40) }],
    }],
  };
}

test("#213 four stable perspectives can share one finding and preserve the original tested merge", () => {
  assert.deepEqual(perspectives, {
    "ui-ux": "UI & UX",
    "security-data-protection": "Security & Data Protection",
    "architecture-engineering-operations": "Architecture, Engineering, Operations",
    "product-delivery-domain": "Product, Delivery, Domain correctness",
  });
  for (const id of Object.keys(perspectives)) assert.ok(validPerspective(id));
  for (const value of ["constructor", "__proto__", "owner", "UI & UX", "ui", 1, null]) assert.ok(!validPerspective(value));
  const r = report(), f = r.findings[0];
  const snapshot = structuredClone(r);
  assert.ok(validReviewReport(r, now));
  assert.deepEqual(r, snapshot);
  assert.notEqual(f.evidence[0].revision, r.subject.head);
  delete r.run;
  assert.ok(validReviewReport(r, now));
  delete r.attempt;
  r.run = "152";
  f.result = "passed";
  f.files = f.criteria = f.examples = [];
  f.evidence = [];
  // A producer can claim a pass even with no originals. The claim remains a claim.
  assert.ok(validReviewReport(r, now));
});

test("#213 reject malformed, unversioned or overprivileged reports and ambiguous identities", () => {
  const r = report();
  for (const invalid of [undefined, null, 1, [], {}, "factory-review/v1"]) {
    assert.ok(!validReviewSubject(invalid));
    assert.ok(!validReviewReport(invalid, now));
  }
  for (const edit of [
    { repo: "off/../roads" }, { repoId: "" }, { sourceId: "PR 2" }, { pr: 0 }, { pr: 2147483648 }, { pr: 1.1 },
    { base: "main" }, { head: "v1" }, { head: r.subject.base }, { head: "b".repeat(64) }, { merge: "c".repeat(40) },
  ]) assert.ok(!validReviewReport({ ...r, subject: { ...r.subject, ...edit } }, now));
  assert.ok(validReviewSubject({ ...r.subject, head: "e".repeat(64), base: "f".repeat(64) }));
  for (const edit of [
    { format: "factory-review/v2" }, { phase: "admin" }, { producer: "" }, { run: undefined }, { run: 1 },
    { observedAt: now + 1 }, { observedAt: now - 0.5 }, { observedAt: 0 }, { attempt: "secret/url" },
    { required: true }, { policy: "v1" }, { findings: [] }, { findings: [...r.findings, ...r.findings] },
    { findings: new Array(2) },
  ]) assert.ok(!validReviewReport({ ...r, ...edit }, now));
  delete r.run;
  delete r.attempt;
  assert.ok(!validReviewReport(r, now));
  const altered = report();
  Object.defineProperty(altered.findings, 0, { get() { throw Error("private content"); } });
  assert.ok(!validReviewReport(altered, now));
});

test("#213 reject ambiguous or unbounded findings and allow only repository-relative file links", () => {
  const r = report(), f = r.findings[0], e = f.evidence[0];
  const valid = (edit: object) => validReviewReport({ ...r, findings: [{ ...f, ...edit }] }, now);
  assert.ok(valid({ evidence: [{ ...e, control: "_".repeat(200) }] }));
  for (const field of ["change", "relevance", "checked", "uncertainty", "request"])
    assert.ok(!valid({ [field]: "  " }));
  for (const edit of [
    { change: "a".repeat(2001) }, { change: "\ud800" }, { relevance: "line\nbreak" }, { request: "item\u202e" },
    { perspectives: [] }, { perspectives: ["ui-ux", "ui-ux"] }, { perspectives: ["ui-ux", "operator"] },
    { result: "approved" }, { verified: true }, { claims: [] }, { claims: [{ kind: "decision", text: "Yes" }] },
    { claims: [f.claims[1], f.claims[1]] }, { examples: ["https://example.com"] }, { criteria: ["AC-1", "AC-1"] },
    { evidence: [e, { ...e, revision: r.subject.head }] }, { evidence: [{ ...e, reference: "d".repeat(40) }] },
    { evidence: [{ ...e, result: "success" }] }, { evidence: [{ ...e, revision: "HEAD" }] },
    { evidence: [{ ...e, control: "" }] },
  ]) assert.ok(!valid(edit));
  for (const path of ["/roads", "a//b", "a/./b", "a/../b", "a\\b", "C:/b", ".git/config", "a/%2e%2e",
    "https://example.com", "docs/\u202eREADME", "file?name", "a".repeat(513)]) assert.ok(!valid({ files: [path] }));
  const findings = Array.from({ length: 64 }, (_, i) => ({ ...f, key: "import-" + i }));
  assert.ok(validReviewReport({ ...r, findings }, now));
  assert.ok(!validReviewReport({ ...r, findings: [...findings, f] }, now));
  const large = findings.map(row => ({ ...row, change: "ä".repeat(2000) }));
  assert.ok(!validReviewReport({ ...r, findings: large }, now));
});
