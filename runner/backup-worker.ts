// Host worker. Never imported by the job image or run as part of a scheduler tick.
import { existsSync, lstatSync, writeFileSync, statfsSync, unlinkSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import type { Config } from "./config.ts";
import { getState } from "./issues.ts";
import { atomic, SessionStore, type Session } from "./sessions.ts";
import { archiveFactory, archiveRoot, archiveSession, policy, type Kind } from "./archive-capture.ts";
import { directory, regular } from "./archive-files.ts";
import { maxArchive, requireValid, type SealKeys } from "./archive-envelope.ts";
import { checkObject, hash, objectName, target, type Destination, type Storage } from "./backup-storage.ts";

const minute = 60000, day = 1440 * minute;
type Receipt = { key: string; sha: string; target: string; verified: number };
type Task = {
  source: string; revision: string; repo?: string; kind: Kind | "factory"; created: number;
  key: string; keep: boolean; previous?: string; native?: boolean; scope?: string; file?: string; sha?: string; receipt?: Receipt;
  localDays?: number; remoteDays?: number; localDeleted?: boolean; remoteDeleted?: boolean;
  failures: number; retry: number; error?: string;
};
/** deferred: sessions whose capture waits until a run on the same issue ends. Informational, not an alert. */
type State = { version: 1; destination: string; tasks: Task[]; checked: number; alerts: string[]; deferred?: string[] };
/** Lifetimes in days when a repository's archive policy sets none: recovery copies are short-lived, history lasts longer */
export const DEFAULT_DAYS = { localRecovery: 7, remoteRecovery: 30, localHistory: 30, remoteHistory: 365 };
/** Record of an operator releasing a session's backup hold, kept in the session folder */
const RELEASED = "backup-released.json";
export type WorkerOptions = {
  /** Explicit cutover checkpoint even if the normal daily factory snapshot is current. */
  checkpoint?: boolean;
  now?: number; freeMiB?: number; release: string; keys: SealKeys;
  connect: () => Promise<Storage>;
};

function statePath(cfg: Config) {
  return join(archiveRoot(cfg), "worker.json");
}
function stateOf(cfg: Config, dest: Destination): State {
  const destination = hash(target(dest));
  const path = statePath(cfg);
  if (!existsSync(path)) return { version: 1, destination, tasks: [], checked: 0, alerts: [] };
  const state: State = JSON.parse(regular(path, 64 * 1024 * 1024).data.toString());
  requireValid(state.version === 1 && state.destination === destination && Array.isArray(state.tasks),
    "Backup destination or queue version changed");
  for (const t of state.tasks) {
    checkObject(t.key);
    requireValid(!t.file || /^[a-f0-9-]{36}\.sfa$/.test(t.file), "Unsafe queue file");
  }
  return state;
}

function verified(t: Task, state: State) {
  const r = t.receipt;
  return !!(r && t.sha && r.sha === t.sha && r.key === t.key && r.target === state.destination && r.verified >= t.created);
}
function revision(s: Session, cfg: Config) {
  const { pendingBackup, ...source } = s;
  const p = policy(cfg, s.repo);
  // Re-capture an existing pause once to include the new reconciliation evidence.
  return hash(JSON.stringify(s.status === "paused" && p.mode === "recoverable" ? [source, p, 2] : [source, p]));
}
function enabled(cfg: Config, repo: string) {
  return cfg.repos.includes(repo) && policy(cfg, repo).mode !== "off";
}
function releasedRevision(store: SessionStore, id: string): string | null {
  const file = join(store.path(id), RELEASED);
  if (!existsSync(file)) return null;
  try { return String(JSON.parse(regular(file, 65536).data.toString()).revision); } catch { return null; }
}

/** This check wrote the hidden scenarios that the issue's next acceptance reads. Only its recovery copy contains them. */
function holdsScenarios(cfg: Config, s: Session) {
  if (s.phase !== "check" || s.status !== "completed") return false;
  try { return getState(cfg, s.repo, s.issue).scenarios?.sessionId === s.sessionId; } catch { return false; }
}

function local(root: string, t: Task) {
  const data = regular(join(root, t.file!), maxArchive).data;
  requireValid(hash(data) === t.sha && data.subarray(0, 8).toString() === "SFARCH01", "Damaged local archive");
  return data;
}
function bytesFree(dir: string) {
  const fs = statfsSync(dir);
  return fs.bavail * fs.bsize;
}
function setting(n: number | undefined, fallback: number, min = 1) {
  const v = n ?? fallback;
  requireValid(Number.isSafeInteger(v) && v >= min, "Invalid backup schedule or retention");
  return v;
}

export function backupStatus(cfg: Config, now = Date.now()) {
  requireValid(cfg.backup?.enabled, "Backups disabled");
  const state = stateOf(cfg, cfg.backup);
  const pending = state.tasks.filter(t => !verified(t, state));
  const alerts = [...state.alerts];
  if (!state.checked || now - state.checked > 5 * minute) alerts.push("Worker has not completed a recent pass");
  const latest = Math.max(0, ...state.tasks.filter(t => verified(t, state)).map(t => t.receipt!.verified));
  return { checked: state.checked, latestVerified: latest, pending: pending.length,
    failures: state.tasks.filter(t => t.error).map(t => ({ source: t.source, kind: t.kind, reason: t.error, retry: t.retry })),
    deferred: state.deferred ?? [], alerts: [...new Set(alerts)] };
}

/** Why the last pass is not good enough for a handover, or null. Only fixed texts, session IDs and times. */
export function backupProblem(cfg: Config, now = Date.now()): string | null {
  const s = backupStatus(cfg, now);
  if (!s.alerts.length) return null;
  const reasons = s.failures.slice(0, 5).map(f => f.source + " (" + f.kind + "): " + f.reason);
  return [...s.alerts, ...reasons, ...(s.failures.length > 5 ? [s.failures.length - 5 + " more"] : [])].join("\n");
}

/**
 * Pin the final checkpoint and exactly one surviving tier per in-scope session. No archive keys on the source.
 * A session still marked active after the fence could not be settled. It has no archive, and the import holds its issue.
 */
export function migrationObjects(cfg: Config, since: number) {
  requireValid(cfg.backup?.enabled, "Enable backups before handover");
  const state = stateOf(cfg, cfg.backup), store = new SessionStore(cfg.dataDir);
  const { sessions, invalid } = store.list();
  const current = (t: Task) => !t.remoteDeleted && !t.error && verified(t, state);
  const factory = state.tasks.findLast(t => t.kind === "factory");
  requireValid(!invalid.length && !state.alerts.length && state.checked >= since && factory &&
    factory.created >= since && current(factory), "No verified final factory checkpoint");
  const items = [], skipped = [];
  const unsettled = new Set(sessions.filter(s => s.status === "active").map(s => s.repo + "#" + s.issue));
  for (const s of sessions) {
    if (!enabled(cfg, s.repo)) continue;
    if (s.status === "active") { skipped.push({ repo: s.repo, issue: s.issue }); continue; }
    const rev = revision(s, cfg);
    const copies = state.tasks.filter(t => t.source === s.sessionId && t.repo === s.repo && t.revision === rev);
    const mode = policy(cfg, s.repo).mode;
    const interrupted = s.status === "paused" && mode === "recoverable" && releasedRevision(store, s.sessionId) !== rev;
    const kind = interrupted ? "recoverable" : mode === "metadata" ? "metadata" : "history";
    const hidden = mode === "recoverable" && holdsScenarios(cfg, s) ? copies.findLast(t => t.kind === "recoverable" && current(t)) : undefined;
    const task = hidden ?? copies.findLast(t => t.kind === kind);
    // Retention can deliberately remove a finished session's last remote copy.
    if (task?.remoteDeleted && s.status !== "paused" && !s.preserve && !s.pendingBackup) continue;
    requireValid(task && current(task) && (!s.pendingBackup || unsettled.has(s.repo + "#" + s.issue)),
      "Session has no current backup receipt: " + s.sessionId);
    items.push({ repo: s.repo, issue: s.issue, sessionId: s.sessionId, key: task.key, sha: task.sha! });
  }
  requireValid(items.length <= 1000, "Too many sessions for a single factory restore");
  return { destination: state.destination, factory: { key: factory.key, sha: factory.sha! }, sessions: items, skipped };
}

export async function backupPass(cfg: Config, opts: WorkerOptions) {
  requireValid(!lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }), "Session activation in progress");
  const dest = cfg.backup, now = opts.now ?? Date.now();
  requireValid(dest?.enabled === true, "Backups disabled");
  const interval = setting(dest.intervalMinutes, 30) * minute;
  const stale = setting(dest.staleMinutes, 120) * minute;
  const minimum = setting(dest.minFreeMiB, 1024);
  const state = stateOf(cfg, dest), root = archiveRoot(cfg);
  const save = () => atomic(statePath(cfg), JSON.stringify(state));
  const store = new SessionStore(cfg.dataDir), { sessions, invalid } = store.list();
  const byId = new Map(sessions.map(s => [s.sessionId, s]));
  const alert = (msg: string) => state.alerts.push(msg);
  state.alerts = [];
  state.deferred = [];
  if (invalid.length) alert("Unreadable sessions: " + invalid.length);
  // An explicit checkpoint decides a cutover on a stopped factory. An earlier failure must not make it wait up to an hour.
  if (opts.checkpoint) for (const t of state.tasks) t.retry = 0;
  let connection: Promise<Storage> | undefined;
  const remote = () => connection ??= opts.connect();
  const lowDisk = () => (opts.freeMiB ?? bytesFree(root) / 1048576) < minimum;
  if (lowDisk()) alert("Low disk space");

  const fresh = new Set<Task>();
  const scope = hash(JSON.stringify(cfg.repos.filter(repo => enabled(cfg, repo)).sort()));
  function schedule(source: string, rev: string, kind: Task["kind"], s?: Session) {
    // A session is captured once per change; an unchanged paused workspace gives an identical copy.
    // The factory is captured again daily.
    const latest = state.tasks.findLast(t => t.source === source && t.kind === kind);
    if (!(opts.checkpoint && kind === "factory") && latest && latest.revision === rev && (kind !== "factory" || !verified(latest, state) || now - latest.created < day)) return;
    const p = s && policy(cfg, s.repo), keep = s?.preserve ?? false;
    state.tasks.push({ source, revision: rev, repo: s?.repo, kind, created: now, key: objectName(keep), keep,
      scope: s ? undefined : scope, native: kind === "recoverable" && p?.native,
      failures: 0, retry: 0,
      localDays: p ? kind === "recoverable" ? p.localRecoveryDays ?? DEFAULT_DAYS.localRecovery : p.localHistoryDays ?? DEFAULT_DAYS.localHistory
        : setting(dest!.factoryLocalDays, 7, 0),
      remoteDays: p ? kind === "recoverable" ? p.remoteRecoveryDays ?? DEFAULT_DAYS.remoteRecovery : p.remoteHistoryDays ?? DEFAULT_DAYS.remoteHistory
        : setting(dest!.factoryRemoteDays, 90),
    });
  }

  const configHash = hash(JSON.stringify([cfg, opts.release]));
  schedule("factory", configHash, "factory");
  for (const s of sessions) {
    if (!enabled(cfg, s.repo)) continue;
    if (s.status === "active") {
      // A running build is routine. It is captured at its next interruption or completion.
      if (now - Date.parse(s.updatedAt) >= interval) state.deferred!.push(s.sessionId);
      continue;
    }
    const mode = policy(cfg, s.repo).mode;
    const rev = revision(s, cfg);
    if (mode === "recoverable") {
      schedule(s.sessionId, rev, "history", s);
      // A pre-installation history may already have been pruned at merge; an operator may have released this revision.
      if (!s.pendingBackup && !existsSync(join(store.path(s.sessionId), "workspace"))) continue;
      if (releasedRevision(store, s.sessionId) === rev) continue;
    }
    if (mode !== "off") schedule(s.sessionId, rev, mode, s);
  }
  // A superseded, uncaptured request cannot be reconstructed. Never discard
  // a sealed interruption just because the session has since resumed.
  state.tasks = state.tasks.filter(t => {
    // A factory capture sealed under another repository set (for example before attach-repo) may hold records of a
    // repository that is now opted out, and the current scope supersedes it. Never upload it; drop the local file.
    if (t.kind === "factory" && t.scope !== scope && !verified(t, state)) {
      if (t.file && existsSync(join(root, t.file))) unlinkSync(join(root, t.file));
      return false;
    }
    if (t.file || t.receipt) return true;
    if (t.kind === "factory") return t.revision === configHash;
    const s = byId.get(t.source);
    if (s && t.kind === "recoverable" && releasedRevision(store, s.sessionId) === t.revision) return false;
    return !s || (enabled(cfg, s.repo) && t.revision === revision(s, cfg));
  });
  save();

  function failed(t: Task, reason: string) {
    t.error = reason;
    t.retry = now + minute * Math.min(60, 2 ** Math.min(t.failures++, 6));
    save();
  }
  function permitted(t: Task) {
    if (!t.repo) return verified(t, state) || t.scope === scope;
    if (!enabled(cfg, t.repo)) return false;
    const { mode, native } = policy(cfg, t.repo);
    if (t.native && !native) return false;
    return t.kind === "metadata" || mode === "recoverable" || (t.kind === "history" && mode === "history");
  }

  // A recovery copy cannot be taken while another run owns the issue. That is as routine as the run itself: no failure,
  // and no age alert as long as the run lives.
  const waiting = new Set<Task>();
  // Finish local capture before doing any network I/O. Durable filenames and
  // keys are committed before the first PUT, including when Infisical is down.
  for (const t of state.tasks) {
    if (t.file || t.retry > now || !permitted(t)) continue;
    if (lowDisk()) { failed(t, "Low disk space"); continue; }
    try {
      if (t.repo) {
        const current = store.load(t.source);
        requireValid(!store.quarantine(t.source) && revision(current, cfg) === t.revision, "Capture deferred");
        const stateDir = join(cfg.dataDir, "state");
        if (existsSync(stateDir)) {
          const file = join(directory(stateDir), t.repo.replace("/", "__") + "__" + current.issue + ".json");
          if (existsSync(file)) {
            const issue = JSON.parse(regular(file, 8 * 1024 * 1024).data.toString());
            const owner = issue.active?.sessionId;
            if (owner && (t.kind === "recoverable" || owner === current.sessionId)) {
              if (byId.get(owner)?.status === "active") waiting.add(t);
              if (!state.deferred!.includes(current.sessionId)) state.deferred!.push(current.sessionId);
              t.error = undefined;
              continue;
            }
          }
        }
      }
      const path = t.kind === "factory" ? archiveFactory(cfg, opts.release, opts.keys, now)
        : archiveSession(cfg, t.source, opts.keys, t.kind);
      t.sha = hash(regular(path, maxArchive).data);
      t.file = basename(path);
      t.error = undefined;
      save();
    } catch { failed(t, "Capture deferred or rejected. Check session, Git state and quarantine."); }
  }

  for (const t of state.tasks) {
    if (!t.file || t.retry > now || !permitted(t)) continue;
    try {
      const s = byId.get(t.source);
      if (s?.preserve && !t.keep && !t.remoteDeleted) {
        // Promote even older revisions. Ordinary lifecycle rules must never
        // apply to the new copy. Verify it before retiring the old key.
        const original = t.key;
        const bytes = t.localDeleted ? await (await remote()).get(original) : local(root, t);
        requireValid(bytes && hash(bytes) === t.sha, "Missing preserved copy");
        if (t.localDeleted) {
          const restored = join(root, t.file);
          if (!existsSync(restored)) {
            requireValid(!lowDisk(), "Low disk space");
            writeFileSync(restored, bytes, { flag: "wx", mode: 0o600, flush: true });
          }
          t.localDeleted = false;
        }
        t.previous = original;
        t.key = objectName(true);
        t.keep = true;
        delete t.receipt;
        save();
      }
      if (!verified(t, state)) {
        const bytes = local(root, t);
        const client = await remote();
        await client.put(t.key, bytes);
        const readback = await client.get(t.key);
        if (!readback || hash(readback) !== t.sha) {
          t.key = objectName(t.keep);
          throw new Error("Remote integrity mismatch");
        }
        fresh.add(t);
        t.receipt = { key: t.key, target: state.destination, sha: t.sha!, verified: now };
        t.error = undefined;
        t.failures = t.retry = 0;
        save();
      }
      if (t.previous) {
        await (await remote()).remove(t.previous);
        delete t.previous;
        t.error = undefined;
        save();
      }
    } catch { failed(t, "Upload or remote integrity verification failed"); }
  }

  // Only the exact captured revision and all requested tiers can release the
  // guard. Re-read after a restart instead of trusting a cached receipt.
  for (const s of sessions) {
    if (!s.pendingBackup || s.status === "active" || !enabled(cfg, s.repo)) continue;
    const rev = revision(s, cfg);
    const mode = policy(cfg, s.repo).mode;
    const tasks = (mode === "recoverable" ? ["history", mode] : [mode]).map(kind =>
      state.tasks.findLast(t => t.source === s.sessionId && t.kind === kind && t.revision === rev)!);
    if (!tasks.length || tasks.some(t => !t || !verified(t, state) || t.remoteDeleted)) continue;
    try {
      for (const t of tasks) {
        if (fresh.has(t)) continue;
        const data = await (await remote()).get(t.key);
        if (!data || hash(data) !== t.sha) {
          delete t.receipt;
          t.key = objectName(t.keep);
          failed(t, "Stale receipt");
          throw new Error("Stale receipt");
        }
      }
      if (store.acknowledgeBackup(s) && existsSync(join(store.path(s.sessionId), "merged"))) store.pruneRecoverable(s.sessionId);
    } catch { alert(s.sessionId + ": cleanup guard retained or cleanup deferred"); }
  }

  for (const t of state.tasks) {
    if (!verified(t, state) || t.keep || t.retry > now || !permitted(t)) continue;
    const s = byId.get(t.source);
    if (s?.pendingBackup || s?.preserve || s?.status === "active") continue;
    if (t.repo && (invalid.some(item => item.sessionId === t.source) ||
        (s && store.load(t.source).preserve))) continue;
    const age = now - t.created;
    try {
      if (!t.localDeleted && t.localDays !== undefined && age >= t.localDays * day) {
        if (!t.remoteDeleted) {
          const remoteBytes = await (await remote()).get(t.key);
          if (!remoteBytes || hash(remoteBytes) !== t.sha) {
            delete t.receipt;
            t.key = objectName(t.keep);
            throw new Error("Stale receipt");
          }
        }
        if (s && store.load(t.source).preserve) continue;
        unlinkSync(join(root, t.file!));
        t.localDeleted = true;
        save();
      }
      if (!t.remoteDeleted && t.remoteDays !== undefined && age >= t.remoteDays * day &&
          (t.source !== "factory" && s?.status !== "paused" && !(s && t.kind === "recoverable" && holdsScenarios(cfg, s)) ||
            state.tasks.some(n => n.source === t.source && n.kind === t.kind && n.created > t.created && verified(n, state) && !n.remoteDeleted))) {
        await (await remote()).remove(t.key);
        t.remoteDeleted = true;
        save();
      }
      t.error = undefined;
    } catch { failed(t, "Retention or receipt verification failed"); }
  }
  // Forget copies that are gone locally and remotely. The newest record per source and kind stays while its session
  // exists: it stops an unchanged revision from being captured again.
  state.tasks = state.tasks.filter(t => !(t.localDeleted && t.remoteDeleted) ||
    (state.tasks.findLast(n => n.source === t.source && n.kind === t.kind) === t &&
      (t.kind === "factory" || byId.has(t.source) || invalid.some(i => i.sessionId === t.source))));
  if (state.tasks.some(t => !permitted(t) && !verified(t, state))) alert("Queued upload blocked by current policy");
  if (state.tasks.some(t => t.error)) alert("Backup failures. Inspect factory-backup status");
  if (state.tasks.some(t => !verified(t, state) && !waiting.has(t) && now - t.created >= stale)) alert("Stale unverified backups");
  state.checked = now;
  save();
  return backupStatus(cfg, now);
}

/**
 * Release a session's backup hold by operator decision, for example when its recoverable capture is rejected for good
 * (size, links, quarantine) or backups no longer apply to its repository. With backups requested, a verified history
 * (or metadata) copy of the current revision must exist and read back intact. The decision is recorded in the session
 * folder; the worker stops retrying the recoverable capture of that revision. Merged sessions are pruned at once.
 */
export async function releaseHold(cfg: Config, id: string, opts: { connect?: () => Promise<Storage>; by?: string; now?: number } = {}) {
  const store = new SessionStore(cfg.dataDir), s = store.load(id), now = opts.now ?? Date.now();
  requireValid(s.pendingBackup, "No backup hold on this session");
  requireValid(s.status !== "active", "Session is running");
  let reason = "backups not requested for this repository";
  if (cfg.backup?.enabled === true && enabled(cfg, s.repo)) {
    const state = stateOf(cfg, cfg.backup), rev = revision(s, cfg);
    const kind = policy(cfg, s.repo).mode === "metadata" ? "metadata" : "history";
    const t = state.tasks.findLast(t => t.source === id && t.kind === kind && t.revision === rev && verified(t, state) && !t.remoteDeleted);
    requireValid(t && opts.connect, "No verified " + kind + " backup of the current session state. Wait for the worker or check factory-backup status");
    const data = await (await opts.connect()).get(t.key);
    requireValid(data && hash(data) === t.sha, "The remote " + kind + " copy does not read back intact");
    reason = "operator accepted the verified " + kind + " backup " + t.key;
  }
  atomic(join(store.path(id), RELEASED), JSON.stringify({ revision: revision(s, cfg), at: new Date(now).toISOString(),
    by: opts.by ?? process.env.SUDO_USER ?? userInfo().username, reason }) + "\n");
  requireValid(store.acknowledgeBackup(s), "The session changed meanwhile. Run the command again");
  const pruned = existsSync(join(store.path(id), "merged")) && store.pruneRecoverable(id);
  return { sessionId: id, released: true, reason, pruned };
}

/** healthchecks.io-style ping: the URL after a clean pass, URL/fail otherwise. Never throws. */
export async function pingHeartbeat(url: string | undefined, ok: boolean) {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const res = await fetch(url.replace(/\/+$/, "") + (ok ? "" : "/fail"), { signal: AbortSignal.timeout(10_000), redirect: "error" });
    await res.body?.cancel();
    return res.ok;
  } catch { return false; }
}
