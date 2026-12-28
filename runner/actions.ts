// Software Factory – Runner: Aktionen vom Board der Admin-Seite (#48)
//
// Ein Login, dem der Runner vertraut, kann auf dem Board antworten, eine Änderung am PR im Review wünschen, einen
// fehlgeschlagenen Lauf mit Hinweis neu versuchen lassen, ein Incident an die Factory übergeben (Label `factory`), eine
// Voraussetzung einer Plattform-Spec bestätigen und eine Spec übergeben (Issue wie /to-factory). Ablauf:
//   1. Die Admin-Seite prüft Login, Origin, CSRF-Token und dass das Board den Eintrag gerade zeigt, und legt eine Anfrage
//      ab: <dataDir>/actions/requests/<id>.json. Die id ist ein Hash über den Inhalt (requestId): dieselbe Anfrage zweimal
//      ist dieselbe Datei. Mehr tut die Seite nicht; sie schreibt nie selbst nach GitHub.
//   2. Der Runner führt sie beim nächsten Durchlauf aus (boardActions, vor den Issues) und prüft alles noch einmal:
//      Repo beobachtet, Login vertraut, Inhalt passt zur id, und der Zustand, den das Board zeigte (Status und der
//      Kommentar der Factory, auf den die Aktion antwortet), gilt noch. Sonst tut er nichts und hält den Grund fest.
//   3. Er schreibt mit seinem eigenen gh: Kommentare mit dem Board-Marker vorn (issues.ts → boardMarker) und einer letzten
//      Zeile, die den Absender nennt; das Label `factory` für ein Incident; das Issue einer Spec. Text aus der Anfrage geht
//      nur über die Standardeingabe an gh, nie in einen Befehl, und nie mit HTML-Kommentaren (also nie mit Markern).
//   4. Das Ergebnis je Eintrag steht in <dataDir>/actions/state/<owner>__<name>__<eintrag>.json; das Board zeigt es.
// Mergen, Deploys freigeben, Issues schließen und Specs ändern gibt es hier nicht.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, Issue } from "./config.ts";
import { log, gh } from "./shell.ts";
import { redact } from "./jobfiles.ts";
import { texts, projectLanguage } from "./language.ts";
import { legacyEffects, legacyGate } from "./agent-gate.ts";
import { handoverHeld, handoverSpecHeld } from "./handover-store.ts";
import { GITHUB_LOGIN, REQUEST_ID, boardComment, boardMarker, findPr, getState, isTrusted, lastFactoryComment, setState, stageOf } from "./issues.ts";
import { OPTION_LETTERS, questionOptions } from "./report.ts";
import { parseIndex, specPath, titleHasId, type IndexRow } from "./feature-index.ts";

// ---------- Formate ----------

export const BOARD_ACTIONS = ["answer", "change", "retry", "incident", "confirm", "handover", "release"] as const;
export type BoardAction = (typeof BOARD_ACTIONS)[number];
/** Status, in dem das Issue sein muss, damit eine Aktion mit Kommentar gilt */
export const ACTION_STATUS: Record<"answer" | "change" | "retry" | "confirm", string> = { answer: "question", change: "review", retry: "failed", confirm: "question" };
/** Labels eines Incidents, das der Mensch an die Factory übergeben kann (wie das Board) */
export const INCIDENT_LABELS = ["incident", "deploy-failed"];
/** Längster Text einer Antwort, eines Änderungswunschs oder eines Hinweises */
export const MAX_TEXT = 2000;
/** Längster Text einer Voraussetzung (wie das Board sie zeigt) */
export const MAX_ITEM = 300;
export const SPEC_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const STATUS = /^[a-z]{1,20}$/;
const HOLD = /^[a-z][a-z_]{0,79}$/;
const COMMENT_URL = /^https:\/\/[^\s]{1,500}$/;

/** Anfrage der Admin-Seite. Welche Felder gelten, hängt von der Aktion ab (parseRequest). */
export type ActionRequest = {
  id: string; repo: string; action: BoardAction; login: string; at: string;
  /** Alle außer handover: das Issue (bei confirm das wartende Factory-Issue der Spec) */
  issue?: number;
  /** confirm, handover: die Feature-ID der Spec, z. B. PROJ-4 */
  spec?: string;
  /** confirm: der Text der Voraussetzung */
  item?: string;
  /** answer, change, retry, confirm, release: Status, den das Board zeigte */
  status?: string;
  /** release: Grund, aus dem ein Umzug das Issue angehalten hat (restoreHold), wie das Board ihn zeigte */
  hold?: string;
  /** answer, change, retry, confirm: URL des Kommentars der Factory, auf den die Aktion antwortet */
  comment?: string;
  /** answer: Buchstabe der gewählten Option */
  option?: string;
  /** answer (Notiz oder freier Text), change (der Wunsch), retry (Hinweis, optional) */
  text?: string;
};
export type RequestContent = Omit<ActionRequest, "id" | "login" | "at">;

/** Kennung einer Anfrage: Hash über den Inhalt ohne Login und Zeit. Dieselbe Anfrage zweimal ergibt dieselbe Kennung. */
export function requestId(r: RequestContent): string {
  const canon = [r.repo, r.action, r.issue ?? "", r.spec ?? "", r.item ?? "", r.status ?? "", r.comment ?? "", r.option ?? "", r.text ?? "",
    ...(r.hold ? [r.hold] : [])];
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex").slice(0, 16);
}

/**
 * Text von der Seite für einen Kommentar: einheitliche Zeilenenden, keine HTML-Kommentare (also keine Marker, auch nicht
 * aus Bruchstücken), ohne Zugangsdaten, begrenzt. Zweimal angewandt ändert sich nichts mehr.
 */
export function cleanText(s: unknown, max = MAX_TEXT): string {
  if (typeof s !== "string") return "";
  let t = s.replace(/\r\n?/g, "\n");
  while (/<!--|-->/.test(t)) t = t.replace(/<!--|-->/g, "");
  return redact(t).trim().slice(0, max).trim();
}

/** Format the visible choice and optional note identically on both surfaces. */
export function answerChoice(letter: string, option: string, text: string) {
  return `**${letter}** – ${cleanText(option, 300).replace(/\s+/g, " ")}${text ? `\n\n${text}` : ""}`;
}

/** Eintrag des Boards, zu dem eine Anfrage gehört (Name der Ergebnis-Datei) */
export function itemKey(r: Pick<ActionRequest, "action" | "issue" | "spec" | "item">): string {
  if (r.action === "handover") return `spec-${r.spec}`;
  if (r.action === "confirm") return `todo-${r.spec}-${createHash("sha256").update(r.item ?? "").digest("hex").slice(0, 8)}`;
  return `issue-${r.issue}`;
}
/** Zustand, den das Board beim Absenden zeigte: Kommentar der Factory, sonst Issue bzw. Spec */
export const tokenOf = (r: Pick<ActionRequest, "action" | "issue" | "spec" | "comment" | "hold">) =>
  r.comment ?? r.hold ?? (r.action === "incident" ? `issue-${r.issue}` : `spec-${r.spec}`);

const slugOf = (repo: string) => repo.replace("/", "__");
export const actionsDir = (cfg: Config) => join(cfg.dataDir, "actions");
export const actionRequestDir = (cfg: Config) => join(actionsDir(cfg), "requests");
export const actionStateDir = (cfg: Config) => join(actionsDir(cfg), "state");
export const actionRequestFile = (cfg: Config, id: string) => join(actionRequestDir(cfg), `${id}.json`);
export const actionResultFile = (cfg: Config, repo: string, key: string) => join(actionStateDir(cfg), `${slugOf(repo)}__${key}.json`);

/** Prüft eine Anfrage aus dem Datenordner. Ungültig: null (falsche Felder, fehlende Pflichtfelder, Inhalt passt nicht zur id). */
export function parseRequest(raw: any): ActionRequest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { id, repo, action } = raw;
  if (typeof id !== "string" || !REQUEST_ID.test(id) || typeof repo !== "string" || !REPO_NAME.test(repo) || !BOARD_ACTIONS.includes(action)) return null;
  const r: ActionRequest = { id, repo, action, login: typeof raw.login === "string" ? raw.login : "", at: typeof raw.at === "string" ? raw.at : "" };
  if (raw.issue !== undefined) { if (!Number.isSafeInteger(raw.issue) || raw.issue <= 0) return null; r.issue = raw.issue; }
  if (raw.spec !== undefined) { if (typeof raw.spec !== "string" || !SPEC_ID.test(raw.spec)) return null; r.spec = raw.spec; }
  if (raw.item !== undefined) { if (typeof raw.item !== "string" || !raw.item.trim() || raw.item.length > MAX_ITEM) return null; r.item = raw.item; }
  if (raw.status !== undefined) { if (typeof raw.status !== "string" || !STATUS.test(raw.status)) return null; r.status = raw.status; }
  if (raw.hold !== undefined) { if (typeof raw.hold !== "string" || !HOLD.test(raw.hold)) return null; r.hold = raw.hold; }
  if (raw.comment !== undefined) { if (typeof raw.comment !== "string" || !COMMENT_URL.test(raw.comment)) return null; r.comment = raw.comment; }
  if (raw.option !== undefined) { if (!OPTION_LETTERS.includes(raw.option)) return null; r.option = raw.option; }
  if (raw.text !== undefined) { if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > MAX_TEXT) return null; r.text = raw.text; }
  const need: Record<BoardAction, (keyof ActionRequest)[]> = {
    answer: ["issue", "status", "comment"], change: ["issue", "status", "comment", "text"], retry: ["issue", "status", "comment"],
    incident: ["issue"], confirm: ["issue", "status", "comment", "spec", "item"], handover: ["spec"],
    release: ["issue", "status", "hold"],
  };
  if (need[action as BoardAction].some((k) => r[k] === undefined)) return null;
  if (action === "answer" && !r.option && !r.text) return null;
  const allowed = new Set<string>(["id", "repo", "action", "login", "at", ...need[action as BoardAction],
    ...(action === "answer" ? ["option", "text"] : action === "retry" ? ["text"] : [])]);
  if (Object.keys(raw).some((k) => !allowed.has(k))) return null;
  return requestId(r) === id ? r : null;
}

/** Anfragen im Datenordner, älteste zuerst; ungültige mit `request: null` (der Runner entfernt sie) */
export function readActionRequests(cfg: Config): { file: string; request: ActionRequest | null }[] {
  let names: string[] = [];
  try { names = readdirSync(actionRequestDir(cfg)); } catch { return []; }
  const out: { file: string; request: ActionRequest | null }[] = [];
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    const file = join(actionRequestDir(cfg), f);
    let r: ActionRequest | null = null;
    try { r = parseRequest(JSON.parse(readFileSync(file, "utf8"))); } catch {}
    out.push({ file, request: r && `${r.id}.json` === f ? r : null });
  }
  return out.sort((a, b) => (a.request?.at ?? "").localeCompare(b.request?.at ?? ""));
}

/** Warum eine Aktion nichts bewirkt hat (das Board zeigt den Code in der Factory-Sprache und `detail` dahinter) */
export type ActionReasonCode =
  | "held" | "not-watched" | "untrusted" | "closed" | "stale" | "no-pr" | "options" | "already" | "not-planned" | "no-spec" | "error";
export type ActionResult = {
  id: string; repo: string; action: BoardAction; key: string; login: string; requestedAt: string; endedAt: string;
  status: "done" | "refused" | "failed";
  /** Zustand, den das Board beim Absenden zeigte (tokenOf) */
  token: string;
  /** Der Kommentar, das Issue oder das neue Issue */
  url?: string;
  reason?: { code: ActionReasonCode; detail?: string };
};

export function readActionResult(cfg: Config, repo: string, key: string): ActionResult | null {
  try { return JSON.parse(readFileSync(actionResultFile(cfg, repo, key), "utf8")); } catch { return null; }
}

// ---------- Ausführen ----------

type Outcome = { status: ActionResult["status"]; url?: string; reason?: ActionResult["reason"] };
const done = (url?: string): Outcome => ({ status: "done", ...(url && /^https:\/\//.test(url) ? { url } : {}) });
const refuse = (code: ActionReasonCode, detail?: string, url?: string): Outcome =>
  ({ status: "refused", reason: { code, ...(detail ? { detail: cleanText(detail, 200) } : {}) }, ...(url && /^https:\/\//.test(url) ? { url } : {}) });

type ViewedIssue = Issue & { state: string };
const viewIssue = async (repo: string, n: number): Promise<ViewedIssue> =>
  JSON.parse(await gh(["issue", "view", String(n), "-R", repo, "--json", "number,title,body,url,state,labels,comments"]));

/** Datei eines Repos auf dem Standard-Branch als Text; fehlt sie: null */
async function rawFile(repo: string, path: string): Promise<string | null> {
  try { return await gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${repo}/contents/${path}`]); }
  catch (e) { if (/not found|404/i.test(String(e))) return null; throw e; }
}

/**
 * Führt alle Anfragen aus (aufgerufen im Durchlauf vor den Issues, damit eine Antwort im selben Durchlauf weiterführt).
 * Jede Anfrage endet mit einem Ergebnis und wird entfernt, auch bei einem Fehler: Der Mensch sieht ihn auf dem Board.
 */
export async function boardActions(cfg: Config) {
  for (const { file, request: r } of readActionRequests(cfg)) {
    if (!r) {
      rmSync(file, { force: true });
      log("board:invalid", { file: file.split(/[\\/]/).pop() });
      continue;
    }
    let o: Outcome;
    try {
      o = legacyGate(cfg, r.repo).allowed && (r.issue === undefined || !handoverHeld(cfg, r.repo, r.issue))
        ? await legacyEffects(cfg, r.repo, undefined, () => execute(cfg, r), r.issue) : refuse("held");
    }
    catch (e) { o = { status: "failed", reason: { code: "error", detail: cleanText(String(e), 300) } }; }
    const result: ActionResult = {
      id: r.id, repo: r.repo, action: r.action, key: itemKey(r), login: r.login, requestedAt: r.at, endedAt: new Date().toISOString(),
      status: o.status, token: tokenOf(r), ...(o.url ? { url: o.url } : {}), ...(o.reason ? { reason: o.reason } : {}),
    };
    try {
      mkdirSync(actionStateDir(cfg), { recursive: true });
      writeFileSync(actionResultFile(cfg, r.repo, result.key), JSON.stringify(result));
    } catch (e) { log("board:error", { error: String(e) }); }
    rmSync(file, { force: true });
    // Eine Zeile je Aktion, ohne den Text
    log("board:action", { login: r.login, action: r.action, repo: r.repo, target: r.issue ? `#${r.issue}` : r.spec, ...(r.hold ? { hold: r.hold } : {}),
      result: o.status, ...(o.reason ? { reason: o.reason.code } : {}), ...(o.url ? { url: o.url } : {}) });
  }
}

async function execute(cfg: Config, r: ActionRequest): Promise<Outcome> {
  if (!cfg.repos.includes(r.repo)) return refuse("not-watched");
  if (!GITHUB_LOGIN.test(r.login) || !isTrusted(cfg, r.login, r.repo)) return refuse("untrusted", r.login || "?");
  if (r.action === "release") return release(cfg, r);
  const language = await projectLanguage(r.repo);
  if (r.action === "handover") return handover(cfg, r, language);
  if (r.action === "incident") return handToFactory(cfg, r);
  return commentAction(cfg, r, language);
}

/** Antwort, Änderungswunsch, neuer Versuch, bestätigte Voraussetzung: ein Kommentar im Issue, wenn sein Zustand noch gilt */
async function commentAction(cfg: Config, r: ActionRequest, language: string): Promise<Outcome> {
  const t = texts(language);
  const issue = await viewIssue(r.repo, r.issue!);
  if (issue.state !== "OPEN") return refuse("closed");
  // Dieselbe Anfrage schon ausgeführt (der Kommentar trägt ihre Kennung): nur ein Kommentar
  const sent = issue.comments.find((c) => boardComment(c, cfg, r.repo)?.id === r.id);
  if (sent) return done(sent.url);
  const status = stageOf(issue) ?? "";
  const expected = ACTION_STATUS[r.action as keyof typeof ACTION_STATUS];
  if (!issue.labels.some((l) => l.name === cfg.label) || status !== expected || status !== r.status) return refuse("stale", status || "-");
  if (lastFactoryComment(issue, cfg, r.repo)?.url !== r.comment) return refuse("stale", status);
  if (r.action === "confirm" && !titleHasId(issue.title, r.spec!)) return refuse("stale", r.spec);
  if (r.action === "change" && !(await findPr(r.repo, issue.number, "open"))) return refuse("no-pr");
  const text = cleanText(r.text ?? "");
  let content: string;
  if (r.action === "answer" && r.option) {
    // Der Buchstabe vorn wie eine Antwort auf GitHub (report.ts → chosenLetter), dazu der Text der Option zum Lesen
    const q = questionOptions(cfg, r.repo, issue.number);
    const i = OPTION_LETTERS.indexOf(r.option as (typeof OPTION_LETTERS)[number]);
    if (!q || i < 0 || i >= q.options.length) return refuse("options");
    content = answerChoice(r.option, q.options[i], text);
  } else if (r.action === "confirm") {
    content = t.boardConfirmed(cleanText(r.item, MAX_ITEM).replace(/\s+/g, " "));
  } else if (r.action === "retry") {
    content = text || t.boardRetry;
  } else {
    content = text;
  }
  if (!content) return refuse("stale", "empty");
  const body = `${boardMarker(r.login, r.id)}\n${content}\n\n${t.boardSentBy(r.login)}`;
  const url = (await gh(["issue", "comment", String(issue.number), "-R", r.repo, "--body-file", "-"], body)).trim();
  return done(url || issue.url);
}

/**
 * Angehaltenes Issue nach einem Umzug freigeben (#126): Nur der Halt fällt weg, alles andere bleibt. Danach behandelt der
 * Runner das Issue noch im selben Durchlauf nach seinem Status, wie nach einem Neustart.
 */
async function release(cfg: Config, r: ActionRequest): Promise<Outcome> {
  const issue = await viewIssue(r.repo, r.issue!);
  if (issue.state !== "OPEN") return refuse("closed");
  const status = stageOf(issue) ?? "";
  const { restoreHold, ...rest } = getState(cfg, r.repo, issue.number);
  if (!restoreHold) return refuse("already", undefined, issue.url);
  if (!issue.labels.some((l) => l.name === cfg.label) || status !== r.status || restoreHold !== r.hold) return refuse("stale", status || "-");
  setState(cfg, r.repo, issue.number, rest);
  return done(issue.url);
}

/** Incident an die Factory: das Label `factory` setzen (die Entscheidung des Menschen, die sonst auf GitHub fällt) */
async function handToFactory(cfg: Config, r: ActionRequest): Promise<Outcome> {
  const issue = await viewIssue(r.repo, r.issue!);
  if (issue.state !== "OPEN") return refuse("closed");
  const names = issue.labels.map((l) => l.name);
  if (names.includes(cfg.label)) return refuse("already", undefined, issue.url);
  if (!names.some((n) => INCIDENT_LABELS.includes(n))) return refuse("stale", names.join(", ") || "-");
  await gh(["issue", "edit", String(issue.number), "-R", r.repo, "--add-label", cfg.label]);
  return done(issue.url);
}

/** Abschnitt einer Spec unter einer Überschrift zweiter Ebene bis zur nächsten */
function section(spec: string, heading: RegExp): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of spec.split(/\r?\n/)) {
    if (/^#{1,2}\s/.test(line)) { inside = heading.test(line.trim()); continue; }
    if (inside) out.push(line);
  }
  return out;
}
/** Eine Zeile aus der Spec: HTML-Kommentare der Vorlage ganz entfernt */
const oneLine = (s: string, max: number) => cleanText(s.replace(/<!--[\s\S]*?-->/g, ""), 2 * max).replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Das Issue, das "Übergeben" anlegt: Titel, Text und Label wie bei /to-factory (local-skills/to-factory/SKILL.md, Schritt 5):
 * erste Zeile `Spec: …`, ein Satz aus den User Stories, die Akzeptanzkriterien kurz, der Satz zum Vertrag. Abhängigkeiten
 * nennt es nicht (die lokale Vorprüfung entfällt; die Prüfung der Factory findet sie). Die letzte Zeile nennt den Absender.
 */
export function handoverIssue(id: string, row: Pick<IndexRow, "name" | "folder">, spec: string, language: string, login: string): { title: string; body: string } {
  const t = texts(language).handover;
  const h1 = spec.match(/^#\s+(.+?)\s*$/m)?.[1] ?? "";
  const name = oneLine(h1.toLowerCase().startsWith(id.toLowerCase()) ? h1.slice(id.length).replace(/^\s*[:–—-]\s*/, "") : h1, 150) || oneLine(row.name, 150);
  const title = name ? `${id}: ${name}` : id;
  const story = section(spec, /^##\s+user stories\b/i).map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1]).find(Boolean);
  const criteria = section(spec, /^##\s+(acceptance criteria|akzeptanzkriterien)\b/i)
    .map((l) => l.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?([A-Z]{2,3}-\d+)\s*:\s*(.+)$/))
    .filter((m): m is RegExpMatchArray => !!m).slice(0, 40)
    .map((m) => `- ${m[1]}: ${oneLine(m[2], 140)}`);
  const body = [
    `Spec: ${row.folder}`, "",
    ...(story ? [oneLine(story, 300), ""] : []),
    ...(criteria.length ? [`**${t.criteria}:**`, ...criteria, ""] : []),
    t.contract, "", t.by(login),
  ].join("\n");
  return { title, body };
}

/** Spec übergeben: Issue mit Spec-Zeile und Label `factory`, wenn die Spec noch Planned ist und es kein Issue für sie gibt */
async function handover(cfg: Config, r: ActionRequest, language: string): Promise<Outcome> {
  const index = await rawFile(r.repo, "features/INDEX.md");
  const row = index === null ? undefined : parseIndex(index).find((x) => x.id === r.spec);
  if (!row || row.status.toLowerCase() !== "planned") return refuse("not-planned", row?.status || "-");
  const folder = row.folder && specPath(row.folder);
  if (!folder) return refuse("no-spec", r.spec);
  // Schon übergeben (offen oder geschlossen): kein zweites Issue. Die Liste, nicht die Suche: sie kennt neue Issues sofort.
  const existing: { number: number; title: string; url: string }[] = JSON.parse(await gh(["issue", "list", "-R", r.repo, "--label", cfg.label,
    "--state", "all", "--limit", "500", "--json", "number,title,url"]) || "[]");
  const dup = existing.find((i) => titleHasId(String(i.title ?? ""), r.spec!));
  if (dup) return refuse("already", `#${dup.number}`, dup.url);
  const spec = await rawFile(r.repo, folder);
  if (spec === null) return refuse("no-spec", folder);
  const { title, body } = handoverIssue(r.spec!, { name: row.name, folder }, spec, language, r.login);
  if (handoverSpecHeld(cfg, r.repo, folder)) return refuse("held");
  const url = (await gh(["issue", "create", "-R", r.repo, "--title", title, "--label", cfg.label, "--body-file", "-"], body)).trim();
  return done(url);
}

// ---------- Für das Board ----------

/** Was das Board an einem Eintrag zeigt: gesendet (wartet auf den Runner), ausgeführt, abgewiesen oder fehlgeschlagen */
export type ActionView =
  | { status: "queued"; action: BoardAction; at: string }
  | { status: "done" | "refused" | "failed"; action: BoardAction; at: string; login: string; url?: string; reason?: ActionResult["reason"] };

/** Wie lange ein Ergebnis am Eintrag steht: ausgeführt, solange der Eintrag denselben Zustand zeigt; Abweisungen 1 h */
export const SHOW_DONE_MS = 24 * 3600_000;
export const SHOW_REFUSED_MS = 3600_000;
/** Ergebnisse von Einträgen, die das Board nicht mehr zeigt, stehen so lange unter der Karte */
export const SHOW_GONE_MS = 15 * 60_000;

export function pendingActions(cfg: Config): Map<string, ActionRequest> {
  const out = new Map<string, ActionRequest>();
  for (const { request } of readActionRequests(cfg)) if (request) out.set(`${request.repo}|${itemKey(request)}`, request);
  return out;
}

export function actionResults(cfg: Config, repo: string): ActionResult[] {
  let names: string[] = [];
  try { names = readdirSync(actionStateDir(cfg)); } catch { return []; }
  const prefix = `${slugOf(repo)}__`;
  const out: ActionResult[] = [];
  for (const f of names) {
    if (!f.startsWith(prefix) || !f.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(actionStateDir(cfg), f), "utf8"));
      if (r && r.repo === repo && typeof r.key === "string" && BOARD_ACTIONS.includes(r.action)) out.push(r);
    } catch {}
  }
  return out;
}

export function viewOf(r: ActionResult): ActionView {
  return {
    status: r.status, action: r.action, at: r.endedAt, login: r.login, ...(r.url && /^https:\/\//.test(r.url) ? { url: r.url } : {}),
    ...(r.reason ? { reason: { code: r.reason.code, ...(r.reason.detail ? { detail: cleanText(r.reason.detail, 200) } : {}) } } : {}),
  };
}

/** Stand am Eintrag `key` mit dem Zustand `token`, den das Board gerade zeigt; null: nichts zu zeigen */
export function actionView(pending: Map<string, ActionRequest>, results: ActionResult[], repo: string, key: string, token: string | null, now = Date.now()): ActionView | null {
  const p = pending.get(`${repo}|${key}`);
  if (p) return { status: "queued", action: p.action, at: p.at };
  const r = results.find((x) => x.key === key);
  if (!r) return null;
  const age = now - Date.parse(r.endedAt);
  if (r.status === "done") return r.token === token && age < SHOW_DONE_MS ? viewOf(r) : null;
  return age < SHOW_REFUSED_MS ? viewOf(r) : null;
}
