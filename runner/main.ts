// Software Factory – Runner
// Läuft dauerhaft auf dem Server. Holt GitHub Issues mit dem Label "factory",
// startet pro Issue einen Docker-Container mit Claude Code und hält Labels und Board aktuell.
// Er schreibt selbst nie Code. Das macht der Agent im Container.

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync, chownSync } from "node:fs";
import { join } from "node:path";
import { type Config, type Issue, type Container, type Phase, type Mode, CONFIG_PATH, FACTORY_DIR, loadConfig } from "./config.ts";
import { log, run, gh, docker } from "./shell.ts";
import { CONTAINER_UID, setContainerUid, readJobJson, redact } from "./jobfiles.ts";
import { limitUntil } from "./limit.ts";
import { heldUntil, stopDir, stopRequests, updateRunnerState } from "./control.ts";
import { recordStatus } from "./events.ts";
import { texts, projectLanguage } from "./language.ts";
import {
  LEGACY, FACTORY_LOGIN, setFactoryLogin, stateFile, getState, setState, stageOf, setStage, comment, lastFactoryMarker,
  reworksSinceApproval, humanCommentsSinceFactory, findPr, ensureStatusLabels,
} from "./issues.ts";
import { incidentIntake, heartbeat } from "./incidents.ts";
import { initBoard, syncBoard } from "./board.ts";
import { waitingFor, type DependencyState, dependencyStates } from "./dependencies.ts";
import { syncIndex } from "./feature-index.ts";
import { reviewUpdateReason } from "./build-check.ts";
import { jobDir, scenarioDir, agentLimits, listContainers, launch, finish } from "./jobs.ts";
import { previewLink, syncPreviews } from "./previews.ts";

/** Exit-Code bei Konfigurationsfehlern (EX_CONFIG). Die systemd-Unit startet den Runner danach nicht neu. */
export const EXIT_CONFIG = 78;

// ---------- Verbesserungs-Lauf ----------
// Wertet alle bisherigen Läufe aus und schlägt Änderungen an Playbook/Skills als PR im Factory-Repo vor.
// Auslöser: `factory-improve` (legt eine Anforderungs-Datei an) oder automatisch alle improve.everyDays Tage.
// Belegt einen Agent-Platz wie jeder andere Lauf.

async function improveRunning(cfg: Config): Promise<boolean> {
  const lines = (await docker(["ps", "-a", "--filter", "label=sf.improve=1", "--format", "{{.Names}}|{{.State}}|{{.RunningFor}}"])).trim().split("\n").filter(Boolean);
  let running = false;
  for (const line of lines) {
    const [name, state] = line.split("|");
    if (state === "running") {
      const started = JSON.parse(await docker(["inspect", name]))[0].State.StartedAt;
      if ((Date.now() - Date.parse(started)) / 60000 <= cfg.jobTimeoutMinutes) { running = true; continue; }
      log("improve:timeout", { container: name });
      await docker(["kill", name]).catch(() => {});
    }
    const out = await docker(["logs", "--tail", "5", name]).catch(() => "");
    log("improve:finished", { container: name, tail: redact(out.trim().slice(-600)) });
    await docker(["rm", "-f", name]).catch(() => {});
  }
  return running;
}

async function maybeImprove(cfg: Config, freeSlots: number) {
  if (freeSlots <= 0) return;
  const requested = join(cfg.dataDir, "improve-requested");
  const lastRun = join(cfg.dataDir, "improve-last");
  const days = cfg.improve?.everyDays;
  const due = !!days && (!existsSync(lastRun) || Date.now() - statSync(lastRun).mtimeMs > days * 86400000);
  if (!existsSync(requested) && !due) return;
  rmSync(requested, { force: true });
  if (!cfg.factoryRepo) { log("improve:error", { error: "factoryRepo fehlt in der Config" }); return; }
  writeFileSync(lastRun, new Date().toISOString());

  const work = join(cfg.dataDir, "improve-work");
  const runs = join(cfg.dataDir, "runs");
  const metrics = join(cfg.dataDir, "metrics.jsonl");
  mkdirSync(work, { recursive: true }); mkdirSync(runs, { recursive: true });
  if (!existsSync(metrics)) writeFileSync(metrics, "");
  chownSync(work, CONTAINER_UID, CONTAINER_UID);
  const ghToken = (await gh(["auth", "token"])).trim();
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["run", "-d", "--name", "sf-improve", "--label", "sf.improve=1",
    ...agentLimits(cfg),
    "-e", `REPO=${cfg.factoryRepo}`, "-e", `MODEL=${cfg.model}`, "-e", "GH_TOKEN", "-e", authVar,
    "-v", `${work}:/work`, "-v", `${runs}:/data/runs:ro`, "-v", `${metrics}:/data/metrics.jsonl:ro`,
    "--entrypoint", "/factory/improve.sh", cfg.image], { GH_TOKEN: ghToken });
  log("improve:started", { repo: cfg.factoryRepo });
}

// ---------- Hauptschleife ----------

/** Ein Lauf ging verloren (z. B. Server-Neustart): einmal automatisch neu starten, danach entscheidet der Mensch. */
async function lostJob(cfg: Config, repo: string, issue: Issue): Promise<boolean> {
  const s = getState(cfg, repo, issue.number);
  if ((s.lostRetries ?? 0) < 1) { setState(cfg, repo, issue.number, { ...s, lostRetries: (s.lostRetries ?? 0) + 1 }); return true; }
  await setStage(cfg, repo, issue, "failed");
  await syncBoard(cfg, issue.url, "failed");
  await comment(repo, issue.number, `failed:${lastFactoryMarker(issue)?.phase ?? "build"}`, texts(await projectLanguage(repo)).lost);
  setState(cfg, repo, issue.number, {});
  return false;
}

async function tickRepo(cfg: Config, repo: string, containers: Container[], slots: { free: number }) {
  // Auch Issues mit "incident" oder "deploy-failed": Setzt der Mensch das Label "factory", übernimmt die Factory sie
  const issues: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", cfg.label, "--state", "open",
    "--json", "number,title,body,url,labels,comments", "--limit", "100"]));
  issues.sort((a, b) => a.number - b.number); // älteste zuerst
  const openNumbers = new Set(issues.map((i) => i.number));
  try { await ensureStatusLabels(cfg, repo); } catch (e) { log("label:error", { repo, error: String(e) }); }

  // Label entfernt oder Issue geschlossen → laufenden Job stoppen und als beendet erfassen
  for (const c of containers.filter((c) => c.repo === repo && !openNumbers.has(c.issue))) {
    log("job:stopped", { repo, issue: c.issue, reason: "Label entfernt oder Issue geschlossen" });
    await docker(["kill", c.name]).catch(() => {});
    await docker(["rm", "-f", c.name]).catch(() => {});
    slots.free++;
  }

  // Alte Labels aus der ersten Version umstellen
  for (const issue of issues) {
    const legacy = LEGACY[stageOf(issue) ?? ""];
    if (legacy) await setStage(cfg, repo, issue, legacy);
  }

  // Review abgeschlossen: PR gemergt → Fertig
  const closed: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", "factory:review", "--state", "closed",
    "--json", "number,title,body,url,labels,comments", "--limit", "20"]));
  const merged: Issue[] = [];
  for (const issue of [...closed, ...issues.filter((i) => stageOf(i) === "review")]) {
    if (await findPr(repo, issue.number, "merged")) {
      merged.push(issue);
      await setStage(cfg, repo, issue, "done");
      await syncBoard(cfg, issue.url, "done");
      rmSync(jobDir(cfg, repo, issue.number), { recursive: true, force: true });
      rmSync(scenarioDir(cfg, repo, issue.number), { recursive: true, force: true });
      rmSync(stateFile(cfg, repo, issue.number), { force: true });
      log("job:done", { repo, issue: issue.number });
    }
  }
  // Status in features/INDEX.md: nach einem Merge gleich, sonst als Nachholen alle 30 Minuten
  try { await syncIndex(cfg, repo, merged); } catch (e) { log("index:error", { repo, error: String(e).slice(0, 500) }); }

  for (const issue of issues) {
    const status = stageOf(issue);
    // Wechsel durch andere (factory-report im Lauf, ein Mensch) seit dem letzten Durchlauf
    if (status) recordStatus(cfg, repo, issue.number, status, status === "waiting" ? { needs: waitingFor(issue) } : {});
    const running = containers.find((c) => c.repo === repo && c.issue === issue.number && openNumbers.has(c.issue));
    if (running) {
      // Genauen Schritt aus dem laufenden Job aufs Board bringen
      const step = readJobJson(join(jobDir(cfg, repo, issue.number), "status.json"), 10_000)?.step || undefined;
      if (status) await syncBoard(cfg, issue.url, status, step);
      continue;
    }
    if (!status) { await setStage(cfg, repo, issue, "new"); }
    const current = stageOf(issue)!;
    await syncBoard(cfg, issue.url, current);
    if (current === "done") continue;

    // Was als Nächstes zu tun ist
    let phase: Phase | null = null;
    let mode: Mode = "new";
    let prUrl: string | undefined;
    let lost = false;
    let released: number[] | null = null;                                                       // Abhängigkeiten gemergt
    let reviewUpdate: { why: "conflict" | "behind"; base: string; sha: string } | null = null;  // PR im Review veraltet
    const marker = lastFactoryMarker(issue);
    const answered = humanCommentsSinceFactory(cfg, issue).length > 0;
    if (current === "new") phase = "check";
    else if (current === "checking") { phase = "check"; mode = "retry"; lost = true; }          // Prüf-Job verloren
    else if (current === "approved") phase = "build";
    else if (current === "working") {
      phase = "build";
      // Rückgabe aus der Abnahme, Update vor dem Review (Abnahme bestanden, Standard-Branch weiter) oder Job verloren
      mode = marker?.status === "rework" ? "rework" : marker?.status === "update" ? "update" : marker?.status === "reverify" ? "reverify" : "retry";
      lost = mode === "retry";
      if (mode !== "retry") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    }
    else if (current === "accepting") { phase = "accept"; prUrl = (await findPr(repo, issue.number, "open"))?.url; }
    else if (answered && current === "question") { phase = (marker?.phase as Phase) ?? "check"; mode = "answer"; }
    else if (answered && current === "rejected") { phase = "check"; mode = "answer"; }
    else if (current === "waiting") {
      if (answered) { phase = "check"; mode = "answer"; }                                       // der Mensch hat etwas ergänzt: neu prüfen
      else {
        const needs = waitingFor(issue);
        if (!needs.length) continue;                                                            // ohne Angabe: wartet wie eine Rückfrage
        let states: Record<number, DependencyState>;
        try { states = await dependencyStates(repo, needs); }
        catch (e) { log("waiting:error", { repo, issue: issue.number, error: String(e) }); continue; }
        const broken = needs.filter((n) => states[n] === "closed" || states[n] === "missing");
        if (broken.length) {                                                                    // würde nie gemergt: der Mensch entscheidet
          await setStage(cfg, repo, issue, "question");
          await syncBoard(cfg, issue.url, "question");
          await comment(repo, issue.number, "question:check", texts(await projectLanguage(repo)).dependencyBroken(broken));
          log("waiting:broken", { repo, issue: issue.number, broken });
          continue;
        }
        if (needs.some((n) => states[n] !== "done")) continue;                                  // noch nicht alle gemergt
        phase = "check"; mode = "dependencies-merged"; released = needs;
      }
    }
    else if (answered && current === "failed") { phase = (marker?.phase as Phase) ?? "build"; mode = "retry"; }
    else if (current === "paused") {
      const r = getState(cfg, repo, issue.number).resume;
      if (r && !answered && Date.now() < Date.parse(r.at)) continue;                           // Limit noch nicht zurückgesetzt
      phase = r?.phase ?? (marker?.phase as Phase) ?? "build";
      mode = "resume";
      if (phase !== "check") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    }
    else if (answered && current === "review") {
      prUrl = (await findPr(repo, issue.number, "open"))?.url;
      if (prUrl) { phase = "build"; mode = "change-request"; }
    }
    else if (current === "review") {
      // Im Review veraltet (die Pflicht-Checks verlangen einen aktuellen Branch) oder im Konflikt: die Factory aktualisiert
      // selbst, höchstens einmal je Stand des Standard-Branches. Nur PRs der Factory (Branch factory/<nr>).
      const pr = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${issue.number}`, "--state", "open",
        "--json", "url,mergeable,mergeStateStatus,baseRefName"]) || "[]")[0];
      const why = pr ? reviewUpdateReason(pr) : null;
      if (!why) continue;
      const sha = (await gh(["api", `repos/${repo}/git/ref/heads/${pr.baseRefName}`, "--jq", ".object.sha"])).trim();
      if (!sha || getState(cfg, repo, issue.number).updatedFor === sha) continue;
      phase = "build"; mode = "update"; prUrl = pr.url; reviewUpdate = { why, base: pr.baseRefName, sha };
    }
    if (!phase) continue;
    // Ein gemeinsamer Platz-Pool für alle Phasen. Ohne freien Platz bleibt das Issue in seinem Status und kommt beim nächsten Durchlauf dran.
    if (slots.free <= 0) continue;
    if (lost && !(await lostJob(cfg, repo, issue))) continue;

    if (phase === "accept") {
      if (!prUrl) prUrl = (await findPr(repo, issue.number, "open"))?.url;
      const reworks = reworksSinceApproval(issue);
      const last = reworks >= cfg.maxReworks;
      await launch(cfg, repo, issue, "accept", mode, prUrl,
        `Acceptance round: ${reworks + 1}${last ? " (last round: no more returns. Passed → accepted, otherwise unresolved)" : ""}`);
    } else if (reviewUpdate) {
      setState(cfg, repo, issue.number, { ...getState(cfg, repo, issue.number), updatedFor: reviewUpdate.sha });
      await comment(repo, issue.number, "update:review", texts(await projectLanguage(repo)).updating(reviewUpdate.why, reviewUpdate.base));
      log("review:update", { repo, issue: issue.number, why: reviewUpdate.why, base: reviewUpdate.sha.slice(0, 7) });
      await launch(cfg, repo, issue, phase, mode, prUrl, reviewUpdate.why === "conflict"
        ? "Reason: the PR conflicts with the default branch."
        : "Reason: the default branch has new commits, and the required checks need an up-to-date branch.");
    } else if (released) {
      await comment(repo, issue.number, "released:check", texts(await projectLanguage(repo)).released(released));
      log("waiting:released", { repo, issue: issue.number, needs: released });
      await launch(cfg, repo, issue, phase, mode, prUrl, `Merged dependencies: ${released.map((n) => `#${n}`).join(", ")}`);
    } else {
      await launch(cfg, repo, issue, phase, mode, prUrl);
    }
    slots.free--;
  }

  await syncPreviews(cfg, repo, issues).catch((e) => log("preview:error", { repo, error: String(e) }));
}

async function tick(cfg: Config) {
  let containers = await listContainers();
  const stops = stopRequests(cfg);

  // 1. Beendete Container auswerten, auf der Admin-Seite gestoppte und zu lange laufende beenden und als Fehlschlag erfassen
  for (const c of containers) {
    try {
      if (!c.running) { await finish(cfg, c); continue; }
      const stop = stops.get(c.name);
      if (stop) {
        log("job:stopped", { repo: c.repo, issue: c.issue, reason: "Admin-Seite", login: stop.login });
        await docker(["kill", c.name]).catch(() => {});
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          texts(await projectLanguage(c.repo)).stoppedBy(stop.login || "?"));
        continue;
      }
      const minutes = (Date.now() - Date.parse(c.startedAt)) / 60000;
      if (minutes > cfg.jobTimeoutMinutes) {
        log("job:timeout", { repo: c.repo, issue: c.issue, minutes: Math.round(minutes) });
        await docker(["kill", c.name]).catch(() => {});
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          texts(await projectLanguage(c.repo)).timeout(cfg.jobTimeoutMinutes));
      }
    } catch (e) {
      log("finish:error", { repo: c.repo, issue: c.issue, error: String(e) });
    }
  }
  // Erledigte und veraltete Stopp-Anfragen entfernen (der Lauf ist beendet oder existiert nicht mehr)
  for (const name of stops.keys()) rmSync(join(stopDir(cfg), `${name}.json`), { force: true });
  containers = (await listContainers()).filter((c) => c.running);
  const improving = await improveRunning(cfg);
  // Nutzungslimit oder Haltesignal der Admin-Seite: keine neuen Läufe und keine Fortsetzungen.
  // Laufende Jobs, Labels und Board werden weiter gepflegt.
  const limited = Date.now() < limitUntil(cfg);
  const held = heldUntil(cfg) > 0;
  const slots = { free: limited || held ? 0 : cfg.maxParallel - containers.length - (improving ? 1 : 0) };

  // Ein fehlerhaftes Repo darf die anderen nicht blockieren
  for (const repo of cfg.repos) {
    try { await tickRepo(cfg, repo, containers, slots); }
    catch (e) { log("repo:error", { repo, error: String(e) }); }
  }

  await maybeImprove(cfg, slots.free).catch((e) => log("improve:error", { error: String(e) }));

  // Erst das Lebenszeichen, dann die Alarme: Nach einem Neustart steht der eigene Check sonst noch auf "down"
  await heartbeat(cfg);
  await incidentIntake(cfg).catch((e) => log("incident:error", { error: String(e) }));
  updateRunnerState(cfg, { tickAt: new Date().toISOString() });
}

// ---------- Start ----------

/** Fehler beim Start, den ein Mensch beheben muss. Ergibt eine Log-Zeile config:error und Exit-Code 78, keinen Neustart. */
export class ConfigError extends Error {
  fix?: string;
  constructor(message: string, fix?: string) { super(message); this.fix = fix; }
}

/** Beendet den Runner nach einem Fehler beim Start mit genau einer Log-Zeile statt eines Stacktraces. */
export function startupFailed(e: unknown, exit: (code: number) => void = (code) => process.exit(code)) {
  if (e instanceof ConfigError) {
    log("config:error", { error: e.message, ...(e.fix ? { fix: e.fix } : {}) });
    exit(EXIT_CONFIG);
  } else {
    // Vorübergehende Fehler (Docker oder GitHub nicht erreichbar): systemd startet neu
    log("runner:error", { error: String(e) });
    exit(1);
  }
}

/** Prüft das Job-Image und liest daraus den Container-Nutzer und das Erstellungsdatum. Fehlt das Image: ConfigError. */
export async function inspectJobImage(cfg: Config): Promise<{ uid: number; created: string }> {
  let created: string;
  try {
    created = (await docker(["image", "inspect", cfg.image, "--format", "{{.Created}}"])).trim();
  } catch (e) {
    if (!/no such image/i.test(String(e))) throw e;
    throw new ConfigError(`Job-Image ${cfg.image} fehlt (z. B. nach docker image prune -a)`,
      `cd ${FACTORY_DIR} && sudo docker build -t ${cfg.image} -f image/Dockerfile .`);
  }
  const uid = Number((await docker(["run", "--rm", "--entrypoint", "id", cfg.image, "-u"])).trim());
  if (!Number.isInteger(uid)) throw new ConfigError(`Job-Image ${cfg.image}: Nutzer im Image nicht lesbar`);
  return { uid, created };
}

/** Commit der laufenden Factory (kurz). null, wenn der Ordner kein Git-Repo ist. */
export async function factoryVersion(dir = FACTORY_DIR): Promise<string | null> {
  try { return (await run(["git", "-C", dir, "rev-parse", "--short", "HEAD"])).trim() || null; } catch { return null; }
}

/** Wie viele Commits die laufende Factory hinter ihrem Upstream (origin/main) liegt. null, wenn sich das nicht prüfen lässt. */
export async function factoryBehind(dir = FACTORY_DIR): Promise<number | null> {
  try {
    await run(["git", "-C", dir, "fetch", "--quiet", "origin"], { timeoutMs: 60_000 });
    const n = Number((await run(["git", "-C", dir, "rev-list", "--count", "HEAD..@{upstream}"])).trim());
    return Number.isInteger(n) ? n : null;
  } catch (e) {
    log("runner:version-error", { error: String(e) });
    return null;
  }
}

/** Meldet im Log, wenn die laufende Factory veraltet ist (nach dem Merge fehlt `factory-rollout`). */
export async function checkOutdated(dir = FACTORY_DIR) {
  const behind = await factoryBehind(dir);
  if (behind) log("runner:outdated", { behind, version: await factoryVersion(dir), fix: "factory-rollout" });
}

const VERSION_CHECK_MS = 24 * 60 * 60_000;

async function main() {
  const once = process.argv.includes("--once");
  let cfg: Config;
  try { cfg = loadConfig(); } catch (e) {
    throw new ConfigError(`Konfiguration ${CONFIG_PATH} nicht lesbar: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    throw new ConfigError("Weder CLAUDE_CODE_OAUTH_TOKEN noch ANTHROPIC_API_KEY gesetzt", "/etc/software-factory/secrets.env ergänzen");
  }
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN && process.env.ANTHROPIC_API_KEY) {
    log("config:warning", { warning: "Beide Login-Arten gesetzt. Es wird nur CLAUDE_CODE_OAUTH_TOKEN an die Jobs gegeben." });
  }
  const image = await inspectJobImage(cfg);
  setContainerUid(image.uid);
  setFactoryLogin((await gh(["api", "user", "--jq", ".login"])).trim());
  await initBoard(cfg);
  const version = await factoryVersion();
  updateRunnerState(cfg, { pid: process.pid, version, startedAt: new Date().toISOString(), tickAt: undefined });
  log("runner:started", {
    version, image: { name: cfg.image, created: image.created },
    login: FACTORY_LOGIN, allowedUsers: cfg.allowedUsers ?? [],
    preview: cfg.preview ? previewLink(cfg, 1).replace(/:4001$/, ":4001…") : "aus",
    containerUid: CONTAINER_UID, repos: cfg.repos, maxParallel: cfg.maxParallel, model: cfg.model, workflow: cfg.workflow,
    heartbeat: cfg.heartbeatUrl ? "an" : "aus",
    incidents: cfg.incidents?.enabled
      ? { healthchecks: !!process.env.HEALTHCHECKS_API_KEY, grafana: !!process.env.GRAFANA_TOKEN, projects: Object.keys(cfg.incidents.projects ?? {}) }
      : "aus",
  });
  let versionCheckedAt = 0;
  while (true) {
    try {
      cfg = loadConfig();
      await tick(cfg);
    } catch (e) {
      log("tick:error", { error: String(e) });
    }
    if (once) break;
    if (Date.now() - versionCheckedAt >= VERSION_CHECK_MS) {
      versionCheckedAt = Date.now();
      await checkOutdated();
    }
    await Bun.sleep(cfg.pollSeconds * 1000);
  }
}

export { tick, improveRunning }; // für Tests und die Admin-Seite
// Bisherige Exporte von runner/main.ts, jetzt aus den Modulen: Die Admin-Seite (admin/*.ts) und die Tests importieren sie von hier
export { type Config, loadConfig, type Container } from "./config.ts";
export { gh, run } from "./shell.ts";
export { readJobFile, writeJobFile, redact } from "./jobfiles.ts";
export { limitResumeAt, limitUntil } from "./limit.ts";
export {
  holdFile, heldUntil, CONTAINER_NAME, stopDir, stopRequests, type RunnerState, type HealthcheckState, runnerStateFile,
  readRunnerState,
} from "./control.ts";
export { type StatusEvent, eventsFile, forgetKnownStatus, recordStatus } from "./events.ts";
export { languageFromSetup, projectLanguage } from "./language.ts";
export {
  setFactoryLogin, isFactoryComment, isTrusted, lastFactoryMarker, reworksSinceApproval, humanCommentsSinceFactory,
} from "./issues.ts";
export {
  type IncidentSource, type Alert, projectForCheck, fetchHealthchecks, fetchGrafanaAlerts, incidentRepo, syncIncidents,
  incidentIntake, heartbeat,
} from "./incidents.ts";
export { boardStatusRestore } from "./board.ts";
export { waitingFor, type DependencyState, dependencyState } from "./dependencies.ts";
export { INDEX_BRANCH, featureIdOf, markIndexDone, skipCi } from "./feature-index.ts";
export {
  SECRET_SCAN_CHECK, type ProtectedRules, parseProtectedRules, PROTECTED_RULES_FILE, reviewUpdateReason, type BranchCommit,
  isFactoryCommit, mergeCommitsOnBranch,
} from "./build-check.ts";
export { languageRule, buildPrompt } from "./prompt.ts";
export { JOB_OUTPUTS, launch, finish, listContainers } from "./jobs.ts";
export { previewEnabled, httpAnswers, previewLink, caddyConfig, sitesSignature, listPreviews, type Preview } from "./previews.ts";

if ((import.meta as any).main) main().catch((e) => startupFailed(e));
