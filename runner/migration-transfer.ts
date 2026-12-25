// Planned moves share the backup destination and trust roots. The source never needs the recovery private key.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policy } from "./archive-capture.ts";
import { maxArchive, openEnvelope, Refusal, requireValid, seal, type OpenKeys, type SealKeys } from "./archive-envelope.ts";
import { GIT_INFO, readGitInfo } from "./archive-git.ts";
import { verifyArchive } from "./archive-restore.ts";
import { checkObject, hash, target, type Storage } from "./backup-storage.ts";
import { backupProblem, migrationObjects } from "./backup-worker.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { archivedConfig } from "./factory-policy.ts";
import type { RestorePlan } from "./factory-restore.ts";
import { draining } from "./migration-host.ts";
import { defaultDeps } from "./run-tokens.ts";

type Pin = { key: string; sha: string };
type Selection = Omit<ReturnType<typeof migrationObjects>, "skipped">;
type Handover = Selection & { version: 1; kind: "handover"; ticket: string; previousHost: string; at: number };
type Read = Pick<Storage, "get">;
const lifetime = 24 * 3600_000;
export function handoverKey(ticket: string) {
  requireValid(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(ticket),
    "Expected the one-time ticket printed on the new host");
  return "factory/v1/handover/" + ticket + ".sfa";
}

export function destination(cfg: Config) {
  requireValid(cfg.backup?.enabled, "Enable backups before migration");
  return hash(target(cfg.backup));
}

async function readback(source: Read, pin: Pin) {
  checkObject(pin.key);
  const data = await source.get(pin.key);
  requireValid(data && data.length <= maxArchive && hash(data) === pin.sha, "Missing or changed migration object");
  return data;
}

/**
 * One real backup pass while the source still works. Skipped once a drain has begun: the source is stopping already, and
 * only the final checkpoint can decide.
 */
export async function rehearseBackup(cfg: Config, pass: () => Promise<unknown>) {
  if (draining(cfg, false)) return;
  let failed = false;
  try { await pass(); } catch { failed = true; } // its output can contain remote messages
  const problem = backupProblem(cfg) ?? (failed ? "The backup pass did not finish. Run factory-backup run --checkpoint" : null);
  requireValid(!problem, "Backups are not ready for a handover. Nothing was stopped, the factory keeps running.\n" + problem);
}

export async function sendHandover(cfg: Config, storage: Storage, keys: SealKeys, ticket: string, previousHost: string,
  host: { rehearse(cfg: Config): Promise<void>; fence(cfg: Config): Promise<void>; verify(cfg: Config): Promise<void>; checkpoint(): Promise<void> }) {
  const key = handoverKey(ticket);
  requireValid(/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(previousHost) && !await storage.get(key),
    "Invalid source hostname or ticket already used");
  // A broken backup costs nothing while the source still runs. Found after the fence, it would leave both hosts stopped.
  await host.rehearse(cfg);
  await host.fence(cfg);
  const since = Date.now();
  await host.checkpoint();
  const { skipped, ...selection } = migrationObjects(cfg, since);
  for (const pin of [selection.factory, ...selection.sessions]) await readback(storage, pin);
  await host.verify(cfg);
  const manifest: Handover = { ...selection, kind: "handover", version: 1, ticket, previousHost, at: Date.now() };
  const data = seal(manifest, keys);
  await storage.put(key, data);
  const stored = await storage.get(key);
  requireValid(stored && hash(stored) === hash(data), "Handover readback failed. Leave the source stopped");
  return { previousHost, sessions: selection.sessions.length, skipped };
}

export async function getHandover(cfg: Config, source: Read, keys: OpenKeys, ticket: string, now = Date.now()) {
  const data = await source.get(handoverKey(ticket));
  requireValid(data, "No final handover for this preparation");
  const m = openEnvelope(data, keys) as Handover;
  requireValid(m?.kind === "handover" && m.version === 1 && m.ticket === ticket && m.destination === destination(cfg) &&
    Number.isSafeInteger(m.at) && m.at <= now + 300_000 && now - m.at < lifetime &&
    typeof m.previousHost === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(m.previousHost) &&
    Array.isArray(m.sessions) && m.sessions.length <= 1000, "Wrong or expired handover. Prepare a new move");
  return { manifest: m, source: pinnedSource(source, m) };
}

export function pinnedSource(source: Read, selection: { factory: Pin; sessions: Pin[] }) {
  const pins = new Map<string, Pin>();
  for (const pin of [selection.factory, ...selection.sessions]) {
    requireValid(pin && typeof pin.key === "string" && /^[a-f0-9]{64}$/.test(pin.sha) && !pins.has(pin.key), "Invalid handover manifest");
    checkObject(pin.key);
    pins.set(pin.key, pin);
  }
  return { get: async (key: string) => {
    const pin = pins.get(key);
    requireValid(pin, "Object outside handover");
    return readback(source, pin);
  } };
}

async function inspect(source: Read, key: string, keys: OpenKeys) {
  checkObject(key);
  const bytes = await source.get(key);
  requireValid(bytes && bytes.length <= maxArchive, "Missing archive during discovery");
  const dir = mkdtempSync(join(tmpdir(), "sf-discover-"));
  try {
    const path = join(dir, "archive.sfa");
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    const { snapshot, session } = verifyArchive(path, keys, undefined, true);
    const { kind, entries } = snapshot;
    const pin = { key, sha: hash(bytes), created: Date.parse(snapshot.createdAt) };
    if (kind === "factory") {
      const json = (e: typeof entries[number]) => JSON.parse(Buffer.from(e.data, "base64").toString());
      return { ...pin, kind, saved: archivedConfig(json(entries.find(e => e.path === "factory/config.json")!)),
        scenarios: entries.filter(e => e.path.startsWith("factory/state/")).map(e => json(e)?.scenarios?.sessionId as unknown) };
    }
    requireValid(session, "Missing session identity");
    const { repo, issue, sessionId, status, updatedAt } = session;
    // Only a pause gets its checkout back. A finished session is imported as history.
    const git = status === "paused" && entries.find(e => e.path === GIT_INFO);
    const needsBase = !!git && !!readGitInfo(Buffer.from(git.data, "base64")).prerequisites.length;
    return { ...pin, kind, repo, issue, sessionId, status, updatedAt, needsBase };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
type Record = Awaited<ReturnType<typeof inspect>>;
type Archive = Extract<Record, { sessionId: string }>;
type Factory = Extract<Record, { kind: "factory" }>;

function permitted(mode: string, kind: string) {
  return mode !== "off" && (kind === "metadata" || mode === "recoverable" || mode === kind);
}

function rank(a: Archive, scenarios: unknown[]) {
  if (a.kind === "metadata") return 0;
  if (a.kind === "recoverable" && scenarios.includes(a.sessionId)) return 3; // as in migrationObjects
  return (a.status === "paused" ? a.kind === "recoverable" : a.kind === "history") ? 2 : 1;
}

/** Discovery is for the rehearsal only. The signed final manifest supersedes every tentative choice. */
export async function discover(storage: Pick<Storage, "get" | "list">, keys: OpenKeys) {
  let factory: Factory | undefined, unreadable = 0;
  const candidates: Archive[] = [];
  for (const key of await storage.list()) {
    let next: Record;
    try { next = await inspect(storage, key, keys); }
    catch { unreadable++; continue; } // older key generations may coexist in R2
    if (next.kind === "factory") {
      if (!factory || next.created > factory.created) factory = next;
    } else candidates.push(next);
  }
  requireValid(factory, "No readable factory checkpoint. Check the source backup keys and R2 access");
  const { scenarios } = factory;
  // The bucket may also contain older copies captured before opt-out or a downgrade to metadata.
  const selected = new Map<string, Archive>();
  for (const next of candidates) {
    const mode = factory.saved.archives?.[next.repo]?.mode ?? "history";
    if (!factory.saved.repos.includes(next.repo) || !permitted(mode, next.kind)) continue;
    const last = selected.get(next.sessionId);
    if (!last || next.updatedAt > last.updatedAt || (next.updatedAt === last.updatedAt &&
        (rank(next, scenarios) > rank(last, scenarios) || rank(next, scenarios) === rank(last, scenarios) && next.created > last.created)))
      selected.set(next.sessionId, next);
  }
  return { factory, sessions: [...selected.values()], unreadable };
}

export async function finalSelection(manifest: Handover, source: Read, keys: OpenKeys) {
  const factory = await inspect(source, manifest.factory.key, keys);
  requireValid(factory.kind === "factory" && factory.created <= manifest.at, "Invalid factory checkpoint");
  const sessions: Archive[] = [];
  for (const pin of manifest.sessions) {
    const s = await inspect(source, pin.key, keys);
    requireValid(s.kind !== "factory" && s.repo === pin.repo && s.issue === pin.issue && s.sessionId === pin.sessionId &&
      factory.saved.repos.includes(s.repo), "Handover session identity mismatch");
    sessions.push(s);
  }
  return { factory, sessions };
}

/** Rebuild from scratch on each side of the fence. No job config, global Git helpers or tokens on disk. */
export async function mirror(cfg: Config, repo: string, dest: string, deps = defaultDeps, execute = execFileSync) {
  requireValid(REPO_NAME.test(repo) && cfg.repos.includes(repo), "Unexpected base repository");
  const auth = await deps.mint(cfg, repo, { contents: "read" });
  requireValid(auth?.token, "Missing GitHub App for mirror");
  try {
    const basic = Buffer.from("x-access-token:" + auth.token).toString("base64");
    execute("git", ["-c", "http.followRedirects=false", "clone", "--mirror", "--quiet", "--",
      "https://github.com/" + repo + ".git", dest], { stdio: "ignore", timeout: 600_000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https",
        GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: "Authorization: Basic " + basic } });
  } catch { throw new Refusal("Cannot obtain pushed history for " + repo); }
  finally { await deps.revoke(auth.token); }
}

export async function migrationPlan(cfg: Config, previousHost: string, selection: { factory: Factory; sessions: Archive[] },
  root: string, clone = mirror): Promise<RestorePlan> {
  const { factory, sessions } = selection;
  const plan: RestorePlan = { version: 1, previousHost, factory: factory.key, sessions: [] };
  const bases = new Map<string, string>();
  for (const entry of sessions) {
    const { repo, issue, sessionId, key } = entry;
    if (!cfg.repos.includes(repo) || policy(cfg, repo).mode === "off") continue;
    requireValid(permitted(policy(cfg, repo).mode, entry.kind), "Check destination archive policy for " + repo);
    if (entry.needsBase && !bases.has(repo)) {
      const dest = join(root, hash(repo) + ".git");
      await clone(cfg, repo, dest);
      bases.set(repo, dest);
    }
    plan.sessions.push({ key, repo, issue, sessionId, ...(entry.needsBase ? { baseRepo: bases.get(repo) } : {}) });
  }
  return plan;
}
