// Software Factory – Runner: Konfiguration (config.json), gemeinsame Typen und Pfade

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
  repos: string[];
  label: string;
  /** Factory-Sprache (BCP 47): Spalten des gemeinsamen Boards und Hinweise auf dem Server. Standard: de.
   *  Die Sprache der Ausgaben in einem Projekt steht in dessen `.factory/setup.json` → `language`. */
  language?: string;
  /** Wie viele Agent-Läufe gleichzeitig, über alle Phasen und Repos (Prüfung, Bau, Abnahme, Verbesserung) */
  maxParallel: number;
  model: string;
  workflow: string;
  pollSeconds: number;
  jobTimeoutMinutes: number;
  image: string;
  dataDir: string;
  containerMemory: string;
  /** Wie oft die Abnahme zurück in die Entwicklung geben darf. Danach entscheidet der Mensch. */
  maxReworks: number;
  /** So lange wartet der Runner nach einem Push auf ein Ergebnis der Checks (CI-Gate), danach: fehlgeschlagen. Standard: 60 */
  ciWaitMinutes: number;
  /** GitHub-Nutzer, deren Kommentare die Factory als Antwort oder Änderungswunsch annimmt (zusätzlich zum eigenen Login) */
  allowedUsers?: string[];
  project?: { owner: string; number: number };
  /** Factory-Repo, in dem der Verbesserungs-Lauf Vorschläge als Pull Request öffnet */
  factoryRepo?: string;
  /** Verbesserungs-Lauf automatisch alle X Tage (zusätzlich zu `factory-improve`). Standard: aus */
  improve?: { everyDays?: number };
  /** Vorschau pro PR mit Passwortschutz (Nutzer "factory"). Mit domain über HTTPS, sonst http://<host>:<4000+slot> */
  preview?: {
    host: string; domain?: string; password: string; max?: number; memory?: string;
    /** false: kein Hinweis-Block für `domain` auf Port 443, weil ein anderer Dienst (sites.d) die Domain bedient. Standard: true */
    domainBlock?: boolean;
  };
  /** Ping an healthchecks.io nach jedem Durchlauf (Watchdog für den Factory-Server selbst). Leer: aus */
  heartbeatUrl?: string;
  /**
   * Incident-Intake: aktive Alarme von healthchecks.io und Grafana als Issues mit Label "incident" im Projekt-Repo.
   * Schlüssel aus der Umgebung (secrets.env): HEALTHCHECKS_API_KEY (nur lesend), GRAFANA_TOKEN. Ohne Schlüssel bleibt die Quelle aus.
   */
  incidents?: {
    enabled?: boolean;
    /** Projektname → Repo. Projektname = Label `projekt` eines Grafana-Alarms bzw. Tag oder Namensanfang eines Checks */
    projects?: Record<string, string>;
    /** Repo für Alarme ohne zugeordnetes Projekt (z. B. das Factory-Repo). Leer: nur im Log */
    fallbackRepo?: string;
    healthchecks?: { apiUrl?: string };
    grafana?: { url?: string };
  };
  /** Observability-Stack auf diesem Server (ops/observability/obs.sh). Der Runner selbst liest nur incidents. */
  observability?: { domain?: string };
  /**
   * Admin-Seite (admin/main.ts, eigener Dienst software-factory-admin, eingerichtet mit `factory-admin install`).
   * Zugang nur mit GitHub-Login über oauth2-proxy, und nur für `users`. Unabhängig von allowedUsers.
   */
  admin?: { domain: string; users: string[]; oauthClientId: string; port?: number };
};

export type Comment = { author: { login: string } | null; body: string; createdAt: string };
export type Issue = { number: number; title: string; body: string; url: string; labels: { name: string }[]; comments: Comment[] };
export type Container = { name: string; repo: string; issue: number; phase: Phase; mode: string; running: boolean; startedAt: string; finishedAt: string; exitCode: number };
export type Phase = "check" | "build" | "accept";
export type Mode = "new" | "answer" | "change-request" | "retry" | "rework" | "resume" | "dependencies-merged" | "update" | "reverify" | "ci-failed";

export const CONFIG_PATH = process.env.FACTORY_CONFIG ?? "/etc/software-factory/config.json";
/** Ordner des Factory-Repos auf dem Server (z. B. /opt/software-factory) */
export const FACTORY_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadConfig(path = CONFIG_PATH): Config {
  const c = JSON.parse(readFileSync(path, "utf8"));
  return {
    label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
    jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: "/var/lib/software-factory",
    containerMemory: "3g", maxReworks: 2, ciWaitMinutes: 60, ...c,
  };
}
