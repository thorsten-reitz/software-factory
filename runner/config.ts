import { validExecution, type AgentMandate } from "./agent-mandates.ts";
import type { PolicySource } from "./security-manifest.ts";
import { createPublicKey } from "node:crypto";
import type { GitHubAppConfig } from "./github-app.ts";
import type { ContextSource } from "./context-watch.ts";
import type { InfisicalConfig } from "./credentials.ts";
// Software Factory – Runner: Konfiguration (config.json), gemeinsame Typen und Pfade

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type SecurityProfiles = {
  mode: "off" | "foss" | "managed";
  /** GitHub repository owner -> trusted host source identifier. */
  requiredSources?: Record<string, string>;
  /** FOSS destinations eligible for a verified public transfer. */
  publicDestinations?: string[];
};

// Only the host controls the default and mandatory private sources. A
// malformed setting must never silently turn a mandate into a FOSS default.
export function securitySettings(value: unknown): SecurityProfiles {
  if (value === undefined) return { mode: "foss" };
  const invalid = () => { throw new Error("Invalid securityProfiles configuration"); };
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(k => k !== "mode" && k !== "requiredSources" && k !== "publicDestinations")) return invalid();
  const { mode, requiredSources, publicDestinations } = value as SecurityProfiles;
  if (!["foss", "managed", "off"].includes(mode)) return invalid();
  const settings: SecurityProfiles = { mode };
  if (publicDestinations !== undefined) {
    if (!Array.isArray(publicDestinations) || publicDestinations.some(d =>
      typeof d !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(d))) return invalid();
    settings.publicDestinations = [...new Set(publicDestinations)].sort();
  }
  if (requiredSources === undefined) return settings;
  if (!requiredSources || typeof requiredSources !== "object" || Array.isArray(requiredSources)) return invalid();
  const sources: Record<string, string> = {};
  for (const [owner, source] of Object.entries(requiredSources)) {
    const id = owner.toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,38}$/.test(id) || Object.hasOwn(sources, id) ||
        typeof source !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(source)) return invalid();
    sources[id] = source;
  }
  return { ...settings, requiredSources: sources };
}

/**
 * Where policies stop unsupervised runs. `true` (default): everywhere. `false`: nowhere, the factory only shows and logs
 * what it would hold. A list of repositories: only there. This allows one repository after the other to opt in.
 * Session limits, stops, detached repositories and test installations are not policies and always apply.
 */
export type EnforcePolicies = boolean | string[];
export function enforcePolicies(value: unknown): EnforcePolicies {
  if (value === undefined) return true;
  if (typeof value === "boolean") return value;
  if (!Array.isArray(value) || value.some(r => typeof r !== "string" || !REPO_NAME.test(r)))
    throw new Error("enforcePolicies must be true, false or a list of repositories (owner/name)");
  return value;
}
export const enforcedIn = (cfg: Pick<Config, "enforcePolicies">, repo: string) => {
  const scope = enforcePolicies(cfg.enforcePolicies);
  return typeof scope === "boolean" ? scope : scope.some(r => r.toLowerCase() === repo.toLowerCase());
};

export function historyDays(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("actionHistoryDays must be a non-negative integer");
  return value;
}

export type Config = {
  /** Optional independent controller for private release rehearsal records. */
  rehearsalController?: string;
  /** Private controller registration only. No staging credentials in this file. */
  stagingProfiles?: import("./staging-contract.ts").StagingProfile[];
  /** Optional, limited project registration authority. Checked at the setup boundary. */
  projectSetup?: import("./project-setup-types.ts").ProjectSetup;
  /** Private protected action receipts only. Zero means keep indefinitely. */
  actionHistoryDays?: number;
  agentExecution?: { deployment: "test" | "staging" | "production"; target: string; mandates: AgentMandate[] };
  // Parsed independently by the optional, read-only Actions collector.
  checkEvidence?: unknown;
  /** Reviewed criterion mappings only. Observations stay in the protected source stores. */
  deliveryEvidence?: unknown;
  /** Validated only by the Workbench. A broken opt-in must not stop unrelated jobs or local editing. */
  workbenchAssistant?: unknown;
  /** Explicit host opt-out for Claude Code. Never inferred from a Workbench provider or key. */
  legacyEngineering?: boolean;
  securityProfiles?: SecurityProfiles;
  /** Host-only deployment restrictions and reviewed infrastructure facts. */
  deploymentEligibility?: { version: 1; file: string };
  enforcePolicies?: EnforcePolicies;
  policySources?: Record<string, PolicySource>;
  /** Independent read-only catalogue. Validate at the watch boundary so an invalid
   * context reader never disables unrelated jobs or makes a project grant. */
  contextSources?: Record<string, ContextSource>;
  /** Optional, separate runner-only publication App per reviewed watch. */
  contextProposals?: Record<string, GitHubAppConfig>;
  /** Independent, opt-in specification review. No issue creation or job permissions. */
  featureRepositories?: Record<string, { repoId: string; proposers: string[]; app: GitHubAppConfig }>;
  /** Host-owned authentication policy, indexed by GitHub owner. */
  githubApps?: Record<string, GitHubAppConfig>;
  infisical?: InfisicalConfig;
  repos: string[];
  /**
   * Pausierte Repos (#49): bleiben angebunden und sichtbar, aber der Runner startet für sie nichts Neues (keine Läufe,
   * keine Folgen des CI-Gates, kein Rebase und keine Aktualisierung von PRs im Review, keine Triage, keine Vorschau).
   * Laufende Arbeit endet normal. Geschrieben von scripts/repo-control.sh (Admin-Seite oder Hand), mit Login und Zeit.
   */
  paused?: Record<string, { by?: string; at?: string }>;
  label: string;
  /** Factory-Sprache (BCP 47): Spalten des gemeinsamen Boards und Hinweise auf dem Server. Standard: de.
   *  Die Sprache der Ausgaben in einem Projekt steht in dessen `.factory/setup.json` → `language`. */
  language?: string;
  /** Wie viele Agent-Läufe gleichzeitig, über alle Phasen und Repos (Prüfung, Bau, Abnahme, Verbesserung) */
  maxParallel: number;
  /** Modell aller Läufe, soweit `models` für die Phase nichts anderes sagt */
  model: string;
  /**
   * Modell und Aufwand (reasoning effort) je Phase (#61). Jeder Eintrag und jedes Feld ist optional; was fehlt, kommt aus
   * `model` und dem Standard-Aufwand von Claude Code. `update`: kurze Läufe, die nur den Branch aktualisieren (Modus
   * update und reverify). `triage`: Einschätzung von Abhängigkeits-Updates (#79). Unbekannte Phase oder ungültiger
   * Aufwand: Konfigurationsfehler beim Start (Exit-Code 78).
   */
  models?: Partial<Record<ModelPhase, { model?: string; effort?: string }>>;
  workflow: string;
  pollSeconds: number;
  jobTimeoutMinutes: number;
  image: string;
  dataDir: string;
  backup?: {
    enabled: boolean; endpoint: string; bucket: string; region?: string;
    intervalMinutes?: number; staleMinutes?: number; minFreeMiB?: number;
    factoryLocalDays?: number; factoryRemoteDays?: number;
    /** Private healthchecks.io ping URL: pinged after a pass without alerts, URL/fail after alerts or an error */
    heartbeatUrl?: string;
  };
  /** Host-only disclosure policy. Never inherited from a backup or implied by archive retention. */
  sessionExports?: Record<string, { enabled: boolean; prompts?: boolean; evidence?: boolean; destinations?: string[] }>;
  sessionExportDestinations?: Record<string, { repo: string; path?: string; prompts?: boolean; evidence?: boolean }>;
  sessionLocalDays?: Record<string, number>;
  archives?: Record<string, {
    mode: "off" | "metadata" | "history" | "recoverable";
    native?: boolean;
    localHistoryDays?: number; localRecoveryDays?: number;
    remoteHistoryDays?: number; remoteRecoveryDays?: number;
  }>;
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
  /**
   * Repo der wiederverwendbaren CI/CD-Workflows (#68). Der Runner öffnet für jede neue Veröffentlichung Bump-PRs in den
   * beobachteten Repos und im Factory-Repo (runner/pipelines.ts). Standard: thorsten-reitz/factory-pipelines. Leer: aus.
   */
  pipelinesRepo?: string;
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
   * Zugang nur mit GitHub-Login über oauth2-proxy, Konsole nur für `users`. Unabhängig von allowedUsers.
   */
  admin?: {
    domain: string; users: string[]; oauthClientId: string; port?: number;
    /** Opt-in only. The separate inference credential service owns /credentials/. */
    inferenceCredentials?: boolean;
    /** Weitere Besitzer (Accounts oder Organisationen), deren Repos die Seite zum Anbinden anbietet (#49) */
    repoOwners?: string[];
    /** Memberships are read exclusively from the reviewed active map on this host. */
    workspace?: { enabled: boolean };
  };
};

export type Comment = { author: { login: string } | null; body: string; createdAt: string; updatedAt?: string; includesCreatedEdit?: boolean; url?: string };
export type Issue = { number: number; title: string; body: string; url: string; labels: { name: string }[]; comments: Comment[] };
export type Container = {
  name: string; repo: string; issue: number; phase: Phase; mode: string; running: boolean; startedAt: string; finishedAt: string; exitCode: number;
  /** Modell und Aufwand, mit denen der Lauf gestartet wurde (Labels sf.model, sf.effort; fehlen bei Läufen von vor #61) */
  model?: string; effort?: string;
  /** Fakten des Versuchs (#86, Labels sf.attempt, sf.origin, sf.continues, sf.origin-mode, sf.answer-at, sf.ready-at, sf.head);
   *  fehlen bei Containern von vor #86 */
  sessionId?: string;
  attempt?: string; origin?: string; continues?: string; originMode?: string; answerAt?: string; readyAt?: string; head?: string;
  /** Label sf.slot-wait (1/0): readyAt stammt von markReady, der Versuch wartete auf einen Platz. Fehlt bei älteren Containern. */
  slotWait?: boolean;
};
export type Phase = "check" | "build" | "accept";
/** Schlüssel in `models`: die drei Phasen, die kurzen Update-Läufe und die Triage von Abhängigkeits-Updates (#79) */
export type ModelPhase = Phase | "update" | "triage";
export const MODEL_PHASES: ModelPhase[] = ["check", "build", "accept", "update", "triage"];
/** Werte von `claude --effort` (Claude Code CLI-Referenz: low, medium, high, xhigh, max) */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,99}$/;

/** Prüft `models` und `model`. Rückgabe: Liste der Fehler (leer: in Ordnung). `efforts`: Werte, die das Job-Image kennt. */
export function modelConfigErrors(cfg: Pick<Config, "model" | "models">, efforts: string[] = EFFORTS): string[] {
  const errors: string[] = [];
  if (typeof cfg.model !== "string" || !MODEL_NAME.test(cfg.model)) errors.push(`model: ungültiger Modellname ${JSON.stringify(cfg.model)}`);
  if (cfg.models === undefined) return errors;
  if (!cfg.models || typeof cfg.models !== "object" || Array.isArray(cfg.models)) return [...errors, "models: muss ein Objekt sein"];
  for (const [phase, entry] of Object.entries(cfg.models)) {
    if (!MODEL_PHASES.includes(phase as ModelPhase)) { errors.push(`models.${phase}: unbekannte Phase (erlaubt: ${MODEL_PHASES.join(", ")})`); continue; }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`models.${phase}: muss ein Objekt sein`); continue; }
    for (const [key, value] of Object.entries(entry)) {
      if (key === "model") { if (typeof value !== "string" || !MODEL_NAME.test(value)) errors.push(`models.${phase}.model: ungültiger Modellname ${JSON.stringify(value)}`); }
      else if (key === "effort") { if (typeof value !== "string" || !efforts.includes(value)) errors.push(`models.${phase}.effort: ${JSON.stringify(value)} wird nicht unterstützt (erlaubt: ${efforts.join(", ")})`); }
      else errors.push(`models.${phase}.${key}: unbekanntes Feld (erlaubt: model, effort)`);
    }
  }
  return errors;
}

/** Welcher Eintrag von `models` für einen Lauf gilt: Update-Läufe (update, reverify) haben einen eigenen */
export const modelPhaseOf = (phase: Phase, mode: string): ModelPhase => (phase === "build" && (mode === "update" || mode === "reverify") ? "update" : phase);
/** Modell und Aufwand eines Laufs. Ohne Eintrag: `model` und kein Aufwand (Standard von Claude Code). */
export function runModel(cfg: Pick<Config, "model" | "models">, phase: Phase, mode: string): { model: string; effort?: string } {
  return modelOf(cfg, modelPhaseOf(phase, mode));
}
/** Modell und Aufwand eines Eintrags von `models`; was fehlt, kommt aus `model` bzw. dem Standard von Claude Code */
export function modelOf(cfg: Pick<Config, "model" | "models">, key: ModelPhase): { model: string; effort?: string } {
  const entry = cfg.models?.[key];
  return { model: entry?.model || cfg.model, ...(entry?.effort ? { effort: entry.effort } : {}) };
}
export type Mode = "new" | "answer" | "change-request" | "retry" | "rework" | "resume" | "dependencies-merged" | "update" | "reverify" | "ci-failed";

/** Ist das Repo pausiert (#49)? */
export const isPaused = (cfg: Pick<Config, "paused">, repo: string): boolean =>
  !!cfg.paused && typeof cfg.paused === "object" && Object.prototype.hasOwnProperty.call(cfg.paused, repo);

/** Name eines Repos, wie er als Argument an ein Skript gehen darf: besitzer/name, nur diese Zeichen (#49; `_` für Logins von Enterprise Managed Users) */
export const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

export const CONFIG_PATH = process.env.FACTORY_CONFIG ?? "/etc/software-factory/config.json";
/** Ordner des Factory-Repos auf dem Server (z. B. /opt/software-factory) */
export const FACTORY_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

// Validate only the local trust configuration. A missing required source
// remains unavailable to the policy resolver, never a fallback to job access.
function checkPolicySources(cfg: Config) {
  const check = (ok: unknown) => { if (!ok) throw new Error("Invalid policySources configuration"); };
  const object = (v: unknown, fields?: string[]) => v && typeof v === "object" && !Array.isArray(v) &&
    (!fields || Object.keys(v).every(key => fields.includes(key)));
  const id = (v: string) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(v);
  const positive = (v: number) => Number.isSafeInteger(v) && v > 0;
  const claimed = new Set<string>();
  function reserve(kind: string, value: number | string) {
    const key = kind + ":" + String(value).toLowerCase();
    check(!claimed.has(key));
    claimed.add(key);
  }
  // Job Apps may share credentials with each other, never with policy readers.
  const jobApps = Object.values(cfg.githubApps ?? {});
  const pipelines = cfg.pipelinesRepo ?? "thorsten-reitz/factory-pipelines";
  const excluded = [...(cfg.repos ?? []), cfg.factoryRepo ?? "", pipelines].map(r => String(r).trim().toLowerCase());
  check(object(cfg.policySources));
  for (const [name, source] of Object.entries(cfg.policySources!)) {
    check(id(name) && object(source, ["repo", "repoId", "app", "anchor", "issuer", "audience", "publicKey", "projects", "allowAuthorSignoff", "experimentOrganisation"]));
    reserve("source", name);
    const { repo, repoId, app, anchor, issuer, audience, publicKey, projects } = source;
    check(typeof repo === "string" && REPO_NAME.test(repo) && !excluded.includes(repo.toLowerCase()));
    check(positive(repoId) && id(issuer) && id(audience));
    reserve("repo", repo);
    reserve("repoId", repoId);
    check(object(anchor, ["tag", "commit"]) && typeof anchor.tag === "string" && anchor.tag.length <= 64 &&
      /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(anchor.tag) && typeof anchor.commit === "string" && /^[a-f0-9]{40}$/.test(anchor.commit));
    if (source.experimentOrganisation !== undefined) {
      check(typeof source.experimentOrganisation === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(source.experimentOrganisation));
      reserve("experimentOrganisation", source.experimentOrganisation);
    }
    check(Array.isArray(projects) && (projects.length || source.experimentOrganisation) && projects.length <= 4096);
    for (const project of projects) {
      check(typeof project === "string" && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(project));
      reserve("project", project);
    }
    const exemptions = source.allowAuthorSignoff;
    if (exemptions !== undefined) check(Array.isArray(exemptions) && new Set(exemptions).size === exemptions.length &&
      exemptions.every(project => projects.includes(project)));
    // createPublicKey also accepts private keys. Require exactly one public PEM.
    check(typeof publicKey === "string" && publicKey.length <= 256 && publicKey.startsWith("-----BEGIN PUBLIC KEY-----"));
    try {
      const key = createPublicKey(publicKey);
      check(key.asymmetricKeyType === "ed25519" &&
        key.export({ type: "spki", format: "pem" }).toString().trim() === publicKey.replaceAll("\r\n", "\n").trim());
    } catch { check(false); }
    check(object(app, ["appId", "installationId", "slug", "keyFile", "keyRef"]) &&
      positive(app.appId) && positive(app.installationId) && typeof app.slug === "string" && /^[a-z0-9-]+$/.test(app.slug));
    check((app.keyFile === undefined) !== (app.keyRef === undefined));
    if (app.keyRef !== undefined) {
      check(typeof app.keyRef === "string" && /^[a-zA-Z0-9_-]+$/.test(app.keyRef));
      reserve("keyRef", app.keyRef);
    } else {
      check(typeof app.keyFile === "string" && /^\/etc\/software-factory\/(?!.*\.\.)[a-zA-Z0-9._/-]+$/.test(app.keyFile));
      reserve("keyFile", app.keyFile!);
    }
    reserve("appId", app.appId);
    reserve("installationId", app.installationId);
    check(!jobApps.some(a => a?.appId === app.appId || a?.installationId === app.installationId ||
      (app.keyRef && a?.keyRef?.toLowerCase() === app.keyRef.toLowerCase()) ||
      (app.keyFile && a?.keyFile === app.keyFile)));
  }
}

// Production callers keep a reference to the reviewed source, so a long
// operation cannot use a stale snapshot after a host configuration change.
const configFiles = new WeakMap<Config, string>();
export function currentConfig(cfg: Config): Config {
  const path = configFiles.get(cfg);
  if (!path) return cfg;
  const next = loadConfig(path);
  if (next.dataDir !== cfg.dataDir) throw Error("Factory data directory changed");
  return next;
}

export function loadConfig(path = CONFIG_PATH): Config {
  const c = JSON.parse(readFileSync(path, "utf8"));
  if (c.legacyEngineering !== undefined && typeof c.legacyEngineering !== "boolean")
    throw Error("Invalid legacyEngineering configuration");
  if (c.actionHistoryDays !== undefined) historyDays(c.actionHistoryDays);
  if (c.securityProfiles !== undefined) c.securityProfiles = securitySettings(c.securityProfiles);
  if (c.enforcePolicies !== undefined) enforcePolicies(c.enforcePolicies);
  if (c.githubApps !== undefined) {
    if (!c.githubApps || typeof c.githubApps !== "object" || Array.isArray(c.githubApps)) {
      throw new Error("githubApps must map GitHub owners to app settings");
    }
    const owners = Object.keys(c.githubApps).map((owner) => owner.toLowerCase());
    if (new Set(owners).size !== owners.length) throw new Error("githubApps contains duplicate owners");
    const legacyUsers = Object.values(c.githubApps).flatMap((app: any) =>
      typeof app?.legacyLogin === "string" && /^[a-z0-9][a-z0-9_-]{0,38}$/i.test(app.legacyLogin) ? [app.legacyLogin] : []);
    if (legacyUsers.length) c.allowedUsers = [...new Set([...(c.allowedUsers ?? []), ...legacyUsers])];
  }
  if (c.policySources !== undefined) checkPolicySources(c);
  if (c.agentExecution !== undefined && !validExecution(c.agentExecution)) throw Error("Invalid agentExecution configuration");
  const cfg: Config = {
    label: "factory", maxParallel: 2, model: "opus", workflow: "starter-kit", pollSeconds: 60,
    jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: "/var/lib/software-factory",
    containerMemory: "3g", maxReworks: 2, ciWaitMinutes: 60, ...c,
  };
  configFiles.set(cfg, path);
  return cfg;
}
