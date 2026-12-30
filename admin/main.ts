import { appFor } from "../runner/github-app.ts";
// Software Factory – Admin-Seite
// Eigener Dienst (software-factory-admin), unabhängig vom Runner: Die Seite funktioniert auch, wenn der Runner steht.
// Lauscht nur auf 127.0.0.1. Davor stehen oauth2-proxy (GitHub-Login) und Caddy (HTTPS),
// eingerichtet mit ops/admin/admin.sh. Die Seite ändert selbst keine Labels, Kommentare oder Container:
// Sie schreibt Anfragen in den Datenordner (Haltesignal, Stopp, Verbesserungs-Lauf, Triage, Aktionen vom Board), den Rest erledigt der Runner.
// Rollout, Neustart und die Repo-Aktionen (#49: anbinden, reparieren, pausieren, fortsetzen, abhängen) starten feste
// Befehle als eigene systemd-Units; nur diese ändern die Config auf dem Server, über scripts/lib/config.sh.

import { randomBytes } from "node:crypto";
import { csrfToken, postAllowed } from "./request-protection.ts";
export { csrfToken, postAllowed };
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTAINER_NAME, heldUntil, holdFile, readRunnerState, stopDir, stopRequests } from "../runner/control.ts";
import { limitUntil } from "../runner/limit.ts";
import { listContainers } from "../runner/jobs.ts";
import { getState, setFactoryLogin } from "../runner/issues.ts";
import { requestRecovery, sessionViews } from "./session-recovery.ts";
import { exportFailure, exportGitHub, exportHistory, sessionExport } from "./session-export.ts";
import { listPreviews, previewLink } from "../runner/previews.ts";
import { executionStatus, manualImprovementAllowed } from "../runner/agent-gate.ts";
import { REPO_NAME, isPaused, loadConfig, type Config } from "../runner/config.ts";
import { assistantStatus, installedQueue } from "./workspace-installed.ts";
import { deploymentRequest } from "./model-deployments-api.ts";
import { serveIssueChecks } from "./workspace-issue-check.ts";
import { redact } from "../runner/jobfiles.ts";
import { configureGitHub, run } from "../runner/shell.ts";
import { textLang } from "../runner/strings.ts";
import { ADMIN_TEXT } from "./strings.ts";
import { PAGE_CSS, PAGE_JS, pageHtml } from "./page.ts";
import { workspaceShellAccess } from "./workspace-access.ts";
import { setupAccess } from "../runner/project-setup-access.ts";
import type { SetupServices } from "../runner/project-setup-review.ts";
import { setupRequest } from "./workspace-setup-api.ts";
import { SETUP_JS } from "./workspace-setup-view.ts";
import { watchRequest } from "./workspace-watch-api.ts";
import { WATCH_JS } from "./workspace-watch-view.ts";
import { notebookRequest } from "./workspace-notebook-api.ts";
import { featureRequest } from "./workspace-feature-api.ts";
import { rehearsalRequest } from "./workspace-rehearsal-api.ts";
import { REHEARSAL_JS } from "./workspace-rehearsal-view.ts";
import { rehearsalEnabled } from "../runner/rehearsal-record.ts";
import { targets } from "./workspace-feature-scope.ts";
import { FEATURE_JS } from "./workspace-feature-view.ts";
import { notebookAskRequest } from "./workspace-notebook-ask.ts";
import { NOTEBOOK_ASK_JS } from "./workspace-notebook-ask-view.ts";
import { NOTEBOOK_JS } from "./workspace-notebook-view.ts";
import type { WatchReader } from "../runner/context-watch.ts";
import { workspaceFacts } from "./workspace-facts.ts";
import type { PolicyLoad } from "./workspace-security.ts";
import { SECURITY_JS } from "./workspace-security-view.ts";
import type { AdoptionOptions } from "../runner/security-adoption.ts";
import { adoptionRequest } from "./workspace-adoption.ts";
import { ADOPTION_JS } from "./workspace-adoption-view.ts";
import { PROJECTS_JS } from "./workspace-projects.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { WORK_JS } from "./workspace-work.ts";
import { preferenceRequest, preferenceState } from "./workspace-preference-api.ts";
import { PREFERENCES_JS } from "./workspace-preference-view.ts";
import { USAGE_JS } from "./workspace-usage-view.ts";
import { LOCAL_JS } from "./workspace-local-view.ts";
import { localRequest } from "./workspace-local-api.ts";
import { usageRequest } from "./workspace-usage-api.ts";
import { workspaceQuery } from "./workspace-scope.ts";
import { WORKSPACE_CSS, deniedHtml, workspaceHtml } from "./workspace.ts";
import { SESSION_JS } from "./session-guard.ts";
import { ATTENTION, board, bySince, resetBoardCache, type BoardItem, type RepoCard } from "./board.ts";
import {
  ACTION_STATUS, BOARD_ACTIONS, MAX_TEXT, SHOW_GONE_MS, actionRequestDir, actionRequestFile, actionResults, actionView, cleanText, itemKey,
  pendingActions, readActionResult, requestId, viewOf, type BoardAction, type RequestContent,
} from "../runner/actions.ts";
import { OPTION_LETTERS } from "../runner/report.ts";
import { listTriageContainers, triagePending, triageRequestDir, triageRequestFile, triageView } from "../runner/triage.ts";
import { comparePeriods, computeStats, statRows, statsCommand, type Lang } from "./stats.ts";
import { ciWaiting, currentStep, eventsAll, issueTimeline, knownGates, metricsOf, needsOf, refreshRepoGates } from "./timeline.ts";
import { backupView, checksView, grafanaLinks, serverCapacity } from "./health.ts";
import { indexByIssue, repoLanes } from "./overview.ts";
import { fetchReleases, highestTag, readReleaseState, repoFromRemote, rollbackTarget, versionView, withTags } from "./release.ts";
import { REPO_ACTIONS, attachableRepos, repoCommand, resetRepoCaches, type RepoActionKind } from "./repos.ts";

export { ATTENTION };

export const RUNNER_UNIT = "software-factory";
export const DEFAULT_PORT = 4190;
const FACTORY_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Spätestens dann läuft das Haltesignal ab, auch wenn das Ende der Aktion nicht erkannt wird (Rollout lädt oder baut das Image) */
const HOLD_MS = 45 * 60_000;

function log(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

// ---------- Zugang ----------

/** GitHub-Login aus oauth2-proxy (X-Forwarded-User), nur wenn er in admin.users steht. Sonst null. */
export function loginOf(cfg: Config, req: Request): string | null {
  const login = (req.headers.get("x-forwarded-user") ?? "").trim();
  if (!login) return null;
  return (cfg.admin?.users ?? []).some((u) => u.toLowerCase() === login.toLowerCase()) ? login : null;
}

/** Geheimnis für CSRF-Tokens. Liegt im Datenordner, damit die Seite einen Neustart des Dienstes (Rollout) übersteht. */
export function adminSecret(cfg: Config): string {
  const file = join(cfg.dataDir, "admin", "secret");
  try {
    const s = readFileSync(file, "utf8").trim();
    if (s.length >= 32) return s;
  } catch {}
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const s = randomBytes(32).toString("hex");
  writeFileSync(file, s, { mode: 0o600 });
  return s;
}

// ---------- Zustand des Runners (systemd) ----------

export type RunnerHealth = "running" | "restarting" | "config-error" | "failed" | "stopped";

/** Ausgabe von `systemctl show -p …` (Zeilen KEY=VALUE) */
export function parseShow(text: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) props[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return props;
}

/** Läuft der Runner? Exit-Code 78 = Konfigurationsfehler (systemd startet dann nicht neu, siehe deploy/software-factory.service). */
export function runnerHealth(p: Record<string, string>): RunnerHealth {
  if (p.ActiveState === "active") return "running";
  if (p.ActiveState === "activating" || p.SubState === "auto-restart") return "restarting";
  if (p.ExecMainStatus === "78") return "config-error";
  if (p.ActiveState === "failed") return "failed";
  return "stopped";
}

/** Letzte Zeile config:error aus dem Journal des Runners */
export function lastConfigError(journal: string): { error: string; fix?: string } | null {
  const lines = journal.trim().split("\n").reverse();
  for (const line of lines) {
    try {
      const e = JSON.parse(line);
      if (e.event === "config:error") return { error: redact(String(e.error ?? "")), ...(e.fix ? { fix: redact(String(e.fix)) } : {}) };
    } catch {}
  }
  return null;
}

async function runnerUnit() {
  const props = parseShow(await run(["systemctl", "show", RUNNER_UNIT, "-p",
    "ActiveState,SubState,NRestarts,ExecMainStatus,ActiveEnterTimestamp,InactiveEnterTimestamp"]).catch(() => ""));
  const health = runnerHealth(props);
  const configError = health === "config-error"
    ? lastConfigError(await run(["journalctl", "-u", RUNNER_UNIT, "-o", "cat", "-n", "200", "--no-pager"]).catch(() => ""))
    : null;
  return {
    health, restarts: Number(props.NRestarts ?? 0) || 0, configError,
    since: (health === "running" ? props.ActiveEnterTimestamp : props.InactiveEnterTimestamp) || null,
  };
}

// ---------- Version ----------

const VERSION_FETCH_MS = 10 * 60_000;
let fetchedAt = 0;
const git = (...args: string[]) => run(["git", "-C", FACTORY_DIR, ...args], { timeoutMs: 60_000 }).then((s) => s.trim());

/** Repo mit den Veröffentlichungen: das, aus dem der Server holt (origin), sonst factoryRepo aus der Config */
async function releaseRepo(cfg: Config): Promise<string | null> {
  const fromOrigin = repoFromRemote(await git("remote", "get-url", "origin").catch(() => ""));
  if (fromOrigin) return fromOrigin;
  return cfg.factoryRepo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cfg.factoryRepo) ? cfg.factoryRepo : null;
}

/** Veröffentlichungen von GitHub (höchstens alle 10 Minuten). Bei einem Fehler ergänzt um die Tags, die Git schon geholt hat. */
async function knownReleases(cfg: Config) {
  const repo = await releaseRepo(cfg);
  const found = repo ? await fetchReleases(repo) : { releases: [], error: "no-repo", access: null };
  if (!found.error) return { repo, ...found };
  const tags = (await git("tag", "--list", "v*").catch(() => "")).split("\n").map((t) => t.trim()).filter(Boolean);
  return { repo, ...found, releases: withTags(found.releases, tags, repo) };
}

/** Neueste Veröffentlichung, für das Log einer Aktion */
async function latestVersion(cfg: Config): Promise<string | null> {
  return (await knownReleases(cfg)).releases.at(-1)?.tag ?? null;
}

async function versionInfo(cfg: Config) {
  if (Date.now() - fetchedAt > VERSION_FETCH_MS) {
    fetchedAt = Date.now();
    await git("fetch", "--quiet", "--tags", "origin").catch((e) => log("admin:version-error", { error: String(e) }));
  }
  const onDisk = await git("rev-parse", "--short", "HEAD").catch(() => null);
  const behind = Number(await git("rev-list", "--count", "HEAD..@{upstream}").catch(() => "NaN"));
  const imageCreated = await run(["docker", "image", "inspect", cfg.image, "--format", "{{.Created}}"]).then((s) => s.trim()).catch(() => null);
  const running = readRunnerState(cfg).version ?? null;
  // Version des laufenden Commits: Tag vX.Y.Z auf genau diesem Commit (nur eine Commit-ID geht an git)
  const runningTag = running && /^[0-9a-f]{4,40}$/.test(running)
    ? highestTag((await git("tag", "--points-at", running, "--list", "v*").catch(() => "")).split("\n").map((t) => t.trim()))
    : null;
  const { repo, releases, error, access } = await knownReleases(cfg);
  return {
    running, runningTag, onDisk, behind: Number.isInteger(behind) ? behind : null, imageCreated, repo,
    ...versionView(readReleaseState(cfg), runningTag, releases, error, access),
  };
}

// ---------- Läufe ----------

export type Run = { name: string; repo: string; issue: number; phase: string; mode: string; startedAt: string; url: string };

export type TriageRun = { name: string; repo: string; prs: number[]; startedAt: string };

/** Laufende Agent-Läufe: Issue-Läufe aus den Containern der Factory, dazu der Verbesserungs-Lauf und Triage-Läufe (#79) */
export async function activeRuns(): Promise<{ runs: Run[]; improve: { startedAt: string } | null; triage: TriageRun[] }> {
  const runs = (await listContainers()).filter((c) => c.running).map((c) => ({
    name: c.name, repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode, startedAt: c.startedAt,
    url: `https://github.com/${c.repo}/issues/${c.issue}`,
  }));
  const improveName = (await run(["docker", "ps", "--filter", "label=sf.improve=1", "--filter", "status=running", "--format", "{{.Names}}"])
    .catch(() => "")).trim().split("\n").filter(Boolean)[0];
  let improve: { startedAt: string } | null = null;
  if (improveName) {
    try { improve = { startedAt: JSON.parse(await run(["docker", "inspect", improveName]))[0].State.StartedAt }; }
    catch { improve = { startedAt: "" }; }
  }
  const triage = (await listTriageContainers()).filter((c) => c.running)
    .map((c) => ({ name: c.name, repo: c.repo, prs: c.prs, startedAt: c.startedAt }));
  return { runs, improve, triage };
}


// ---------- Aktionen ----------

export type ActionKind = "rollout" | "back" | "restart" | RepoActionKind;
export type Action = {
  id: string; kind: ActionKind; unit: string; login: string; startedAt: string;
  /** Repo-Aktionen (#49): das Repo, für das das Skript läuft */
  repo?: string;
  /** Rollout und Weg zurück: Version vorher und Ziel; nach dem Ende die installierte Version (release.json) */
  from?: string | null; to?: string | null; installed?: string | null;
  endedAt?: string; result?: "success" | "failed" | "unknown"; exitCode?: number;
};
const adminDir = (cfg: Config) => join(cfg.dataDir, "admin");
const actionFile = (cfg: Config) => join(adminDir(cfg), "action.json");
const exitFile = (cfg: Config, id: string) => join(adminDir(cfg), `exit-${id}`);

export function readAction(cfg: Config): Action | null {
  try { return JSON.parse(readFileSync(actionFile(cfg), "utf8")); } catch { return null; }
}
function writeAction(cfg: Config, a: Action) {
  mkdirSync(adminDir(cfg), { recursive: true, mode: 0o700 });
  writeFileSync(actionFile(cfg), JSON.stringify(a));
}

/** Befehle der Aktionen. Feste Texte, nie Eingaben aus der Anfrage. */
export const ACTION_COMMAND: Record<"rollout" | "back" | "restart", string> = {
  // Neueste Veröffentlichung (ops/rollout.sh)
  rollout: "/usr/local/bin/factory-rollout",
  // Die Version, die vorher lief: Das Skript liest sie selbst aus release.json, die Anfrage nennt keine Version
  back: "/usr/local/bin/factory-rollout --previous",
  restart: `/bin/systemctl restart ${RUNNER_UNIT}`,
};

/** Version vorher für das Log: installierte Veröffentlichung, sonst "main" oder der Commit */
function installedVersion(cfg: Config): string | null {
  const s = readReleaseState(cfg);
  return s.mode === "release" ? s.version ?? null : s.mode === "main" ? `main${s.commit ? ` ${s.commit}` : ""}` : null;
}

/**
 * Ist die letzte Aktion beendet? Dann Ergebnis festhalten, Haltesignal entfernen, admin:action loggen.
 * Die Aktion läuft als eigene systemd-Unit und schreibt ihren Exit-Code in eine Datei, weil der Rollout
 * auch diesen Dienst neu startet.
 */
export async function reconcileAction(cfg: Config, now = Date.now()): Promise<Action | null> {
  const a = readAction(cfg);
  if (!a || a.result) return a;
  let code: number | null = null;
  try { code = Number(readFileSync(exitFile(cfg, a.id), "utf8").trim()); } catch {}
  if (code === null || !Number.isInteger(code)) {
    // Ohne Exit-Datei: Läuft die Unit noch? Wenn nicht (z. B. Server-Neustart), ist das Ergebnis unbekannt.
    const state = (await run(["systemctl", "show", a.unit, "-p", "ActiveState", "--value"]).catch(() => "")).trim();
    if (state === "active" || state === "activating" || now - Date.parse(a.startedAt) < 15_000) return a;
    a.result = "unknown";
  } else {
    a.exitCode = code;
    a.result = code === 0 ? "success" : "failed";
  }
  a.endedAt = new Date(now).toISOString();
  if (a.kind === "rollout" || a.kind === "back") a.installed = installedVersion(cfg);
  writeAction(cfg, a);
  rmSync(exitFile(cfg, a.id), { force: true });
  // Repo-Aktionen setzen kein Haltesignal; ein Haltesignal eines anderen (z. B. von Hand) bleibt dann stehen
  if (!a.repo) rmSync(holdFile(cfg), { force: true });
  else { resetRepoCaches(); resetBoardCache(); }
  log("admin:action", { login: a.login, action: a.kind, ...(a.repo ? { repo: a.repo } : {}), unit: a.unit, result: a.result, exitCode: a.exitCode, ...versionsOf(a) });
  return a;
}

const versionsOf = (a: { kind: ActionKind; from?: string | null; to?: string | null; installed?: string | null }) =>
  a.kind !== "rollout" && a.kind !== "back" ? {} : { from: a.from ?? null, to: a.to ?? null, ...(a.installed !== undefined ? { installed: a.installed } : {}) };

type Outcome = { status: number; body: Record<string, unknown> };

/**
 * Rollout, Weg zurück oder Neustart: nur ohne laufende Agent-Läufe. Erst Haltesignal setzen, dann prüfen, dann starten.
 * `latest`: neueste bekannte Veröffentlichung, nur für das Log (welche Version es wird, entscheidet factory-rollout).
 */
export async function startAction(cfg: Config, kind: "rollout" | "back" | "restart", login: string, now = Date.now(), latest: string | null = null): Promise<Outcome> {
  const current = await reconcileAction(cfg, now);
  if (current && !current.result) return { status: 409, body: { error: "busy", action: current } };
  const versions: { from?: string | null; to?: string | null } = kind === "restart" ? {} : { from: installedVersion(cfg), to: kind === "back" ? rollbackTarget(readReleaseState(cfg)) : latest };
  if (kind === "back" && !versions.to) {
    log("admin:action", { login, action: kind, result: "refused", reason: "no-previous", ...versions });
    return { status: 409, body: { error: "no-previous" } };
  }
  mkdirSync(cfg.dataDir, { recursive: true });
  writeFileSync(holdFile(cfg), JSON.stringify({ until: new Date(now + HOLD_MS).toISOString(), login, action: kind }));
  let active: Awaited<ReturnType<typeof activeRuns>>;
  try { active = await activeRuns(); } catch (e) {
    rmSync(holdFile(cfg), { force: true });
    return { status: 503, body: { error: "docker", detail: redact(String(e)).slice(0, 300) } };
  }
  const { runs, improve, triage } = active;
  if (runs.length || improve || triage.length) {
    rmSync(holdFile(cfg), { force: true });
    log("admin:action", { login, action: kind, result: "refused", runs: [...runs, ...triage].map((r) => r.name), ...versions });
    return { status: 409, body: { error: "runs-active", runs, improve, triage } };
  }
  const id = `${now}`;
  const unit = `sf-admin-${kind}-${id}`;
  const script = `${ACTION_COMMAND[kind]}; echo $? > '${exitFile(cfg, id)}'`;
  try {
    mkdirSync(adminDir(cfg), { recursive: true, mode: 0o700 });
    await run(["systemd-run", `--unit=${unit}`, "--collect", "--quiet", `--description=Software Factory ${kind} (admin page, ${login})`,
      "--setenv=HOME=/root", `--setenv=PATH=${process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}`,
      "/bin/sh", "-c", script]);
  } catch (e) {
    rmSync(holdFile(cfg), { force: true });
    log("admin:action", { login, action: kind, result: "error", error: String(e), ...versions });
    return { status: 500, body: { error: "start-failed", detail: redact(String(e)).slice(0, 300) } };
  }
  const action: Action = { id, kind, unit, login, startedAt: new Date(now).toISOString(), ...versions };
  writeAction(cfg, action);
  log("admin:action", { login, action: kind, unit, result: "started", ...versions });
  return { status: 202, body: { action } };
}

// ---------- Repos anbinden, reparieren, pausieren, fortsetzen, abhängen (#49) ----------

/** Unit-Befehl: Argumente des Skripts nach "$@", nie im Shell-Text; der Text selbst ist fest (nur Pfad der Exit-Datei) */
export function unitArgs(cmd: string[], exit: string): string[] {
  return ["/bin/sh", "-c", `"$@"; echo $? > '${exit}'`, "sf-admin", ...cmd];
}

/**
 * Eine Repo-Aktion anfordern. Wer: Logins aus admin.users (prüft der Handler, ebenso Origin und CSRF-Token).
 * Welches Repo: Anbinden nur eines, das die Seite anbietet (Liste von GitHub, bekannter Besitzer), alles andere nur
 * eines aus `repos`. Der Name muss außerdem REPO_NAME entsprechen. Was schon so ist (angebunden, pausiert,
 * fortgesetzt), meldet Erfolg und startet nichts. Abhängen nur ohne aktiven Lauf des Repos.
 */
export async function requestRepoAction(cfg: Config, login: string, body: any, now = Date.now()): Promise<Outcome> {
  const action = body?.action;
  const repo = typeof body?.repo === "string" ? body.repo : "";
  const refused = (status: number, error: string, extra: Record<string, unknown> = {}): Outcome => {
    log("admin:action", { login, action: REPO_ACTIONS.includes(action) ? action : "repo", repo: repo.slice(0, 140), result: "refused", reason: error });
    return { status, body: { error, ...extra } };
  };
  if (!REPO_ACTIONS.includes(action)) return refused(400, "bad-action");
  if (!REPO_NAME.test(repo)) return refused(400, "bad-repo");
  const kind = action as RepoActionKind;
  const done = (result: string): Outcome => {
    log("admin:action", { login, action: kind, repo, result });
    return { status: 200, body: { result } };
  };
  const watched = cfg.repos.find((r) => r.toLowerCase() === repo.toLowerCase());
  let target: string;
  if (kind === "attach") {
    if (watched) return done("already-attached");
    let offered;
    try { offered = await attachableRepos(cfg, readRunnerState(cfg).login, now); }
    catch (e) { return refused(503, "github", { detail: redact(String(e)).slice(0, 300) }); }
    const hit = offered.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase());
    if (!hit) return refused(409, "not-offered");
    target = hit.repo; // Schreibweise von GitHub
  } else {
    if (!watched) return refused(409, "not-attached");
    target = watched;
    if (kind === "pause" && isPaused(cfg, target)) return done("already-paused");
    if (kind === "resume" && !isPaused(cfg, target)) return done("not-paused");
  }
  if (kind === "detach") {
    let active: Awaited<ReturnType<typeof activeRuns>>;
    try { active = await activeRuns(); } catch (e) { return refused(503, "docker", { detail: redact(String(e)).slice(0, 300) }); }
    const runs = [...active.runs.filter((r) => r.repo === target).map((r) => r.name), ...active.triage.filter((r) => r.repo === target).map((r) => r.name)];
    if (runs.length) return refused(409, "runs-active", { runs });
  }
  const current = await reconcileAction(cfg, now);
  if (current && !current.result) return refused(409, "busy", { action: current });
  const id = `${now}`;
  const unit = `sf-admin-${kind}-${id}`;
  try {
    mkdirSync(adminDir(cfg), { recursive: true, mode: 0o700 });
    await run(["systemd-run", `--unit=${unit}`, "--collect", "--quiet", `--description=Software Factory ${kind} (admin page)`,
      "--setenv=HOME=/root", `--setenv=PATH=${process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}`,
      `--setenv=FACTORY_CONFIG=${process.env.FACTORY_CONFIG ?? "/etc/software-factory/config.json"}`,
      ...unitArgs(repoCommand(kind, target, login), exitFile(cfg, id))]);
  } catch (e) {
    log("admin:action", { login, action: kind, repo: target, result: "error", error: redact(String(e)).slice(0, 300) });
    return { status: 500, body: { error: "start-failed", detail: redact(String(e)).slice(0, 300) } };
  }
  const a: Action = { id, kind, unit, login, startedAt: new Date(now).toISOString(), repo: target };
  writeAction(cfg, a);
  log("admin:action", { login, action: kind, repo: target, unit, result: "started" });
  return { status: 202, body: { action: a } };
}

export function requestImprove(cfg: Config, login: string): Outcome {
  if (!cfg.factoryRepo) return { status: 409, body: { error: "no-factory-repo" } };
  if (!manualImprovementAllowed(cfg)) return { status: 409, body: { error: "agent-held" } };
  mkdirSync(cfg.dataDir, { recursive: true });
  writeFileSync(join(cfg.dataDir, "improve-requested"), "");
  log("admin:action", { login, action: "improve", result: "requested" });
  return { status: 202, body: {} };
}

/** Einen Lauf stoppen lassen: Anfrage für den Runner, der den Lauf beim nächsten Durchlauf beendet und kommentiert. */
export async function requestStop(cfg: Config, login: string, name: unknown, health: RunnerHealth): Promise<Outcome> {
  if (typeof name !== "string" || !CONTAINER_NAME.test(name)) return { status: 400, body: { error: "bad-name" } };
  if (health !== "running") return { status: 409, body: { error: "runner-down" } };
  const { runs } = await activeRuns();
  const target = runs.find((r) => r.name === name);
  if (!target) return { status: 409, body: { error: "not-running" } };
  mkdirSync(stopDir(cfg), { recursive: true });
  writeFileSync(join(stopDir(cfg), `${name}.json`), JSON.stringify({ login, at: new Date().toISOString() }));
  log("admin:action", { login, action: "stop", target: `${target.repo}#${target.issue}`, container: name, result: "requested" });
  return { status: 202, body: {} };
}

// ---------- Triage von Abhängigkeits-Updates (#79) ----------

/**
 * Darf dieser Login eine Triage anfordern? Nur wem der Runner Antworten anvertraut: `allowedUsers` und sein eigener
 * Login (aus runner.json). Andere sehen keinen Knopf, und ihre Anfrage wird abgewiesen; der Runner prüft noch einmal.
 */
export function triageAllowed(cfg: Config, login: string, repo?: string): boolean {
  const l = login.toLowerCase();
  const factory = readRunnerState(cfg).login;
  const legacy = repo ? !appFor(cfg, repo) : !Object.keys(cfg.githubApps ?? {}).length || cfg.repos.some((target) => !appFor(cfg, target));
  return (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === l) || (legacy && !!factory && factory.toLowerCase() === l);
}

/**
 * Triage anfordern: für einen PR (`{repo, pr}`) oder alle Updates eines Repos (`{repo, all: true}`). Nur Repos und PRs,
 * die das Board gerade als Abhängigkeits-Update zeigt. Je PR eine Datei triage/requests/<owner>__<name>__<pr>.json
 * mit {repo, pr, login, at}; liegt schon eine oder läuft die Triage des PRs, bewirkt die Anfrage für ihn nichts.
 */
export async function requestTriage(cfg: Config, login: string, body: any): Promise<Outcome> {
  if (!triageAllowed(cfg, login, typeof body?.repo === "string" ? body.repo : undefined)) {
    log("admin:action", { login, action: "triage", result: "refused", reason: "not-trusted" });
    return { status: 403, body: { error: "not-trusted" } };
  }
  const repo = body?.repo;
  if (typeof repo !== "string" || !cfg.repos.includes(repo)) return { status: 400, body: { error: "bad-repo" } };
  if (isPaused(cfg, repo)) {
    log("admin:action", { login, action: "triage", repo, result: "refused", reason: "paused" });
    return { status: 409, body: { error: "paused" } };
  }
  if (executionStatus(cfg, repo) === "held") return { status: 409, body: { error: "agent-held" } };
  const all = body?.all === true;
  const pr = body?.pr;
  if (!all && (!Number.isSafeInteger(pr) || pr <= 0)) return { status: 400, body: { error: "bad-pr" } };
  const card = (await board(cfg)).repos.find((c) => c.repo === repo);
  const shown = (card?.deps ?? []).map((d) => d.number);
  const targets = all ? shown : shown.includes(pr) ? [pr as number] : [];
  if (!targets.length) {
    log("admin:action", { login, action: "triage", repo, pr: all ? "all" : pr, result: "refused", reason: "not-on-board" });
    return { status: 409, body: { error: "not-on-board" } };
  }
  // Der Login so, wie der Runner ihn kennt (GitHub-Logins sind ohne Groß-/Kleinschreibung eindeutig)
  const factory = readRunnerState(cfg).login;
  const who = factory && factory.toLowerCase() === login.toLowerCase() ? factory : login;
  const requested: number[] = [], skipped: number[] = [];
  mkdirSync(triageRequestDir(cfg), { recursive: true });
  for (const n of targets) {
    if (triagePending(cfg, repo, n)) { skipped.push(n); continue; }
    writeFileSync(triageRequestFile(cfg, repo, n), JSON.stringify({ repo, pr: n, login: who, at: new Date().toISOString() }));
    requested.push(n);
  }
  log("admin:action", { login, action: "triage", repo, requested, skipped, result: requested.length ? "requested" : "already-requested" });
  return { status: requested.length ? 202 : 200, body: { requested, skipped } };
}

// ---------- Aktionen vom Board (#48) ----------

/** Wer auf dem Board handeln darf: dieselben Logins wie bei der Triage (allowedUsers und der Login der Factory) */
export const actionsAllowed = triageAllowed;

/** Eintrag des Boards, auf den eine Aktion zielt, und der Zustand, den er zeigt (tokenOf in runner/actions.ts) */
function targetOf(item: BoardItem): { key: string; token: string | null } | null {
  switch (item.kind) {
    case "question": case "review": case "failed": return { key: `issue-${item.number}`, token: item.comment ?? null };
    case "hold": return { key: `issue-${item.number}`, token: item.hold ?? null };
    case "incident": return { key: `issue-${item.number}`, token: `issue-${item.number}` };
    case "todo": return item.spec && !item.secret ? { key: itemKey({ action: "confirm", spec: item.spec, item: item.title }), token: item.issue?.comment ?? null } : null;
    case "spec": return item.spec ? { key: `spec-${item.spec}`, token: `spec-${item.spec}` } : null;
    default: return null;
  }
}

/**
 * Eine Aktion vom Board anfordern: answer, change, retry, incident, confirm, handover, release. Nur für Logins, denen der Runner
 * vertraut, und nur für einen Eintrag, den das Board gerade zeigt, in dem Zustand, den die Seite gezeigt hat (Status und
 * Kommentar der Factory). Schreibt actions/requests/<id>.json; der Runner führt sie aus. Dieselbe Anfrage zweimal bewirkt
 * nichts Neues. Mergen, Deploys freigeben, Issues schließen und Specs ändern gibt es nicht.
 */
export async function requestBoardAction(cfg: Config, login: string, body: any): Promise<Outcome> {
  const action = body?.action;
  const repo = body?.repo;
  const target = Number.isSafeInteger(body?.issue) ? `#${body.issue}` : typeof body?.spec === "string" ? body.spec.slice(0, 40) : undefined;
  const refused = (status: number, error: string) => {
    log("admin:action", { login, action: BOARD_ACTIONS.includes(action) ? action : "board", repo: typeof repo === "string" ? repo.slice(0, 100) : undefined,
      target, result: "refused", reason: error });
    return { status, body: { error } };
  };
  if (!actionsAllowed(cfg, login, typeof repo === "string" ? repo : undefined)) return refused(403, "not-trusted");
  if (!BOARD_ACTIONS.includes(action)) return refused(400, "bad-action");
  if (typeof repo !== "string" || !cfg.repos.includes(repo)) return refused(400, "bad-repo");
  if (body.text !== undefined && typeof body.text !== "string") return refused(400, "bad-text");
  const raw = typeof body.text === "string" ? body.text.replace(/\r\n?/g, "\n").trim() : "";
  if (raw.length > MAX_TEXT) return refused(400, "too-long");
  const text = cleanText(raw);
  const card = (await board(cfg)).repos.find((c) => c.repo === repo);
  const items = card ? withHolds(cfg, card).items : [];
  let req: RequestContent;
  const a = action as BoardAction;
  if (a === "answer" || a === "change" || a === "retry") {
    const status = ACTION_STATUS[a];
    const item = items.find((i) => i.kind === status && i.number === body.issue);
    if (!item || !item.comment) return refused(409, "not-on-board");
    if (body.status !== status || body.comment !== item.comment) return refused(409, "stale");
    let option: string | undefined;
    if (a === "answer" && body.option !== undefined && body.option !== null && body.option !== "") {
      const i = OPTION_LETTERS.indexOf(body.option);
      if (i < 0 || i >= (item.question?.options.length ?? 0)) return refused(400, "bad-option");
      option = body.option;
    }
    if ((a === "answer" && !option && !text) || (a === "change" && !text)) return refused(400, "empty");
    if (a === "change" && !item.pr) return refused(409, "no-pr");
    req = { repo, action: a, issue: item.number, status, comment: item.comment, ...(option ? { option } : {}), ...(text ? { text } : {}) };
  } else if (a === "release") {
    const item = items.find((i) => i.kind === "hold" && i.number === body.issue);
    if (!item) return refused(409, "not-on-board");
    if (body.hold !== item.hold || body.status !== item.stage) return refused(409, "stale");
    req = { repo, action: a, issue: item.number!, status: item.stage!, hold: item.hold! };
  } else if (a === "incident") {
    const item = items.find((i) => i.kind === "incident" && i.number === body.issue);
    if (!item) return refused(409, "not-on-board");
    if (item.handed) return refused(409, "already");
    req = { repo, action: a, issue: item.number! };
  } else if (a === "confirm") {
    const item = items.find((i) => i.kind === "todo" && !i.secret && i.spec === body.spec && i.title === body.item);
    if (!item) return refused(409, "not-on-board");
    if (!item.issue || item.issue.number !== body.issue || item.issue.comment !== body.comment || body.status !== "question") return refused(409, "stale");
    req = { repo, action: a, issue: item.issue.number, spec: item.spec!, item: item.title, status: "question", comment: item.issue.comment };
  } else {
    const item = items.find((i) => i.kind === "spec" && i.spec === body.spec);
    if (!item) return refused(409, "not-on-board");
    req = { repo, action: a, spec: item.spec! };
  }
  const id = requestId(req);
  const key = itemKey(req);
  const logged = (result: string, status: number, extra: Record<string, unknown> = {}) => {
    log("admin:action", { login, action: a, repo, target, result, id });
    return { status, body: { id, ...extra } };
  };
  // Dieselbe Anfrage noch einmal: wartet schon oder ist schon ausgeführt
  if (existsSync(actionRequestFile(cfg, id))) return logged("already-requested", 200, { already: "queued" });
  const prev = readActionResult(cfg, repo, key);
  if (prev?.id === id && prev.status === "done") return logged("already-done", 200, { already: "done", ...(prev.url ? { url: prev.url } : {}) });
  // Der Login so, wie der Runner ihn kennt (GitHub-Logins sind ohne Groß-/Kleinschreibung eindeutig)
  const factory = readRunnerState(cfg).login;
  const who = factory && factory.toLowerCase() === login.toLowerCase() ? factory : login;
  mkdirSync(actionRequestDir(cfg), { recursive: true });
  writeFileSync(actionRequestFile(cfg, id), JSON.stringify({ id, ...req, login: who, at: new Date().toISOString() }));
  return logged("requested", 202);
}

/**
 * Stand der Aktionen live aus dem Datenordner (nicht im Cache): am Eintrag "gesendet", ausgeführt oder abgewiesen; Ergebnisse
 * zu Einträgen, die das Board nicht mehr zeigt (Issue weitergegangen, Spec übergeben), eine Weile unter der Karte.
 */
export function withActions(cfg: Config, card: RepoCard, now = Date.now()): RepoCard {
  const pending = pendingActions(cfg);
  const results = actionResults(cfg, card.repo);
  if (!results.length && ![...pending.keys()].some((k) => k.startsWith(`${card.repo}|`))) return card;
  const shown = new Set<string>();
  const items = card.items.map((i) => {
    const t = targetOf(i);
    if (!t) return i;
    shown.add(t.key);
    const act = actionView(pending, results, card.repo, t.key, t.token, now);
    return act ? { ...i, act } : i;
  });
  const actions = results
    .filter((r) => !shown.has(r.key) && now - Date.parse(r.endedAt) < SHOW_GONE_MS)
    .sort((a, b) => b.endedAt.localeCompare(a.endedAt))
    .map((r) => ({ action: r.action, target: r.key.startsWith("issue-") ? `#${r.key.slice(6)}` : r.key.replace(/^(spec|todo)-/, "").replace(/-[0-9a-f]{8}$/, ""), view: viewOf(r) }));
  return { ...card, items, ...(actions.length ? { actions } : {}) };
}

/**
 * Nach einem Umzug angehaltene Issues (#126): Der Runner überspringt sie, bis ein Mensch sie freigibt. Sie stehen deshalb
 * als eigener Eintrag bei "Wartet auf dich", statt unter ihrem Status, für den gerade nichts geschieht.
 */
export function withHolds(cfg: Config, card: RepoCard): RepoCard {
  const holds = new Map<number, BoardItem>();
  const look = (stage: string, x: { number?: number; title: string; url: string; since: string | null }, url = x.url) => {
    let hold: string | undefined;
    try { hold = x.number ? getState(cfg, card.repo, x.number).restoreHold : undefined; } catch { /* unlesbar: der Runner meldet es */ }
    if (hold) holds.set(x.number!, { kind: "hold", since: x.since, title: x.title, url, number: x.number, hold, stage });
  };
  for (const i of card.items) if (ATTENTION.includes(i.kind) && i.number) look(i.kind, i, `${card.url}/issues/${i.number}`);
  for (const p of card.progress) look(p.status, p);
  if (!holds.size) return card;
  const replaced = (i: BoardItem) => !!i.number && holds.has(i.number) && (ATTENTION.includes(i.kind) || i.kind === "incident");
  return { ...card, items: [...card.items.filter((i) => !replaced(i)), ...holds.values()].sort(bySince),
    progress: card.progress.filter((p) => !holds.has(p.number)) };
}

/** Triage-Stand je Update (Anfrage, Lauf, Urteil, veraltet, Fehlschlag): live aus dem Datenordner, nicht im Cache */
export function withTriage(cfg: Config, card: RepoCard): RepoCard {
  if (!card.deps?.length) return card;
  return { ...card, deps: card.deps.map((d) => { const t = triageView(cfg, card.repo, d.number, d.head); return t ? { ...d, triage: t } : d; }) };
}

// ---------- Status für die Seite ----------

export type BoardView = { state: "off" | "ready" | "unreachable" | "pending"; project?: string; error?: string; at?: string };
/**
 * GitHub-Projects-Board (#77) für die Seite: aus, wenn die Config keins nennt; sonst der Zustand, den der Runner für
 * genau dieses Board gemeldet hat, oder "pending", solange er es noch nicht versucht hat (Config gerade geändert).
 */
export function boardView(cfg: Config, state: { board?: { state: string; project?: string; error?: string; at?: string } }): BoardView {
  if (!cfg.project) return { state: "off" };
  const project = `${cfg.project.owner}/${cfg.project.number}`;
  const b = state.board;
  if (!b || b.project !== project || !["ready", "unreachable"].includes(b.state)) return { state: "pending", project };
  return { state: b.state as BoardView["state"], project, ...(b.error ? { error: redact(String(b.error)).slice(0, 500) } : {}), ...(b.at ? { at: b.at } : {}) };
}

/** Vorschau-Link an Reviews hängen. Die Vorschauen kommen live von Docker, nicht aus dem Cache des Boards. */
function withPreviews(cfg: Config, card: RepoCard, previews: { repo: string; issue: number; slot: number; running: boolean }[]): RepoCard {
  const items = card.items.map((i) => {
    const p = i.kind === "review" && i.summary ? previews.find((x) => x.running && x.repo === card.repo && x.issue === i.number) : undefined;
    return p ? { ...i, preview: previewLink(cfg, p.slot) } : i;
  });
  return { ...card, items };
}

/**
 * Live-Angaben zur Liste "In Arbeit": laufender Lauf (wievielter, seit wann), Schritt aus dem Job, Abhängigkeiten eines
 * wartenden Issues. Nicht im Cache des Boards, weil sich der Schritt laufend ändert.
 */
export function withProgress(cfg: Config, card: RepoCard, runs: Run[], data: { metrics: { repo: string; issue: number; kind?: string }[]; events: any[] }): RepoCard {
  const progress = card.progress.map((p) => {
    const r = runs.find((x) => x.repo === card.repo && x.issue === p.number);
    const needs = p.status === "waiting" ? needsOf(data.events, card.repo, p.number) : [];
    const step = r ? currentStep(cfg, card.repo, p.number) : null;
    const ci = !r && ["working", "accepting"].includes(p.status) && ciWaiting(cfg, card.repo, p.number);
    return {
      ...p,
      ...(r ? { run: { n: data.metrics.filter((m) => !m.kind && m.repo === card.repo && m.issue === p.number).length + 1, startedAt: r.startedAt, phase: r.phase } } : {}),
      ...(step ? { step } : {}), ...(needs.length ? { needs } : {}), ...(ci ? { ci } : {}),
    };
  });
  return { ...card, progress };
}

/** Pause und Zuordnung im Incident-Intake aus der Config an die Karte (#49), live statt aus dem Cache */
export function withRepoState(cfg: Config, card: RepoCard): RepoCard {
  const p = isPaused(cfg, card.repo) ? cfg.paused![card.repo] : null;
  const incidentProjects = Object.entries(cfg.incidents?.projects ?? {}).filter(([, r]) => r === card.repo).map(([name]) => name);
  return { ...card, execution: executionStatus(cfg, card.repo), paused: p ? { by: typeof p?.by === "string" ? p.by : null, at: typeof p?.at === "string" ? p.at : null } : null, incidentProjects };
}

// ---------- Statistik und Zeitleiste ----------

export const STAT_DAYS = [7, 14, 30, 90];

/** Kennzahlen für Repo und Zeitraum neben dem Vergleichszeitraum, mit dem Aufruf von factory-stats für dieselben Zahlen */
export function statsFor(cfg: Config, opts: { repo?: string; days: number; split?: string | null; lang?: Lang }, now = Date.now()) {
  const lang: Lang = opts.lang ?? (textLang(cfg.language) === "en" ? "en" : "de");
  const runs = metricsOf(cfg);
  const events = eventsAll(cfg);
  const { current, previous } = comparePeriods(opts.days, opts.split ?? null, now);
  const side = (f: typeof current) => {
    const filter = { ...f, ...(opts.repo ? { repo: opts.repo } : {}) };
    const summary = computeStats(runs, events, filter, now);
    return { command: statsCommand(filter), summary, rows: statRows(summary, lang) };
  };
  const first = events.reduce((m: string | null, e) => (typeof e.t === "string" && (!m || e.t < m) ? e.t : m), null);
  return { repo: opts.repo ?? null, days: opts.days, split: opts.split ?? null, eventsSince: first, current: side(current), previous: side(previous) };
}

export async function status(cfg: Config, login: string) {
  let dockerError: string | null = null;
  const [runner, version, maybeActive, cards, previews, action] = await Promise.all([
    runnerUnit(), versionInfo(cfg),
    activeRuns().catch((e) => { dockerError = redact(String(e)).slice(0, 300); return null; }),
    board(cfg), listPreviews().catch(() => []), reconcileAction(cfg),
  ]);
  const active = maybeActive ?? { runs: [], improve: null, triage: [] };
  const state = readRunnerState(cfg);
  // Gesundheit (#51): Checks aus dem Zustand des Runners, Kapazität lokal, Links nach Grafana
  const checks = checksView(cfg, state);
  const grafana = grafanaLinks(cfg);
  const capacity = await serverCapacity(cfg, previews.filter((p) => p.running).length).catch(() => null);
  const withHealth = (c: RepoCard) => ({ ...c, checks: checks ? checks.byRepo[c.repo] ?? [] : null, grafana: grafana?.project(c.repo) ?? null });
  // Ohne Docker lässt sich nicht prüfen, ob Läufe aktiv sind: dann keine Aktion
  const idle = !!maybeActive && active.runs.length === 0 && !active.improve && active.triage.length === 0;
  const busy = !!action && !action.result;
  const stopping = new Set(stopRequests(cfg).keys());
  // Nur lesen, wenn eine Karte Issues zeigt (in Arbeit, wartet auf dich, fertig)
  const progressData = cards.repos.some((c) => c.progress.length || c.done.length || c.items.some((i) => i.number))
    ? { metrics: metricsOf(cfg), events: eventsAll(cfg) } : { metrics: [], events: [] };
  // Zeitleiste der Seite (#85): ein "jetzt" für alle Repos, Zeilen aus dem, was schon gelesen ist; kein Aufruf je Issue
  const now = Date.now();
  const index = indexByIssue(progressData.events, progressData.metrics as any);
  // Planung und Spec (#87) je Repo im Hintergrund gelesen; bis dahin zeigen die Zeilen, was die Dateien des Servers wissen
  const withLanes = (c: RepoCard) => {
    const specs = c.specs ?? {};
    void refreshRepoGates(c.repo, Object.values(specs), now);
    return { ...c, lanes: repoLanes(c, index, now, (n) => (specs[n] ? knownGates(c.repo, specs[n].path) : null)) };
  };
  return {
    now: new Date(now).toISOString(),
    login, language: textLang(cfg.language),
    runner: { ...runner, pid: state.pid ?? null, startedAt: state.startedAt ?? null, tickAt: state.tickAt ?? null, pollSeconds: cfg.pollSeconds },
    version, repos: cfg.repos, statDays: STAT_DAYS, dockerError, slots: cfg.maxParallel,
    runs: active.runs.map((r) => ({ ...r, stopping: stopping.has(r.name) })), improve: active.improve, triage: active.triage,
    improvementHeld: !!cfg.factoryRepo && !manualImprovementAllowed(cfg),
    scheduleHeld: !!cfg.improve?.everyDays,
    board: { total: cards.total, repos: cards.repos.map((c) => withLanes(withRepoState(cfg, withHealth(withActions(cfg, withTriage(cfg, withProgress(cfg, withHolds(cfg, withPreviews(cfg, c, previews)), active.runs, progressData))))))) },
    health: {
      githubApps: Object.entries(cfg.githubApps ?? {}).map(([owner, app]) => ({
        owner, keyReference: app?.keyRef ?? null,
        repositories: cfg.repos.filter((repo) => repo.split("/")[0].toLowerCase() === owner.toLowerCase())
          .map((repo) => ({ repo, status: state.githubHealth?.[repo] ?? "unknown" })),
      })),
      checks: checks ? { at: checks.at, error: checks.error, errorAt: checks.errorAt, unassigned: checks.unassigned } : null,
      capacity, grafana: grafana?.host ?? null,
    },
    limitUntil: limitUntil(cfg) > Date.now() ? new Date(limitUntil(cfg)).toISOString() : null,
    holdUntil: heldUntil(cfg) ? new Date(heldUntil(cfg)).toISOString() : null,
    previews: previews.filter((p) => p.running).map((p) => ({ repo: p.repo, issue: p.issue, link: previewLink(cfg, p.slot) })),
    heartbeat: { configured: !!cfg.heartbeatUrl, ...(state.heartbeat ?? {}) },
    backup: backupView(cfg, now),
    projectBoard: boardView(cfg, state),
    incidents: !!cfg.incidents?.enabled,
    action,
    can: {
      rollout: idle && !busy, back: idle && !busy && !!version.back, restart: idle && !busy, improve: manualImprovementAllowed(cfg),
      stop: runner.health === "running",
      // Triage-Knöpfe nur für Logins, denen der Runner vertraut (#79)
      triage: triageAllowed(cfg, login),
      // Aktionen auf dem Board (#48): dieselben Logins
      act: actionsAllowed(cfg, login),
      // Repos anbinden, reparieren, pausieren, abhängen (#49): jeder Login aus admin.users, eine Aktion zur Zeit
      repos: !busy,
    },
  };
}

// ---------- Log als Server-Sent Events ----------

/** Filter für das Runner-Log: nur Fehler, nur ein Repo. Zeilen werden immer von Zugangsdaten bereinigt. */
export function logFilter(opts: { errors?: boolean; repo?: string }) {
  return (line: string): string | null => {
    const clean = redact(line);
    if (!opts.errors && !opts.repo) return clean;
    let e: any;
    try { e = JSON.parse(line); } catch { return opts.repo ? null : clean; } // Stacktraces u. Ä. nur ohne Repo-Filter
    if (opts.errors && !String(e.event ?? "").endsWith(":error")) return null;
    if (opts.repo && e.repo !== opts.repo) return null;
    return clean;
  };
}

/** Streamt die Ausgabe eines Befehls (journalctl -f) zeilenweise als SSE. Bricht der Browser ab, endet der Prozess. */
export function sse(cmd: string[], filter: (line: string) => string | null): Response {
  const enc = new TextEncoder();
  let proc: { kill(): void } | null = null;
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
      proc = p;
      ping = setInterval(() => { try { controller.enqueue(enc.encode(": ping\n\n")); } catch {} }, 25_000);
      const reader = (p.stdout as ReadableStream<Uint8Array>).getReader();
      const dec = new TextDecoder();
      let rest = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          rest += dec.decode(value, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop() ?? "";
          for (const line of lines) {
            const out = filter(line.replace(/\r$/, ""));
            if (out !== null) controller.enqueue(enc.encode(`data: ${out.replace(/[\r\n]+/g, " ")}\n\n`));
          }
        }
        if (rest) { const out = filter(rest); if (out !== null) controller.enqueue(enc.encode(`data: ${out}\n\n`)); }
        controller.enqueue(enc.encode("event: end\ndata: \n\n"));
        controller.close();
      } catch {} finally { clearInterval(ping); }
    },
    cancel() { clearInterval(ping); proc?.kill(); },
  });
  return new Response(stream, { headers: { ...SECURITY_HEADERS, "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no" } });
}

// ---------- HTTP ----------

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" } });
const text = (status: number, body: string, type = "text/plain") =>
  new Response(body, { status, headers: { ...SECURITY_HEADERS, "content-type": `${type}; charset=utf-8` } });

/** Workspace routes are explicit. Everything else requires an operator. */
export function createHandler(getConfig: (strict?: boolean) => Config, github = exportGitHub,
                              readIssues = workspaceFacts, queue?: QueueSources, loadPolicy?: PolicyLoad,
                              adoptionOptions?: AdoptionOptions, watches?: WatchReader, setup?: SetupServices) {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname === "/workspace/rehearsals") {
      const out = await rehearsalRequest(() => getConfig(true), req, adminSecret);
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/features") {
      const out = await featureRequest(() => getConfig(true), req, adminSecret, { queue, watches });
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/notebook" || url.pathname === "/workspace/notebook-ask") {
      const out = url.pathname === "/workspace/notebook" ?
        await notebookRequest(() => getConfig(true), req, adminSecret, watches) :
        await notebookAskRequest(() => getConfig(true), req, adminSecret, watches, queue);
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/setup") {
      const out = await setupRequest(() => getConfig(true), req, adminSecret, { queue, watches, ...setup });
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/watches") {
      const out = await watchRequest(() => getConfig(true), req, adminSecret, watches);
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/perspectives" || url.pathname === "/workspace/scenario" || url.pathname === "/workspace/measurements" ||
        url.pathname === "/workspace/specialists" || url.pathname === "/workspace/changes" ||
        url.pathname === "/workspace/context" || url.pathname === "/workspace/document" || url.pathname === "/workspace/experiment" ||
        url.pathname === "/workspace/assistant" || url.pathname === "/workspace/conversation" ||
        url.pathname === "/workspace/model-default" ||
        url.pathname === "/workspace/run" || url.pathname === "/workspace/continuation" ||
        url.pathname === "/workspace/deliveries" || url.pathname === "/workspace/contributions" ||
        url.pathname === "/workspace/delivery-sessions" || url.pathname === "/workspace/delivery-assessment" ||
        (req.method === "GET" && ["/workspace/projects", "/workspace/item", "/workspace/work", "/workspace/action",
        "/workspace/security", "/workspace/history", "/workspace/answer/status"].includes(url.pathname)) ||
        (req.method === "POST" && ["/workspace/answer/preview", "/workspace/answer/confirm", "/workspace/limits", "/workspace/review", "/workspace/stop"].includes(url.pathname))) {
      const workspace = queue?.assistance || queue?.conversation || queue?.installed ? queue :
        { ...await installedQueue(() => getConfig(true), req), ...queue };
      const result = await workspaceQuery(() => getConfig(true), req, url, readIssues, adminSecret, workspace, loadPolicy);
      return json(result.status, result.body);
    }
    if (url.pathname === "/workspace/adoption") {
      const out = await adoptionRequest(() => getConfig(true), req, url.searchParams, adminSecret, adoptionOptions);
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/local") {
      const out = await localRequest(() => getConfig(true), req, adminSecret, queue?.local);
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/usage") {
      const out = await usageRequest(() => getConfig(true), req, queue?.usage);
      return json(out.status, out.body);
    }
    if (url.pathname === "/workspace/preferences") {
      const out = await preferenceRequest(() => getConfig(true), req, url.searchParams, {
        secret: adminSecret, token: csrfToken, allowed: postAllowed,
      });
      return json(out.status, out.body);
    }
    const home = req.method === "GET" && url.pathname === "/";
    const workspace = req.method === "GET" && ["/workspace", "/workspace/session", "/workspace/session.js", "/workspace/watches.js", "/workspace/setup.js",
      "/workspace/features.js", "/workspace/rehearsals.js", "/workspace/usage.js", "/workspace/local.js",
      "/workspace/projects.js", "/workspace/adoption.js", "/workspace/security.js", "/workspace/work.js", "/workspace/preferences.js", "/workspace/style.css"].includes(url.pathname);
    const asked = url.searchParams.get("lang");
    let cfg: Config;
    let current = true;
    try {
      cfg = getConfig(home || workspace || url.pathname === "/api/session-export" ||
        url.pathname === "/api/sessions" || url.pathname === "/api/model-deployments");
    } catch {
      // Only the existing console may fall back to its last known configuration.
      if (workspace && url.pathname === "/workspace") return text(503, deniedHtml(textLang(asked ?? undefined), true), "text/html");
      if (!home) return json(503, { error: "Configuration unavailable." });
      current = false;
      try { cfg = getConfig(); } catch { return json(503, { error: "Configuration unavailable." }); }
    }
    const lang = asked === "de" || asked === "en" ? asked : textLang(cfg.language);
    const login = loginOf(cfg, req);
    let member: ReturnType<typeof workspaceShellAccess> = null;
    if (current && (home || workspace)) {
      try {
        member = workspaceShellAccess(cfg, req);
      } catch {
        // An inaccessible map disables only the workspace. Never reuse a prior decision.
        if (workspace || !login) {
          return home || url.pathname === "/workspace"
            ? text(503, deniedHtml(lang, true), "text/html")
            : json(503, { error: "Workspace unavailable." });
        }
      }
    }
    if (workspace && member) {
      switch (url.pathname) {
        case "/workspace": {
          const active = member;
          const managed = Object.values(cfg.policySources ?? {}).flatMap(source => source.projects);
          const access = setupAccess(cfg, active.login);
          const html = workspaceHtml(active.login, !!login, url.searchParams, active, id => preferenceState(cfg, active, id), managed,
            !!access, access?.scopes.some(s => !access.map.projects.some(p => p.id === s.id)) ?? false,
            [...new Set(targets(cfg,active.login).map(t => t.project))], rehearsalEnabled(cfg), !!queue?.local);
          return text(200, html, "text/html");
        }
        case "/workspace/preferences.js": return text(200, PREFERENCES_JS, "text/javascript");
        case "/workspace/usage.js": return text(200, USAGE_JS, "text/javascript");
        case "/workspace/local.js": return text(200, LOCAL_JS, "text/javascript");
        case "/workspace/session": return json(200, { login: member.login, operator: !!login, revision: member.revision });
        case "/workspace/session.js": return text(200, SESSION_JS, "text/javascript");
        case "/workspace/features.js": return text(200, FEATURE_JS, "text/javascript");
        case "/workspace/rehearsals.js": return text(200, REHEARSAL_JS, "text/javascript");
        case "/workspace/watches.js": return text(200, WATCH_JS + "\n" + NOTEBOOK_ASK_JS + "\n" + NOTEBOOK_JS, "text/javascript");
        case "/workspace/setup.js": return text(200, SETUP_JS, "text/javascript");
        case "/workspace/adoption.js": return text(200, ADOPTION_JS, "text/javascript");
        case "/workspace/security.js": return text(200, SECURITY_JS, "text/javascript");
        case "/workspace/work.js": return text(200, WORK_JS, "text/javascript");
        case "/workspace/projects.js": return text(200, PROJECTS_JS, "text/javascript");
        case "/workspace/style.css": return text(200, WORKSPACE_CSS, "text/css");
      }
    }
    if (home && member && !login) {
      return new Response(null, { status: 303, headers: { ...SECURITY_HEADERS, location: asked === lang ? "/workspace?lang=" + lang : "/workspace" } });
    }
    if (!login || workspace) {
      log("admin:denied", { user: (req.headers.get("x-forwarded-user") ?? "").slice(0, 60), path: url.pathname });
      if (home || url.pathname === "/workspace") return text(403, deniedHtml(lang), "text/html");
      return text(403, "Forbidden");
    }
    if (req.method === "GET" && url.pathname === "/api/identity") return json(200, { login, operator: true });
    if (url.pathname === "/api/model-deployments") {
      const out = await deploymentRequest(req, login, () => {
        const live = getConfig(true);
        if (live.dataDir === cfg.dataDir && loginOf(live, req) === login &&
            (req.method === "GET" || postAllowed(live, req, adminSecret(live), login))) return live;
      });
      return json(out.status, out.body);
    }
    configureGitHub(cfg);
    const secret = adminSecret(cfg);
    const t = ADMIN_TEXT[lang];
    // Reading private history and requesting a recovery both require repository trust.
    const sessionAccess = (repo: string, issue: number) => {
      if (typeof repo !== "string" || !cfg.repos.includes(repo) || !Number.isSafeInteger(issue) || issue <= 0)
        return json(400, { error: "bad-target" });
      if (!actionsAllowed(cfg, login, repo)) return json(403, { error: "not-trusted" });
      setFactoryLogin(readRunnerState(cfg).login ?? "");
    };
    if (req.method === "GET") {
      switch (url.pathname) {
        case "/": return text(200, pageHtml(t, login, csrfToken(secret, login), lang, !!member,
          !!member?.memberships.length && rehearsalEnabled(cfg)), "text/html");
        case "/app.js": return text(200, PAGE_JS, "text/javascript");
        case "/app.css": return text(200, PAGE_CSS, "text/css");
        case "/api/status": return json(200, { ...await status(cfg, login), assistant: await assistantStatus(cfg) });
        case "/api/log": {
          const repo = url.searchParams.get("repo") || undefined;
          if (repo && !cfg.repos.includes(repo)) return json(400, { error: "bad-repo" });
          return sse(["journalctl", "-u", RUNNER_UNIT, "-o", "cat", "-n", "200", "-f", "--no-pager"],
            logFilter({ errors: url.searchParams.get("errors") === "1", repo }));
        }
        case "/api/sessions": {
          const repo = url.searchParams.get("repo") ?? "", issue = Number(url.searchParams.get("issue"));
          const denied = sessionAccess(repo, issue);
          if (denied) return denied;
          try {
            const views = await sessionViews(cfg, repo, issue, lang);
            return json(200, { sessions: await exportHistory(cfg, repo, login, views, github) });
          }
          catch { return json(503, { error: "unavailable" }); }
        }
        case "/api/timeline": {
          const repo = url.searchParams.get("repo") ?? "";
          const issue = Number(url.searchParams.get("issue"));
          if (!cfg.repos.includes(repo)) return json(400, { error: "bad-repo" });
          if (!Number.isSafeInteger(issue) || issue <= 0) return json(400, { error: "bad-issue" });
          const p = (await listPreviews().catch(() => [])).find((x) => x.running && x.repo === repo && x.issue === issue);
          // Laufender Container: seine Zeit ist Agent-Zeit, nicht Warten (sonst stünde ein laufender Lauf als Wartezeit da)
          const c = (await listContainers().catch(() => [])).find((x) => x.running && x.repo === repo && x.issue === issue);
          const live = c ? { phase: c.phase, mode: c.mode, startedAt: c.startedAt, ...(c.attempt ? { attempt: c.attempt } : {}),
            ...(c.readyAt ? { readyAt: c.readyAt } : {}), ...(c.slotWait !== undefined ? { slotWait: c.slotWait } : {}) } : null;
          return json(200, await issueTimeline(cfg, repo, issue, p ? previewLink(cfg, p.slot) : null, Date.now(), live));
        }
        case "/api/stats": {
          const repo = url.searchParams.get("repo") || undefined;
          if (repo && !cfg.repos.includes(repo)) return json(400, { error: "bad-repo" });
          const days = Number(url.searchParams.get("days") ?? 14);
          if (!STAT_DAYS.includes(days)) return json(400, { error: "bad-days" });
          const split = url.searchParams.get("split") || null;
          if (split && (!/^\d{4}-\d{2}-\d{2}$/.test(split) || !Number.isFinite(Date.parse(split)))) return json(400, { error: "bad-date" });
          return json(200, statsFor(cfg, { repo, days, split, ...(asked === "de" || asked === "en" ? { lang: asked } : {}) }));
        }
        case "/api/repos/attachable": {
          // Erst beim Öffnen des Formulars geladen, nicht mit jedem Status (Aufrufe an GitHub, 5 min im Cache)
          try { return json(200, await attachableRepos(cfg, readRunnerState(cfg).login)); }
          catch (e) { return json(503, { error: "github", detail: redact(String(e)).slice(0, 300) }); }
        }
        case "/api/action/log": {
          const a = readAction(cfg);
          if (!a) return json(404, { error: "no-action" });
          // Beendete Aktion: ganzes Journal der Unit ohne -f, damit der Stream endet
          return sse(["journalctl", "-u", a.unit, "-o", "cat", "-n", "all", ...(a.result ? [] : ["-f"]), "--no-pager"], redact);
        }
      }
      return text(404, "Not found");
    }
    if (!postAllowed(cfg, req, secret, login)) {
      log("admin:denied", { user: login, path: url.pathname, reason: "origin-or-csrf" });
      return json(403, { error: "csrf" });
    }
    let out: Outcome;
    switch (url.pathname) {
      case "/api/action/rollout": out = await startAction(cfg, "rollout", login, Date.now(), await latestVersion(cfg).catch(() => null)); break;
      case "/api/action/back": out = await startAction(cfg, "back", login); break;
      case "/api/action/restart": out = await startAction(cfg, "restart", login); break;
      case "/api/action/improve": out = requestImprove(cfg, login); break;
      case "/api/stop": {
        let body: any = {};
        try { body = await req.json(); } catch {}
        out = await requestStop(cfg, login, body?.name, (await runnerUnit()).health);
        break;
      }
      case "/api/triage": {
        let body: any = {};
        try { body = await req.json(); } catch {}
        out = await requestTriage(cfg, login, body);
        break;
      }
      case "/api/session-export": {
        const body = await req.json().catch(() => null);
        const denied = sessionAccess(body?.repo, body?.issue);
        if (denied) return denied;
        if (url.search) return json(400, { error: "Invalid export request." });
        const fresh = () => {
          const current = getConfig(true);
          if (loginOf(current, req) !== login || !actionsAllowed(current, login, body.repo) ||
              !postAllowed(current, req, adminSecret(current), login)) throw new Error("Access changed");
          return current;
        };
        try { return json(200, await sessionExport(cfg, login, secret, body, fresh, github)); }
        catch (e) { return json(409, { error: exportFailure(e) }); }
      }
      case "/api/recovery": {
        const body = await req.json().catch(() => null);
        const denied = sessionAccess(body?.repo, body?.issue);
        if (denied) return denied;
        const queued = await requestRecovery(cfg, login, body).catch(() => false);
        log("admin:action", { login, action: "recovery", repo: body.repo, issue: body.issue, result: queued ? "requested" : "refused" });
        return queued ? json(200, { queued }) : json(409, { error: "stale" });
      }
      case "/api/board": {
        let body: any = {};
        try { body = await req.json(); } catch {}
        out = await requestBoardAction(cfg, login, body);
        break;
      }
      case "/api/repos": {
        let body: any = {};
        try { body = await req.json(); } catch {}
        out = await requestRepoAction(cfg, login, body);
        break;
      }
      default: return text(404, "Not found");
    }
    resetBoardCache();
    return json(out.status, out.body);
  };
}

function main() {
  let cfg = loadConfig();
  if (!cfg.admin?.domain || !cfg.admin.users?.length) {
    log("config:error", { error: "admin.domain oder admin.users fehlt in der Konfiguration", fix: "factory-admin install" });
    process.exit(78);
  }
  const port = cfg.admin.port ?? DEFAULT_PORT;
  const handler = createHandler(strict => {
    try { cfg = loadConfig(); } catch (e) {
      if (strict) throw e;
      log("config:warning", { warning: `Konfiguration nicht lesbar, nutze die letzte: ${e}` });
    }
    return cfg;
  });
  Bun.serve({ hostname: "127.0.0.1", port, fetch: handler, idleTimeout: 0 });
  // Optional private RuntimeDirectory. A failed reader holds model sends
  // without affecting HTTP startup, local editing or independent jobs.
  if (process.env.RUNTIME_DIRECTORY === "/run/software-factory-admin")
    void serveIssueChecks(loadConfig).catch(() => log("config:warning", { warning: "Workbench issue reader unavailable" }));
  log("admin:started", { port, domain: cfg.admin.domain, users: cfg.admin.users });
}

if ((import.meta as any).main) main();
