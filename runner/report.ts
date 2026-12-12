// Software Factory – Runner: Strukturierte Felder der Meldungen (#46) und Antworten mit einem Buchstaben
//
// factory-report schreibt neben der Zusammenfassung Felder in status.json: Optionen einer Rückfrage und die empfohlene,
// die Einschätzung eines Baus oder einer Abnahme (sicher / genau prüfen) mit Grund, erfüllte und alle Kriterien, Annahmen
// und die Namen neuer Secrets. Der Runner prüft sie, entfernt Zugangsdaten (redact) und kopiert sie in die
// Lauf-Zusammenfassung unter runs/, aus der das Board liest (admin/board.ts → reportFields). Antwortet ein Mensch auf eine
// Rückfrage mit Optionen nur mit einem Buchstaben, nennt der Auftrag des nächsten Laufs den Text dieser Option.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Config, Issue } from "./config.ts";
import { redact } from "./jobfiles.ts";
import { humanCommentsSinceFactory } from "./issues.ts";

/** Name eines Secrets: nur Name, nie ein Wert (dasselbe Muster wie in factory-report) */
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;
export const OPTION_LETTERS = ["A", "B", "C", "D"] as const;
export const MAX_OPTIONS = OPTION_LETTERS.length;

/** Die Felder von #46, wie sie oben in der Lauf-Zusammenfassung stehen */
export type ReportData = {
  options?: string[]; recommend?: number;
  assessment?: "safe" | "careful"; assessmentReason?: string;
  criteria?: { passed: number; total: number }; assumptions?: string[]; secrets?: string[];
};

const oneLine = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? redact(v).replace(/\s+/g, " ").trim().slice(0, max) : null;
const lines = (v: unknown, max: number, count: number): string[] =>
  Array.isArray(v) ? v.map((x) => oneLine(x, max)).filter((x): x is string => !!x).slice(0, count) : [];

/**
 * Die Felder von #46 aus status.json, geprüft und ohne Zugangsdaten. Was fehlt oder nicht passt, bleibt weg: Meldungen in
 * der alten Form ergeben ein leeres Objekt, und das Board fällt auf den freien Text zurück.
 */
export function reportData(status: any): ReportData {
  const s = status && typeof status === "object" ? status : {};
  const out: ReportData = {};
  const options = lines(s.options, 300, MAX_OPTIONS);
  if (options.length >= 2) {
    out.options = options;
    if (Number.isInteger(s.recommend) && s.recommend >= 1 && s.recommend <= options.length) out.recommend = s.recommend;
  }
  if (s.assessment === "safe" || s.assessment === "careful") {
    out.assessment = s.assessment;
    const reason = oneLine(s.assessmentReason, 600);
    if (reason) out.assessmentReason = reason;
  }
  const c = s.criteria;
  if (c && typeof c === "object" && Number.isInteger(c.passed) && Number.isInteger(c.total) && c.total >= 1 && c.passed >= 0 && c.passed <= c.total) {
    out.criteria = { passed: c.passed, total: c.total };
  }
  const assumptions = lines(s.assumptions, 500, 20);
  if (assumptions.length) out.assumptions = assumptions;
  const secrets = Array.isArray(s.secrets) ? s.secrets.filter((x: unknown) => typeof x === "string" && SECRET_NAME.test(x)) : [];
  if (secrets.length) out.secrets = [...new Set<string>(secrets)];
  return out;
}

/** Alle Texte eines JSON-Werts ohne Zugangsdaten (Kopie von status.json in der Lauf-Zusammenfassung) */
export function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redact(v) as T;
  if (Array.isArray(v)) return v.map(redactDeep) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)])) as T;
  return v;
}

// ---------- Antwort mit einem Buchstaben ----------

/** Text eines Kommentars ohne HTML-Kommentare (Marker) */
export const commentText = (body: string) => body.replace(/<!--[\s\S]*?-->/g, "").trim();

/**
 * Wählt der Kommentar eine Option? Ja, wenn er mit dem Buchstaben beginnt und danach nichts, ein Zeilenende oder ein
 * Satzzeichen folgt: "B", "B.", "**B**", "(B)", "B: weil …", "B – mit Notiz", "B" und darunter eine Notiz, "Option b".
 * Ein Wort, das mit dem Buchstaben anfängt ("A better idea", "Bitte …"), wählt nichts. Rückgabe: Index der Option oder null.
 */
export function chosenLetter(body: string, count: number): number | null {
  const text = commentText(body);
  const m = text.match(/^(?:\*\*|__)\(?([A-Da-d])\)?(?:\*\*|__)(?=$|\s|[.:;,!\-–—])/)   // **B**, __B__
    ?? text.match(/^\(([A-Da-d])\)(?=$|\s|[.:;,!\-–—])/)                                     // (B)
    ?? text.match(/^([A-D])[ \t]*(?=$|\r?\n|[.:;,!)\-–—])/)                                   // B, B., B) …, B: …, B – …
    ?? text.match(/^(?:option|variante)\s+\(?([a-d])\)?(?=$|\s|[.:;,!)\-–—])/i)             // Option B, Variante c
    ?? text.match(/^([a-d])[.!)]?$/);                                                         // b allein
  if (!m) return null;
  const i = m[1].toUpperCase().charCodeAt(0) - 65;
  return i >= 0 && i < count ? i : null;
}

const RUN_FILE = /^(.+?)__(.+)__(\d+)__([a-z]+)\.json$/;

/**
 * Optionen der Rückfrage, auf die ein Issue wartet: aus der neuesten Lauf-Zusammenfassung des Issues, wenn dieser Lauf
 * mit der Rückfrage endete. Hat der Runner selbst gefragt (z. B. eine Abhängigkeit fehlt), gibt es keine: null.
 */
export function questionOptions(cfg: Config, repo: string, n: number): { options: string[]; recommend?: number } | null {
  const dir = join(cfg.dataDir, "runs");
  let files: string[] = [];
  try { files = readdirSync(dir); } catch { return null; }
  const slug = repo.replace("/", "__");
  const newest = files.filter((f) => { const m = f.match(RUN_FILE); return !!m && m[2] === slug && Number(m[3]) === n; }).sort().pop();
  if (!newest) return null;
  try {
    const path = join(dir, newest);
    if (statSync(path).size > 1_000_000) return null;
    const run = JSON.parse(readFileSync(path, "utf8"));
    if (run?.status !== "question") return null;
    const data = reportData(run.reported ?? {});
    const top = reportData(run);
    const options = top.options ?? data.options;
    if (!options) return null;
    const recommend = top.options ? top.recommend : data.recommend;
    return { options, ...(recommend ? { recommend } : {}) };
  } catch { return null; }
}

export type ChosenOption = { letter: string; text: string; recommended: boolean };

/** Hat der Mensch (berechtigt, seit der letzten Meldung der Factory) mit einem Buchstaben geantwortet? Der neueste zählt. */
export function chosenOption(cfg: Config, repo: string, issue: Issue): ChosenOption | null {
  const q = questionOptions(cfg, repo, issue.number);
  if (!q) return null;
  for (const c of humanCommentsSinceFactory(cfg, issue, repo).reverse()) {
    const i = chosenLetter(c.body, q.options.length);
    if (i !== null) return { letter: OPTION_LETTERS[i], text: q.options[i], recommended: q.recommend === i + 1 };
  }
  return null;
}

/** Zeile für den Auftrag des nächsten Laufs (englisch, wie alle Anweisungen an den Agent) */
export const answerLine = (o: ChosenOption) =>
  `Answer to the question: the human chose option ${o.letter}, "${o.text}"${o.recommended ? " (the option you recommended)" : ""}. ` +
  `A note in the same comment is binding too (see the latest comments).`;
