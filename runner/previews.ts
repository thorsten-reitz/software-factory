// Software Factory – Runner: Vorschau pro Pull Request und Caddy-Konfiguration

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chownSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Config, Comment, Issue } from "./config.ts";
import { legacyGate } from "./agent-gate.ts";
import { isolated, log, gh, docker } from "./shell.ts";
import { endRunToken, runGitHub } from "./run-tokens.ts";
import { CONTAINER_UID, redact } from "./jobfiles.ts";
import { boardText, texts, projectLanguage } from "./language.ts";
import { MARK, ownPrs, stageOf, isFactoryComment } from "./issues.ts";
import { imageFor } from "./jobs.ts";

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

export type Preview = { name: string; repo: string; issue: number; sha: string; slot: number; running: boolean };

export async function listPreviews(): Promise<Preview[]> {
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
  const slots = previews.filter(p => !previewEnds(cfg, p.repo)).map(p => p.slot);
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

/** A policy or the end of the repository ends its previews. A map that cannot be read right now does not (agent-gate.ts). */
function previewEnds(cfg: Config, repo: string) {
  const gate = legacyGate(cfg, repo);
  return !cfg.repos.includes(repo) || !gate.allowed && gate.reason !== "unavailable";
}

const previewDir = (cfg: Config, name: string) => join(cfg.dataDir, "previews", name);

/**
 * Vorschauen von Repos, die nicht mehr in `repos` stehen (abgehängt, #49), beenden: Ihr Repo bekommt keinen Durchlauf
 * mehr, in dem syncPreviews sie aufräumen würde. Vorschauen pausierter Repos bleiben (sie stehen noch in `repos`).
 */
export async function pruneDetachedPreviews(cfg: Config) {
  const gone = (await listPreviews()).filter((p) => previewEnds(cfg, p.repo));
  if (!gone.length) return;
  for (const p of gone) {
    await docker(["rm", "-f", p.name]).catch(() => {});
    rmSync(previewDir(cfg, p.name), { recursive: true, force: true });
    for (const key of previewAttempts.keys()) if (key.startsWith(`${p.repo}#`)) previewAttempts.delete(key);
    log("preview:stopped", { repo: p.repo, issue: p.issue, reason: cfg.repos.includes(p.repo) ? "policy" : "Repo abgehängt" });
  }
  await writeCaddy(cfg, await listPreviews());
}

/** Startet/aktualisiert Vorschauen für offene Factory-PRs und räumt alte weg. */
export async function syncPreviews(cfg: Config, repo: string, issues: Issue[], held: number[] = []) {
  if (!legacyGate(cfg, repo).allowed) return;
  if (!cfg.preview) return;
  const max = cfg.preview.max ?? 1;
  let previews = (await listPreviews()).filter((p) => p.repo === repo);
  const wanted = new Map<number, { url: string; number: number; sha: string }>();
  // An error about one preview must not stop the others. While its PR cannot be read, a running preview stays.
  const each = (issue: number, work: () => Promise<unknown>) => isolated("preview:error", { repo, issue }, work);
  // A held issue is missing from the Legacy poll by design. It has not
  // necessarily closed, even if the reservation store is unreadable.
  const unknown = new Set(held);
  for (const issue of issues.filter((i) => stageOf(i) === "review")) {
    const read = await each(issue.number, async () => {
      const [pr] = await ownPrs<{ number: number; url: string; headRefOid: string }>(repo, `factory/${issue.number}`, "open", "number,url,headRefOid");
      if (pr) wanted.set(issue.number, { url: pr.url, number: pr.number, sha: pr.headRefOid });
    });
    if (!read) unknown.add(issue.number);
  }

  // Neu schreiben auch, wenn ein anderer Dienst seine Site-Datei geändert hat
  let changed = !caddyFresh || sitesSignature() !== caddySites;
  // Weg mit Vorschauen ohne offenen PR, mit altem Stand oder abgestürzt
  for (const key of previewAttempts.keys()) {
    const issue = Number(key.slice(repo.length + 1));
    if (key.startsWith(`${repo}#`) && !wanted.has(issue) && !unknown.has(issue)) previewAttempts.delete(key);
  }
  for (const p of previews) {
    if (unknown.has(p.issue)) continue;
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

  async function start(issueNr: number, pr: { number: number; sha: string }, slot: number) {
    const key = `${repo}#${issueNr}`;
    const attempt = previewAttempts.get(key);
    const name = `sf-preview-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${issueNr}`;
    const image = await imageFor(cfg, repo);

    // 1. Quellcode in einem kurzen Container mit GitHub-Zugang holen …
    const src = previewDir(cfg, name);
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    chownSync(src, CONTAINER_UID, CONTAINER_UID);
    // Token nur zum Lesen dieses Repos, nach dem Klonen widerrufen (#76)
    const cloneName = `${name}-clone`;
    const github = await runGitHub(cfg, cloneName, repo, { kind: "clone" });
    try {
      await docker(["run", "--rm", "--name", cloneName, "-e", `REPO=${repo}`, "-e", `BRANCH=factory/${issueNr}`, ...github.args,
        "-v", `${src}:/src`, "--entrypoint", "bash", image, "-c",
        `factory-git-auth && gh repo clone "$REPO" /src/app -- --quiet --depth 1 --branch "$BRANCH"`], github.env);
    } finally { await endRunToken(cfg, cloneName); }

    // Ohne Web-Oberfläche (`"preview": false`) keine Vorschau und kein Kommentar
    let setup: string | null = null;
    try { setup = readFileSync(join(src, "app", ".factory", "setup.json"), "utf8"); } catch {}
    if (!previewEnabled(setup)) {
      rmSync(src, { recursive: true, force: true });
      usedSlots.delete(slot);
      previewAttempts.set(key, { sha: pr.sha, starts: 0, off: true });
      log("preview:disabled", { repo, issue: issueNr });
      return;
    }
    const starts = (attempt?.sha === pr.sha ? attempt.starts : 0) + 1;
    previewAttempts.set(key, { sha: pr.sha, starts, off: false, startedAt: Date.now() });

    // 2. … und die App ohne jegliche Zugangsdaten starten
    await docker(["run", "-d", "--name", name,
      "--label", "sf.preview=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issueNr}`,
      "--label", `sf.sha=${pr.sha}`, "--label", `sf.slot=${slot}`,
      "-p", `127.0.0.1:${INTERNAL_PORT(slot)}:3000`,
      "--memory", cfg.preview!.memory ?? "1500m", "--pids-limit", "2048",
      "-v", `${src}/app:/app`, "--entrypoint", "/factory/preview.sh", image]);
    changed = true;
    log("preview:started", { repo, issue: issueNr, pr: pr.number, attempt: starts, url: previewLink(cfg, slot) });
  }
  for (const [issueNr, pr] of wanted) {
    if (previews.some((p) => p.issue === issueNr)) continue;
    const attempt = previewAttempts.get(`${repo}#${issueNr}`);
    if (attempt?.sha === pr.sha && (attempt.off || attempt.starts >= PREVIEW_MAX_STARTS)) continue;
    const slot = Array.from({ length: max }, (_, i) => i + 1).find((s) => !usedSlots.has(s));
    if (!slot) { log("preview:no-slot", { repo, issue: issueNr }); continue; }
    usedSlots.add(slot);
    if (!(await each(issueNr, () => start(issueNr, pr, slot)))) usedSlots.delete(slot);
  }
  if (changed) await writeCaddy(cfg, await listPreviews());

  // Den Link erst posten, wenn die Vorschau wirklich antwortet (meist ein, zwei Durchläufe nach dem Start).
  // Startet sie nie (kein HTTP, Absturz), gibt es keinen Kommentar.
  for (const p of (await listPreviews()).filter((x) => x.repo === repo && x.running)) await each(p.issue, async () => {
    const w = wanted.get(p.issue);
    if (!w || w.sha !== p.sha) return;
    const key = `${repo}#${w.number}`;
    if (previewNoticePosted.has(key)) return;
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
      return;
    }
    const link = previewLink(cfg, p.slot);
    log("preview:published", { repo, issue: p.issue, pr: w.number, url: link });
    const comments = JSON.parse(await gh(["pr", "view", String(w.number), "-R", repo, "--json", "comments"])).comments as Comment[];
    if (!comments.some((c) => isFactoryComment(c, cfg, repo) && c.body.includes(`${MARK}preview -->`))) {
      await gh(["pr", "comment", String(w.number), "-R", repo, "--body-file", "-"],
        `${MARK}preview -->\n${texts(await projectLanguage(repo)).preview(link)}`);
    }
    previewNoticePosted.add(key);
  });
}
