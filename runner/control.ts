// Software Factory – Runner: Anfragen der Admin-Seite (Haltesignal, Stopp) und Zustand des Runners (runner.json)

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { log } from "./shell.ts";

// ---------- Steuerung durch die Admin-Seite (admin/main.ts) ----------
// Die Admin-Seite schreibt nur Anfragen in den Datenordner. Labels, Kommentare und Container ändert allein der Runner.

/** Haltesignal vor Rollout und Neustart: Bis `until` startet der Runner keine neuen Läufe. Läuft von selbst ab. */
export const holdFile = (cfg: Config) => join(cfg.dataDir, "hold.json");
export function heldUntil(cfg: Config, now = Date.now()): number {
  try {
    const until = Date.parse(JSON.parse(readFileSync(holdFile(cfg), "utf8")).until) || 0;
    return until > now ? until : 0;
  } catch { return 0; }
}

/** Container-Namen der Factory-Läufe (sf-<repo>-<issue>). Nur solche Namen werden als Stopp-Anfrage angenommen. */
export const containerName = (repo: string, n: number) => `sf-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${n}`;
export const CONTAINER_NAME = /^sf-[a-z0-9][a-z0-9-]{0,100}$/;
// Only for refusals. A pre-upgrade token or stop file may have no session
// metadata. A name alone never establishes identity or permits a start.
export function containerIssue(repo: string, name: string) {
  const n = Number(name.slice(name.lastIndexOf("-") + 1));
  return Number.isSafeInteger(n) && n > 0 && containerName(repo, n) === name ? n : undefined;
}
/** Stopp-Anfragen für einzelne Läufe: <dataDir>/stop/<container>.json mit dem Login, der stoppen ließ */
export const stopDir = (cfg: Config) => join(cfg.dataDir, "stop");
export function stopRequests(cfg: Config): Map<string, { login: string }> {
  const result = new Map<string, { login: string }>();
  let names: string[] = [];
  try { names = readdirSync(stopDir(cfg)); } catch { return result; }
  for (const f of names) {
    const name = f.replace(/\.json$/, "");
    if (!f.endsWith(".json") || !CONTAINER_NAME.test(name)) continue;
    try { result.set(name, { login: String(JSON.parse(readFileSync(join(stopDir(cfg), f), "utf8")).login ?? "") }); } catch {}
  }
  return result;
}

/** Zustand des laufenden Runners für die Admin-Seite: Version, Start, letzter Durchlauf, letztes Lebenszeichen */
export type RunnerState = {
  pid?: number; version?: string | null; startedAt?: string; tickAt?: string;
  /** GitHub-Login der Factory (gh des Runners). Ihm und allowedUsers vertraut der Runner Antworten und Triage-Anfragen an. */
  login?: string;
  githubHealth?: Record<string, "ok" | "error">;
  heartbeat?: { at: string; ok: boolean };
  /** Alle Checks von healthchecks.io beim letzten Abruf des Incident-Intakes (für die Admin-Seite, die keinen Schlüssel hat) */
  healthchecks?: { at?: string; checks: HealthcheckState[]; error?: string; errorAt?: string };
  /** GitHub-Projects-Board (#77): aus (kein project), bereit, oder nicht erreichbar mit dem Grund. Einmal je Board gesetzt. */
  board?: { state: "off" | "ready" | "unreachable"; project?: string; error?: string; at: string };
};
/** Zustand eines Checks ohne Ping-URL und Schlüssel: Name, Slug, Tags für die Zuordnung, Status, letzter Ping */
export type HealthcheckState = { name: string; slug: string; tags: string; status: string; lastPing: string | null };
export const runnerStateFile = (cfg: Config) => join(cfg.dataDir, "runner.json");
export function readRunnerState(cfg: Config): RunnerState {
  try { return JSON.parse(readFileSync(runnerStateFile(cfg), "utf8")); } catch { return {}; }
}
export function updateRunnerState(cfg: Config, patch: RunnerState) {
  try {
    mkdirSync(cfg.dataDir, { recursive: true });
    writeFileSync(runnerStateFile(cfg), JSON.stringify({ ...readRunnerState(cfg), ...patch }));
  } catch (e) {
    log("runner:state-error", { error: String(e) });
  }
}
