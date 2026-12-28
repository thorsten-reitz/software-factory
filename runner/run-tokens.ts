// Software Factory – Runner: ein GitHub-Token je Lauf (#76)
//
// Im App-Modus bekommt jeder Container ein eigenes Installations-Token: nur für das Repo des Laufs und nur mit den Rechten,
// die seine Phase braucht (Tabelle in runPermissions). Das Token liegt nicht in der Umgebung des Containers, sondern als
// Datei in einem eigenen, nur lesbar eingebundenen Ordner (/run/factory/github/token). gh, git und der Credential-Helper
// im Image lesen sie bei jedem Aufruf. So kann der Runner das Token vor dem Ablauf (eine Stunde) ersetzen, ohne den Lauf
// neu zu starten. Endet der Lauf, widerruft der Runner alle Tokens, die er ihm gegeben hat.
//
// Auf dem Host: <dataDir>/run-tokens/<container>/token (eingebunden) und <dataDir>/run-tokens/<container>.json (nur root:
// Repo, Rechte, Ablauf und die Tokens zum Widerrufen). Weder der Schlüssel der App noch das Token des Runners kommen in
// einen Container. Ohne App für den Besitzer (Login-Modus) bleibt alles wie bisher: GH_TOKEN aus gh auth token.

import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentConfig, type Config, type Mode, type Phase } from "./config.ts";
import { legacyGate, legacyIssueGate, manualImprovementAllowed, requireLegacy } from "./agent-gate.ts";
import { containerIssue, stopRequests } from "./control.ts";
import { getState } from "./issues.ts";
import { recoveryOperator } from "./session-actions.ts";
import { appFor, revokeInstallationToken, type GitHubAuth, type TokenPermissions } from "./github-app.ts";
import { CONTAINER_UID, readJobFile, redact } from "./jobfiles.ts";
import { docker, jobGitIdentity, legacyToken, log, mintRunToken } from "./shell.ts";

/** Pfad des Tokens im Container; gh, git und factory-git-auth lesen ihn aus FACTORY_GITHUB_TOKEN_FILE */
export const TOKEN_MOUNT = "/run/factory/github";
export const TOKEN_FILE = `${TOKEN_MOUNT}/token`;
/** Abgelehnte GitHub-Aufrufe, von den Wrappern gh und git im Container geschrieben (eine JSON-Zeile je Aufruf) */
export const REFUSED_LOG = "github-refused.jsonl";
/** Erneuern, sobald ein Token weniger als so lange gilt (GitHub: eine Stunde; der Runner prüft bei jedem Durchlauf) */
export const RENEW_BEFORE_MS = 30 * 60_000;
/** Ein Token ohne Container (noch nicht gestartet) bleibt so lange stehen, bevor es als verwaist gilt */
const GRACE_MS = 5 * 60_000;
const NAME = /^[a-z0-9][a-z0-9_.-]{0,200}$/;

// ---------- Rechte je Lauf ----------

export type RunKind =
  | { kind: "job"; phase: Phase; mode: Mode; platform: boolean; session?: string;
      reservation?: { issue: number; attempt: string; operator?: string } }
  | { kind: "improve" }
  | { kind: "clone" };

/**
 * Rechte eines Laufs (#76, #99). Der Runner veröffentlicht die Berichte mit seiner eigenen Identität.
 * - Prüfung: liest das Repo und sucht Issues für Abhängigkeiten.
 * - Bau (alle Modi): pusht und öffnet den PR. Workflows nur beim Bau einer Plattform-Spec (entscheidet der Runner aus der
 *   Spec auf dem Standard-Branch). Actions schreibend nur in den Modi, in denen das Playbook fehlgeschlagene Jobs neu
 *   startet (`gh run rerun --failed`): CI failed und neuer Versuch.
 * - Abnahme: liest Repo, Issue und PR. CI-Belege nur für Plattform-Specs. Screenshots lädt der Runner hoch.
 * - Verbesserung: nur das Factory-Repo, Branch und PR. Klonen für Vorschau und Triage: nur lesen.
 */
export function runPermissions(run: RunKind): TokenPermissions {
  if (run.kind === "clone") return { contents: "read" };
  if (run.kind === "improve") return { contents: "write", pull_requests: "write", issues: "write" };
  const ci = { checks: "read", statuses: "read" } as const;
  if (run.kind !== "job") throw new Error("Unknown GitHub run kind");
  if (run.phase === "check") return { contents: "read", issues: "read" };
  if (run.phase === "accept") return {
    contents: "read", pull_requests: "read", issues: "read",
    ...(run.platform ? { actions: "read", ...ci } : {}),
  };
  if (run.phase !== "build") throw new Error("Unknown GitHub job phase");
  return {
    contents: "write", pull_requests: "write", issues: "read",
    actions: run.mode === "ci-failed" || run.mode === "retry" ? "write" : "read", ...ci,
    ...(run.platform ? { workflows: "write" } : {}),
  };
}

/** Darf der Lauf pushen? Sonst lädt der Runner die Screenshots hoch (factory-screenshot legt sie nur ab). */
export const canPush = (p: TokenPermissions) => p.contents === "write";

// ---------- Token-Dateien ----------

/** `run` and `identity` are missing for containers a runner up to 0.4.0 started. They keep running across the upgrade. */
type Meta = { repo: string; run?: RunKind; identity?: string; permissions: TokenPermissions; expires: number; createdAt: number; tokens: string[] };
export type RunTokenDeps = {
  mint: (cfg: Config, repo: string, permissions: TokenPermissions) => Promise<GitHubAuth | undefined>;
  revoke: (token: string) => Promise<void>;
  /** running, exited oder missing (Container gibt es nicht) */
  containerState: (name: string) => Promise<"running" | "exited" | "missing">;
  legacy: () => Promise<string>;
  now: () => number;
  uid: () => number;
};
export const defaultDeps: RunTokenDeps = {
  mint: (cfg, repo, permissions) => mintRunToken(cfg, repo, permissions),
  revoke: (token) => revokeInstallationToken(token),
  containerState: async (name) => {
    try {
      const out = (await docker(["inspect", "--format", "{{.State.Running}}", name])).trim();
      return out === "true" ? "running" : "exited";
    } catch { return "missing"; }
  },
  legacy: legacyToken,
  now: Date.now,
  uid: () => CONTAINER_UID,
};

const root = (cfg: Pick<Config, "dataDir">) => join(cfg.dataDir, "run-tokens");
const tokenDir = (cfg: Pick<Config, "dataDir">, name: string) => join(root(cfg), name);
const metaFile = (cfg: Pick<Config, "dataDir">, name: string) => join(root(cfg), `${name}.json`);

function readMeta(cfg: Config, name: string): Meta | null {
  try {
    const m = JSON.parse(readFileSync(metaFile(cfg, name), "utf8"));
    return Array.isArray(m?.tokens) && typeof m.repo === "string" ? m : null;
  } catch { return null; }
}
function writeMeta(cfg: Config, name: string, meta: Meta) {
  const tmp = metaFile(cfg, name) + ".tmp";
  writeFileSync(tmp, JSON.stringify(meta), { mode: 0o600 });
  renameSync(tmp, metaFile(cfg, name));
}

/** Schreibt das Token atomar: Der Container bindet den Ordner ein und sieht so immer eine ganze Datei. */
function writeToken(cfg: Config, name: string, token: string, uid: number) {
  const dir = tokenDir(cfg, name);
  mkdirSync(dir, { recursive: true });
  // Nur für den Wechsel beschreibbar; danach liest der Container-Nutzer den Ordner nur noch
  chmodSync(dir, 0o700);
  const tmp = join(dir, ".token.tmp");
  rmSync(tmp, { force: true });
  writeFileSync(tmp, token, { mode: 0o400, flag: "wx" });
  try { chownSync(tmp, uid, uid); chownSync(dir, uid, uid); } catch {}
  try { renameSync(tmp, join(dir, "token")); }
  catch (e) {
    // Windows (Tests) ersetzt keine schreibgeschützte Datei per rename; unter Linux ist rename atomar
    if (process.platform !== "win32") throw e;
    rmSync(join(dir, "token"), { force: true });
    renameSync(tmp, join(dir, "token"));
  }
  chmodSync(dir, 0o500);
}

/** Löscht den Token-Ordner eines Containers (schreibgeschützt: erst wieder beschreibbar machen) */
function removeTokenDir(cfg: Config, name: string) {
  try { chmodSync(tokenDir(cfg, name), 0o700); } catch {}
  rmSync(tokenDir(cfg, name), { recursive: true, force: true });
}

// The container never supplies the phase, session, issuer or permissions.
function identity(cfg: Config, repo: string) {
  const app = appFor(cfg, repo);
  return app ? [app.appId, app.installationId, app.slug].join("/") : "login";
}

/** The widest grant a runner up to 0.4.0 gave out. Its containers publish themselves and need it until they end. */
const EARLIER_GRANT: TokenPermissions = { contents: "write", pull_requests: "write", issues: "write", actions: "write",
  checks: "read", statuses: "read", workflows: "write" };

/** A container from before the upgrade: nothing records its phase, but its repository, grant and stop still count. */
function checkEarlierGrant(live: Config, name: string, repo: string, permissions: TokenPermissions) {
  requireLegacy(live, repo, undefined, containerIssue(repo, name));
  if (stopRequests(live).has(name)) throw Error("GitHub run stopped");
  if (!live.repos.includes(repo) && live.factoryRepo !== repo) throw Error("GitHub run scope changed");
  checkMaximum(permissions, EARLIER_GRANT);
}

function checkMaximum(permissions: TokenPermissions, max: TokenPermissions) {
  for (const [key, value] of Object.entries(permissions)) {
    const grant = max[key as keyof TokenPermissions];
    if (!grant || (value !== grant && !(value === "read" && grant === "write"))) throw Error("Invalid run grant");
  }
}

function checkGrant(cfg: Config, name: string, repo: string, run: RunKind | undefined, issuer: string | undefined, permissions: TokenPermissions, renewing = false) {
  const live = currentConfig(cfg);
  if (renewing && !run && issuer === undefined) return checkEarlierGrant(live, name, repo, permissions);
  if (!run) throw Error("Invalid run grant");
  requireLegacy(live, repo, run.kind === "job" ? run.session : undefined,
    run.kind === "job" ? run.reservation?.issue ?? containerIssue(repo, name) : undefined);
  if (run.kind === "job") {
    if (stopRequests(live).has(name)) throw Error("GitHub run stopped");
    if (run.reservation) {
      const { issue, attempt, operator } = run.reservation;
      const { active, restoreHold } = getState(live, repo, issue);
      if (restoreHold || active?.stop || (operator !== undefined && !recoveryOperator(live, repo, operator)) ||
          (renewing ? !active || active.sessionId !== run.session || active.attempt !== attempt : !!active))
        throw Error("GitHub run reservation changed");
    }
  }
  if (identity(live, repo) !== issuer || (run.kind === "improve"
    ? live.factoryRepo !== repo || !manualImprovementAllowed(live)
    : !live.repos.includes(repo))) throw Error("GitHub run scope changed");
  checkMaximum(permissions, runPermissions(run));
}

// A fresh session only exists after credential preparation and reservation.
export function bindRunSession(cfg: Config, name: string, session: string) {
  const meta = readMeta(cfg, name);
  if (meta?.run?.kind !== "job" || (meta.run.session && meta.run.session !== session))
    throw Error("Run token binding unavailable");
  writeMeta(cfg, name, { ...meta, run: { ...meta.run, session } });
}

export type RunGitHub = { args: string[]; env: Record<string, string>; app: boolean; permissions?: TokenPermissions };

/**
 * GitHub-Zugang für einen Container: im App-Modus ein neues, begrenztes Token als Datei (Argumente für docker run:
 * Einbindung, FACTORY_GITHUB_TOKEN_FILE und die Git-Identität des Bots); im Login-Modus wie bisher GH_TOKEN.
 * Ein übrig gebliebenes Token desselben Containers wird vorher widerrufen.
 */
export async function runGitHub(cfg: Config, name: string, repo: string, run: RunKind, deps = defaultDeps): Promise<RunGitHub> {
  const issuer = identity(cfg, repo);
  let permissions = runPermissions(run);
  const check = () => checkGrant(cfg, name, repo, run, issuer, permissions);
  check();
  if (!appFor(cfg, repo)) {
    const token = await deps.legacy();
    check();
    return { args: ["-e", "GH_TOKEN"], env: { GH_TOKEN: token }, app: false };
  }
  if (!NAME.test(name)) throw new Error("run token: invalid container name");
  await endRunToken(cfg, name, deps);
  const leftover = readMeta(cfg, name)?.tokens ?? [];   // nicht widerrufen: bleiben zum Widerrufen am Ende dieses Laufs
  check();
  let auth: GitHubAuth | undefined;
  try { auth = await deps.mint(cfg, repo, permissions); }
  catch (e) {
    // Apps nach der Anleitung vor #76 haben Actions nur lesend: Der Lauf startet trotzdem, ein Neustart der Jobs wird
    // abgelehnt und als Frage gemeldet. Alle anderen Rechte sind Pflicht.
    if (permissions.actions !== "write" || !/HTTP 422/.test(String(e))) throw e;
    permissions = { ...permissions, actions: "read" };
    check();
    log("github:permission-missing", { container: name, repo, permission: "actions:write" });
    auth = await deps.mint(cfg, repo, permissions);
  }
  if (!auth) throw new Error("run token: no GitHub App for this repository");
  mkdirSync(root(cfg), { recursive: true, mode: 0o700 });
  writeMeta(cfg, name, { repo, run, identity: issuer, permissions, expires: auth.expires, createdAt: deps.now(), tokens: [...leftover, auth.token] });
  try { check(); }
  catch (error) { await endRunToken(cfg, name, deps); throw error; }
  writeToken(cfg, name, auth.token, deps.uid());
  log("github:run-token", { container: name, repo, permissions, expires: new Date(auth.expires).toISOString() });
  return {
    args: ["-v", `${tokenDir(cfg, name)}:${TOKEN_MOUNT}:ro`, "-e", `FACTORY_GITHUB_TOKEN_FILE=${TOKEN_FILE}`, ...jobGitIdentity(auth)],
    env: {}, app: true, permissions,
  };
}

/** Widerruft alle Tokens eines Containers und löscht seine Token-Dateien. Ohne Token (Login-Modus): nichts. */
export async function endRunToken(cfg: Config, name: string, deps = defaultDeps) {
  if (!NAME.test(name)) return;
  const meta = readMeta(cfg, name);
  const failed: string[] = [];
  for (const token of meta?.tokens ?? []) {
    try { await deps.revoke(token); }
    catch (e) { failed.push(token); log("github:revoke-error", { container: name, error: redact(String(e)).slice(0, 200) }); }
  }
  removeTokenDir(cfg, name);
  if (meta && failed.length) {
    // Nicht widerrufen (z. B. GitHub nicht erreichbar): beim nächsten Durchlauf erneut versuchen
    writeMeta(cfg, name, { ...meta, tokens: failed, createdAt: 0 });
    return;
  }
  rmSync(metaFile(cfg, name), { force: true });
  if (meta) log("github:run-token-revoked", { container: name, repo: meta.repo, tokens: meta.tokens.length });
}

/**
 * Bei jedem Durchlauf: Tokens laufender Container vor dem Ablauf erneuern (gleiches Repo, gleiche Rechte; das alte bleibt
 * bis zum Ende des Laufs gültig und wird dann mit widerrufen). Tokens beendeter oder verschwundener Container widerrufen.
 */
export async function maintainRunTokens(cfg: Config, deps = defaultDeps) {
  if (!existsSync(root(cfg))) return;
  const names = readdirSync(root(cfg)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).filter((n) => NAME.test(n));
  for (const name of names) {
    const meta = readMeta(cfg, name);
    if (!meta) { rmSync(metaFile(cfg, name), { force: true }); removeTokenDir(cfg, name); continue; }
    // A failed revocation is only eligible for another revocation, even
    // when Docker still reports the interrupted container as running.
    if (meta.createdAt === 0) { await endRunToken(cfg, name, deps); continue; }
    const state = await deps.containerState(name);
    if (state !== "running") {
      // Gerade ausgegeben, Container noch nicht gestartet (z. B. Klonen): nicht wegräumen
      if (state === "missing" && deps.now() - meta.createdAt < GRACE_MS) continue;
      await endRunToken(cfg, name, deps);
      continue;
    }
    // Undecided is not refused: an unreadable setting or map ends no run and revokes nothing. It only pauses the renewal.
    const job = meta.run?.kind === "job" ? meta.run : undefined;
    const issue = job?.reservation?.issue ?? (job || !meta.run ? containerIssue(meta.repo, name) : undefined);
    const gate = issue === undefined ? legacyGate(cfg, meta.repo, job?.session)
      : legacyIssueGate(cfg, meta.repo, issue, job?.session);
    if (gate.reason === "unavailable") continue;
    const current = async () => {
      try { checkGrant(cfg, name, meta.repo, meta.run, meta.identity, meta.permissions, true); return true; }
      catch {
        await endRunToken(cfg, name, deps);
        log("github:run-token-held", { container: name, repo: meta.repo });
        return false;
      }
    };
    if (!await current() || meta.expires - deps.now() > RENEW_BEFORE_MS) continue;
    try {
      const auth = await deps.mint(cfg, meta.repo, meta.permissions);
      if (!auth) throw new Error("no GitHub App for this repository");
      writeMeta(cfg, name, { ...meta, expires: auth.expires, tokens: [...meta.tokens, auth.token] });
      if (!await current()) continue;
      writeToken(cfg, name, auth.token, deps.uid());
      log("github:run-token-renewed", { container: name, repo: meta.repo, expires: new Date(auth.expires).toISOString() });
    } catch (e) {
      log("github:renew-error", { container: name, repo: meta.repo, error: redact(String(e)).slice(0, 300) });
    }
  }
}

// ---------- Abgelehnte Aufrufe ----------

/**
 * Abgelehnte GitHub-Aufrufe eines Laufs aus dem Job-Ordner (die Datei schreibt der Container): je Aufruf einmal, höchstens
 * zehn, ohne Zugangsdaten. Leer: keine.
 */
export function refusedCalls(text: string | null): { call: string; reason: string }[] {
  const seen = new Map<string, string>();
  for (const line of (text ?? "").split("\n")) {
    let x: any;
    try { x = JSON.parse(line); } catch { continue; }
    if (typeof x?.call !== "string" || !/^(gh|git) /.test(x.call)) continue;
    const call = redact(x.call).replace(/[^\x20-\x7e]/g, "").slice(0, 160);
    if (!seen.has(call)) seen.set(call, redact(typeof x.reason === "string" ? x.reason : "").replace(/[^\x20-\x7e]/g, "").slice(0, 240));
    if (seen.size >= 10) break;
  }
  return [...seen].map(([call, reason]) => ({ call, reason }));
}

/** Einmal je Lauf ins Log: welche Aufrufe GitHub abgelehnt hat, mit Phase. Danach ist die Datei weg. */
export function logRefusals(dir: string, data: Record<string, unknown>) {
  const path = join(dir, REFUSED_LOG);
  const calls = refusedCalls(readJobFile(path, 100_000));
  rmSync(path, { force: true });
  if (calls.length) log("github:refused", { ...data, calls });
  return calls;
}
