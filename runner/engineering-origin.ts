// Host-only lineage. A confirmed issue identifies the original request.
// It grants neither present access to that issue nor authority to execute.
import { uuid, validSource } from "../admin/workspace-contribution-store.ts";
import { handoverBinding, type Handover, type SpecificationRef } from "../admin/workspace-handover.ts";
import { repositoryProjects } from "../admin/workspace-map.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { inspectHistory } from "./action-history.ts";
import { validExecution } from "./agent-mandates.ts";
import { currentConfig, type Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import { handoverRecords, handoverService, receiverKey, type HandoverReceiver } from "./supervised-handover.ts";

export type EngineeringOrigin = {
  installation: { deployment: "test" | "staging" | "production"; target: string };
  route: "recording" | "legacy" | "supervised";
  policy: string; actor: string; project: string; generation: string; projects: string[];
  handover: string; receipt: string;
  specification: { pin: string; commit: string; path: string; work: number };
  issue: NonNullable<Handover["issue"]>;
};

const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const exact = (value: object, keys: string[]) => !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

// Shape only. Never accept an origin from an incoming observation as proof.
export function validOrigin(value: unknown): value is EngineeringOrigin {
  const v = value as EngineeringOrigin;
  if (!exact(v, ["installation", "route", "policy", "actor", "project", "generation", "projects", "handover",
    "receipt", "specification", "issue"])) return false;
  const { installation, route, project, projects, specification: spec, issue } = v;
  return exact(installation, ["deployment", "target"]) && validExecution({ ...installation, mandates: [] }) &&
    ["recording", "legacy", "supervised"].includes(route) && uuid(v.generation) &&
    Array.isArray(projects) && projects.length <= 1024 && projects.includes(project) &&
    [...projects].every((p, i) => typeof p === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(p) &&
      (!i || projects[i - 1] < p)) &&
    exact(spec, ["pin", "commit", "path", "work"]) && Number.isSafeInteger(spec.work) && spec.work > 0 &&
    typeof spec.commit === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(spec.commit) &&
    typeof spec.path === "string" && /^features\/[a-zA-Z0-9][a-zA-Z0-9._-]*\/spec\.md$/.test(spec.path) &&
    [spec.pin, v.policy, v.actor, v.handover, v.receipt].every(hash) &&
    exact(issue, ["repo", "repoId", "type", "number", "sourceId"]) && issue.type === "issue" && validSource(issue);
}

// #242 supplies a recording even when the intended execution is supervised.
// Re-read the witnessed binding on every use, without calling the receiver.
export function engineeringOrigin(snapshot: Config, ref: SpecificationRef,
    receiver: HandoverReceiver): EngineeringOrigin | undefined {
  try {
    const cfg = currentConfig(snapshot), installation = cfg.agentExecution;
    if (!installation || !validExecution(installation) || installation.deployment === "production" ||
        receiver.kind !== "recording" || receiver.target !== installation.target ||
        receiver.deployment !== installation.deployment || receiver.repoId !== ref.repoId) return;
    const { map, revision } = activeWorkspace(cfg);
    const { repo, project, generation, commit, path, work } = ref;
    const projects = repositoryProjects(map, repo);
    if (!projects.includes(project) || projectGenerations(cfg, revision).get(project) !== generation) return;
    const [record, other] = handoverRecords(cfg, ref);
    if (other || record?.status !== "confirmed" || !record.issue ||
        record.issue.repo !== repo || record.issue.repoId !== ref.repoId) return;
    const binding = handoverBinding(ref, record, projects);
    const history = inspectHistory(cfg, binding.item);
    if (!["verified", "pruned"].includes(history.status) ||
        (history.expiresAt !== undefined && history.expiresAt <= Date.now())) return;
    const rows = history.rows.filter(r => r.request === record.request);
    const observed = rows.find(r => r.kind === "observed");
    if (!observed || observed.reason !== "observed" || observed.result !== binding.result ||
        observed.grant !== receiverKey(receiver) || observed.audience !== fingerprint(receiver.audience) ||
        !observed.payload) return;
    for (const r of rows) {
      if (r.operation !== "handover" || r.service !== handoverService || r.scope !== binding.scope ||
          r.descriptor !== binding.descriptor || r.source !== binding.source || r.target !== binding.target ||
          r.projects.length !== binding.projects.length || r.projects.some((p, i) => p !== binding.projects[i]) ||
          r.actor !== observed.actor || r.policy !== observed.policy || r.evidence !== observed.evidence ||
          r.grant !== observed.grant || r.payload !== observed.payload || r.audience !== observed.audience ||
          r.correlation !== record.request || r.attempt !== record.request) return;
      if (r !== observed && (r.kind !== "pending" || r.reason !== "publication" || r.sequence >= observed.sequence)) return;
    }
    const origin: EngineeringOrigin = {
      installation: { deployment: installation.deployment, target: installation.target }, route: "recording",
      policy: observed.policy, actor: observed.actor, project, generation, projects,
      handover: record.request, receipt: fingerprint(observed),
      specification: { pin: record.pin, commit, path, work }, issue: record.issue,
    };
    return validOrigin(origin) ? origin : undefined;
  } catch { return; }
}
