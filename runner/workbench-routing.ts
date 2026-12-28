// Read-only host decisions. No adapter, queue, job credentials or dispatch
// callbacks cross the workspace boundary. A route never authorises a call.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { uuid, validRevision, validSource } from "../admin/workspace-contribution-store.ts";
import type { DocumentIdentity } from "../admin/workspace-document-store.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { legacyGate } from "./agent-gate.ts";
import { handoverHeld } from "./handover-store.ts";
import { validExecution } from "./agent-mandates.ts";
import { agentRoutes } from "./agent-routes.ts";
import { currentConfig, isPaused, type Config } from "./config.ts";
import { sessionReadable } from "./execution-scope.ts";
import { getState, GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { stopRequested } from "./session-actions.ts";

type Member = NonNullable<ReturnType<typeof workspacePrincipal>>;
type Installation = { deployment: "staging" | "production"; target: string };
type OptIn = Installation & {
  enabled: true; provider: string;
  projects: { id: string; generation: string; members: string[] }[];
};
type Route = "model" | "source" | "read-issue";
type Receiver = { destination: string; audience: string };

// Supplied by a trusted host registry, never deserialised from config or a
// client. Advertise only implemented operations. A new model, account or
// transport configuration requires a new registration revision.
export type AssistantCatalogue = () => Installation & {
  version: 1; provider: string; model: string; revision: string;
  routes: Partial<Record<Route, Receiver>>;
} | undefined;

type Assistance = {
  mode: "live" | "recording" | "unavailable" | "held";
  reason: "live" | "recording" | "off" | "invalid" | "provider" | "access" | "stale" | "unsupported" | "unavailable" | "policy";
};
const unavailable = (reason: Assistance["reason"]): Assistance => ({ mode: "unavailable", reason });
const held = (reason: Assistance["reason"]): Assistance => ({ mode: "held", reason });
const id = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(s);
const hash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const exact = (v: unknown, keys: string[]) => !!v && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const sameHost = (a: Installation, b: NonNullable<Config["agentExecution"]> | Installation) =>
  a.deployment === b.deployment && a.target === b.target;

function valid(v: OptIn) {
  return exact(v, ["enabled", "provider", "deployment", "target", "projects"]) && v.enabled === true &&
    id(v.provider) && id(v.target) && ["staging", "production"].includes(v.deployment) &&
    Array.isArray(v.projects) && v.projects.length > 0 && v.projects.length <= 512 &&
    v.projects.every(p => exact(p, ["id", "generation", "members"]) &&
      typeof p.id === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(p.id) && uuid(p.generation) &&
      Array.isArray(p.members) && p.members.length > 0 && p.members.length <= 512 &&
      p.members.every(m => typeof m === "string" && GITHUB_LOGIN.test(m)) &&
      new Set(p.members.map(m => m.toLowerCase())).size === p.members.length) &&
    new Set(v.projects.map(p => p.id)).size === v.projects.length;
}

function inspect(cfg: Config, catalogue?: AssistantCatalogue, selection?: { member: Member; project: string }) {
  const execution = cfg.agentExecution;
  if (execution !== undefined && !validExecution(execution)) return unavailable("invalid");
  if (execution?.deployment === "test") return { mode: "recording", reason: "recording" } as const;
  const opt = cfg.workbenchAssistant;
  if (opt === undefined || opt && typeof opt === "object" && !Array.isArray(opt) &&
      "enabled" in opt && opt.enabled === false)
    return unavailable("off");
  const settings = opt as OptIn;
  if (!valid(settings) || execution && !sameHost(settings, execution)) return unavailable("invalid");
  if (selection) {
    const { member, project } = selection;
    const entry = settings.projects.find(p => p.id === project);
    if (!entry || !member.memberships.some(m => m.id === project && m.role !== "auditor") ||
        !entry.members.some(m => m.toLowerCase() === member.login.toLowerCase())) return held("access");
    if (entry.generation !== projectGenerations(cfg, member.revision).get(project)) return held("stale");
  }
  const runtime = catalogue?.();
  if (!runtime || runtime.version !== 1 || runtime.provider !== settings.provider || !sameHost(settings, runtime) ||
      !id(runtime.model) || !id(runtime.revision) || !runtime.routes || !Object.hasOwn(runtime.routes, "model"))
    return unavailable("provider");
  for (const [route, r] of Object.entries(runtime.routes)) {
    if (!["model", "source", "read-issue"].includes(route) || !exact(r, ["destination", "audience"]) ||
        !id(r.destination) || !id(r.audience)) return unavailable("unsupported");
  }
  return { mode: "live", reason: "live", runtime } as const;
}

// Project and operator views see capability only, never a destination or grant.
export function assistanceStatus(snapshot: Config, catalogue?: AssistantCatalogue,
    selection?: { member: Member; project: string }): Assistance {
  try {
    const { mode, reason } = inspect(currentConfig(snapshot), catalogue, selection);
    return { mode, reason };
  } catch { return unavailable("unavailable"); }
}

// Project views describe independent submissions. The Workbench can also
// account for a currently reserved or interrupted attempt on this issue.
export function engineeringStatus(snapshot: Config, repo: string, session?: string) {
  try {
    const cfg = currentConfig(snapshot);
    if (!cfg.repos.includes(repo)) return { mode: "held", reason: "detached" } as const;
    const gate = legacyGate(cfg, repo, session);
    if (!gate.allowed) return { mode: gate.reason === "unavailable" ? "unavailable" : "held", reason: gate.reason } as const;
    if (isPaused(cfg, repo)) return { mode: "held", reason: "paused" } as const;
    return { mode: "legacy", reason: gate.reason } as const;
  } catch { return { mode: "unavailable", reason: "unavailable" } as const; }
}

export function itemEngineering(cfg: Config, repo: string, item: DocumentIdentity, memberships: string[]) {
  if (item.type !== "issue") return engineeringStatus(cfg, repo);
  try {
    const state = getState(cfg, repo, item.number);
    if (handoverHeld(cfg, repo, item.number) || state.restoreHold || state.recoveryBlocked || state.active?.stop ||
        stopRequested(cfg, repo, item.number))
      return { mode: "held", reason: "unavailable" } as const;
    const session = state.active?.sessionId ?? state.resume?.sessionId ?? (state.delivery ? state.lastSession : undefined);
    const status = engineeringStatus(cfg, repo, session);
    if (session && (status.reason === "supervised" || status.reason === "session-limit") &&
        !sessionReadable(cfg, { repo, issue: item.number, sessionId: session }, item.project, memberships))
      return { mode: "held", reason: "unavailable" } as const;
    return status;
  } catch { return { mode: "unavailable", reason: "unavailable" } as const; }
}

// Host snapshots, not browser input. The resolver reopens the exact saved
// version and checks its contributors. A private draft has no GitHub identity.
export type AssistantItem = (DocumentIdentity & { sourceRevision: string; revision: string }) |
  { type: "draft"; project: string; generation: string; owner: string; id: string; revision: string };
export type AssistantHost = {
  load: () => Config;
  actor: string; project: string; binding: string;
  catalogue?: AssistantCatalogue;
  resolve: () => AssistantItem | undefined;
};

// Inspect a specific live operation. Recording and local preview have their
// own explicit request paths. Never reinterpret a live request as either.
export function assistantPlan(host: AssistantHost, route: Route) {
  try {
    const cfg = currentConfig(host.load());
    const member = workspacePrincipal(cfg, host.actor);
    const project = host.project;
    if (!member || member.revision !== host.binding) return { assistance: held("access") };
    const result = inspect(cfg, host.catalogue, { member, project });
    if (!("runtime" in result))
      return { assistance: result.mode === "recording" ? unavailable("unsupported") : result };
    const { runtime } = result;
    if (typeof route !== "string" || !Object.hasOwn(runtime.routes, route)) return { assistance: unavailable("unsupported") };
    const receiver = runtime.routes[route]!;
    const item = host.resolve();
    if (!item || item.project !== project || !hash(item.revision) ||
        item.generation !== projectGenerations(cfg, member.revision).get(project))
      return { assistance: held("stale") };
    const actor = member.login.toLowerCase();
    if (item.type === "draft") {
      if (!exact(item, ["type", "project", "generation", "owner", "id", "revision"]) ||
          !uuid(item.id) || item.owner.toLowerCase() !== actor) return { assistance: held("access") };
    } else {
      if (!exact(item, ["type", "project", "generation", "repo", "repoId", "sourceId", "number", "sourceRevision", "revision"]) ||
          !validSource(item) || !validRevision(item.type, item.sourceRevision) ||
          !member.repositories.some(r => r.repo.toLowerCase() === item.repo.toLowerCase() &&
            r.projects.includes(project) && r.answer)) return { assistance: held("access") };
    }
    if (route === "read-issue" && item.type !== "issue") return { assistance: unavailable("unsupported") };
    const scope = {
      version: 1, actor, service: "workbench-assistant", deployment: runtime.deployment, installation: runtime.target,
      organisation: member.organisation, binding: member.revision, item: structuredClone(item),
      route, operation: agentRoutes[route], destination: receiver.destination, audience: receiver.audience,
      provider: runtime.provider, model: runtime.model, registration: runtime.revision,
    } as const;
    return { assistance: { mode: "live", reason: "live" } as const,
      scope, request: { version: scope.version, binding: fingerprint(scope) } };
  } catch { return { assistance: unavailable("unavailable") }; }
}

// A match establishes freshness only. It cannot replace an action decision,
// review, one-use claim, or the host's final check on the actual bytes.
export function matchAssistantRequest(host: AssistantHost, route: Route, input: unknown) {
  const request = input as { version: number; binding: string };
  if (!exact(input, ["version", "binding"]) || request.version !== 1 || !hash(request.binding)) return;
  const fresh = assistantPlan(host, route);
  if (fresh.request?.binding === request.binding) return fresh.scope;
}
