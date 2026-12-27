// Software Factory – Runner: Triage von Abhängigkeits-Updates (#79)
//
// Auf Anfrage von der Admin-Seite schätzt ein Agent Pull Requests von Dependabot und Renovate ein: mergen, ablehnen
// (diese Version oder die ganze Hauptversion ignorieren) oder zurückstellen (bis wann), jeweils mit Risiko und was geprüft
// wurde und was nicht. Ablauf:
//   1. Die Admin-Seite legt je PR eine Anfrage ab: <dataDir>/triage/requests/<owner>__<name>__<pr>.json
//      {repo, pr, login, at}. Mehr tut sie nicht.
//   2. Der Runner startet einen Triage-Lauf je Repo, aber nur mit einem Platz, den in diesem Durchlauf kein Issue
//      gebraucht hat (tick in main.ts). Er prüft die Anfrage noch einmal (Login vertrauenswürdig, Repo beobachtet, PR offen
//      und von einem Bot) und holt mit seinem eigenen gh, was der Agent braucht: Diff, Titel, Text, Labels, Checks samt
//      dem Ende roter Logs, und in einem kurzen Klon-Container den Stand des PRs (ohne .git). Alles landet nur lesend
//      unter /input im Lauf.
//   3. Der Triage-Container bekommt keinen GitHub-Token und kein anderes Geheimnis außer dem Claude-Zugang, das
//      Standard-Job-Image ohne Projekt-Dockerfile und Claude Code ohne Bash (image/triage.sh): Er kann nichts
//      installieren, bauen oder ausführen und nichts nach GitHub schreiben. Seine einzige Ausgabe ist /work/verdict.json.
//   4. Der Runner prüft die Form (parseVerdicts), schreibt je gültigem Urteil einen Kommentar mit Marker
//      <!-- software-factory:triage:<sha> --> in der Projektsprache in den PR und hält das Ergebnis je PR fest:
//      <dataDir>/triage/state/<owner>__<name>__<pr>.json (das Board zeigt es). Ohne gültiges Urteil kein Kommentar,
//      der Zustand sagt "fehlgeschlagen" mit Grund.
// Ein Triage-Lauf gehört zu keinem Issue: Er ändert keinen Status, kein Label, kein Board-Feld. Die Factory merged,
// schließt und labelt Abhängigkeits-PRs nie und schreibt keine Befehle an Dependabot.

import { legacyEffects, legacyGate } from "./agent-gate.ts";
import { appendFileSync, chownSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentConfig, type Config, REPO_NAME, isPaused, modelOf } from "./config.ts";
import { checkedEffects, log, gh, docker } from "./shell.ts";
import { endRunToken, runGitHub } from "./run-tokens.ts";
import { CONTAINER_UID, readJobFile, redact, writeJobFile } from "./jobfiles.ts";
import { MARK, isTrusted } from "./issues.ts";
import { texts, projectLanguage } from "./language.ts";
import { languageName } from "./strings.ts";
import { agentLimits } from "./jobs.ts";
import { draining } from "./migration-host.ts";
import { type CiCheck, failingLog, headChecks } from "./ci.ts";

// ---------- Namen, Pfade, Formate ----------

/** Dependabot oder Renovate, in jeder Schreibweise des Logins (dependabot[bot], app/dependabot, renovate[bot], …) */
export const isDepBot = (login: unknown) => /dependabot|renovate/i.test(String(login ?? ""));
/** Dasselbe Muster wie überall (runner/config.ts, #49) */
export { REPO_NAME };
/** So viele PRs höchstens in einem Lauf; weitere Anfragen desselben Repos warten auf den nächsten */
export const MAX_PRS_PER_RUN = 10;
/** Größter Diff, der dem Agent ganz übergeben wird (Lockfiles können riesig sein) */
const MAX_DIFF_BYTES = 400_000;

const slugOf = (repo: string) => repo.replace("/", "__");
export const triageKey = (repo: string, pr: number) => `${slugOf(repo)}__${pr}`;
export const triageDir = (cfg: Config) => join(cfg.dataDir, "triage");
export const triageRequestDir = (cfg: Config) => join(triageDir(cfg), "requests");
export const triageStateDir = (cfg: Config) => join(triageDir(cfg), "state");
export const triageRequestFile = (cfg: Config, repo: string, pr: number) => join(triageRequestDir(cfg), `${triageKey(repo, pr)}.json`);
export const triageStateFile = (cfg: Config, repo: string, pr: number) => join(triageStateDir(cfg), `${triageKey(repo, pr)}.json`);
/** Eingaben des Laufs (nur lesend als /input) und sein Arbeitsordner (/work, dort nur verdict.json und die Ausgaben von Claude) */
export const triageInputDir = (cfg: Config, repo: string) => join(triageDir(cfg), "input", slugOf(repo));
export const triageWorkDir = (cfg: Config, repo: string) => join(triageDir(cfg), "work", slugOf(repo));
export const triageContainerName = (repo: string) => `sf-triage-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}`;

/** Anfrage der Admin-Seite für einen PR */
export type TriageRequest = { repo: string; pr: number; login: string; at: string };

/** Warum eine Triage nichts ergab (das Board zeigt den Code in der Factory-Sprache und `detail` dahinter) */
export type TriageReasonCode =
  | "invalid" | "no-result" | "cli" | "timeout" | "comment" | "inputs" | "start" | "lost"
  | "held" | "not-watched" | "untrusted" | "not-open" | "not-dependency";
export type TriageReason = { code: TriageReasonCode; detail?: string };

export const VERDICTS = ["merge", "reject", "delay"] as const;
export const RISKS = ["low", "medium", "high"] as const;
export const IGNORES = ["version", "major"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Risk = (typeof RISKS)[number];
/** Ein Urteil in der festen Form (playbooks/triage.md) */
export type TriageVerdict = {
  pr: number; verdict: Verdict; risk: Risk; reason: string;
  /** Nur bei reject: diese Version oder die ganze Hauptversion ignorieren */
  ignore?: (typeof IGNORES)[number];
  /** Nur bei delay: bis wann (eine Version mit Fix, ein Feature, eine Prüfung durch einen Menschen) */
  until?: string;
  checked: string[]; notChecked: string[];
};

/** Ergebnis je PR, vom Runner geschrieben, vom Board gelesen. Eine neue Triage desselben PRs ersetzt es. */
export type TriageState = {
  repo: string; pr: number; status: "running" | "done" | "failed"; login: string; requestedAt: string;
  startedAt?: string; endedAt?: string;
  /** Head-Commit des PRs, der eingeschätzt wurde. Hat der PR inzwischen einen anderen, ist das Urteil veraltet. */
  sha?: string;
  verdict?: TriageVerdict; comment?: string | null; reason?: TriageReason;
};

export function readTriageState(cfg: Config, repo: string, pr: number): TriageState | null {
  try { return JSON.parse(readFileSync(triageStateFile(cfg, repo, pr), "utf8")); } catch { return null; }
}
function writeTriageState(cfg: Config, s: TriageState) {
  mkdirSync(triageStateDir(cfg), { recursive: true });
  writeFileSync(triageStateFile(cfg, s.repo, s.pr), JSON.stringify(s));
}

/** Liegt für den PR schon eine Anfrage oder läuft seine Triage? Dann bewirkt eine weitere Anfrage nichts. */
export const triagePending = (cfg: Config, repo: string, pr: number) =>
  existsSync(triageRequestFile(cfg, repo, pr)) || readTriageState(cfg, repo, pr)?.status === "running";

/** Gültige Anfragen, älteste zuerst. Dateiname und Inhalt müssen zusammenpassen; alles andere wird übergangen. */
export function readTriageRequests(cfg: Config): TriageRequest[] {
  let files: string[] = [];
  try { files = readdirSync(triageRequestDir(cfg)); } catch { return []; }
  const out: TriageRequest[] = [];
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    let r: any;
    try { r = JSON.parse(readFileSync(join(triageRequestDir(cfg), f), "utf8")); } catch { continue; }
    if (!r || typeof r.repo !== "string" || !REPO_NAME.test(r.repo) || !Number.isSafeInteger(r.pr) || r.pr <= 0) continue;
    if (`${triageKey(r.repo, r.pr)}.json` !== f) continue;
    out.push({ repo: r.repo, pr: r.pr, login: typeof r.login === "string" ? r.login : "", at: typeof r.at === "string" ? r.at : "" });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.pr - b.pr));
}

// ---------- Die feste Form des Urteils ----------

const BASE_FIELDS = ["pr", "verdict", "risk", "reason", "checked", "notChecked"];
const FIELDS: Record<Verdict, string[]> = { merge: BASE_FIELDS, reject: [...BASE_FIELDS, "ignore"], delay: [...BASE_FIELDS, "until"] };
const MAX_REASON = 1500, MAX_UNTIL = 300, MAX_ITEM = 300, MAX_ITEMS = 15;
const isText = (v: unknown, max: number) => typeof v === "string" && v.trim() !== "" && v.length <= max;

/** Prüft ein Urteil; Rückgabe: Fehlertext oder null */
function verdictError(v: any): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "not an object";
  if (!VERDICTS.includes(v.verdict)) return `verdict must be one of ${VERDICTS.join(", ")}`;
  const allowed = FIELDS[v.verdict as Verdict];
  for (const k of Object.keys(v)) if (!allowed.includes(k)) return `field ${k} is not allowed for ${v.verdict}`;
  for (const k of allowed) if (v[k] === undefined) return `field ${k} is missing`;
  if (!RISKS.includes(v.risk)) return `risk must be one of ${RISKS.join(", ")}`;
  if (!isText(v.reason, MAX_REASON)) return `reason must be a non-empty text of at most ${MAX_REASON} characters`;
  if (v.verdict === "reject" && !IGNORES.includes(v.ignore)) return `ignore must be one of ${IGNORES.join(", ")}`;
  if (v.verdict === "delay" && !isText(v.until, MAX_UNTIL)) return `until must be a non-empty text of at most ${MAX_UNTIL} characters`;
  for (const k of ["checked", "notChecked"]) {
    const list = v[k];
    if (!Array.isArray(list) || list.length > MAX_ITEMS || !list.every((x: unknown) => isText(x, MAX_ITEM))) {
      return `${k} must be a list of at most ${MAX_ITEMS} non-empty texts of at most ${MAX_ITEM} characters`;
    }
  }
  if (!v.checked.length) return "checked must name at least one thing that was checked";
  return null;
}

export type ParsedVerdicts = { error: string } | { verdicts: Map<number, TriageVerdict>; invalid: Map<number, string> };

/**
 * Liest /work/verdict.json: genau ein JSON-Objekt {"verdicts": [...]} ohne weiteren Text und ohne weitere Felder.
 * Ein Urteil zu einem PR, der nicht angefragt war, oder zwei zu demselben machen die ganze Datei ungültig (die Zuordnung
 * wäre unsicher). Ein einzelnes Urteil ohne die feste Form gilt nur für seinen PR als ungültig.
 */
export function parseVerdicts(text: string | null, prs: number[]): ParsedVerdicts {
  if (text === null || !text.trim()) return { error: "no verdict file" };
  let data: any;
  try { data = JSON.parse(text); } catch { return { error: "the verdict file is not a single JSON object (text around it, or broken JSON)" }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { error: "the verdict file must be an object {\"verdicts\": [...]}" };
  const extra = Object.keys(data).filter((k) => k !== "verdicts");
  if (extra.length) return { error: `unexpected field ${extra[0]} next to verdicts` };
  if (!Array.isArray(data.verdicts)) return { error: "verdicts must be a list" };
  const seen = new Set<number>();
  for (const v of data.verdicts) {
    const n = v && typeof v === "object" ? v.pr : undefined;
    if (!Number.isSafeInteger(n) || !prs.includes(n)) return { error: `verdict for pull request ${JSON.stringify(n)}, which was not requested` };
    if (seen.has(n)) return { error: `two verdicts for pull request ${n}` };
    seen.add(n);
  }
  const verdicts = new Map<number, TriageVerdict>();
  const invalid = new Map<number, string>();
  for (const v of data.verdicts) {
    const err = verdictError(v);
    if (err) { invalid.set(v.pr, err); continue; }
    verdicts.set(v.pr, {
      pr: v.pr, verdict: v.verdict, risk: v.risk, reason: v.reason.trim(),
      ...(v.ignore ? { ignore: v.ignore } : {}), ...(v.until ? { until: v.until.trim() } : {}),
      checked: v.checked.map((x: string) => x.trim()), notChecked: v.notChecked.map((x: string) => x.trim()),
    });
  }
  for (const n of prs) if (!verdicts.has(n) && !invalid.has(n)) invalid.set(n, "no verdict for this pull request");
  return { verdicts, invalid };
}

/**
 * Text des Agents für einen Kommentar: Zugangsdaten entfernt, keine HTML-Kommentare (also keine Marker), keine
 * Erwähnungen (damit auch kein "@dependabot …"-Befehl), eine Zeile.
 */
export function commentText(s: string): string {
  return redact(s).replace(/<!--|-->/g, "").replace(/@(?=[A-Za-z0-9])/g, "@​").replace(/\s+/g, " ").trim();
}

/** Marker eines Triage-Kommentars (zählt wie alle Marker nur vom Login der Factory, issues.ts → isFactoryComment) */
export const triageMarker = (sha: string) => `${MARK}triage:${/^[0-9a-f]{7,40}$/i.test(sha) ? sha : "unknown"} -->`;

/** Der ganze Kommentar zu einem Urteil, in der Projektsprache */
export function triageComment(v: TriageVerdict, sha: string, login: string, language: string): string {
  const clean: TriageVerdict = {
    ...v, reason: commentText(v.reason), ...(v.until ? { until: commentText(v.until) } : {}),
    checked: v.checked.map(commentText), notChecked: v.notChecked.map(commentText),
  };
  return `${triageMarker(sha)}\n${texts(language).triage(clean, sha.slice(0, 7), commentText(login) || "?")}`;
}

/** Ist ein Urteil veraltet? Der PR hat einen anderen Head-Commit als den eingeschätzten. */
export const triageOutdated = (s: Pick<TriageState, "sha"> | null | undefined, head: string | null | undefined) =>
  !!s?.sha && !!head && s.sha !== head;

// ---------- Container ----------

export type TriageContainer = {
  name: string; repo: string; prs: number[]; running: boolean; startedAt: string; finishedAt: string; exitCode: number;
  model?: string; effort?: string;
};

export async function listTriageContainers(): Promise<TriageContainer[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=sf.triage=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const out: TriageContainer[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    const l = info.Config.Labels ?? {};
    out.push({
      name, repo: String(l["sf.repo"] ?? ""), prs: String(l["sf.prs"] ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0),
      running: info.State.Running, startedAt: info.State.StartedAt, finishedAt: info.State.FinishedAt, exitCode: info.State.ExitCode,
      ...(l["sf.model"] ? { model: l["sf.model"] } : {}), ...(l["sf.effort"] ? { effort: l["sf.effort"] } : {}),
    });
  }
  return out;
}

/**
 * Beendete Triage-Läufe auswerten, zu lange laufende beenden. Rückgabe: wie viele noch laufen (sie belegen Plätze) und
 * in welchen Repos (dort startet kein zweiter).
 */
export async function syncTriage(cfg: Config): Promise<{ running: number; repos: Set<string> }> {
  const repos = new Set<string>();
  const containers = await listTriageContainers();
  // Zustand "läuft" ohne Container (z. B. nach einem Neustart des Servers mit Aufräumen): sonst bliebe die Triage hängen,
  // und jede neue Anfrage für den PR bewirkte nichts
  const withContainer = new Set(containers.flatMap((c) => c.prs.map((pr) => triageKey(c.repo, pr))));
  let names: string[] = [];
  try { names = readdirSync(triageStateDir(cfg)); } catch {}
  for (const f of names) {
    const s = (() => { try { return JSON.parse(readFileSync(join(triageStateDir(cfg), f), "utf8")) as TriageState; } catch { return null; } })();
    if (!s || s.status !== "running" || typeof s.repo !== "string" || !Number.isSafeInteger(s.pr) || withContainer.has(triageKey(s.repo, s.pr))) continue;
    writeTriageState(cfg, { ...s, status: "failed", endedAt: new Date().toISOString(), reason: { code: "lost" } });
    log("triage:lost", { repo: s.repo, pr: s.pr });
  }
  for (const c of containers) {
    try {
      const live = currentConfig(cfg);
      const gate = legacyGate(live, c.repo), minutes = (Date.now() - Date.parse(c.startedAt)) / 60000;
      const revoked = !live.repos.includes(c.repo) || c.prs.some(pr => {
        const s = readTriageState(cfg, c.repo, pr);
        return !s || s.status !== "running" || !isTrusted(live, s.login, c.repo);
      });
      if (gate.reason === "unavailable" && !revoked && (!c.running || minutes <= cfg.jobTimeoutMinutes)) {
        // Undecided is not refused, as for the runs of issues in main.ts: wait, and publish nothing meanwhile.
        log("agent:undecided", { repo: c.repo, prs: c.prs });
        if (c.running) repos.add(c.repo); // it still takes its place
        continue;
      }
      if (!gate.allowed || revoked) {
        if (c.running) await docker(["kill", c.name]);
        for (const pr of c.prs) {
          const s = readTriageState(cfg, c.repo, pr);
          if (s?.status === "running") writeTriageState(cfg, { ...s, status: "failed",
            endedAt: new Date().toISOString(), reason: { code: "held" } });
        }
        await docker(["rm", "-f", c.name]);
        rmSync(triageInputDir(cfg, c.repo), { recursive: true, force: true });
        log("triage:held", { repo: c.repo, prs: c.prs });
        continue;
      }
      if (!c.running) { await finishTriage(cfg, c); continue; }
      if (minutes > cfg.jobTimeoutMinutes) {
        log("triage:timeout", { repo: c.repo, prs: c.prs, minutes: Math.round(minutes) });
        await docker(["kill", c.name]).catch(() => {});
        await finishTriage(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          { code: "timeout", detail: `${cfg.jobTimeoutMinutes} min` });
        continue;
      }
      repos.add(c.repo);
    } catch (e) {
      log("triage:error", { repo: c.repo, prs: c.prs, error: String(e).slice(0, 500) });
    }
  }
  return { running: repos.size, repos };
}

/**
 * Startet Triage-Läufe für die Anfragen, solange `slots.free` reicht: höchstens einen je Repo, keinen in einem Repo, in dem
 * schon einer läuft. Aufrufen nur mit Plätzen, die kein Issue braucht (tick). Anfragen für nicht beobachtete Repos werden
 * abgewiesen, auch ohne freien Platz.
 */
export async function maybeTriage(cfg: Config, slots: { free: number }, running: Set<string>, available?: Set<string>) {
  const byRepo = new Map<string, TriageRequest[]>();
  for (const r of readTriageRequests(cfg)) byRepo.set(r.repo, [...(byRepo.get(r.repo) ?? []), r]);
  for (const [repo, reqs] of byRepo) {
    if (cfg.repos.includes(repo)) continue;
    for (const r of reqs) refuse(cfg, r, { code: "not-watched" });
    byRepo.delete(repo);
  }
  for (const [repo, reqs] of byRepo) {
    if (slots.free <= 0 || draining(cfg, false)) break;
    if (available && !available.has(repo)) continue;
    if (running.has(repo)) continue;                                   // wartet auf das Ende des laufenden
    if (isPaused(cfg, repo)) continue;                                 // pausiertes Repo (#49): wartet bis zur Fortsetzung
    try {
      if (await startTriage(cfg, repo, reqs.slice(0, MAX_PRS_PER_RUN))) { slots.free--; running.add(repo); }
    } catch (e) {
      log("triage:error", { repo, error: String(e).slice(0, 500) });
    }
  }
}

/** Anfrage abweisen: als fehlgeschlagen festhalten (das Board zeigt den Grund) und entfernen */
function refuse(cfg: Config, r: TriageRequest, reason: TriageReason) {
  writeTriageState(cfg, { repo: r.repo, pr: r.pr, status: "failed", login: r.login, requestedAt: r.at, endedAt: new Date().toISOString(), reason });
  rmSync(triageRequestFile(cfg, r.repo, r.pr), { force: true });
  log("triage:refused", { repo: r.repo, pr: r.pr, login: r.login, reason: reason.code });
}

type PrInput = { req: TriageRequest; title: string; sha: string; files: Record<string, string> };

/** Liest einen PR mit dem gh des Runners. Rückgabe: die Dateien für /input/prs/<n>/ oder der Grund, ihn nicht einzuschätzen. */
async function prInput(repo: string, req: TriageRequest): Promise<PrInput | TriageReason> {
  const view = JSON.parse(await gh(["pr", "view", String(req.pr), "-R", repo, "--json",
    "number,title,body,labels,author,headRefOid,baseRefName,state,url,isDraft,createdAt"]));
  if (view.state !== "OPEN") return { code: "not-open", detail: String(view.state ?? "").toLowerCase() };
  if (!isDepBot(view.author?.login)) return { code: "not-dependency", detail: String(view.author?.login ?? "?") };
  const sha = String(view.headRefOid ?? "");
  if (!/^[0-9a-f]{40}$/.test(sha)) return { code: "inputs", detail: "head commit not readable" };
  let diff = await gh(["pr", "diff", String(req.pr), "-R", repo]);
  if (diff.length > MAX_DIFF_BYTES) diff = diff.slice(0, MAX_DIFF_BYTES) + `\n\n[diff cut after ${MAX_DIFF_BYTES} bytes by the factory]\n`;
  let checks: CiCheck[] = [];
  let checksError: string | null = null;
  try { checks = await headChecks(repo, sha); } catch (e) { checksError = String(e).slice(0, 300); }
  const failing = checks.filter((c) => c.state === "failure");
  const pr = {
    number: view.number, url: view.url, title: view.title, body: view.body ?? "", author: view.author?.login ?? null,
    labels: (view.labels ?? []).map((l: any) => l?.name).filter(Boolean), draft: !!view.isDraft, createdAt: view.createdAt ?? null,
    head: sha, base: view.baseRefName ?? null,
  };
  const files: Record<string, string> = {
    "pr.json": JSON.stringify(pr, null, 2),
    "diff.patch": redact(diff),
    "checks.json": JSON.stringify(checksError ? { error: checksError, checks: [] } : {
      checks: checks.map((c) => ({ name: c.name, state: c.state, url: c.url, ...(c.summary ? { summary: c.summary } : {}) })),
    }, null, 2),
  };
  if (failing.length) files["failing-checks.log"] = await failingLog(repo, failing, 100);
  return { req, title: String(view.title ?? ""), sha, files };
}

/** Auftrag an den Agent (/input/prompt.md). Die Regeln stehen im Triage-Playbook. */
export function triagePrompt(repo: string, inputs: { pr: number; title: string; sha: string; checks: boolean }[], language: string): string {
  const name = languageName(language);
  return [
    `# Assignment: triage of dependency updates`, ``,
    `**Output language: ${name} (\`${language}\`).** Write \`reason\`, \`until\`, \`checked\` and \`notChecked\` in ${name}. ` +
    `The keys and the fixed values (\`merge\`, \`reject\`, \`delay\`, \`low\`, \`medium\`, \`high\`, \`version\`, \`major\`) stay in English.`, ``,
    `- Repo: ${repo}`,
    `- Pull requests, one verdict each:`,
    ...inputs.map((i) => `  - #${i.pr} ${i.title.replace(/\s+/g, " ").slice(0, 200)} (head ${i.sha.slice(0, 7)}): /input/prs/${i.pr}/` +
      `pr.json, diff.patch, checks.json${i.checks ? ", failing-checks.log" : ""}, repo/ (the files at the head of the PR)`),
    ``,
    `Follow the triage playbook from your system prompt. Write all verdicts to /work/verdict.json in its fixed form; nothing else you write is read.`,
  ].join("\n");
}

/** Klont den Stand jedes PRs in einem kurzen Container mit GitHub-Zugang (fester Befehl, Werte über die Umgebung). */
export const CLONE_SCRIPT =
  `set -eu\nfactory-git-auth\nfor item in $PRS; do\n  n="\${item%%:*}"; sha="\${item#*:}"\n` +
  `  mkdir -p "/input/prs/$n/repo" && cd "/input/prs/$n/repo"\n  git init -q && git remote add origin "https://github.com/$REPO.git"\n` +
  `  git fetch -q --depth 1 --no-tags origin "$sha" && git -c advice.detachedHead=false checkout -q FETCH_HEAD\n  rm -rf .git\ndone\n`;

/** Ein Lauf für die Anfragen eines Repos. Rückgabe true: Der Container läuft (der Platz ist belegt). */
export async function startTriage(cfg: Config, repo: string, reqs: TriageRequest[]): Promise<boolean> {
  if (!legacyGate(cfg, repo).allowed || !cfg.repos.includes(repo)) return false;
  return legacyEffects(cfg, repo, undefined, () => requestedTriage(cfg, repo, reqs));
}

function checkRequest(cfg: Config, repo: string, login: string) {
  const live = currentConfig(cfg);
  if (!live.repos.includes(repo) || !isTrusted(live, login, repo)) throw Error("Triage request no longer authorised");
}

async function requestedTriage(cfg: Config, repo: string, reqs: TriageRequest[]) {
  const inputs: PrInput[] = [];
  for (const r of reqs) {
    if (r.repo !== repo || !isTrusted(cfg, r.login, repo)) { refuse(cfg, r, { code: "untrusted", detail: r.login || "?" }); continue; }
    let got: PrInput | TriageReason;
    try { got = await checkedEffects(() => checkRequest(cfg, repo, r.login), () => prInput(repo, r)); } catch (e) { got = { code: "inputs", detail: redact(String(e)).slice(0, 300) }; }
    if ("code" in got) refuse(cfg, r, got);
    else inputs.push(got);
  }
  if (!inputs.length) return false;
  return checkedEffects(() => {
    for (const { req } of inputs) checkRequest(cfg, repo, req.login);
  }, () => runRequestedTriage(cfg, repo, inputs));
}

async function runRequestedTriage(cfg: Config, repo: string, inputs: PrInput[]) {
  const input = triageInputDir(cfg, repo), work = triageWorkDir(cfg, repo);
  const language = await projectLanguage(repo);
  const now = new Date().toISOString();
  const fail = (detail: string, code: TriageReasonCode) => {
    for (const i of inputs) {
      writeTriageState(cfg, { repo, pr: i.req.pr, status: "failed", login: i.req.login, requestedAt: i.req.at, endedAt: new Date().toISOString(),
        sha: i.sha, reason: { code, detail: redact(detail).slice(0, 300) } });
      rmSync(triageRequestFile(cfg, repo, i.req.pr), { force: true });
    }
    rmSync(input, { recursive: true, force: true });
    log("triage:error", { repo, prs: inputs.map((i) => i.req.pr), error: redact(detail).slice(0, 300) });
    return false;
  };
  // Eingaben: Dateien des Runners, dann der Stand jedes PRs aus dem Klon-Container
  for (const d of [input, work]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); chownSync(d, CONTAINER_UID, CONTAINER_UID); }
  for (const i of inputs) {
    const dir = join(input, "prs", String(i.req.pr));
    mkdirSync(dir, { recursive: true });
    chownSync(join(input, "prs"), CONTAINER_UID, CONTAINER_UID);
    chownSync(dir, CONTAINER_UID, CONTAINER_UID);
    for (const [f, content] of Object.entries(i.files)) writeJobFile(join(dir, f), content);
  }
  writeJobFile(join(input, "prompt.md"),
    triagePrompt(repo, inputs.map((i) => ({ pr: i.req.pr, title: i.title, sha: i.sha, checks: "failing-checks.log" in i.files })), language));
  try {
    // Token nur zum Lesen dieses Repos, nach dem Klonen widerrufen (#76)
    const cloneName = `sf-triage-clone-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}`;
    const github = await runGitHub(cfg, cloneName, repo, { kind: "clone" });
    try {
      await docker(["run", "--rm", "--name", cloneName, "--label", "sf.triage-clone=1", "-e", `REPO=${repo}`, "-e", `PRS=${inputs.map((i) => `${i.req.pr}:${i.sha}`).join(" ")}`,
        ...github.args, "-v", `${input}:/input`, "--entrypoint", "bash", cfg.image, "-c", CLONE_SCRIPT], github.env, 15 * 60_000);
    } finally { await endRunToken(cfg, cloneName); }
  } catch (e) { return fail(String(e), "inputs"); }

  // Zustand vor dem Start: Eine zweite Anfrage für einen dieser PRs bewirkt ab jetzt nichts
  for (const i of inputs) {
    writeTriageState(cfg, { repo, pr: i.req.pr, status: "running", login: i.req.login, requestedAt: i.req.at, startedAt: now, sha: i.sha });
    rmSync(triageRequestFile(cfg, repo, i.req.pr), { force: true });
  }
  const run = modelOf(cfg, "triage");
  const name = triageContainerName(repo);
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  const prs = inputs.map((i) => i.req.pr);
  try {
    await docker(["rm", "-f", name]).catch(() => {});
    // Kein GH_TOKEN und kein anderes Geheimnis außer dem Claude-Zugang; Standard-Image, nicht das Projekt-Image
    await docker([
      "run", "-d", "--name", name,
      "--label", "sf.triage=1", "--label", `sf.repo=${repo}`, "--label", `sf.prs=${prs.join(",")}`,
      "--label", `sf.model=${run.model}`, ...(run.effort ? ["--label", `sf.effort=${run.effort}`] : []),
      ...agentLimits(cfg),
      "-e", `REPO=${repo}`, "-e", `MODEL=${run.model}`, ...(run.effort ? ["-e", `EFFORT=${run.effort}`] : []),
      "-e", `FACTORY_LANGUAGE=${language}`, "-e", authVar,
      "-v", `${input}:/input:ro`, "-v", `${work}:/work`,
      "--entrypoint", "/factory/triage.sh", cfg.image,
    ]);
  } catch (e) { return fail(String(e), "start"); }
  log("triage:started", { execution: "legacy", repo, prs, container: name, model: run.model, effort: run.effort ?? null, login: [...new Set(inputs.map((i) => i.req.login))] });
  return true;
}

/** Wertet einen beendeten Triage-Lauf aus: Form prüfen, je gültigem Urteil ein Kommentar, Zustand je PR, Messung. */
export async function finishTriage(cfg: Config, c: TriageContainer, reason?: TriageReason) {
  return legacyEffects(cfg, c.repo, undefined, () => publishTriage(cfg, c, reason));
}

async function publishTriage(cfg: Config, c: TriageContainer, reason?: TriageReason) {
  const work = triageWorkDir(cfg, c.repo);
  let result: any = {};
  const tail = readJobFile(join(work, "claude.jsonl"), 500_000) ?? "";
  try { result = JSON.parse(tail.trim().split("\n").pop() ?? ""); } catch {}
  const resultText = typeof result.result === "string" ? redact(result.result) : "";
  const errTail = redact(readJobFile(join(work, "claude.err"), 1500) ?? "");
  const containerLog = redact((await docker(["logs", "--tail", "40", c.name]).catch(() => "")).slice(-1500));
  const detailOf = () => (resultText || errTail || containerLog).replace(/\s+/g, " ").trim().slice(-300);

  let problem: TriageReason | null = reason ?? null;
  if (!problem && (c.exitCode !== 0 || result.is_error)) problem = { code: "cli", detail: `exit ${c.exitCode}${detailOf() ? `: ${detailOf()}` : ""}` };
  const verdictText = readJobFile(join(work, "verdict.json"), 200_000);
  let parsed: ParsedVerdicts | null = null;
  if (!problem) {
    if (verdictText === null) problem = { code: "no-result", detail: detailOf() || undefined };
    else {
      parsed = parseVerdicts(verdictText, c.prs);
      if ("error" in parsed) problem = { code: "invalid", detail: parsed.error };
    }
  }
  const language = await projectLanguage(c.repo);
  const counts: Record<string, number> = {};
  const outcome: Record<number, string> = {};
  for (const pr of c.prs) {
    const before = readTriageState(cfg, c.repo, pr);
    const base: TriageState = {
      repo: c.repo, pr, status: "failed", login: before?.login ?? "", requestedAt: before?.requestedAt ?? c.startedAt,
      startedAt: before?.startedAt ?? c.startedAt, endedAt: new Date().toISOString(), ...(before?.sha ? { sha: before.sha } : {}),
    };
    if (!before || before.status !== "running" || !isTrusted(currentConfig(cfg), before.login, c.repo)) {
      writeTriageState(cfg, { ...base, reason: { code: "untrusted" } });
      outcome[pr] = "failed:untrusted";
      continue;
    }
    const v = parsed && !("error" in parsed) ? parsed.verdicts.get(pr) : undefined;
    if (problem || !v) {
      const why = problem ?? { code: "invalid" as const, detail: parsed && !("error" in parsed) ? parsed.invalid.get(pr) : undefined };
      writeTriageState(cfg, { ...base, reason: why });
      outcome[pr] = `failed:${why.code}`;
      continue;
    }
    try {
      const url = (await checkedEffects(() => checkRequest(cfg, c.repo, before.login), () =>
        gh(["pr", "comment", String(pr), "-R", c.repo, "--body-file", "-"],
          triageComment(v, base.sha ?? "", base.login, language)))).trim();
      writeTriageState(cfg, { ...base, status: "done", verdict: v, comment: /^https:\/\//.test(url) ? url : null });
      counts[v.verdict] = (counts[v.verdict] ?? 0) + 1;
      outcome[pr] = v.verdict;
    } catch (e) {
      writeTriageState(cfg, { ...base, verdict: v, reason: { code: "comment", detail: redact(String(e)).slice(0, 300) } });
      outcome[pr] = "failed:comment";
    }
  }
  const done = Object.values(counts).reduce((a, b) => a + b, 0);
  const status = done === c.prs.length && c.prs.length ? "done" : done ? "partial" : "failed";
  const model = c.model ?? cfg.model;
  const effort = c.effort ?? null;
  log("triage:finished", { repo: c.repo, prs: c.prs, status, outcome, problem, exitCode: c.exitCode, model, effort,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null });
  // Zusammenfassung (Name ohne Issue-Nummer: das Board liest sie nicht als Lauf eines Issues) und eigene Phase in metrics.jsonl
  try {
    const runsDir = join(cfg.dataDir, "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}__${slugOf(c.repo)}__triage-${c.prs.join("-")}.json`), JSON.stringify({
      repo: c.repo, prs: c.prs, phase: "triage", model, effort, exitCode: c.exitCode, status, problem, outcome,
      result: resultText ? resultText.slice(0, 4000) : null, turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, errTail, containerLog,
    }, null, 2));
  } catch (e) { log("runs:error", { error: String(e) }); }
  const seconds = Math.max(0, Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000));
  appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({
    t: new Date().toISOString(), kind: "triage", phase: "triage", repo: c.repo, prs: c.prs, status, verdicts: counts,
    exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? seconds : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, model, effort,
  }) + "\n");
  rmSync(triageInputDir(cfg, c.repo), { recursive: true, force: true });
  await docker(["rm", "-f", c.name]).catch(() => {});
}

/** Für die Admin-Seite: das Ergebnis, das das Board zu einem Update zeigt (Anfrage wartet, läuft, Urteil, fehlgeschlagen) */
export type TriageView =
  | { status: "queued"; at: string }
  | { status: "running"; at: string | null }
  | { status: "done"; at: string | null; verdict: Verdict; risk: Risk; reason: string; ignore?: string; until?: string; comment: string | null; outdated: boolean }
  | { status: "failed"; at: string | null; reason: TriageReason; outdated: boolean };

export function triageView(cfg: Config, repo: string, pr: number, head: string | null | undefined): TriageView | null {
  if (existsSync(triageRequestFile(cfg, repo, pr))) {
    let r: any = null;
    try { r = JSON.parse(readFileSync(triageRequestFile(cfg, repo, pr), "utf8")); } catch {}
    return { status: "queued", at: typeof r?.at === "string" ? r.at : "" };
  }
  const s = readTriageState(cfg, repo, pr);
  if (!s) return null;
  if (s.status === "running") return { status: "running", at: s.startedAt ?? null };
  const outdated = triageOutdated(s, head);
  if (s.status === "done" && s.verdict) {
    return { status: "done", at: s.endedAt ?? null, verdict: s.verdict.verdict, risk: s.verdict.risk, reason: commentText(s.verdict.reason).slice(0, 600),
      ...(s.verdict.ignore ? { ignore: s.verdict.ignore } : {}), ...(s.verdict.until ? { until: commentText(s.verdict.until).slice(0, 300) } : {}),
      comment: s.comment ?? null, outdated };
  }
  return { status: "failed", at: s.endedAt ?? null, reason: { code: s.reason?.code ?? "no-result", ...(s.reason?.detail ? { detail: commentText(s.reason.detail).slice(0, 300) } : {}) }, outdated };
}
