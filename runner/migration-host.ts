// Linux host operations for a planned move. Never control deployments, Caddy or monitoring.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Refusal, requireValid, seal } from "./archive-envelope.ts";
import { directory, regular } from "./archive-files.ts";
import { isPaused, type Config } from "./config.ts";
import { readRunnerState, runnerStateFile } from "./control.ts";
import { appFor } from "./github-app.ts";
import { atomic } from "./sessions.ts";

const runner = "software-factory.service", admin = "software-factory-admin.service";
const timer = "software-factory-backup.timer", backup = "software-factory-backup.service";
const drainDir = (cfg: Config) => join(cfg.dataDir, ".migration-drain");
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const credentials = "/etc/software-factory/credentials";

// The runner acknowledges only after finalising all containers. Unlike hold.json this survives timeouts and reboots.
export function draining(cfg: Config, idle: boolean) {
  const dir = drainDir(cfg);
  if (!present(dir)) return false;
  if (idle) {
    const request = join(directory(dir), "request");
    if (present(request)) atomic(join(dir, "ready"), regular(request, 64).data.toString() + ":" + process.pid);
  }
  return true;
}

const host = {
  credentials,
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  alive(pid: number) {
    try { process.kill(pid, 0); return true; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return false; throw e; }
  },
  async http(port: number, path: string) {
    try {
      const response = await fetch("http://127.0.0.1:" + port + path, { redirect: "error", signal: AbortSignal.timeout(2000) });
      await response.body?.cancel();
      return response.status;
    } catch { return 0; }
  },
  show: (note: string) => console.error(note),
  // Never inherit the recovery environment, or repeat output containing credentials on errors.
  run([file, ...args]: string[]) {
    const env = { HOME: "/root", LANG: "C", PATH: "/root/.bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" };
    return new Promise<string>((resolve, reject) => {
      execFile(file, args, { env, timeout: 300_000 }, (e, stdout) =>
        e ? reject(new Refusal([file, ...args].join(" ") + " failed")) : resolve(stdout));
    });
  },
};
export type MigrationHost = typeof host;

async function unit(h: MigrationHost, name: string) {
  const out = await h.run(["systemctl", "show", name, "--property=LoadState,UnitFileState,ActiveState,MainPID"]);
  const state = Object.fromEntries(out.trim().split("\n").map(line => line.split("=")));
  const absent = name === admin && state.LoadState === "not-found";
  requireValid(absent || state.LoadState === "loaded", "Cannot verify " + name);
  const pid = Number(state.MainPID);
  const stopped = ["inactive", "failed"].includes(state.ActiveState) && (name === timer || pid === 0 || (absent && !state.MainPID));
  const disabled = state.UnitFileState === "disabled" || (name === backup && state.UnitFileState === "static");
  const active = state.ActiveState === "active" && (name === timer || pid > 0);
  return { absent, stopped, active, pid, fenced: stopped && (disabled || absent), ready: active && state.UnitFileState === "enabled" };
}

async function noContainers(h: MigrationHost) {
  // Include exited jobs whose results still need to be processed.
  for (const label of ["software-factory", "sf.triage", "sf.triage-clone", "sf.improve"]) {
    if ((await h.run(["docker", "ps", "-a", "--filter", "label=" + label + "=1", "--format", "{{.Names}}"])).trim()) return false;
  }
  return true;
}

export async function verifyFence(cfg: Config, h = host) {
  for (const name of [runner, admin, timer, backup]) {
    requireValid((await unit(h, name)).fenced, "Factory not fenced: check " + name);
  }
  const file = runnerStateFile(cfg);
  if (present(file)) {
    const { pid } = JSON.parse(regular(file, 1_000_000).data.toString());
    requireValid(Number.isSafeInteger(pid) && pid > 0 && !h.alive(pid), "Invalid or live runner PID");
  }
  requireValid(await noContainers(h), "Factory job containers still present");
}

export async function fenceSource(cfg: Config, h = host) {
  const dir = drainDir(cfg), id = randomUUID();
  directory(cfg.dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomic(join(directory(dir), "request"), id);
  if (!(await unit(h, admin)).absent) await h.run(["systemctl", "disable", "--now", admin]);
  await h.run(["systemctl", "disable", "--now", timer]);
  // Let any running backup pass finish too. The final checkpoint also takes the backup lock. After the last job the runner
  // still settles its reports to GitHub, for up to 15 minutes (settled in main.ts).
  const deadline = h.now() + (Math.max(60, cfg.jobTimeoutMinutes) + 20) * 60_000 + 3 * cfg.pollSeconds * 1000;
  const ready = join(dir, "ready");
  for (;;) {
    const service = await unit(h, runner);
    const drained = service.stopped || (service.active && present(ready) &&
      regular(ready, 128).data.toString() === id + ":" + service.pid);
    if (drained && (await unit(h, backup)).stopped) {
      if (await noContainers(h)) break;
      requireValid(!service.stopped, "Runner already stopped with unfinished containers. Keep the destination stopped and reconcile jobs.");
    }
    requireValid(h.now() < deadline, "Drain timed out. Keep the destination stopped, inspect jobs and backup, and retry handover.");
    await h.sleep(3000);
  }
  await h.run(["systemctl", "disable", "--now", runner]);
  await verifyFence(cfg, h);
}

// Probe the credentials that the installed backup worker will actually use, before committing to startup.
export function checkBackupKeys(cfg: Config, dir = credentials) {
  if (!cfg.backup?.enabled) return;
  try {
    const { clientId, clientSecret } = JSON.parse(regular(join(dir, "infisical-backup.json"), 16_384, true).data.toString());
    const recipient = regular(join(dir, "recipient.pem"), 16_384).data;
    const signing = regular(join(dir, "signing.pem"), 16_384, true).data;
    requireValid([clientId, clientSecret].every(v => typeof v === "string" && v.trim()) && !recipient.includes("PRIVATE KEY"), "Invalid credentials");
    seal({ probe: true }, { recipient, signing });
  } catch { throw new Refusal("Check backup credentials: infisical-backup.json, recipient.pem (public), signing.pem (private)"); }
}

/** A tick can build a project's own job image, for up to 45 minutes (imageFor). On a new host the first one does. */
const FIRST_TICK_MS = 60 * 60_000;

export async function startDestination(cfg: Config, h = host) {
  await verifyFence(cfg, h);
  requireValid(!present(drainDir(cfg)) && !present(join(cfg.dataDir, ".activation")), "Unfinished handover or activation");
  requireValid(cfg.admin?.domain, "Configure admin access before startup");
  checkBackupKeys(cfg, h.credentials);
  try {
    await h.run(["factory-admin", "install"]); // activates admin and its OAuth proxy, writes the destination Caddy site
    const start = h.now();
    await h.run(["systemctl", "enable", "--now", runner]);
    if (cfg.backup?.enabled) await h.run(["systemctl", "enable", "--now", timer]);
    // Wait for a complete tick by the current process. A stale runner.json is not a health check.
    // While this process is still in its first tick it is not unhealthy, only busy.
    const limit = Math.max(300, 3 * cfg.pollSeconds) * 1000, announce = start + limit;
    let deadline = h.now() + limit, told = false;
    do {
      const service = await unit(h, runner);
      const state = readRunnerState(cfg);
      const startedAt = Date.parse(state.startedAt ?? "");
      const current = service.ready && service.pid === state.pid && startedAt >= start;
      const ticked = current && Date.parse(state.tickAt ?? "") >= startedAt;
      if (current && !ticked) deadline = Math.min(h.now() + limit, start + FIRST_TICK_MS);
      if (current && !ticked && !told && h.now() >= announce) {
        told = true;
        h.show("The runner is still in its first cycle, for example building a project image. Waiting for up to an hour. " +
          "Follow it with journalctl -fu software-factory.");
      }
      if (ticked && cfg.repos.every(repo => isPaused(cfg, repo) || !appFor(cfg, repo) || state.githubHealth?.[repo] === "ok") &&
        (await unit(h, admin)).ready && await h.http(cfg.admin.port ?? 4190, "/") === 403 && await h.http(4180, "/ping") === 200 &&
        (!cfg.backup?.enabled || (await unit(h, timer)).ready)) return;
      await h.sleep(3000);
    } while (h.now() < deadline);
    throw new Refusal("Check runner tick and GitHub access, admin and OAuth proxy, and backup timer");
  } catch (e) {
    throw new Refusal((e instanceof Refusal ? e.message : "Startup failed") +
      ". Services may be live. Keep the source fenced. Reconcile work before switching back.");
  }
}
