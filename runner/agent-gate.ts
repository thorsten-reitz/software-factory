// Claude Code has its own network, subprocesses and credentials. Never
// admit a protected call to it, even after a map change or a disabled UI.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { activeWorkspace, recordedWorkspace } from "../admin/workspace-store.ts";
import { currentConfig, enforcedIn, enforcePolicies, isPaused, REPO_NAME, securitySettings, type Config } from "./config.ts";
import { unrestrictedRepository } from "./deployment-eligibility.ts";
import type { Bindings } from "./security-payload.ts";
import { managedAssignments } from "./security-experiments.ts";
import { readJournal } from "./security-history.ts";
import { sessionLimited } from "./agent-limits.ts";
import { supervision } from "./execution-scope.ts";
import { handoverStatus } from "./handover-store.ts";
import { checkedEffects } from "./shell.ts";
import { routeStatus } from "./agent-routes.ts";
import { resolveMandate, validExecution, type AgentJob } from "./agent-mandates.ts";

/** `would`: only observed. The reason a policy would hold this repository if it were enforced here (enforcePolicies) */
export type Gate = { allowed: boolean; reason: string; would?: "policy" | "unavailable" };
const hold = (reason: string): Gate => ({ allowed: false, reason });
// A runner started without Claude must not admit jobs on a config reload.
// Only a restart can perform the engineering credential preflight again.
let legacyOff = false;
export function disableLegacyForProcess() { legacyOff = true; }
const present = (cfg: Config, name: string) =>
  !!lstatSync(join(cfg.dataDir, name), { throwIfNoEntry: false });

/**
 * May this repository's work run without a supervised runtime? "unavailable" means the gate cannot tell right now:
 * nothing starts or publishes, but callers let running work go on, so that one unreadable file does not end everything.
 */
export function legacyGate(snapshot: Config, repo: string, session?: string, recovery?: "resume" | "retry"): Gate {
  return evaluate(snapshot, repo, session, recovery);
}

// Only a read-only projection can substitute a proposed map. Every execution
// path above and below keeps reading the recorded map at the time of use.
function evaluate(snapshot: Config, repo: string, session?: string, recovery?: "resume" | "retry", proposed?: Bindings): Gate {
  try {
    const cfg = currentConfig(snapshot);
    if (!REPO_NAME.test(repo) || !cfg.dataDir) return hold("unavailable");
    if (snapshot.repos?.includes(repo) && !cfg.repos.includes(repo)) return hold("detached");
    if (cfg.agentExecution !== undefined && !validExecution(cfg.agentExecution)) return hold("unavailable");
    if (cfg.agentExecution?.deployment === "test") return hold("recording-only");
    if (legacyOff || cfg.legacyEngineering !== undefined && cfg.legacyEngineering !== true)
      return hold("engineering-off");
    // Legacy cannot attest its model, account, tools or onward services.
    if (!unrestrictedRepository(cfg, repo)) return hold("policy");
    const settings = securitySettings(cfg.securityProfiles), enforced = enforcedIn(cfg, repo);
    const required = (r: string) => Object.hasOwn(settings.requiredSources ?? {}, r.split("/")[0].toLowerCase());
    let would: Gate["would"] = settings.mode === "managed" || required(repo) ? "policy" : undefined;
    if (would && enforced) return hold(would);
    if (session !== undefined) {
      // A fresh checkout drops temporary limits, never the requirement for
      // a supervised runtime. Only the host's retry path sets this flag.
      // Unlike a map, an unreadable limit counts as a limit: it is about this session's own content.
      try {
        const runtime = supervision(cfg, session);
        if (runtime === "held") return hold("supervised");
        if (recovery !== "retry" && sessionLimited(cfg, session)) return hold("session-limit");
        if (runtime === "unknown") return hold("unavailable");
      } catch { return hold("session-limit"); }
    }
    would ??= mappedPolicy(cfg, repo, required, proposed);
    if (!would) return { allowed: true, reason: "legacy" };
    return enforced ? hold(would) : { allowed: true, reason: "observed", would };
  } catch { return hold("unavailable"); }
}

/** Does the workspace map put this repository under a policy? "unavailable": it may, but the records cannot tell. */
function mappedPolicy(cfg: Config, repo: string, required: (repo: string) => boolean, proposed?: Bindings): Gate["would"] {
  try {
    if (!proposed && !present(cfg, "workspace-map")) {
      // Old hosts have no map, and the workspace can be switched on before the first one is activated.
      // A lost managed installation is different: it left a source, an adoption or a cached release behind.
      return Object.keys(cfg.policySources ?? {}).length || present(cfg, "policy-adoption") || present(cfg, "policy-cache")
        ? "unavailable" : undefined;
    }
    const bindings = proposed ?? recordedWorkspace(cfg);
    const linked = bindings.map.projects.filter(p =>
      p.repositories.some(r => r.toLowerCase() === repo.toLowerCase()));
    if (linked.some(p => p.repositories.some(required))) return "policy";
    if (!linked.length) return undefined;
    // Previously governed projects cannot revert to legacy by losing a
    // source, a binding revision, or access to the policy reader.
    const history = new Set(readJournal(cfg).events.map(event => event.project));
    const managed = managedAssignments(cfg, bindings, history);
    return linked.some(p => managed.includes(p.id)) ? "policy" : undefined;
  } catch { return "unavailable"; }
}

export function engineeringRoute(snapshot: Config, repo: string, session?: string, proposed?: Bindings) {
  try {
    const cfg = currentConfig(snapshot);
    if (!cfg.repos.includes(repo)) return { mode: "held", reason: "detached" } as const;
    const gate = evaluate(cfg, repo, session, undefined, proposed);
    if (gate.reason === "engineering-off") return { mode: "unavailable", reason: gate.reason } as const;
    if (!gate.allowed) return { mode: gate.reason === "unavailable" ? "unavailable" : "held", reason: gate.reason } as const;
    if (isPaused(cfg, repo)) return { mode: "held", reason: "paused" } as const;
    return { mode: "legacy", reason: gate.reason } as const;
  } catch { return { mode: "unavailable", reason: "unavailable" } as const; }
}

export function executionStatus(cfg: Config, repo: string) {
  const gate = legacyGate(cfg, repo);
  return !gate.allowed ? "held" as const : gate.would ? "observed" as const : "legacy" as const;
}

// Container labels and session metadata can be absent after a restart.
// The reservation still excludes this repository issue from Legacy.
export function legacyIssueGate(cfg: Config, repo: string, issue: number, session?: string, recovery?: "resume" | "retry"): Gate {
  if (!Number.isSafeInteger(issue) || issue < 1) return hold("reservation");
  const gate = legacyGate(cfg, repo, session, recovery);
  if (!gate.allowed && gate.reason !== "unavailable") return gate;
  const status = handoverStatus(cfg, repo, issue);
  return status === "clear" ? gate : hold(status === "held" ? "supervised" : "unavailable");
}

export function requireLegacy(cfg: Config, repo: string, session?: string, issue?: number) {
  const result = issue === undefined ? legacyGate(cfg, repo, session) : legacyIssueGate(cfg, repo, issue, session);
  if (!result.allowed) throw new Error("Agent execution held: " + result.reason);
}

// The high-level check is repeated at the actual GitHub and Docker
// boundaries. Also check the resolved target for cross-repository calls.
export function legacyEffects<T>(cfg: Config, repo: string, session: string | undefined, work: () => T, issue?: number) {
  return checkedEffects(target => {
    requireLegacy(cfg, repo, session, issue);
    if (target && target.includes("/") && target !== repo) requireLegacy(cfg, target);
  }, work);
}

// No caller-selected mandate. This preflight cannot grant a container
// permission even if a reviewed, current mandate would cover a trusted adapter.
export function unattendedHold(snapshot: Config, job: AgentJob["job"], repo: string, session: string, now = Date.now()) {
  try {
    const cfg = currentConfig(snapshot);
    const host = cfg.agentExecution;
    if (!host) return "mandate";
    const { map } = activeWorkspace(cfg);
    const projects = map.projects.filter(p => p.repositories.includes(repo)).map(p => p.id);
    const scope: AgentJob = {
      job, service: job === "triage" ? "factory-triage" : "factory-improvement",
      trigger: job === "triage" ? "dependency-update" : "schedule",
      deployment: host.deployment, target: host.target, repo, session, projects,
    };
    return resolveMandate(host.mandates, scope, now)
      ? routeStatus("claude-code", host.deployment, job) : "mandate";
  } catch { return "unavailable"; }
}

// The old manual improvement command mounts the entire run archive,
// including historical repositories. It cannot isolate a protected subset.
export function manualImprovementAllowed(snapshot: Config) {
  try {
    const cfg = currentConfig(snapshot);
    const scope = enforcePolicies(cfg.enforcePolicies);
    const observing = Array.isArray(scope) ? !scope.length : !scope;
    // The archive also includes runs from repositories since detached.
    return !!cfg.factoryRepo && !cfg.agentExecution && cfg.deploymentEligibility === undefined &&
      (observing || !Object.keys(cfg.policySources ?? {}).length && !Object.keys(cfg.securityProfiles?.requiredSources ?? {}).length &&
        !["policy-adoption", "policy-cache"].some(name => present(cfg, name))) &&
      !["agent-limits", "execution-runs", "execution-effects"].some(name => present(cfg, name)) &&
      [cfg.factoryRepo, ...cfg.repos].every(repo => legacyGate(cfg, repo).allowed);
  } catch { return false; }
}
