// Software Factory – Runner: Verbesserungs-Lauf

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync, chownSync } from "node:fs";
import { join } from "node:path";
import { manualImprovementAllowed, unattendedHold } from "./agent-gate.ts";
import type { Config } from "./config.ts";
import { checkedEffects, log, gh, docker } from "./shell.ts";
import { endRunToken, logRefusals, runGitHub } from "./run-tokens.ts";
import { CONTAINER_UID, redact } from "./jobfiles.ts";
import { agentLimits } from "./jobs.ts";

// ---------- Verbesserungs-Lauf ----------
// Wertet alle bisherigen Läufe aus und schlägt Änderungen an Playbook/Skills als PR im Factory-Repo vor.
// Auslöser: `factory-improve` (legt eine Anforderungs-Datei an) oder automatisch alle improve.everyDays Tage.
// Belegt einen Agent-Platz wie jeder andere Lauf.

export async function improveRunning(cfg: Config): Promise<boolean> {
  const lines = (await docker(["ps", "-a", "--filter", "label=sf.improve=1", "--format", "{{.Names}}|{{.State}}|{{.RunningFor}}"])).trim().split("\n").filter(Boolean);
  let running = false;
  for (const line of lines) {
    const [name, state] = line.split("|");
    if (state === "running") {
      const started = JSON.parse(await docker(["inspect", name]))[0].State.StartedAt;
      const allowed = manualImprovementAllowed(cfg);
      if (allowed && (Date.now() - Date.parse(started)) / 60000 <= cfg.jobTimeoutMinutes) { running = true; continue; }
      log(allowed ? "improve:timeout" : "improve:held", { container: name });
      await docker(["kill", name]).catch(() => {});
    }
    const out = await docker(["logs", "--tail", "5", name]).catch(() => "");
    log("improve:finished", { container: name, tail: redact(out.trim().slice(-600)) });
    await docker(["rm", "-f", name]).catch(() => {});
    // Tokens des Laufs widerrufen und abgelehnte Aufrufe einmal melden (#76)
    await endRunToken(cfg, name).catch((e) => log("github:revoke-error", { container: name, error: String(e).slice(0, 200) }));
    logRefusals(join(cfg.dataDir, "improve-work"), { repo: cfg.factoryRepo, phase: "improve" });
  }
  return running;
}

/** Startet den Verbesserungs-Lauf, wenn er angefordert oder fällig ist und ein Platz frei ist. Rückgabe: gestartet. */
export async function maybeImprove(cfg: Config, freeSlots: number): Promise<boolean> {
  if (freeSlots <= 0) return false;
  const requested = join(cfg.dataDir, "improve-requested");
  const lastRun = join(cfg.dataDir, "improve-last");
  const days = cfg.improve?.everyDays;
  const due = !!days && (!existsSync(lastRun) || Date.now() - statSync(lastRun).mtimeMs > days * 86400000);
  const manual = existsSync(requested);
  if (!manual && !due) return false;
  if (!cfg.factoryRepo) { log("improve:error", { error: "factoryRepo fehlt in der Config" }); return false; }
  // A schedule may never inherit an operator's authority. In particular
  // the old image can read all runs and write directly to the repository.
  if (!manual || !manualImprovementAllowed(cfg)) {
    const reason = manual ? "scope" : unattendedHold(cfg, "improvement", cfg.factoryRepo, "sf-improve");
    log("improve:held", { reason, trigger: manual ? "manual" : "schedule" });
    return false;
  }
  return checkedEffects(() => {
    if (!manualImprovementAllowed(cfg)) throw Error("Improvement scope changed");
  }, () => manualRun(cfg, requested, lastRun));
}
async function manualRun(cfg: Config, requested: string, lastRun: string) {
  if (!cfg.factoryRepo) return false;
  rmSync(requested, { force: true });
  writeFileSync(lastRun, new Date().toISOString());

  const work = join(cfg.dataDir, "improve-work");
  const runs = join(cfg.dataDir, "runs");
  const metrics = join(cfg.dataDir, "metrics.jsonl");
  mkdirSync(work, { recursive: true }); mkdirSync(runs, { recursive: true });
  if (!existsSync(metrics)) writeFileSync(metrics, "");
  chownSync(work, CONTAINER_UID, CONTAINER_UID);
  // Token nur für das Factory-Repo: Branch, Commits und PR (#76)
  const github = await runGitHub(cfg, "sf-improve", cfg.factoryRepo, { kind: "improve" });
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["run", "-d", "--name", "sf-improve", "--label", "sf.improve=1",
    ...agentLimits(cfg),
    "-e", `REPO=${cfg.factoryRepo}`, "-e", `MODEL=${cfg.model}`, ...github.args, "-e", authVar,
    "-v", `${work}:/work`, "-v", `${runs}:/data/runs:ro`, "-v", `${metrics}:/data/metrics.jsonl:ro`,
    "--entrypoint", "/factory/improve.sh", cfg.image], github.env).catch(async (e) => { await endRunToken(cfg, "sf-improve"); throw e; });
  log("improve:started", { execution: "legacy", repo: cfg.factoryRepo });
  return true;
}
