// Reviewed private host configuration. A trigger supplies its own observed
// context, never a mandate ID, a revision to prefer, or an approver.
import type { ActionRecord } from "./security-actions.ts";

export type AgentJob = {
  job: "triage" | "improvement"; trigger: "dependency-update" | "schedule"; service: string;
  deployment: "test" | "staging" | "production"; target: string;
  projects: string[]; repo: string; session: string;
};

export type AgentMandate = Omit<AgentJob, "repo" | "session"> & {
  repo?: string; session?: string;
  revision: string; review: string; validFrom: number; expiresAt: number; revoked?: boolean;
  reads: string[]; models: string[]; tools: string[]; operations: ActionRecord["operation"][];
  destinations: string[]; audiences: string[];
};

const id = (v: string) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const pair = (v: string) => typeof v === "string" && v.split("/").length === 2 && v.split("/").every(id);
const list = (values: string[], valid = id) => Array.isArray(values) && values.length <= 512 &&
  [...values].every(valid) && new Set(values).size === values.length;
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
const fields = (v: object, names: string[]) => v && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).every(k => names.includes(k));
const environment = (v: Pick<AgentJob, "deployment" | "target">) =>
  ["test", "staging", "production"].includes(v.deployment) && id(v.target);
const scope = (v: AgentJob | AgentMandate) => environment(v) && id(v.service) &&
  (v.job === "triage" && v.trigger === "dependency-update" || v.job === "improvement" && v.trigger === "schedule") &&
  list(v.projects) && v.projects.length > 0 &&
  (v.repo === undefined || pair(v.repo)) && (v.session === undefined || id(v.session));

function valid(m: AgentMandate) {
  return fields(m, [
    "job", "trigger", "service", "deployment", "target", "projects", "repo", "session", "review", "revision",
    "validFrom", "expiresAt", "revoked", "operations", "reads", "models", "tools", "destinations", "audiences",
  ]) && scope(m) && id(m.review) && id(m.revision) && time(m.validFrom) && time(m.expiresAt) &&
    m.validFrom < m.expiresAt && (m.revoked === undefined || typeof m.revoked === "boolean") &&
    list(m.reads) && m.reads.length > 0 && list(m.models, pair) && list(m.tools) &&
    list(m.destinations) && list(m.audiences) && list(m.operations) && m.operations.length > 0 &&
    m.operations.every(op => ["source-read", "tool-read", "model", "transfer"].includes(op)) &&
    m.tools.every(tool => tool === "read-issue" && m.job === "triage");
}

export function validExecution(value: unknown): boolean {
  const v = value as Pick<AgentJob, "deployment" | "target"> & { mandates: AgentMandate[] };
  return !!(fields(v, ["deployment", "target", "mandates"]) && environment(v) &&
    Array.isArray(v.mandates) && v.mandates.length <= 512 && [...v.mandates].every(valid));
}

// Match the complete set of currently linked projects. A shared repository
// newly linked to a second project cannot use its former single-project grant.
// Never break ties by order or by picking the least restrictive candidate.
export function resolveMandate(mandates: AgentMandate[], job: AgentJob, now: number): AgentMandate | undefined {
  if (!job || !scope(job) || !pair(job.repo) || !id(job.session) || !time(now) ||
      !validExecution({ deployment: job.deployment, target: job.target, mandates })) return;
  const matches = mandates.filter(m => m.job === job.job && m.trigger === job.trigger && m.service === job.service &&
    m.deployment === job.deployment && m.target === job.target && !m.revoked && m.validFrom <= now && now < m.expiresAt &&
    m.projects.length === job.projects.length && job.projects.every(p => m.projects.includes(p)) &&
    (!m.repo || m.repo === job.repo) && (!m.session || m.session === job.session));
  if (matches.length === 1) return structuredClone(matches[0]);
}
