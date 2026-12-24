// Software Factory – Runner: Nutzungslimit von Claude Code (Sperre limit.json, Fortsetzen)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { log } from "./shell.ts";

// ---------- Nutzungslimit von Claude Code ----------
// Übernommen aus dem Fork AndrewSteel/software-factory (Commit e16739e), angepasst.

/** So oft setzt die Factory einen Lauf nach dem Nutzungslimit fort, danach entscheidet der Mensch. */
export const MAX_RESUMES = 5;
const RESUME_BUFFER_MS = 5 * 60_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Ortszeit in Zeitzone `tz` → UTC-Millisekunden. Unbekannte Zeitzone: als UTC gelesen. */
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo, d, h, mi);
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
    const asZoned = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
    return guess - (asZoned - guess);
  } catch { return guess; }
}

/** Heutiges Datum in Zeitzone `tz`. */
function todayIn(now: Date, tz: string): [number, number, number] {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(now).map((x) => [x.type, x.value]));
    return [+p.year, +p.month - 1, +p.day];
  } catch { return [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()]; }
}

/**
 * Erkennt in der letzten Ausgabe von Claude Code ein Nutzungs- oder Ausgabenlimit, z. B.
 * "You've hit your 5-hour limit · resets 1:40am (UTC)" oder
 * "You've hit your individual spend limit · ask your admin … · your 5-hour limit resets 9:30pm (UTC)",
 * und liefert den Zeitpunkt zum Fortsetzen (Reset + Puffer). Ohne lesbare Reset-Zeit: in einer Stunde. Kein Limit: null.
 */
export function limitResumeAt(text: string, now = new Date()): Date | null {
  if (!/hit your [\w\s-]*limit|usage limit reached/i.test(text)) return null;
  const epoch = text.match(/limit reached\|(\d{10,13})/i);
  if (epoch) {
    const ms = epoch[1].length === 10 ? Number(epoch[1]) * 1000 : Number(epoch[1]);
    return new Date(Math.max(ms, now.getTime()) + RESUME_BUFFER_MS);
  }
  const m = text.match(/resets\s+(?:at\s+)?(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([^)]+)\))?/i);
  if (!m) return new Date(now.getTime() + 60 * 60_000);
  const tz = m[6]?.trim() || "UTC";
  let hour = Number(m[3]) % 24;
  const ampm = m[5]?.toLowerCase();
  if (ampm === "pm" && hour < 12) hour += 12;
  if (ampm === "am" && hour === 12) hour = 0;
  const minute = Number(m[4] ?? 0);
  let at: number;
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (month >= 0) {
    const [year] = todayIn(now, tz);
    at = zonedToUtc(year, month, Number(m[2]), hour, minute, tz);
    if (at < now.getTime() - 24 * 3600_000) at = zonedToUtc(year + 1, month, Number(m[2]), hour, minute, tz); // Jahreswechsel
  } else {
    const [y, mo, d] = todayIn(now, tz);
    at = zonedToUtc(y, mo, d, hour, minute, tz);
    if (at <= now.getTime()) at = zonedToUtc(y, mo, d + 1, hour, minute, tz);
  }
  return new Date(Math.max(at, now.getTime()) + RESUME_BUFFER_MS);
}

/** Globale Sperre: Das Kontingent gehört zum Abo, nicht zum Issue. Bis zu diesem Zeitpunkt startet der Runner keinen Lauf. */
const limitFile = (cfg: Config) => join(cfg.dataDir, "limit.json");
export function limitUntil(cfg: Config): number {
  try { return Date.parse(JSON.parse(readFileSync(limitFile(cfg), "utf8")).until) || 0; } catch { return 0; }
}
export function setLimitUntil(cfg: Config, at: Date) {
  if (at.getTime() <= limitUntil(cfg)) return; // nie verkürzen
  writeFileSync(limitFile(cfg), JSON.stringify({ until: at.toISOString() }));
  log("limit:paused", { until: at.toISOString() });
}

// Classify only failed CLI attempts. Infrastructure pauses are per issue.
export function providerFailure(text: string) {
  if (/invalid (?:api key|oauth token)|authentication_error|(?:API Error|HTTP)[: ]+401\b/i.test(text)) return "credentials";
  if (/\bmodel_not_found\b|(?:not_found_error|API Error: 404)[^\n]{0,200}\bmodel\b|there.s an issue with the selected model/i.test(text)) return "model_unavailable";
  if (/overloaded_error|(?:API Error|HTTP)[: ]+(?:429|500|502|503|504|529)\b|\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/i.test(text)) return "outage";
}
export function retryAt(count: number, now = Date.now()) {
  return Number.isInteger(count) && count >= 1 && count <= 3 ? new Date(now + [1, 5, 15][count - 1] * 60000) : null;
}
