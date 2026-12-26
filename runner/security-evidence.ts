import type { Measure, Pin } from "./security-catalogue.ts";

type Binding = {
  bindingRevision: string; repo: string; project: string; workItem?: string;
  projectRevision: string; inputs: Record<string, string>;
};

export type EvidenceContext = Binding & {
  owners: string[]; now: number; maxApprovalMinutes?: number; author?: string;
};

export type Evidence = Binding & {
  kind: Measure["rule"]["type"]; result: "passed" | "failed"; source: string; measure: Pin;
  at: number; expiresAt?: number; reviewer?: string;
};

const present = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

// These bindings remain mandatory even if a custom measure omits one.
export function evidenceBindings(measure: Measure): string[] {
  const keys = measure.verification.validity.boundTo;
  switch (measure.action) {
    case "verify-change":
    case "release": return [...new Set([...keys, "sourceRevision", "artefactDigest"])];
    case "send": return [...new Set([...keys, "destination", "payloadDigest"])];
    default: return keys;
  }
}

function matches(measure: Measure, context: EvidenceContext, record: Evidence, keys: string[]) {
  return record.kind === measure.rule.type && record.source === measure.verification.evidenceSource &&
    record.measure?.id === measure.id && record.measure.revision === measure.revision &&
    record.bindingRevision === context.bindingRevision && record.projectRevision === context.projectRevision &&
    record.project === context.project && record.repo === context.repo && record.workItem === context.workItem &&
    record.inputs && keys.every(key =>
      Object.hasOwn(record.inputs, key) && record.inputs[key] === context.inputs[key]);
}

function current(measure: Measure, context: EvidenceContext, record: Evidence) {
  if (record.result !== "passed") return false;
  if (record.expiresAt !== undefined && (!Number.isSafeInteger(record.expiresAt) || context.now >= record.expiresAt)) return false;
  const age = context.now - record.at;
  const { maxAgeMinutes } = measure.verification.validity;
  if (maxAgeMinutes !== undefined && age >= maxAgeMinutes * 60_000) return false;
  if (record.kind === "machine-check") return true;

  for (const limit of [measure.rule.parameters?.maxApprovalMinutes, context.maxApprovalMinutes]) {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || age >= limit * 60_000)) return false;
  }
  if (!present(record.reviewer)) return false;
  const reviewer = record.reviewer.toLowerCase();
  if (!context.owners.some(owner => owner.toLowerCase() === reviewer)) return false;
  return measure.action !== "release" || (present(context.author) && context.author.trim().toLowerCase() !== reviewer);
}

// Host-supplied records only. A later failure or expiry cannot restore an older
// approval. Disagreements at the same instant fail closed in either input order.
export function verified(measure: Measure, context: EvidenceContext, records: Evidence[]): boolean {
  const keys = evidenceBindings(measure);
  if (!Number.isSafeInteger(context.now) ||
      ![context.bindingRevision, context.projectRevision, context.repo, context.project].every(present) ||
      (context.workItem !== undefined && !present(context.workItem)) || !context.inputs ||
      !keys.every(k => Object.hasOwn(context.inputs, k) && present(context.inputs[k]))) return false;

  let latest = -Infinity;
  let passed = false;
  for (const record of records) {
    if (!record || !Number.isSafeInteger(record.at) || record.at > context.now || record.at < latest ||
        !matches(measure, context, record, keys)) continue;
    passed = (record.at > latest || passed) && current(measure, context, record);
    latest = record.at;
  }
  return passed;
}
