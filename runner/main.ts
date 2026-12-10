// Software Factory – Runner
// Läuft dauerhaft auf dem Server. Holt GitHub Issues mit dem Label "factory",
// startet pro Issue einen Docker-Container mit Claude Code und hält Labels und Board aktuell.
// Er schreibt selbst nie Code. Das macht der Agent im Container.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chownSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  type Config, type Comment, type Issue, type Container, type Phase, type Mode, CONFIG_PATH, FACTORY_DIR, loadConfig,
} from "./config.ts";
import { log, run, gh, docker } from "./shell.ts";
import { CONTAINER_UID, setContainerUid, readJobJson, redact } from "./jobfiles.ts";
import { limitUntil } from "./limit.ts";
import { heldUntil, stopDir, stopRequests, updateRunnerState } from "./control.ts";
import { recordStatus } from "./events.ts";
import { boardText, texts, projectLanguage } from "./language.ts";
import {
  MARK, LEGACY, FACTORY_LOGIN, setFactoryLogin, stateFile, getState, setState, stageOf, setStage, comment, isFactoryComment,
  lastFactoryMarker, reworksSinceApproval, humanCommentsSinceFactory, findPr, ensureStatusLabels,
} from "./issues.ts";
import { incidentIntake, heartbeat } from "./incidents.ts";
import { initBoard, syncBoard } from "./board.ts";
import { waitingFor, type DependencyState, dependencyStates } from "./dependencies.ts";
import { syncIndex } from "./feature-index.ts";
import { reviewUpdateReason } from "./build-check.ts";
import { jobDir, scenarioDir, agentLimits, listContainers, imageFor, launch, finish } from "./jobs.ts";

/** Exit-Code bei Konfigurationsfehlern (EX_CONFIG). Die systemd-Unit startet den Runner danach nicht neu. */
export const EXIT_CONFIG = 78;

// ---------- Vorschau pro Pull Request (optional) ----------

const CADDYFILE = "/etc/software-factory/Caddyfile";
const PREVIEW_PORT = (slot: number) => 4000 + slot; // von außen erreichbar (mit Passwort)
const INTERNAL_PORT = (slot: number) => 5000 + slot; // nur lokal, dahinter läuft die App
let caddyHash: string | null = null;
let caddyFresh = false; // Caddy einmal pro Runner-Start neu aufsetzen (Konfiguration kann sich geändert haben)
const CADDYFILE_CHECK = "/etc/software-factory/Caddyfile.check";
const SITES_DIR = "/etc/software-factory/sites.d"; // Site-Blöcke anderer Dienste auf diesem Server
const SITES_MOUNT = "/etc/caddy/sites.d";
let caddySites: string | null = null; // Fingerabdruck der Site-Dateien beim letzten Schreiben
const previewNoticePosted = new Set<string>();
/** Startversuche pro PR-Stand (`repo#issue`): keine Vorschau ohne Web-Oberfläche, kein Neustart in Endlosschleife. */
const previewAttempts = new Map<string, { sha: string; starts: number; off: boolean; startedAt?: number }>();
const PREVIEW_MAX_STARTS = 2;
const PREVIEW_HTTP_TIMEOUT_MS = 10 * 60_000; // antwortet die Vorschau so lange nicht auf HTTP, wird sie beendet

/**
 * Hat das Projekt eine Vorschau? `"preview": false` in `.factory/setup.json` schaltet sie ab (Bibliothek, CLI,
 * Worker ohne HTTP). Fehlt der Schlüssel, gilt der Standardbefehl von preview.sh.
 */
export function previewEnabled(setup: string | null | undefined): boolean {
  try { return JSON.parse(setup || "{}")?.preview !== false; } catch { return true; }
}

/** Antwortet unter der Adresse ein HTTP-Server? Jeder Statuscode zählt, nur keine Antwort nicht. */
export async function httpAnswers(url: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
    await res.body?.cancel().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

type Preview = { name: string; repo: string; issue: number; sha: string; slot: number; running: boolean };

async function listPreviews(): Promise<Preview[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=sf.preview=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Preview[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    const l = info.Config.Labels;
    result.push({ name, repo: l["sf.repo"], issue: Number(l["sf.issue"]), sha: l["sf.sha"], slot: Number(l["sf.slot"]), running: info.State.Running });
  }
  return result;
}

export const previewLink = (cfg: Config, slot: number) =>
  cfg.preview?.domain ? `https://${cfg.preview.domain}:${PREVIEW_PORT(slot)}` : `http://${cfg.preview?.host}:${PREVIEW_PORT(slot)}`;

/**
 * Baut die komplette Caddy-Datei. Die Factory besitzt diese Datei allein und schreibt sie bei jeder Änderung neu.
 * Andere Dienste auf demselben Server legen eigene Site-Blöcke in SITES_DIR ab (`*.caddy`); mit `sites` werden sie
 * per `import` eingebunden. `preview.domainBlock: false` lässt den Hinweis-Block für die Domain weg, damit ein
 * anderer Dienst die Domain auf Port 443 bedienen kann (die Zertifikate für die Vorschau-Ports holt Caddy trotzdem).
 */
export function caddyConfig(cfg: Config, slots: number[], hash: string, sites = false): string {
  const domain = cfg.preview?.domain;
  // Mit Domain holt Caddy selbst ein Zertifikat (Ports 80 und 443 müssen erreichbar sein). Ohne Domain nur HTTP.
  const global = domain ? `{\n  admin localhost:2019\n}` : `{\n  auto_https off\n  admin localhost:2019\n}`;
  const blocks = slots.map((slot) =>
    `${domain ? `${domain}:${PREVIEW_PORT(slot)}` : `:${PREVIEW_PORT(slot)}`} {\n  basic_auth {\n    factory ${hash}\n  }\n  reverse_proxy 127.0.0.1:${INTERNAL_PORT(slot)}\n}`);
  if (domain && cfg.preview?.domainBlock !== false) blocks.unshift(`${domain} {\n  respond ${JSON.stringify(boardText(cfg).domainNotice)} 200\n}`);
  if (sites) blocks.push(`# Site-Blöcke anderer Dienste auf diesem Server (${SITES_DIR}/*.caddy)\nimport ${SITES_MOUNT}/*.caddy`);
  return `${global}\n\n${blocks.join("\n\n")}\n`;
}

/** Fingerabdruck der Site-Dateien anderer Dienste: Ändert er sich, schreibt die Factory ihre Caddy-Datei neu. */
export function sitesSignature(dir = SITES_DIR): string {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".caddy")).sort(); } catch { return ""; }
  const h = createHash("sha256");
  for (const n of names) {
    h.update(n + "\0");
    try { h.update(readFileSync(join(dir, n))); } catch {}
    h.update("\0");
  }
  return names.length ? h.digest("hex") : "";
}

/** Prüft eine Caddy-Datei samt eingebundener Site-Dateien mit demselben Image, ohne Netz, ohne etwas zu starten. */
async function caddyValid(text: string): Promise<string | null> {
  writeFileSync(CADDYFILE_CHECK, text);
  try {
    await docker(["run", "--rm", "--network", "none",
      "-v", `${CADDYFILE_CHECK}:/etc/caddy/Caddyfile:ro`, "-v", `${SITES_DIR}:${SITES_MOUNT}:ro`,
      "caddy:2-alpine", "caddy", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"], undefined, 60_000);
    return null;
  } catch (e) {
    return String(e).slice(-800);
  } finally {
    rmSync(CADDYFILE_CHECK, { force: true });
  }
}

async function writeCaddy(cfg: Config, previews: Preview[]) {
  if (!cfg.preview) return;
  if (!caddyHash) caddyHash = (await docker(["run", "--rm", "caddy:2-alpine", "caddy", "hash-password", "--plaintext", cfg.preview.password])).trim();
  mkdirSync(SITES_DIR, { recursive: true, mode: 0o755 });
  const slots = previews.map((p) => p.slot);
  const signature = sitesSignature();
  // `import` nur, wenn es Site-Dateien gibt – dann immer vorher geprüft. Fremde Site-Dateien dürfen die
  // Vorschauen nie lahmlegen: Ist das Ganze ungültig (z. B. dieselbe Domain doppelt), geht es ohne sie weiter.
  let text = caddyConfig(cfg, slots, caddyHash, Boolean(signature));
  if (signature) {
    const problem = await caddyValid(text);
    if (problem) {
      log("caddy:sites-invalid", { dir: SITES_DIR, error: problem });
      text = caddyConfig(cfg, slots, caddyHash, false);
    }
  }
  writeFileSync(CADDYFILE, text);
  caddySites = signature;
  const running = (await docker(["ps", "--filter", "name=^sf-caddy$", "--format", "{{.Names}}"])).trim();
  if (!running || !caddyFresh) {
    await docker(["rm", "-f", "sf-caddy"]).catch(() => {});
    // Zertifikate liegen im Volume sf-caddy-data und überleben Neustarts
    await docker(["run", "-d", "--name", "sf-caddy", "--network", "host", "--restart", "unless-stopped",
      "-v", `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, "-v", `${SITES_DIR}:${SITES_MOUNT}:ro`,
      "-v", "sf-caddy-data:/data", "caddy:2-alpine"]);
    caddyFresh = true;
  } else {
    await docker(["exec", "sf-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]);
  }
}

const previewDir = (cfg: Config, name: string) => join(cfg.dataDir, "previews", name);

/** Startet/aktualisiert Vorschauen für offene Factory-PRs und räumt alte weg. */
async function syncPreviews(cfg: Config, repo: string, issues: Issue[]) {
  if (!cfg.preview) return;
  const max = cfg.preview.max ?? 1;
  let previews = (await listPreviews()).filter((p) => p.repo === repo);
  const wanted = new Map<number, { url: string; number: number; sha: string }>();
  for (const issue of issues.filter((i) => stageOf(i) === "review")) {
    const pr = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${issue.number}`, "--state", "open", "--json", "number,url,headRefOid"]))[0];
    if (pr) wanted.set(issue.number, { url: pr.url, number: pr.number, sha: pr.headRefOid });
  }

  // Neu schreiben auch, wenn ein anderer Dienst seine Site-Datei geändert hat
  let changed = !caddyFresh || sitesSignature() !== caddySites;
  // Weg mit Vorschauen ohne offenen PR, mit altem Stand oder abgestürzt
  for (const key of previewAttempts.keys()) {
    if (key.startsWith(`${repo}#`) && !wanted.has(Number(key.slice(repo.length + 1)))) previewAttempts.delete(key);
  }
  for (const p of previews) {
    const w = wanted.get(p.issue);
    if (!w || w.sha !== p.sha || !p.running) {
      if (w && w.sha === p.sha && !p.running) {
        const tail = redact((await docker(["logs", "--tail", "20", p.name]).catch(() => "")).slice(-1500));
        log("preview:crashed", { repo, issue: p.issue, log: tail });
      }
      await docker(["rm", "-f", p.name]).catch(() => {});
      rmSync(previewDir(cfg, p.name), { recursive: true, force: true });
      log("preview:stopped", { repo, issue: p.issue, reason: !w ? "kein offener PR" : w.sha !== p.sha ? "neuer Stand" : "abgestürzt" });
      changed = true;
    }
  }
  const all = await listPreviews();
  previews = all.filter((p) => p.repo === repo);
  const usedSlots = new Set(all.map((p) => p.slot));

  for (const [issueNr, pr] of wanted) {
    if (previews.some((p) => p.issue === issueNr)) continue;
    const key = `${repo}#${issueNr}`;
    const attempt = previewAttempts.get(key);
    if (attempt?.sha === pr.sha && (attempt.off || attempt.starts >= PREVIEW_MAX_STARTS)) continue;
    const slot = Array.from({ length: max }, (_, i) => i + 1).find((s) => !usedSlots.has(s));
    if (!slot) { log("preview:no-slot", { repo, issue: issueNr }); continue; }
    usedSlots.add(slot);
    const name = `sf-preview-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${issueNr}`;
    const image = await imageFor(cfg, repo);

    // 1. Quellcode in einem kurzen Container mit GitHub-Zugang holen …
    const src = previewDir(cfg, name);
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    chownSync(src, CONTAINER_UID, CONTAINER_UID);
    const ghToken = (await gh(["auth", "token"])).trim();
    await docker(["run", "--rm", "-e", `REPO=${repo}`, "-e", `BRANCH=factory/${issueNr}`, "-e", "GH_TOKEN",
      "-v", `${src}:/src`, "--entrypoint", "bash", image, "-c",
      `gh auth setup-git >/dev/null && gh repo clone "$REPO" /src/app -- --quiet --depth 1 --branch "$BRANCH"`], { GH_TOKEN: ghToken });

    // Ohne Web-Oberfläche (`"preview": false`) keine Vorschau und kein Kommentar
    let setup: string | null = null;
    try { setup = readFileSync(join(src, "app", ".factory", "setup.json"), "utf8"); } catch {}
    if (!previewEnabled(setup)) {
      rmSync(src, { recursive: true, force: true });
      usedSlots.delete(slot);
      previewAttempts.set(key, { sha: pr.sha, starts: 0, off: true });
      log("preview:disabled", { repo, issue: issueNr });
      continue;
    }
    const starts = (attempt?.sha === pr.sha ? attempt.starts : 0) + 1;
    previewAttempts.set(key, { sha: pr.sha, starts, off: false, startedAt: Date.now() });

    // 2. … und die App ohne jegliche Zugangsdaten starten
    await docker(["run", "-d", "--name", name,
      "--label", "sf.preview=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issueNr}`,
      "--label", `sf.sha=${pr.sha}`, "--label", `sf.slot=${slot}`,
      "-p", `127.0.0.1:${INTERNAL_PORT(slot)}:3000`,
      "--memory", cfg.preview.memory ?? "1500m", "--pids-limit", "2048",
      "-v", `${src}/app:/app`, "--entrypoint", "/factory/preview.sh", image]);
    changed = true;
    log("preview:started", { repo, issue: issueNr, pr: pr.number, attempt: starts, url: previewLink(cfg, slot) });
  }
  if (changed) await writeCaddy(cfg, await listPreviews());

  // Den Link erst posten, wenn die Vorschau wirklich antwortet (meist ein, zwei Durchläufe nach dem Start).
  // Startet sie nie (kein HTTP, Absturz), gibt es keinen Kommentar.
  for (const p of (await listPreviews()).filter((x) => x.repo === repo && x.running)) {
    const w = wanted.get(p.issue);
    if (!w || w.sha !== p.sha) continue;
    const key = `${repo}#${w.number}`;
    if (previewNoticePosted.has(key)) continue;
    if (!(await httpAnswers(`http://127.0.0.1:${INTERNAL_PORT(p.slot)}/`))) {
      // Läuft, aber ohne HTTP (z. B. ein Worker): nach einer Frist beenden, Platz und Speicher freigeben
      const attemptKey = `${repo}#${p.issue}`;
      const attempt = previewAttempts.get(attemptKey);
      if (!attempt || attempt.sha !== p.sha) previewAttempts.set(attemptKey, { sha: p.sha, starts: 1, off: false, startedAt: Date.now() });
      else if (attempt.startedAt && Date.now() - attempt.startedAt > PREVIEW_HTTP_TIMEOUT_MS) {
        await docker(["rm", "-f", p.name]).catch(() => {});
        rmSync(previewDir(cfg, p.name), { recursive: true, force: true });
        previewAttempts.set(attemptKey, { ...attempt, off: true });
        log("preview:no-http", { repo, issue: p.issue, minutes: Math.round(PREVIEW_HTTP_TIMEOUT_MS / 60_000) });
        await writeCaddy(cfg, await listPreviews());
      }
      continue;
    }
    const link = previewLink(cfg, p.slot);
    log("preview:published", { repo, issue: p.issue, pr: w.number, url: link });
    const comments = JSON.parse(await gh(["pr", "view", String(w.number), "-R", repo, "--json", "comments"])).comments as Comment[];
    if (!comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}preview -->`))) {
      await gh(["pr", "comment", String(w.number), "-R", repo, "--body-file", "-"],
        `${MARK}preview -->\n${texts(await projectLanguage(repo)).preview(link)}`);
    }
    previewNoticePosted.add(key);
  }
}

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

export { tick, improveRunning, listPreviews, type Preview }; // für Tests und die Admin-Seite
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

if ((import.meta as any).main) main().catch((e) => startupFailed(e));
