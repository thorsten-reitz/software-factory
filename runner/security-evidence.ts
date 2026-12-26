import type { Measure, Pin } from "./security-catalogue.ts";

type Binding = {
  bindingRevision: string; repo: string; project: string; workItem?: string;
  projectRevision: string; inputs: Record<string, string>;
};

export type EvidenceContext = Binding & {
  owners: string[]; now: number; maxApprovalMinutes?: number; author?: string; bindModel?: boolean;
};

export type Evidence = Binding & {
  kind: Measure["rule"]["type"]; result: "passed" | "failed"; source: string; measure: Pin;
  at: number; expiresAt?: number; reviewer?: string;
};

const present = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

// These bindings remain mandatory even if a custom measure omits one.
export function evidenceBindings(measure: Measure, bindModel = !!measure.rule.parameters?.allowedModels): string[] {
  const keys = measure.verification.validity.boundTo;
  switch (measure.action) {
    case "verify-change":
    case "release": return [...new Set([...keys, "sourceRevision", "artefactDigest"])];
    case "send": {
      const pair = bindModel ? ["provider", "model"] : [];
      return [...new Set([...keys, "destination", "payloadDigest", ...pair])];
    }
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

// Return the effective deadline for a passing record. Keep the age and
// approval limits here so the UI and the decision use exactly the same cutoff.
function until(measure: Measure, context: EvidenceContext, record: Evidence) {
  if (record.result !== "passed" ||
      (record.expiresAt !== undefined && !Number.isSafeInteger(record.expiresAt))) return -Infinity;
  let deadline = record.expiresAt ?? Infinity;
  const limit = (minutes?: number) => {
    if (minutes === undefined) return;
    deadline = Number.isSafeInteger(minutes) ? Math.min(deadline, record.at + minutes * 60_000) : -Infinity;
  };
  limit(measure.verification.validity.maxAgeMinutes);
  if (record.kind === "machine-check") return deadline;

  limit(measure.rule.parameters?.maxApprovalMinutes);
  limit(context.maxApprovalMinutes);
  if (!present(record.reviewer)) return -Infinity;
  const reviewer = record.reviewer.toLowerCase();
  if (!context.owners.some(owner => owner.toLowerCase() === reviewer)) return -Infinity;
  if (measure.action === "release" && (!present(context.author) || context.author.trim().toLowerCase() === reviewer))
    return -Infinity;
  return deadline;
}

// Host-supplied records only. A later failure or expiry cannot restore an older
// approval. Disagreements at the same instant fail closed in either input order.
// Emit only the times of a matching, current record, never reviewer or content.
export function verification(measure: Measure, context: EvidenceContext, records: Evidence[]) {
  const keys = evidenceBindings(measure, context.bindModel);
  if (!Number.isSafeInteger(context.now) ||
      ![context.bindingRevision, context.projectRevision, context.repo, context.project].every(present) ||
      (context.workItem !== undefined && !present(context.workItem)) || !context.inputs ||
      !keys.every(k => Object.hasOwn(context.inputs, k) && present(context.inputs[k]))) return;

  let at = -Infinity, expiresAt = -Infinity;
  for (const record of records) {
    if (!record || !Number.isSafeInteger(record.at) || record.at < 0 || record.at > context.now || record.at < at ||
        !matches(measure, context, record, keys)) continue;
    expiresAt = Math.min(record.at > at ? Infinity : expiresAt, until(measure, context, record));
    at = record.at;
  }
  if (context.now < expiresAt) return { at, ...(Number.isSafeInteger(expiresAt) && { expiresAt }) };
}

export function verified(measure: Measure, context: EvidenceContext, records: Evidence[]): boolean {
  return !!verification(measure, context, records);
}
