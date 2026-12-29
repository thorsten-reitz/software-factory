// The approved projection may describe public examples by key. The
// independent checker's probes, transcript and outcomes stay private.
import { scan } from "./archive-files.ts";
import { validReviewFinding, type ReviewFinding } from "./review-contract.ts";

export type Prediction = Pick<ReviewFinding,"key"|"perspectives"|"change"|"relevance"|"criteria"|"examples"> & {
  assumptions:string[]; questions:string[];
};

export function forecast(p:Prediction):ReviewFinding {
  const { key,perspectives,change,relevance,criteria,examples,assumptions,questions } = p;
  return { key,perspectives,change,relevance,criteria,examples,files:[],evidence:[],
    checked:"Predicted during specification review.",result:"not-checked",
    uncertainty:questions.join(" ") || "Implementation and independent checks are pending.",
    request:"Compare the change with the expected impact.",
    claims:[{ kind:"estimate",text:change },...assumptions.map(text => ({ kind:"assumption" as const,text }))] };
}

// A malformed optional prediction must never change a checking decision.
export function predictions(input:unknown,criteria:string[]):Prediction[] | undefined {
  try {
    if (!Array.isArray(input) || !input.length || input.length > 64 ||
        Buffer.byteLength(JSON.stringify(input)) > 65536) return;
    const keys = new Set<string>();
    for (const p of input as Prediction[]) {
      if (Object.keys(p).length !== 8 || !Array.isArray(p.assumptions) || !Array.isArray(p.questions) ||
          p.questions.length > 16 || !p.questions.every(q => typeof q === "string" && q.trim()) ||
          !validReviewFinding(forecast(p)) || keys.has(p.key) ||
          p.criteria.some(id => !criteria.includes(id))) return;
      keys.add(p.key);
    }
    scan(Buffer.from(JSON.stringify(input)));
    return structuredClone(input);
  } catch { return; }
}
