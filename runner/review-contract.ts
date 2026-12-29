// #213. A report describes what a producer claims about a PR revision.
// Only the host can resolve a required review, an original or a decision.
import { validSource } from "../admin/workspace-contribution-store.ts";
import type { ReviewEvidenceRef } from "./review-evidence.ts";

export const perspectives = Object.freeze({
  "ui-ux": "UI & UX",
  "security-data-protection": "Security & Data Protection",
  "architecture-engineering-operations": "Architecture, Engineering, Operations",
  "product-delivery-domain": "Product, Delivery, Domain correctness",
} as const);
export type Perspective = keyof typeof perspectives;
export function validPerspective(value: unknown): value is Perspective {
  return typeof value === "string" && Object.hasOwn(perspectives, value);
}

export type ReviewSubject = {
  repo: string; repoId: string; pr: number; sourceId: string; base: string; head: string;
};
export type ReviewFinding = {
  key: string; perspectives: Perspective[];
  change: string; relevance: string; checked: string; uncertainty: string; request: string;
  claims: { kind: "fact" | "estimate" | "assumption" | "judgement"; text: string }[];
  result: "passed" | "failed" | "inconclusive" | "not-checked";
  files: string[]; criteria: string[]; examples: string[]; evidence: ReviewEvidenceRef[];
};
export type ReviewReport = {
  format: "factory-review/v1"; subject: ReviewSubject; producer: string;
  phase: "specification" | "clarification" | "build" | "acceptance" | "ci" | "review";
  attempt?: string; run?: string; observedAt: number; findings: ReviewFinding[];
};

const token = (s: string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(s);
const sha = (s: string) => typeof s === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s);
const nodeId = (s: string) => typeof s === "string" && /^[A-Za-z0-9_=-]{1,256}$/.test(s);
const text = (s: string) => typeof s === "string" && s.length <= 2000 && !!s.trim() && s.isWellFormed() &&
  !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(s);

// These are Git tree keys for display, never local paths or external URLs.
function file(path: string) {
  return text(path) && path.length <= 512 && path.normalize("NFKC") === path &&
    !/[\\:*?"<>|#%]/.test(path) && path.split("/").every(part =>
      !!part && part.trim() === part && !part.endsWith(".") && !/^\.git$/i.test(part));
}

function fields(value: object, names: string) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const allowed = names.split(" ");
  return Reflect.ownKeys(value).every(k => typeof k === "string" && allowed.includes(k) &&
    Object.prototype.propertyIsEnumerable.call(value, k) && "value" in Object.getOwnPropertyDescriptor(value, k)!);
}

function list<T>(rows: T[], max: number, valid: (row: T) => boolean, key: (row: T) => unknown = row => row) {
  if (!Array.isArray(rows) || rows.length > max || Reflect.ownKeys(rows).length !== rows.length + 1) return false;
  const seen = new Set();
  for (let i = 0; i < rows.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(rows, i);
    if (!entry || !("value" in entry)) return false;
    const row: T = entry.value;
    if (!valid(row)) return false;
    const id = key(row);
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function validReviewSubject(value: unknown): value is ReviewSubject {
  const s = value as ReviewSubject;
  return fields(s, "repo repoId pr sourceId base head") &&
    validSource({ type: "pr", repo: s.repo, repoId: s.repoId, number: s.pr, sourceId: s.sourceId }) &&
    nodeId(s.repoId) && nodeId(s.sourceId) && sha(s.base) && sha(s.head) &&
    s.base.length === s.head.length && s.base !== s.head;
}

export function validReviewFinding(f: ReviewFinding) {
  return fields(f, "key perspectives change relevance checked uncertainty request claims result files criteria examples evidence") &&
    token(f.key) && list(f.perspectives, 4, validPerspective) && f.perspectives.length > 0 &&
    [f.change, f.relevance, f.checked, f.uncertainty, f.request].every(text) &&
    ["passed", "failed", "inconclusive", "not-checked"].includes(f.result) &&
    list(f.claims, 16, c => fields(c, "kind text") && text(c.text) &&
      ["fact", "estimate", "assumption", "judgement"].includes(c.kind), c => [c.kind, c.text].join("\0")) &&
    f.claims.length > 0 && list(f.files, 64, file) && list(f.criteria, 32, token) && list(f.examples, 32, token) &&
    // The actual check can have tested the merge commit. Match its revision
    // against the authorised original in the reader, never against the PR head here.
    list(f.evidence, 16, e => fields(e, "reference control revision") && sha(e.revision) &&
      typeof e.control === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,199}$/.test(e.control) &&
      typeof e.reference === "string" && /^[a-f0-9]{64}$/.test(e.reference), e => e.reference);
}

export function validReviewReport(value: unknown, now = Date.now()): value is ReviewReport {
  const r = value as ReviewReport;
  return fields(r, "format subject producer phase attempt run observedAt findings") &&
    r.format === "factory-review/v1" && validReviewSubject(r.subject) && token(r.producer) &&
    ["specification", "clarification", "build", "acceptance", "ci", "review"].includes(r.phase) &&
    (Object.hasOwn(r, "attempt") || Object.hasOwn(r, "run")) &&
    (!Object.hasOwn(r, "attempt") || token(r.attempt!)) && (!Object.hasOwn(r, "run") || token(r.run!)) &&
    Number.isSafeInteger(now) && Number.isSafeInteger(r.observedAt) && r.observedAt > 0 &&
    r.observedAt <= now && r.observedAt <= 8640000000000000 &&
    list(r.findings, 64, validReviewFinding, f => f.key) && r.findings.length > 0 &&
    Buffer.byteLength(JSON.stringify(r)) <= 256 * 1024;
}
