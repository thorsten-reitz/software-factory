// The checking role owns the semantic review. Its only inputs here are
// the pinned specification and the same instructions as /to-factory.
import { readFileSync } from "node:fs";
import { scan } from "./archive-files.ts";
import { fingerprint } from "./security-action-storage.ts";
import { predictions, type Prediction } from "./review-prediction.ts";

type Criterion = { id: string; text: string };
export type BuilderBrief = { criteria: Criterion[] };
type Review = {
  impacts?: Prediction[];
  findings: { rule: number; outcome: "question" | "rejected"; detail: string }[];
  dependencies: { issue: number; state: "open" | "merged" | "missing" }[];
  scenarios: { id: string; criterion: string; given: string; when: string; then: string;
    probe?: { path: string; edges: number[][]; expected: number } }[];
};
export type SpecEvaluator = (input: {
  spec: string; rules: string; playbook: string; criteria: Criterion[]; revision: string;
}) => Review;
export type SpecAssessment = Review & {
  revision: string; status: "approved" | "waiting" | "clarification" | "rejected";
  next: "builder" | "dependency" | "owner" | "author"; brief: BuilderBrief;
};

const exact = (row: object, keys: string[]) => !!row && Object.getPrototypeOf(row) === Object.prototype &&
  Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row, k));
const text = (s: string) => typeof s === "string" && !!s.trim() && s.isWellFormed() && !s.includes("\0");
const bounded = (rows: unknown[]) => Array.isArray(rows) && rows.length <= 256;
const unique = (keys: (string | number)[]) => new Set(keys).size === keys.length;

// Limit the builder projection to single-line template entries. Never
// promote examples in code blocks, comments, or other sections to criteria.
function briefFor(spec: string): BuilderBrief | undefined {
  const criteria: Criterion[] = [];
  let section: "criterion" | "edge" | undefined, fence = "";
  let comment = false;
  for (let line of spec.split(/\r?\n/)) {
    if (comment) {
      const end = line.indexOf("-->");
      if (end >= 0) {
        if (line.slice(end + 3).trim()) return;
        comment = false;
      }
      continue;
    }
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    if (marker) { fence = marker; continue; }
    const start = line.indexOf("<!--");
    if (start >= 0) {
      const end = line.indexOf("-->", start + 4);
      if (end >= 0 && line.slice(end + 3).trim()) return;
      comment = end < 0;
      line = line.slice(0, start).trimEnd();
    }
    if (/^#{1,6}\s/.test(line)) {
      section = /^##\s+(acceptance criteria|akzeptanzkriterien)\s*$/i.test(line) ? "criterion" :
        /^##\s+(edge cases|randfälle|grenzfälle)\s*$/i.test(line) ? "edge" : undefined;
      continue;
    }
    if (!section || !line.trim()) continue;
    const match = /^[-*]\s+(?:\[[ xX]\]\s+)?((?:AC|AK|EC)-[1-9]\d*)\s*:\s*(.+)$/.exec(line);
    if (!match || !text(match[2]) || (section === "edge") !== match[1].startsWith("EC-")) return;
    criteria.push({ id: match[1], text: line.trimEnd() });
  }
  if (!fence && !comment && bounded(criteria) && criteria.some(c => !c.id.startsWith("EC-")) &&
      unique(criteria.map(c => c.id))) return { criteria };
}

function instructions(spec: string) {
  const rules = readFileSync(new URL("../local-skills/to-factory/check-rules.md", import.meta.url), "utf8");
  const playbook = readFileSync(new URL("../playbooks/factory.md", import.meta.url), "utf8");
  if (!rules.trim() || !playbook.trim()) throw Error("Checking instructions unavailable");
  return { rules, playbook, revision: fingerprint(["spec-assessment/v1", spec, rules, playbook]) };
}
export function assessmentRevision(spec: string) {
  return instructions(spec).revision;
}

export function assessSpecification(spec: string, evaluate: SpecEvaluator): SpecAssessment | undefined {
  try {
    if (!text(spec) || Buffer.byteLength(spec) > 1024 * 1024) return;
    const brief = briefFor(spec);
    if (!brief) return;
    const { rules, playbook, revision } = instructions(spec);
    const review = structuredClone(evaluate({ spec, rules, playbook, revision, criteria: structuredClone(brief.criteria) }));
    if (!exact(review, ["findings", "dependencies", "scenarios", ...(Object.hasOwn(review,"impacts") ? ["impacts"] : [])])) return;
    const { findings, dependencies, scenarios } = review;
    if (![findings, dependencies, scenarios].every(bounded) ||
        ![...findings].every(f => exact(f, ["rule", "outcome", "detail"]) &&
          Number.isInteger(f.rule) && f.rule >= 1 && f.rule <= 8 &&
          ["question", "rejected"].includes(f.outcome) && text(f.detail)) ||
        ![...dependencies].every(d => exact(d, ["issue", "state"]) && Number.isSafeInteger(d.issue) &&
          d.issue > 0 && ["open", "merged", "missing"].includes(d.state)) ||
        !unique(dependencies.map(d => d.issue))) return;
    const ids = new Set(brief.criteria.map(c => c.id));
    if (![...scenarios].every(s => exact(s, ["id", "criterion", "given", "when", "then", ...(s.probe ? ["probe"] : [])]) &&
        (!s.probe || exact(s.probe, ["path", "edges", "expected"]) && text(s.probe.path) &&
          Number.isSafeInteger(s.probe.expected) && s.probe.expected >= 0 && bounded(s.probe.edges) &&
          s.probe.edges.length > 0 && s.probe.edges.length <= 128 &&
          [...s.probe.edges].every(e => Array.isArray(e) && e.length === 2 && [...e].every(Number.isSafeInteger))) &&
        text(s.id) && /^S-[1-9]\d*$/.test(s.id) && ids.has(s.criterion) && [s.given, s.when, s.then].every(text)) ||
        !unique(scenarios.map(s => s.id))) return;
    const impacts = predictions(review.impacts,[...ids]);
    delete review.impacts;
    const bytes = Buffer.from(JSON.stringify(review));
    if (bytes.length > 256 * 1024) return;
    scan(bytes);

    const status = findings.some(f => f.outcome === "rejected") ? "rejected" :
      findings.length || dependencies.some(d => d.state === "missing") ? "clarification" :
      dependencies.some(d => d.state === "open") ? "waiting" : "approved";
    const next = { rejected: "author", clarification: "owner", waiting: "dependency", approved: "builder" } as const;
    const retain = status === "approved" || status === "waiting";
    if (retain && brief.criteria.some(c => !c.id.startsWith("EC-") && !scenarios.some(s => s.criterion === c.id))) return;
    return { status, next: next[status], brief, scenarios: retain ? scenarios : [], findings, dependencies, revision,
      ...(impacts && { impacts }) };
  } catch { return; }
}
