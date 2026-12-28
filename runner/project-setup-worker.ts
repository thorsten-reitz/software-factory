// Only this runner worker provisions resources, publishes a reviewed map
// and refreshes OAuth admission. Never restart the Workbench during a POST.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { activateWorkspace, inspectWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { currentConfig, FACTORY_DIR, isPaused, type Config } from "./config.ts";
import { canReconcile, requireSetup, setupAccess, setupWorkspace, SetupError } from "./project-setup-access.ts";
import { repoFailure, repoService, reviewSetup, type SetupServices } from "./project-setup-review.ts";
import { setupStore, type SetupJob } from "./project-setup-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { run } from "./shell.ts";

const readKey = (cfg: Config) => readFileSync(join(cfg.dataDir, "admin", "secret"), "utf8").trim();

// Replay the original preview after a partial registration, subtracting
// only the paused rows added by this request. Any other drift invalidates it.
function original(cfg: Config, job: SetupJob) {
  if (fingerprint(cfg) === job.settings) return cfg;
  const base = structuredClone(cfg);
  for (const repo of job.register) {
    if (!base.repos.includes(repo)) continue;
    requireSetup(isPaused(base, repo) && base.paused![repo].by === job.actor &&
      (job.registering === repo || job.steps.includes("register") ||
        job.register.indexOf(repo) < job.register.indexOf(job.registering!)), "stale");
    base.repos.splice(base.repos.indexOf(repo), 1);
    delete base.paused![repo];
  }
  if (base.paused && !Object.keys(base.paused).length && fingerprint(base) !== job.settings) delete base.paused;
  requireSetup(fingerprint(base) === job.settings, "stale");
  return base;
}

async function processRequest(snapshot: Config, key: string, job: SetupJob, services: SetupServices) {
  const store = setupStore(snapshot, key);
  const { actor, revision, draft } = job;
  const reviewId = "setup/" + job.id;
  let checkPolicy: ((cfg: Config) => void) | undefined;
  const save = (step?: string) => {
    if (step && !job.steps.includes(step)) job.steps.push(step);
    store.checkpoint(job);
  };
  function live() {
    const cfg = currentConfig(snapshot);
    requireSetup(cfg.admin?.workspace?.enabled && cfg.projectSetup && readKey(cfg) === key &&
      !lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }), "denied");
    return cfg;
  }
  function guard() {
    const cfg = original(live(), job);
    const access = setupAccess(cfg, actor);
    requireSetup(access && access.revision === revision, "stale");
    checkPolicy?.(cfg);
    return { cfg, access };
  }
  function activated() {
    const cfg = live();
    const state = setupWorkspace(cfg);
    if (state.revision === revision) return false;
    const record = inspectWorkspace(cfg);
    requireSetup(record.review === reviewId && record.actor === actor && record.approval === job.approval, "stale");
    job.active = record.revision;
    if (draft.kind === "project") job.generation = projectGenerations(cfg, record.revision).get(draft.id);
    return true;
  }
  async function checked() {
    const { cfg, access } = guard();
    const result = await reviewSetup(cfg, actor, access, key, draft, services, job);
    checkPolicy = result.checkPolicy;
    guard();
    if (result.preview.blockers.length) throw new SetupError(result.preview.blockers[0]);
    requireSetup(result.review === job.review && result.workspace.approval === job.approval, "stale");
    return result;
  }
  try {
    // A crash between the atomic map rename and the receipt is recoverable
    // from the exact review identity. Never re-apply a stale proposal.
    if (!activated()) {
      const { workspace, bootstrap, preview } = await checked();
      if (bootstrap) {
        const result = await repoService(live(), services).provision(actor, bootstrap, job.checkpoint!, async next => {
          job.checkpoint = next;
          save(next.id ? "created" : undefined);
        }, guard);
        requireSetup(result.id === job.checkpoint?.id && result.userId === job.checkpoint.userId, "stale");
        job.pullRequest = result.pullRequest;
        save("provision");
      }
      for (const repo of job.register) {
        const id = repo === draft.create ? job.checkpoint?.id : preview.attach.find(r => r.repo === repo)?.id;
        requireSetup(id, "stale");
        if (!live().repos.includes(repo)) {
          job.registering = repo;
          save();
        }
        await repoService(live(), services).register(repo, id, actor, guard);
        guard();
      }
      if (job.register.length) {
        save("register");
        await checked();
      }
      guard();
      activateWorkspace(live(), { draft: workspace.proposed }, job.approval, reviewId, actor);
      requireSetup(activated(), "stale");
    }
    save("activate");
    requireSetup(canReconcile(live(), actor, draft), "denied");
    try {
      if (services.refresh) await services.refresh();
      else {
        requireSetup(live().agentExecution?.deployment !== "test");
        await run(["systemd-run", "--wait", "--quiet", "--collect", "--unit=sf-workspace-admission",
          "--setenv=HOME=/root", "/bin/bash", join(FACTORY_DIR, "ops/admin/admin.sh"), "admission"], { timeoutMs: 90_000 });
      }
    } catch { throw new SetupError("admission"); }
    requireSetup(activated(), "stale");
    job.state = "complete";
    save("admission");
  } catch (e) {
    job.state = "attention";
    job.reason = e instanceof SetupError ? e.message : repoFailure(e);
    job.retry = ["admission", "repository-owner", "repository-access", "repository-unavailable",
      "repository-registration", "repository-pending", "unavailable"].includes(job.reason);
    save();
  }
}

const running = new Set<string>();
export async function tickProjectSetup(cfg: Config, services: SetupServices = {}) {
  if (!cfg.projectSetup || !cfg.admin?.workspace?.enabled || running.has(cfg.dataDir) ||
      !lstatSync(join(cfg.dataDir, "project-setup"), { throwIfNoEntry: false })) return;
  running.add(cfg.dataDir);
  try {
    const key = readKey(cfg);
    requireSetup(key.length >= 32);
    const job = setupStore(cfg, key).jobs().find(row => row.state === "queued");
    if (job) await processRequest(cfg, key, job, services);
  } finally { running.delete(cfg.dataDir); }
}
