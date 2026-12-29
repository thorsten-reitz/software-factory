// Request-only boundary. An owner chooses an opaque activation reference,
// never a credential, account, endpoint, activation operation or model name.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { uuid } from "../admin/workspace-contribution-store.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { currentConfig, type Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import { requestInbox } from "./workbench-request-inbox.ts";

export type DefaultRequest = { project: string; expected: string; requestId: string; choice: string | null };
export type DefaultView = {
  expected: string; configured: boolean;
  result?: { requestId: string; status: "saved" | "cleared" | "stale" | "unavailable" | "denied" };
};
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const projectId = (s: unknown) => typeof s === "string" && /^[a-z0-9][a-z0-9._-]{0,255}$/.test(s);

export function parseDefaultRequest(input: unknown): DefaultRequest | undefined {
  const r = input as DefaultRequest;
  if (r && Object.getPrototypeOf(r) === Object.prototype &&
      Object.keys(r).sort().join() === "choice,expected,project,requestId" &&
      projectId(r.project) && digest(r.expected) && uuid(r.requestId) && (r.choice === null || digest(r.choice)))
    return structuredClone(r);
}

// A continuous project keeps its default across map revisions. A pending
// write is narrower and must still match the exact reviewed map and host.
export function defaultScope(cfg: Config, project: string, revision: string) {
  if (!projectId(project) || lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
  const generation = projectGenerations(cfg, revision).get(project);
  if (!generation) return;
  const scope = fingerprint(["workbench-default/v1", project, generation]);
  const policy = fingerprint([scope, revision, cfg.admin?.domain, cfg.agentExecution, cfg.workbenchAssistant]);
  return { scope, policy };
}

export function ownerScope(cfg: Config, project: string, actor: string) {
  if (typeof actor !== "string" || actor !== actor.toLowerCase()) return;
  const member = workspacePrincipal(cfg, actor);
  if (member?.memberships.some(m => m.id === project && m.role === "owner"))
    return defaultScope(cfg, project, member.revision);
}

export const defaultRequests = requestInbox("workbench-default", parseDefaultRequest, (cfg, actor, request) =>
  ownerScope(currentConfig(cfg), request.project, actor)?.scope);
export const enqueueDefault = defaultRequests.enqueue;
