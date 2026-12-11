// Software Factory – Runner: Statuswechsel je Issue (events.jsonl)

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { log } from "./shell.ts";

// ---------- Statuswechsel (Zeitleiste und Statistik der Admin-Seite, factory-stats) ----------
// Eine Zeile je Wechsel in events.jsonl: {"t","repo","issue","from","to"}, bei "waiting" mit "needs" (Issue-Nummern).
// Erfasst, wo der Runner das Label setzt, und beim Durchlauf, wenn ein anderer (der Agent über factory-report, ein
// Mensch) es geändert hat. Der zuletzt bekannte Status je Issue kommt nach einem Neustart aus der Datei: kein Wechsel,
// keine Zeile. Ein Issue ohne bekannten Status (älter als diese Datei) bekommt erst beim nächsten echten Wechsel eine Zeile.

// Seit #86 mit "attempt", wenn der Wechsel zu einem Versuch gehört (vom Runner beim Start oder Auswerten gesetzt, oder während
// eines Laufs beobachtet). Zeilen ohne "attempt" bleiben gültig.
export type StatusEvent = { t: string; repo: string; issue: number; from: string | null; to: string; needs?: number[]; attempt?: string };
export const eventsFile = (cfg: Config) => join(cfg.dataDir, "events.jsonl");
const knownStatus = new Map<string, Map<string, string>>(); // Datenordner → "repo#issue" → Status
/** Für Tests: Wirkung eines Neustarts (bekannte Status neu aus der Datei lesen) */
export const forgetKnownStatus = () => knownStatus.clear();

function statusMap(cfg: Config): Map<string, string> {
  let m = knownStatus.get(cfg.dataDir);
  if (m) return m;
  m = new Map();
  let text = "";
  try { text = readFileSync(eventsFile(cfg), "utf8"); } catch {}
  for (const line of text.split("\n")) {
    try { const e = JSON.parse(line); if (e?.repo && e.issue && e.to) m.set(`${e.repo}#${e.issue}`, String(e.to)); } catch {}
  }
  knownStatus.set(cfg.dataDir, m);
  return m;
}

/**
 * Status eines Issues festhalten. `before`: Status laut Label unmittelbar vor dem Setzen (null: keiner); fehlt er, ist
 * das eine Beobachtung beim Durchlauf. Schreibt nur bei einem Wechsel gegenüber dem zuletzt bekannten Status.
 */
export function recordStatus(cfg: Config, repo: string, issue: number, to: string, opts: { before?: string | null; needs?: number[]; attempt?: string } = {}) {
  try {
    const known = statusMap(cfg);
    const key = `${repo}#${issue}`;
    const append = (from: string | null, status: string, needs?: number[]) => {
      const e: StatusEvent = { t: new Date().toISOString(), repo, issue, from, to: status, ...(needs?.length ? { needs } : {}),
        ...(opts.attempt ? { attempt: opts.attempt } : {}) };
      mkdirSync(cfg.dataDir, { recursive: true });
      appendFileSync(eventsFile(cfg), JSON.stringify(e) + "\n");
      known.set(key, status);
    };
    let last = known.get(key);
    // Label inzwischen von anderen geändert und noch nicht beobachtet: diesen Wechsel zuerst
    if (opts.before && last !== undefined && last !== opts.before) { append(last, opts.before); last = opts.before; }
    if (last === undefined && opts.before === undefined) { known.set(key, to); return; } // nur merken, Wechsel unbekannt
    const from = last ?? opts.before ?? null;
    if (from === to) return;
    append(from, to, to === "waiting" ? opts.needs : undefined);
  } catch (e) {
    log("events:error", { repo, issue, error: String(e) });
  }
}
