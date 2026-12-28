// Host-only session history. No Docker, scheduler or provider dependencies.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Mode, Phase } from "./config.ts";
import { regular } from "./archive-files.ts";
import { redact } from "./jobfiles.ts";

type Identity = {
  repo: string; issue: number; phase: Phase; role: string; originalMode: Exclude<Mode, "resume">;
  driver: string; model: string; effort: string; parentSessionId?: string;
};
export type Session = Readonly<Identity & {
  schemaVersion: 1; sessionId: string; taskDigest: string; createdAt: string; updatedAt: string;
  status: "active" | "paused" | "completed" | "failed" | "stopped";
  branch?: string; baseSha?: string; headSha?: string; attempts: readonly string[];
  localDays: number | null; preserve: boolean; pendingBackup: boolean;
}>;
export type Attempt = {
  schemaVersion: 1; sessionId: string; attempt: string; continues?: string;
  cliVersion: string; imageDigest: string; nativeId?: string;
  startedAt: string; endedAt?: string; outcome: "running" | "interrupted" | "completed" | "failed" | "stopped";
};
type Update = Partial<Pick<Session, "status" | "branch" | "baseSha" | "headSha" | "preserve" | "pendingBackup">>;
type Artifact = "task" | "summary" | "decisions" | "verification" | "scenarios" | "native" | "handover" | "prompt" | "log";
type Audience = Phase | "export";

// Inputs include all sources of derived text. A grant only makes content eligible
// for subsequent revision checks / sanitisation, never for direct publication.
const grants: Partial<Record<Artifact, readonly Audience[]>> = {
  task: ["check", "build", "accept", "export"], summary: ["export"], decisions: ["export"],
  verification: ["accept", "export"], scenarios: ["accept"],
};
export function eligibleFor(target: Audience, artifact: Artifact, sources: readonly Artifact[] = [],
  approval?: { phase: Phase; prompts: boolean }) {
  // Only the explicitly selected build prompt can be sanitised for export. No grant to derived summaries.
  const allowed = (kind: Artifact) => Object.hasOwn(grants, kind) && grants[kind]?.includes(target);
  const prompt = target === "export" && artifact === "prompt" && approval?.phase === "build" && approval.prompts === true;
  return !!(prompt || allowed(artifact)) && sources.every(allowed);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const token = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,199}$/;
const digest = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex");
function check(ok: unknown, reason = "Invalid session data"): asserts ok {
  if (!ok) throw new Error(reason);
}
function matches(x: unknown, re: RegExp) {
  return typeof x === "string" && re.test(x);
}
function timestamp(s: string) {
  return typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
}
function fields(value: object, allowed: string) {
  check(value && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).every(k => allowed.split(" ").includes(k)), "Unexpected field");
  const raw = JSON.stringify(value);
  check(redact(raw) === raw, "Credential in metadata");
}
const mutable = "status branch baseSha headSha preserve pendingBackup";
function validScope(s: Session) {
  return matches(s?.repo, /^[\w-]+\/[\w.-]+$/) && !/\/\.{1,2}$/.test(s.repo) &&
    Number.isSafeInteger(s.issue) && s.issue > 0;
}
export function validateSession(s: Session, id: string) {
  check(s?.schemaVersion === 1, "Unsupported session schema");
  fields(s, mutable + " schemaVersion sessionId repo issue phase role originalMode driver model effort parentSessionId taskDigest createdAt updatedAt attempts localDays");
  check(matches(id, uuid) && s.sessionId === id && (s.parentSessionId === undefined ||
    (matches(s.parentSessionId, uuid) && s.parentSessionId !== id)));
  check(validScope(s));
  check(["check", "build", "accept"].includes(s.phase) && [s.role, s.driver, s.effort].every(v => matches(v, token)));
  check(matches(s.model, /^[\w][\w.:/+@\[\]-]{0,199}$/));
  check(["new", "answer", "change-request", "retry", "rework", "dependencies-merged", "update", "reverify", "ci-failed"].includes(s.originalMode));
  check(["active", "paused", "completed", "failed", "stopped"].includes(s.status));
  check(timestamp(s.createdAt) && timestamp(s.updatedAt) && s.updatedAt >= s.createdAt);
  check(matches(s.taskDigest, /^sha256:[a-f0-9]{64}$/));
  check(s.branch === undefined || matches(s.branch, /^[\w./-]{1,255}$/));
  for (const sha of [s.baseSha, s.headSha]) check(sha === undefined || matches(sha, /^(?:[\da-f]{40}|[\da-f]{64})$/));
  check(typeof s.preserve === "boolean" && typeof s.pendingBackup === "boolean");
  check(s.localDays === null || (Number.isSafeInteger(s.localDays) && s.localDays >= 0));
  check(Array.isArray(s.attempts) && s.attempts.every(a => matches(a, token)) && new Set(s.attempts).size === s.attempts.length);
  return s;
}

export function validateAttempt(a: Attempt, sessionId: string, attempt: string, previous?: string) {
  check(a?.schemaVersion === 1, "Unsupported attempt schema");
  fields(a, "schemaVersion sessionId attempt continues cliVersion imageDigest nativeId startedAt endedAt outcome");
  check(a.sessionId === sessionId && matches(attempt, token) && a.attempt === attempt && a.continues === previous);
  check(matches(a.cliVersion, token) && matches(a.imageDigest, /^sha256:[\da-f]{64}$/));
  check(a.nativeId === undefined || matches(a.nativeId, token));
  check(["running", "interrupted", "completed", "failed", "stopped"].includes(a.outcome));
  check(timestamp(a.startedAt) && (a.outcome === "running" ? a.endedAt === undefined :
    a.endedAt !== undefined && timestamp(a.endedAt) && a.endedAt >= a.startedAt));
  return a;
}

export function canExpire(s: Session, now = Date.now()) {
  return !s.preserve && !s.pendingBackup && s.localDays !== null &&
    ["completed", "failed", "stopped"].includes(s.status) && now >= Date.parse(s.updatedAt) + s.localDays * 86400000;
}

// Per-request, host-only reader for delivery history. SessionStore.load checks
// the task text and withSnapshot acquires a writer lock. Neither is needed here.
// A metadata snapshot conveys no authority to read or export session content.
export function sessionMetadata(dataDir: string, observe?: (kind: "pass" | "metadata" | "attempt", id?: string) => void) {
  const root = join(dataDir, "sessions");
  const snapshots = new WeakMap<Session, string>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const metadata = (file: string, max: number) => JSON.parse(decoder.decode(regular(file, max).data));

  // Writers replace the manifest atomically. A lock or changed manifest
  // means that selected attempt data may belong to a different revision.
  function revision(dir: string) {
    const st = lstatSync(join(dir, "session.json"), { bigint: true });
    check(st.isFile() && st.nlink === 1n);
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("/");
  }
  function current(s: Session, version: string | undefined) {
    const dir = directory(join(directory(root), s.sessionId));
    // Retention starts with the merge. Until then the history stays, however old it is.
    check(version && !(canExpire(s) && lstatSync(join(dir, "merged"), { throwIfNoEntry: false })));
    check(!lstatSync(join(dir, ".writing"), { throwIfNoEntry: false }) &&
      !lstatSync(join(dir, "quarantined"), { throwIfNoEntry: false }) && revision(dir) === version);
    return dir;
  }

  function scan(filter?: (repo: string, issue: number) => boolean,
                uncertain?: (repo?: string, issue?: number, sessionId?: string) => void) {
    const sessions: Session[] = [];
    let incomplete = false;
    observe?.("pass");
    let ids: string[];
    try { ids = readdirSync(directory(root)); }
    catch {
      uncertain?.();
      return { sessions, incomplete: true };
    }
    for (const id of ids) {
      if (!uuid.test(id)) continue;
      let repo: string | undefined, issue: number | undefined;
      try {
        observe?.("metadata", id);
        const dir = directory(join(root, id)), version = revision(dir);
        const row = metadata(join(dir, "session.json"), 1024 * 1024);
        // Use an unvalidated scope only to exclude unrelated damage.
        // Never include a session without validating its entire manifest.
        if (validScope(row)) {
          if (filter && !filter(row.repo, row.issue)) continue;
          repo = row.repo;
          issue = row.issue;
        }
        const s = validateSession(row, id);
        current(s, version);
        Object.freeze(s.attempts);
        snapshots.set(Object.freeze(s), version);
        sessions.push(s);
      } catch {
        incomplete = true;
        if (repo && issue) uncertain?.(repo, issue, id);
        else uncertain?.();
      }
    }
    return { sessions, incomplete };
  }

  function attempts(s: Session) {
    try {
      const version = snapshots.get(s);
      const dir = current(s, version);
      const rows: Attempt[] = [];
      for (const id of s.attempts) {
        observe?.("attempt", s.sessionId);
        const parent = directory(join(dir, "attempts"));
        const file = join(directory(join(parent, id)), "attempt.json");
        const previous = rows.at(-1);
        const row = validateAttempt(metadata(file, 8192), s.sessionId, id, previous?.attempt);
        check(!previous || (previous.outcome === "interrupted" && previous.endedAt! <= row.startedAt));
        check(row.outcome !== "running" || s.status === "active");
        rows.push(row);
      }
      current(s, version);
      return rows;
    } catch { throw new Error("Session history unavailable"); }
  }
  return { scan, attempts };
}

// The configured dataDir is trusted and may be a symlink, e.g. to a data disk.
// Below it, only the host can write the store and its metadata ancestors, and
// links are refused. Never traverse container-owned native/ or workspace/.
function directory(path: string, create = false) {
  if (create && !lstatSync(path, { throwIfNoEntry: false })) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  check(lstatSync(path).isDirectory(), "Unsafe session directory");
  return path;
}
function read(path: string) {
  const st = lstatSync(path);
  check(st.isFile() && st.nlink === 1, "Unsafe session file");
  return readFileSync(path, "utf8");
}
export function atomic(path: string, data: string) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, path);
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}
const json = (value: object) => JSON.stringify(value, null, 2) + "\n";

// Copy only the named text inputs, never a provider directory or environment.
function safeText(text: string) {
  check(typeof text === "string" && !/-----BEGIN [^\n]*PRIVATE KEY-----/.test(text), "Unsafe text");
  return redact(text);
}
/** facts.json `reason` of an attempt whose start was rolled back before its container ran (#108) */
export const LAUNCH_FAILED = "launch failed: ";
const nextSweep = new Map<string, number>();

// ---------- Writer lock ----------
// mkdir is the lock; owner.json names the holder so a lock left by a crashed process can be told apart from a live one.
type LockOwner = { pid: number; started: string | null; host: string; at: string };
function processStart(pid: number): string | null {
  try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19] ?? null; } catch { return null; }
}
function holderAlive(owner: LockOwner) {
  const started = processStart(owner.pid);
  if (started !== null) return owner.started === null || started === owner.started;
  try { process.kill(owner.pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}
function acquire(dir: string) {
  const lock = join(dir, ".writing");
  mkdirSync(lock, { mode: 0o700 });
  try {
    const owner: LockOwner = { pid: process.pid, started: processStart(process.pid), host: hostname(), at: new Date().toISOString() };
    writeFileSync(join(lock, "owner.json"), JSON.stringify(owner), { flag: "wx", mode: 0o600 });
  } catch (e) { rmSync(lock, { recursive: true, force: true }); throw e; }
  return () => rmSync(lock, { recursive: true, force: true });
}
export class SessionStore {
  readonly root: string;
  readonly retention: Readonly<Record<string, number>>;
  readonly backedUp: (repo: string) => boolean;
  constructor(dataDir: string, retention: Readonly<Record<string, number>> = {}, backedUp = (_repo: string) => false) {
    this.backedUp = backedUp;
    check(statSync(dataDir).isDirectory(), "Data directory missing");
    this.root = directory(join(dataDir, "sessions"), true);
    this.retention = retention;
  }

  path(id: string) {
    check(matches(id, uuid), "Invalid session ID");
    return directory(join(this.root, id));
  }

  create(identity: Identity, task: string): Session {
    fields(identity, "repo issue phase role originalMode driver model effort parentSessionId");
    const id = randomUUID(), now = new Date().toISOString(), snapshot = safeText(task);
    const s = validateSession({
      ...identity, sessionId: id, schemaVersion: 1, status: "active", attempts: [],
      createdAt: now, updatedAt: now, taskDigest: digest(snapshot),
      localDays: this.retention[identity.repo] ?? null, preserve: false, pendingBackup: false,
    }, id);
    if (s.parentSessionId) {
      const parent = this.load(s.parentSessionId);
      check(parent.repo === s.repo && parent.issue === s.issue, "Unrelated parent");
    }
    const staging = join(this.root, "." + id);
    mkdirSync(staging, { mode: 0o700 });
    for (const name of ["attempts", "evidence"]) directory(join(staging, name), true);
    atomic(join(staging, "task.md"), snapshot);
    atomic(join(staging, "decisions.md"), "# Decisions\n");
    atomic(join(staging, "SESSION.md"), [
      "# Session " + id, "## Objective", `[Task](task.md) · [${s.repo}#${s.issue}](https://github.com/${s.repo}/issues/${s.issue})`,
      "## Execution", `${s.phase} / ${s.role} / ${s.originalMode} · ${s.driver} / ${s.model} / ${s.effort}`,
      "## Outcome", "[Current state](session.json)", "## Progress", "## Decisions", "[Decision record](decisions.md)",
      "## Outstanding work", "## Limitations", "## Verification", "## Commits and PRs", "## Attempts", "",
    ].join("\n\n"));
    atomic(join(staging, "session.json"), json(s));
    renameSync(staging, join(this.root, id));
    return s;
  }

  load(id: string): Session {
    const dir = this.path(id);
    const s = validateSession(JSON.parse(read(join(dir, "session.json"))), id);
    check(digest(read(join(dir, "task.md"))) === s.taskDigest, "Task digest mismatch");
    return s;
  }

  // One damaged record must not hide the others. Invalid ones are reported, not repaired.
  list() {
    const sessions: Session[] = [], invalid: { sessionId: string; reason: string }[] = [];
    for (const id of readdirSync(this.root).filter(name => uuid.test(name)).sort()) {
      try { sessions.push(this.load(id)); }
      catch (e) {
        invalid.push({ sessionId: id, reason: e instanceof SyntaxError ? "Invalid JSON" : e instanceof Error ? e.message : "Unreadable" });
      }
    }
    return { sessions, invalid };
  }

  attempts(s: Session) {
    const root = directory(join(this.path(s.sessionId), "attempts"));
    return s.attempts.map((id, i) => {
      check(matches(id, token));
      const file = join(directory(join(root, id)), "attempt.json");
      return validateAttempt(JSON.parse(read(file)), s.sessionId, id, s.attempts[i - 1]);
    });
  }

  // Serialise admin and runner updates. A stale lock fails closed after a crash.
  // Local snapshot readers use the same exclusion as resume, preserve and pruning.
  withSnapshot<T>(id: string, readSnapshot: (session: Session, dir: string) => T): T {
    const dir = this.path(id), release = acquire(dir);
    try { return readSnapshot(this.load(id), dir); }
    finally { release(); }
  }

  /**
   * Clear a writer lock whose holder is gone, e.g. after a crash or an out-of-memory kill. Refuses while the recorded
   * process still runs on this host. `force` covers a lock without owner record or from another host only.
   */
  unlock(id: string, force = false) {
    const lock = join(this.path(id), ".writing");
    const st = lstatSync(lock, { throwIfNoEntry: false });
    if (!st) return "Not locked";
    check(st.isDirectory(), "Unsafe lock");
    let owner: LockOwner | null = null;
    try {
      const v = JSON.parse(read(join(lock, "owner.json")));
      if (Number.isSafeInteger(v?.pid) && v.pid > 0 && typeof v.host === "string") owner = v;
    } catch { owner = null; }
    if (owner && owner.host === hostname()) check(!holderAlive(owner), `Lock holder ${owner.pid} is still running`);
    else check(force, owner ? `Lock belongs to host ${owner.host}. Pass --force only if that host no longer writes here`
      : "Lock has no owner record. Make sure no factory process uses this session, then pass --force");
    rmSync(lock, { recursive: true, force: true });
    return owner ? `Released lock of process ${owner.pid} on ${owner.host} from ${owner.at}` : "Released lock without owner record";
  }

  // ---------- Quarantine (#102): unsafe capture input keeps the session out of pruning and expiry ----------
  markQuarantined(id: string, reason: string) {
    atomic(join(this.path(id), "quarantined"), JSON.stringify({ at: new Date().toISOString(), reason: redact(reason).slice(0, 500) }) + "\n");
  }
  quarantine(id: string): { at?: string; reason: string } | null {
    const file = join(this.path(id), "quarantined");
    if (!lstatSync(file, { throwIfNoEntry: false })) return null;
    const text = read(file);
    try { const v = JSON.parse(text); return { at: String(v.at), reason: String(v.reason) }; }
    catch { return { reason: text.trim().slice(0, 500) }; }
  }
  releaseQuarantine(id: string) {
    const dir = this.path(id), release = acquire(dir);
    try {
      const file = join(dir, "quarantined"), st = lstatSync(file, { throwIfNoEntry: false });
      if (!st) return false;
      check(st.isFile(), "Unsafe quarantine marker");
      unlinkSync(file);
      return true;
    } finally { release(); }
  }

  private change(id: string, apply: (s: Session, dir: string) => Session) {
    const dir = this.path(id), release = acquire(dir);
    try {
      const current = this.load(id);
      const next = validateSession({ ...apply(current, dir), updatedAt: new Date().toISOString() }, id);
      atomic(join(dir, "session.json"), json(next));
      return next;
    } finally { release(); }
  }

  // At merge, drop the recoverable working data of every finished session of the issue and keep its history.
  // Record expiry eligibility per session so a reopened issue cannot expire new work. One damaged or locked
  // session never stops the others: failures are returned for the caller to log.
  markMerged(repo: string, issue: number) {
    const failed: { sessionId: string; error: string }[] = [];
    for (const s of this.list().sessions) {
      if (s.repo !== repo || s.issue !== issue) continue;
      try {
        // A pending capture may own the lock. Leave an intent for the worker
        // even in that case. Other sessions keep the original locking order.
        const mark = () => atomic(join(this.path(s.sessionId), "merged"), "merged\n");
        if (s.pendingBackup) mark();
        this.pruneRecoverable(s.sessionId);
        if (s.localDays !== null && !this.expire(s.sessionId) && !s.pendingBackup) mark();
      } catch (e) { failed.push({ sessionId: s.sessionId, error: String(e) }); }
    }
    return failed;
  }

  sweepMerged(now = Date.now()) {
    const failed: { sessionId: string; error: string }[] = [];
    if ((nextSweep.get(this.root) ?? 0) > now) return failed;
    nextSweep.set(this.root, now + 3600000);
    for (const id of readdirSync(this.root).filter(name => uuid.test(name))) {
      try {
        if (lstatSync(join(this.root, id)).isDirectory() &&
            lstatSync(join(this.root, id, "merged"), { throwIfNoEntry: false })?.isFile()) {
          if (this.backedUp(this.load(id).repo)) this.pruneRecoverable(id);
          this.expire(id, now);
        }
      } catch (e) { failed.push({ sessionId: id, error: String(e) }); }
    }
    return failed;
  }

  // Checkout, provider state and raw container output (attempts/*/work) are recoverable working data, not history.
  // Removed for finished sessions unless preserved or awaiting backup. rmSync removes links, never their targets.
  pruneRecoverable(id: string) {
    const dir = this.path(id), release = acquire(dir);
    try {
      const s = this.load(id);
      if (lstatSync(join(dir, "quarantined"), { throwIfNoEntry: false }) || s.preserve || s.pendingBackup || !["completed", "failed", "stopped"].includes(s.status)) return false;
      for (const name of ["workspace", "native"]) rmSync(join(dir, name), { recursive: true, force: true });
      for (const a of s.attempts) rmSync(join(dir, "attempts", a, "work"), { recursive: true, force: true });
      if (s.localDays === null && lstatSync(join(dir, "merged"), { throwIfNoEntry: false })) unlinkSync(join(dir, "merged"));
      return true;
    } finally { release(); }
  }

  // Move expired records out of the namespace while holding the same lock
  // as preserve/update. A job never receives the session root as a mount.
  expire(id: string, now = Date.now()) {
    const dir = this.path(id), release = acquire(dir);
    const trash = join(this.root, ".expired-" + id);
    try {
      if (lstatSync(join(dir, "quarantined"), { throwIfNoEntry: false }) || !canExpire(this.load(id), now)) { release(); return false; }
      renameSync(dir, trash);
    } catch (e) { release(); throw e; }
    rmSync(trash, { recursive: true });
    return true;
  }

  update(id: string, patch: Update) {
    fields(patch, mutable);
    // The merge guard is part of the terminal write. Never wait for the
    // independent timer to discover the session before protecting its files.
    return this.change(id, s => ({ ...s, ...patch,
      ...(patch.status && patch.status !== "active" && this.backedUp(s.repo) ? { pendingBackup: true } : {}),
    }));
  }

  acknowledgeBackup(snapshot: Session) {
    const id = snapshot.sessionId;
    return this.withSnapshot(id, (current, dir) => {
      if (current.status === "active" || !current.pendingBackup ||
          current.updatedAt !== snapshot.updatedAt || current.status !== snapshot.status ||
          current.attempts.at(-1) !== snapshot.attempts.at(-1) || current.preserve !== snapshot.preserve) return false;
      // A receipt does not create a new revision or reset the retention clock.
      atomic(join(dir, "session.json"), json({ ...current, pendingBackup: false }));
      return true;
    });
  }

  recordAttempt(id: string, attempt: Attempt, prompt: string) {
    return this.change(id, (s, dir) => {
      const previous = this.attempts(s).at(-1);
      validateAttempt(attempt, id, attempt.attempt, previous?.attempt);
      check(attempt.outcome === "running", "A new attempt must be running");
      check(s.status === "active" && (!previous || previous.outcome === "interrupted"));
      const path = join(dir, "attempts", attempt.attempt);
      const instructions = safeText(prompt);
      mkdirSync(path, { mode: 0o700 });
      atomic(join(path, "prompt.md"), instructions);
      atomic(join(path, "attempt.json"), json(attempt));
      return { ...s, attempts: [...s.attempts, attempt.attempt] };
    });
  }

  finishAttempt(id: string, attempt: string, outcome: Exclude<Attempt["outcome"], "running">, endedAt: string, meta: Pick<Partial<Attempt>, "nativeId" | "cliVersion"> = {}) {
    return this.change(id, (s, dir) => {
      const last = this.attempts(s).at(-1);
      check(last && last.attempt === attempt && last.outcome === "running");
      const done = validateAttempt({ ...last, ...meta, outcome, endedAt }, id, attempt, last.continues);
      atomic(join(dir, "attempts", attempt, "attempt.json"), json(done));
      return s;
    });
  }
}
