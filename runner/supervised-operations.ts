// An operator previews and confirms a host operation. No browser value
// selects a registry, a worker, an identity or an execution credential.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import { registration, sessionKey, sessionLimited } from "./agent-limits.ts";
import { currentConfig, isPaused, REPO_NAME, type Config } from "./config.ts";
import { handoverInventory } from "./handover-store.ts";
import { GITHUB_LOGIN, type IssueState } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { installation, type Registry } from "./supervised-activation.ts";
import { outstanding, queue, type Mode } from "./supervised-queue.ts";
import { executionEffects } from "./supervised-reconciliation.ts";
import { assistanceStatus, engineeringStatus, type AssistantCatalogue } from "./workbench-routing.ts";

export type OperationsHost = {
  load(): Config; actor: string; registry: Registry; assistance?: AssistantCatalogue;
};
type Review = { repo: string; mode: Mode; digest: string };

function legacyInventory(cfg: Config, repo: string) {
  const root = join(cfg.dataDir, "state"), prefix = repo.replace("/", "__") + "__";
  const dir = lstatSync(root, { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw Error("Unreadable inventory");
  const files = dir ? readdirSync(root).filter(s => s.startsWith(prefix) && /^[1-9]\d*\.json$/.test(s.slice(prefix.length))).sort() : [];
  const entries = files.map(file => {
    const state: IssueState = JSON.parse(regular(join(root, file), 2 * 1024 * 1024).data.toString("utf8"));
    const status = state.restoreHold || state.recoveryBlocked || state.active?.stop ? "held" :
      state.active ? "running" : state.resume ? "paused" : state.ready ? "queued" : "other";
    const session = state.active?.sessionId ?? state.resume?.sessionId;
    return { status, pin: fingerprint([file, state, session && sessionLimited(cfg, session)]) };
  });
  const count = (s: string) => entries.filter(e => e.status === s).length;
  return { pin: fingerprint(entries), running: count("running"), queued: count("queued"),
    paused: count("paused"), held: count("held") };
}

function plan(host: OperationsHost, repo: string, mode: Mode) {
  const cfg = currentConfig(host.load());
  if (!GITHUB_LOGIN.test(host.actor) || !cfg.admin?.users.some(u => u.toLowerCase() === host.actor.toLowerCase()) ||
      !REPO_NAME.test(repo) || !cfg.repos.includes(repo) || !["enabled", "draining", "disabled"].includes(mode) ||
      lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
  const q = queue(cfg), previous = q.route(repo), current = previous?.mode ?? "disabled";
  const jobs = q.jobs.filter(j => j.origin.issue.repo === repo);
  const local = q.local.filter(c => c.repo === repo && outstanding(c)).length;
  const effects = jobs.map(j => executionEffects(cfg, j.execution));
  const { binding: reservations, reserved, unresolved } = handoverInventory(cfg, repo);
  const pending = jobs.filter(j => !j.stopped && !j.confirmed);
  const limits = pending.map(({ execution: { session } }) =>
    [registration(cfg, sessionKey(session)), sessionLimited(cfg, session)]);
  const work = {
    ...(local && { local }),
    reserved, unresolved, queued: pending.filter(j => !j.started && !j.owner).length,
    claimed: pending.filter(j => !j.started && j.owner).length, running: pending.filter(j => j.started).length,
    stopped: jobs.filter(j => j.stopped).length, confirmed: jobs.filter(j => j.confirmed).length,
    restricted: limits.filter(([, limited]) => limited).length,
    uncertain: effects.filter(e => e.uncertain).length, pendingEffects: effects.filter(e => e.held).length,
  };
  const { pin: sessions, ...existing } = legacyInventory(cfg, repo);
  const assistance = assistanceStatus(cfg, host.assistance), legacy = engineeringStatus(cfg, repo);
  // Losing a runtime cannot prevent an operator from stopping intake.
  let active: ReturnType<typeof installation>;
  try { active = installation(cfg, repo, host.registry); } catch { active = undefined; }
  const candidate = active?.registered;
  const actor = fingerprint(host.actor.toLowerCase());
  const view = { repo, current, mode, work, existing, legacy, assistance,
    sessions: "preserve" as const, recovery: work.uncertain || unresolved ? "reconcile" : work.running || local ? "drain" : "none",
    ...(candidate && { deployment: candidate.deployment, target: candidate.target, repoId: candidate.repoId,
      projects: candidate.projects, policies: active!.policies, images: candidate.images.installed,
      capabilities: Object.keys(candidate.capabilities).sort(), credentialExpiry: candidate.credentials.expiresAt,
      registration: active!.binding }) };
  const blocked = current === mode || (mode === "draining" && current !== "enabled") ? "transition" :
    mode === "disabled" && (current !== "draining" || work.running || local || unresolved || work.uncertain) ? "drain" :
    mode === "enabled" && (!active || isPaused(cfg, repo) || unresolved || work.uncertain ||
      previous && (previous.repoId !== candidate!.repoId || pending.length && previous.binding !== active.binding)) ?
      "eligibility" : undefined;
  const digest = fingerprint([actor, cfg.dataDir, view, previous, q.version, sessions, reservations,
    effects.map(e => e.binding), limits, cfg.maxParallel, cfg.maxReworks, cfg.paused?.[repo]]);
  const confirmation: Review | undefined = blocked ? undefined : { repo, mode, digest };
  return { q, actor, previous, active, preview: { ...view, blocked, confirmation } };
}

export function previewSupervision(host: OperationsHost, repo: string, mode: Mode) {
  try { return plan(host, repo, mode)?.preview; } catch { return; }
}

export function confirmSupervision(host: OperationsHost, review: Review | undefined) {
  try {
    if (!review) return "held";
    const { repo, mode } = review, state = plan(host, repo, mode);
    if (!state?.preview.confirmation || fingerprint(review) !== fingerprint(state.preview.confirmation)) return "held";
    const { q, previous, active, actor } = state;
    const binding = mode === "enabled" ? active!.binding : previous!.binding;
    const repoId = mode === "enabled" ? active!.registered.repoId : previous!.repoId;
    const next = { repo, repoId, mode, actor, binding, at: Date.now(), review: review.digest };
    // Invalidate unstarted leases atomically with closing intake. Keep the
    // original session, decision, attempt and all running ownership intact.
    if (mode === "draining") for (const job of q.jobs)
      if (job.origin.issue.repo === repo && !job.started && !job.stopped) delete job.owner;
    if (previous) Object.assign(previous, next);
    else q.routes.push(next);
    return q.save() ? "confirmed" : "held";
  } catch { return "held"; }
}
