import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateCatalogue, type Measure } from "./security-catalogue.ts";
import { verified, type Evidence, type EvidenceContext } from "./security-evidence.ts";

const { resolved } = validateCatalogue(JSON.parse(readFileSync(
  new URL("./security-catalogue/open-source.example.json", import.meta.url), "utf8")));
const at = Date.UTC(2027, 0, 1);

function fixture(action: Measure["action"]) {
  const measure = resolved.find(m => m.action === action)!;
  const binding = {
    bindingRevision: "map-1", project: "demo", repo: "example/engine", workItem: "issue:42",
    projectRevision: "policy-1", inputs: Object.fromEntries(measure.inputs.map(k => [k, "example-" + k])),
  };
  const context: EvidenceContext = { ...binding, owners: ["Example-Owner"], now: at, author: "example-author" };
  const record: Evidence = {
    ...binding, inputs: { ...binding.inputs }, kind: measure.rule.type, result: "passed", at,
    measure: { id: measure.id, revision: measure.revision }, source: measure.verification.evidenceSource,
    ...(measure.rule.type === "manual-review" && { reviewer: "example-owner" }),
  };
  return { measure, context, record };
}

test("#164 review requires a matching record for the exact current scope and owner", () => {
  const { measure, context, record } = fixture("review-access");
  assert(!verified(measure, context, []));
  assert(verified(measure, context, [record]));
  for (const mismatch of [
    { repo: "example/other" }, { project: "other" }, { workItem: "issue:43" }, { workItem: undefined },
    { bindingRevision: "map-2" }, { projectRevision: "policy-2" },
    { measure: { ...record.measure, revision: 2 } }, { measure: { ...record.measure, id: "OTHER" } },
    { source: "procedure" }, { kind: "machine-check" }, { result: "failed" },
    { inputs: {} }, { reviewer: undefined }, { reviewer: "agent" },
  ] satisfies Partial<Evidence>[]) {
    assert(!verified(measure, context, [{ ...record, ...mismatch }]));
  }
  assert(!verified(measure, { ...context, owners: [] }, [record]));
  assert(!verified(measure, { ...context, inputs: {} }, [{ ...record, inputs: {} }]));
});

test("#164 validity starts at the evidence instant and ends at the earliest expiry", () => {
  const { measure, context, record } = fixture("send");
  const check = (age: number, limit?: number, candidate = record) =>
    verified(measure, { ...context, maxApprovalMinutes: limit, now: at + age }, [candidate]);
  assert(!check(-1));
  assert(check(0));
  assert(check(60 * 60_000 - 1));
  assert(!check(60 * 60_000));
  assert(check(5 * 60_000 - 1, 5));
  assert(!check(5 * 60_000, 5));
  assert(!check(1, 5, { ...record, expiresAt: at + 1 }));
  assert(!check(1, 5, { ...record, expiresAt: NaN }));
  assert(!check(1, 5, { ...record, at: at + 0.5 }));
  assert(!check(NaN));
  const shorter = structuredClone(measure);
  shorter.rule.parameters!.maxApprovalMinutes = 1;
  assert(!verified(shorter, { ...context, now: at + 60_000 }, [record]));
});

test("#164 change verification and separate release approval bind the tested commit and artefact", () => {
  const change = fixture("verify-change"), release = fixture("release");
  assert(!verified(release.measure, release.context, [change.record]));
  for (const { measure, context, record } of [change, release]) {
    assert(verified(measure, context, [record]));
    for (const key of ["sourceRevision", "artefactDigest"]) {
      const inputs = { ...context.inputs, [key]: "rebuilt" };
      assert(!verified(measure, { ...context, inputs }, [record]));
    }
  }
  for (const author of ["EXAMPLE-OWNER", "example-owner ", "", undefined])
    assert(!verified(release.measure, { ...release.context, author }, [release.record]));
  const expired = { ...release.context, now: at + 1440 * 60_000 };
  assert(!verified(release.measure, expired, [release.record]));
});

test("#164 an old pass cannot mask a failed, expired or contradictory current review", () => {
  const { measure, context, record } = fixture("review-access");
  const check = (candidate: Evidence) => {
    const now = { ...context, now: at + 2 };
    assert(!verified(measure, now, [record, candidate]));
    assert(!verified(measure, now, [candidate, record]));
  };
  check({ ...record, result: "failed" });
  check({ ...record, at: at + 1, result: "failed" });
  check({ ...record, at: at + 1, expiresAt: at + 2 });
});

test("#164 a custom measure cannot remove mandatory evidence bindings", () => {
  for (const action of ["verify-change", "release", "send"] as const) {
    const { measure, context, record } = fixture(action);
    const required = action === "send" ? ["destination", "payloadDigest"] : ["sourceRevision", "artefactDigest"];
    for (const key of required) {
      const custom = structuredClone(measure);
      custom.verification.validity.boundTo = custom.verification.validity.boundTo.filter(k => k !== key);
      assert(verified(custom, context, [record]));
      const inputs = { ...context.inputs, [key]: "different" };
      assert(!verified(custom, { ...context, inputs }, [record]));
      delete inputs[key];
      assert(!verified(custom, { ...context, inputs }, [{ ...record, inputs }]));
    }
  }
});
