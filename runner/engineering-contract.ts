// Host contracts for #225 and #138. Only projections cross a reader boundary.
// The execution producer, original check run and gate request have distinct IDs.
import type { Config, Phase } from "./config.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";

export type Change = {
  origin: EngineeringOrigin;
  delivery?: { id: string; revision: number };
  candidate?: { tree?: string; commit?: string };
  pr?: { repo: string; repoId: string; type: "pr"; number: number; sourceId: string;
    base: string; head: string; merge?: string };
  artefact?: string;
};
export type Execution = { phase: Phase; session: string; attempt: string };
export type Check = {
  control: string; kind: "check" | "test" | "secret-scan" | "acceptance" | "review" | "effect";
  producer: string; source: string; run: string; attempt: string;
  execution: Execution;
  // An exact tree, commit (including a tested merge), or artefact digest.
  revision: string;
};
export const results = ["success", "failure", "skipped", "neutral", "cancelled",
  "pending", "missing", "unknown", "stale"] as const;
export type Result = typeof results[number];
export type Observation = {
  format: "factory-engineering-observation/v1";
  change: Change; check: Check; startedAt: number; observedAt: number; expiresAt: number;
  result: Result; raw: string; original: string;
};
export type Context = {
  change: Change; execution: Execution; builder: string; policy: string; checks: Check[];
  // Trusted, exact proposed effect and acting principal. Never a URL or free text.
  effect: string; actor: string;
};
export const operations = ["publish", "review", "tested", "merge", "release"] as const;
export type Operation = typeof operations[number];
export type Fact = {
  control: string; result: Result; reference?: string; observedAt?: number;
};
export type Binding = { operation: Operation; scope: string; policy: string; evidence: string };
export type GateInput = Binding & { context: Context; facts: Fact[] };
export type Applicability = { control: string; required: boolean } |
  { control: string; excluded: "outside-change" | "outside-transition" | "outside-profile"; scope: string };
export type Decision = Binding & {
  format: "factory-engineering-decision/v1"; issuedAt: number; expiresAt: number;
  coverage: "enforced" | "observation-only"; outcome: "allow" | "hold";
  rules: Applicability[]; reasons: string[]; actions: string[];
};

// Supplied by the enforcing service. All reads are side-effect free. current
// resolves a verified origin, active policy, job ownership and exact expected
// producers/runs independently of any report or previous decision.
export type EngineeringHost = {
  load(): Config; actor: string;
  // An installed resolver pins the current requirements and enforcing
  // boundaries independently of the observations and proposed effect.
  controls?(): string | undefined;
  // For PR inspection only. Original commit checks precede PR creation.
  // Allow the reader to join those exact receipts without reissuing them.
  joinCommitChecks?: true;
  current(): Context | undefined;
  original(check: Check): Observation | "missing" | "unavailable" | "withdrawn";
  decide(input: GateInput): Decision | undefined;
  visible(login: string, reference: string): boolean;
};
