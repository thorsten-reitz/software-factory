// Small, single-host recording installation. The protected reference is on
// independently administered storage, outside the restorable factory tree.
// Never initialise it implicitly, rebuild it from receipts or move it back.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { regular } from "./archive-files.ts";
import { effectLedger } from "./execution-effects.ts";
import { currentConfig, historyDays, type Config } from "./config.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import type { ActionEvent } from "./security-action-events.ts";

export type Receipt = {
  sequence: number; at: number; item: string; projects: string[]; kind: string; reason: string; operation: string;
  actor: string; service: string; correlation: string; attempt: string; request: string; policy: string;
  evidence: string; scope: string; descriptor: string;
  target?: string; audience?: string; rule?: string; parent?: string; session?: string; grant?: string;
  source?: string; payload?: string; result?: string; reviewer?: string; mandate?: string; approval?: string;
  effect?: string; run?: string;
};
type Input = Omit<Receipt, "sequence">;
type Range = { first: number; last: number };
export type HistoryView = {
  status: "verified" | "pruned" | "empty" | "damaged" | "unavailable";
  range?: Range; expiresAt?: number; rows: Receipt[];
};
type Entry = { previous: string; receipt: Receipt } & (ActionEvent | { type: "lifecycle" });
type Claim = { request: string; approval?: string; effect?: string };
type Reference = { sequence: number; previous: string } & (
  | { type: "commit"; digest: string; claim?: Claim; release?: { effect: string; request: string }; once?: string; binding?: string }
  | { type: "prune"; at: number; days: number; ranges: Range[] }
);
type Position = { sequence: number; head: string };
const day = 86400000, limit = 1024 * 1024;
const hash = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const time = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
const slot = (n: number) => String(n).padStart(15, "0") + ".json";
const expired = (at: number, now: number, days: number) => days > 0 && Math.floor((now - at) / day) >= days;
export const witnessPath = (cfg: Config) => resolve(cfg.dataDir) + ".action-witness";
const events = (cfg: Config) => join(cfg.dataDir, "action-events");
const position = (cfg: Config) => join(cfg.dataDir, "action-position");
const operations = ["source-read", "model", "tool-read", "tool-write", "transfer", "handover", "continue",
  "edit-offline", "export", "unsupported", "control"];
const kinds = ["allowed", "blocked", "pending", "review", "approved", "refused", "expired", "restricted",
  "cancelled", "dispatch", "observed", "changed", "unknown", "stopped", "reconciled"];
const reasons = ["allowed", "unsupported", "authority", "expired", "session-limit", "mandate", "inventory",
  "access-review", "independent-owner", "assistance-scope", "assistance-content", "budget",
  "audience", "approval", "publication", "verification", "source-access", "source-review", "source-changed",
  "source-unavailable", "source-session", "source-audience", "source-destination", "excluded-model",
  "excluded-provider", "excluded-tool", "excluded-destination", "policy", "unavailable", "review", "required",
  "approved", "refused", "cancelled", "revoked", "checkpoint", "permission", "dispatch", "observed", "changed",
  "absent", "unknown", "stopped", "claimed", "stale", "denied"];
const required = ["item", "actor", "service", "correlation", "attempt", "request", "policy", "evidence",
  "scope", "descriptor"] as const;
const optional = ["target", "audience", "rule", "parent", "session", "grant", "source", "payload", "result",
  "reviewer", "mandate", "approval", "effect", "run"] as const;
const fields = new Set<string>([...required, ...optional, "sequence", "at", "kind", "operation", "reason", "projects"]);

function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("Protected history unavailable");
}
function validate(r: Receipt) {
  ensure(Object.keys(r).every(k => fields.has(k)) && required.every(k => hash(r[k])) &&
    optional.every(k => r[k] === undefined || hash(r[k])) && Array.isArray(r.projects) &&
    r.projects.every(hash) && r.projects.length <= 1024 && time(r.at) &&
    kinds.includes(r.kind) && reasons.includes(r.reason) && operations.includes(r.operation));
}

class Damage extends Error {
  range: Range;
  constructor(first: number, last = first) {
    super("Protected history failed verification");
    this.range = { first, last };
  }
}
function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  ensure(stat.isDirectory() && (process.platform === "win32" || (stat.uid === process.getuid!() && !(stat.mode & 0o077))));
  return true;
}
function read<T>(path: string): T {
  if (process.platform !== "win32") ensure(lstatSync(path).uid === process.getuid!());
  const raw = regular(path, limit, true).data.toString("utf8");
  const value = JSON.parse(raw);
  ensure(raw === canonicalJSON(value));
  return value;
}
function write(path: string, value: unknown) {
  const bytes = canonicalJSON(value);
  ensure(Buffer.byteLength(bytes) <= limit);
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600, flush: true });
  syncDirectory(dirname(path));
}
function advance(cfg: Config, value: Position) {
  const temp = join(cfg.dataDir, ".action-position-" + randomUUID());
  write(temp, value);
  renameSync(temp, position(cfg));
  syncDirectory(cfg.dataDir);
}
function exists(path: string) { return !!lstatSync(path, { throwIfNoEntry: false }); }

// Only for explicit installation on an empty host. The binding is unique
// even if an operator later reuses the same data directory name.
export function initializeHistory(cfg: Config) {
  historyDays(cfg.actionHistoryDays);
  const dir = witnessPath(cfg);
  ensure(!exists(position(cfg)) && !exists(events(cfg)));
  if (!directory(dir)) {
    mkdirSync(dir, { mode: 0o700 });
    syncDirectory(dirname(dir));
  }
  ensure(!readdirSync(dir).length);
  const origin = { sequence: 0, head: fingerprint(["factory-action-history/v1", randomUUID()]) };
  write(join(dir, "origin"), origin);
  write(position(cfg), origin);
}


// Claims and proof of authorised pruning survive the receipt. The witness
// keeps opaque one-way keys and ranges, never a second searchable history.
type Commit = Extract<Reference, { type: "commit" }>;
type Stamp = { id: string; settled: boolean };
type Verified = {
  origin?: string; at: number; looked: number; pos: Position; lastPrune: { sequence: number; previous: string };
  refs: Map<number, Commit>; once: Map<string, string | undefined>;
  claims: Set<string>; outstanding: Map<string, string>; removed: Set<number>;
  // Exactly what was read and verified, by sequence. Rows leave with their file.
  heads: Map<number, string>; rows: Map<number, Entry>;
  // References to those same frozen entries, in sequence order. The oldest
  // time preserves the global retention status even on a single-item read.
  items: Map<string, Set<Entry>>; oldest: number;
  stamps: Map<string, Stamp>; witness?: Stamp; events?: Stamp;
};
const blank = (): Verified => ({
  at: Date.now(), looked: Date.now(), pos: { sequence: 0, head: "" }, lastPrune: { sequence: 0, previous: "" }, refs: new Map(), once: new Map(),
  claims: new Set(), outstanding: new Map(), removed: new Set(), heads: new Map(), rows: new Map(), stamps: new Map(),
  items: new Map(), oldest: Infinity,
});
// Each process keeps what it has verified itself. The files stay the only
// authority: nothing is written from here, and any doubt starts from nothing.
const verified = new Map<string, Verified>();

// The change time moves with every write, rename, link and permission change.
// A second write within the clock's resolution does not show, so a recent
// stamp (or one from a clock that runs ahead) never counts as unchanged.
function stamp(path: string): Stamp | undefined {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return s && { id: [s.dev, s.ino, s.mode, s.uid, s.nlink, s.size, s.mtimeNs, s.ctimeNs].join(":"),
    settled: Number((s.mtimeNs > s.ctimeNs ? s.mtimeNs : s.ctimeNs) / 1000000n) < Date.now() - 2000 };
}
const unchanged = (before: Stamp | undefined, now: Stamp | undefined) => !!before?.settled && before.id === now?.id;
function freeze<T>(value: T): T {
  if (value && typeof value === "object") Object.values(Object.freeze(value)).forEach(freeze);
  return value;
}

function accept(s: Verified, n: number, ref: Reference) {
  ensure(ref.previous === s.pos.head && ref.sequence === n);
  if (ref.type === "commit") {
    ensure(hash(ref.digest));
    if (ref.once !== undefined) {
      ensure(hash(ref.once) && !s.once.has(ref.once) && (ref.binding === undefined || hash(ref.binding)));
      s.once.set(ref.once, ref.binding);
    }
    if (ref.claim) {
      const { request, approval, effect } = ref.claim;
      for (const key of [request, approval].filter(k => k !== undefined)) {
        ensure(hash(key) && !s.claims.has(key));
        s.claims.add(key);
      }
      if (effect) {
        ensure(hash(effect) && !s.outstanding.has(effect));
        s.outstanding.set(effect, request);
      }
    }
    if (ref.release) {
      const { effect, request } = ref.release;
      ensure(hash(effect) && hash(request) && s.outstanding.get(effect) === request);
      s.outstanding.delete(effect);
    }
    s.refs.set(n, ref);
  } else {
    ensure(ref.type === "prune" && time(ref.at) && historyDays(ref.days) > 0 && ref.ranges.length);
    for (const { first, last } of ref.ranges) {
      ensure(Number.isSafeInteger(first) && Number.isSafeInteger(last) && first > 0 && first <= last && last < n);
      for (let i = first; i <= last; i++) {
        ensure(s.refs.has(i) && !s.removed.has(i));
        s.removed.add(i);
        const row = s.rows.get(i);
        if (row) {
          const entries = s.items.get(row.receipt.item)!;
          entries.delete(row);
          if (!entries.size) s.items.delete(row.receipt.item);
        }
      }
    }
    s.lastPrune = { sequence: n, previous: ref.previous };
    s.oldest = Infinity; // status remains pruned from now on
  }
  s.pos = { sequence: n, head: fingerprint(ref) };
  s.heads.set(n, s.pos.head);
}
function entry(dir: string, n: number, ref: Commit) {
  const row = read<Entry>(join(dir, slot(n)));
  ensure(row.receipt.sequence === n && row.previous === ref.previous && fingerprint(row) === ref.digest);
  validate(row.receipt);
  return freeze(row);
}

// Verify everything that `s` does not hold yet, and that the rest is still in
// place. With an empty `s` that is the complete history. `quick` relies on the
// two folders for older files, so it does not notice one overwritten in place.
// It still answers from the verified copy, and `scan` limits it to one minute.
function verify(cfg: Config, key: string, s: Verified, quick: boolean) {
  const witness = witnessPath(cfg), dir = events(cfg), fresh = s.origin === undefined;
  ensure(directory(witness));
  const origin = read<Position>(join(witness, "origin"));
  ensure(origin.sequence === 0 && hash(origin.head) && (fresh || origin.head === s.origin));
  let local: Position;
  try {
    local = read<Position>(position(cfg));
    ensure(Number.isSafeInteger(local.sequence) && local.sequence >= 0 && hash(local.head));
  } catch { throw new Damage(0); }
  if (fresh) {
    s.origin = origin.head;
    s.pos = origin;
  }
  function restamp(path: string, check: () => void) {
    const now = stamp(path);
    if (!fresh && unchanged(s.stamps.get(path), now)) return;
    check();
    s.stamps.set(path, now!);
  }

  const before = s.pos.sequence, folder = stamp(witness);
  let total = before;
  if (!unchanged(s.witness, folder) || local.sequence !== before) {
    const files = readdirSync(witness).filter(name => name !== "origin").sort();
    total = files.length;
    if (!fresh) {
      // Another process may be between its files. Look before changing `s`.
      ensure(total >= before && files.slice(0, before).every((name, i) => name === slot(i + 1)));
      ensure(total === local.sequence || total === local.sequence + 1 &&
        read<Reference>(join(witness, slot(total))).type === "prune");
      ensure(total === before || !exists(join(dir, slot(total + 1))));
      if (total > before) verified.delete(key);
    }
    for (let n = before + 1; n <= total; n++) {
      try {
        ensure(files[n - 1] === slot(n));
        restamp(join(witness, slot(n)), () => accept(s, n, read<Reference>(join(witness, slot(n)))));
      } catch { throw new Damage(n, Math.max(n, total, local.sequence)); }
    }
  }
  const { sequence, head } = s.pos;
  // Publishing a prune authorisation precedes erasure. A crash immediately
  // after that publication is recoverable without trusting the local copy.
  const interrupted = sequence > 0 && s.lastPrune.sequence === sequence && local.sequence === sequence - 1 &&
    local.head === s.lastPrune.previous;
  if (!interrupted && (sequence !== local.sequence || head !== local.head))
    throw new Damage(Math.min(sequence, local.sequence) + (sequence === local.sequence ? 0 : 1), Math.max(sequence, local.sequence));

  const shelf = stamp(dir);
  if (fresh || sequence !== before || (shelf || s.events) && !unchanged(s.events, shelf)) {
    const names = new Set(directory(dir) ? readdirSync(dir) : []);
    for (const [n, ref] of s.refs) {
      const name = slot(n), present = names.delete(name);
      if (!present && s.removed.has(n)) {
        s.rows.delete(n);
        s.stamps.delete(join(dir, name));
        continue;
      }
      if (!present) {
        let last = n;
        for (const i of s.refs.keys()) if (i > n && !s.removed.has(i) && !names.has(slot(i))) last = i;
        throw new Damage(n, last);
      }
      if (s.rows.has(n)) continue;
      try { restamp(join(dir, name), () => {
        const row = entry(dir, n, ref);
        s.rows.set(n, row);
        // A restored file awaiting erasure must never re-enter the index.
        if (s.removed.has(n)) return;
        const { item, at } = row.receipt;
        const entries = s.items.get(item) ?? new Set<Entry>();
        entries.add(row);
        s.items.set(item, entries);
        if (!s.removed.size) s.oldest = Math.min(s.oldest, at);
      }); }
      catch { throw new Damage(n); }
    }
    if (names.size) throw new Damage(sequence + 1, sequence + names.size);
  }
  // A new receipt changes both folders. So does an exchanged older file.
  if (!fresh && (!quick || s.witness?.id !== folder?.id || s.events?.id !== shelf?.id)) {
    for (const [n, expected] of s.heads) restamp(join(witness, slot(n)), () =>
      ensure(fingerprint(read(join(witness, slot(n)))) === expected));
    for (const n of s.rows.keys()) restamp(join(dir, slot(n)), () => entry(dir, n, s.refs.get(n)!));
  }
  if (fresh && exists(join(witness, slot(sequence + 1)))) throw Error("History changed");
  if (!quick) s.looked = Date.now();
  s.witness = folder;
  s.events = shelf;
  return interrupted;
}

// `patient` leaves a doubt about a kept copy to the caller, which waits for a
// writer to finish. Otherwise the complete history is verified at once.
function scan(cfg: Config, quick = false, patient = false) {
  const key = resolve(cfg.dataDir);
  let s = verified.get(key), interrupted: boolean | undefined;
  if (s && Math.abs(Date.now() - s.looked) >= 60000) quick = false;
  // Unreported changes on the storage itself have no stamp. Reread them daily.
  if (s && !quick && Math.abs(Date.now() - s.at) >= day) s = undefined;
  if (s) {
    try { interrupted = verify(cfg, key, s, quick); }
    catch (error) { if (patient && verified.has(key)) throw error; }
  }
  if (!s || interrupted === undefined) {
    verified.delete(key);
    s = blank();
    interrupted = verify(cfg, key, s, false);
  }
  verified.set(key, s);
  return { ...s, interrupted };
}

// Whole-installation status and retention need every row. A scoped read
// must never materialise this list, even when a full integrity check ran.
function all(state: ReturnType<typeof scan>) {
  const kept = [...state.rows], { removed } = state;
  return { ...state,
    rows: kept.filter(([n]) => !removed.has(n)).map(([, row]) => row),
    purge: kept.filter(([n]) => removed.has(n)).map(([n]) => n) };
}

// The admin page and the runner share this history. Another process holding
// the lock for one receipt is normal: wait for it briefly. An abandoned lock
// still refuses the write, and damage that stays is still reported.
const lockPath = (cfg: Config) => join(cfg.dataDir, ".action-history-lock");
const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
function exclusive<T>(cfg: Config, fn: () => T) {
  ensure(!projection || projection.key !== resolve(cfg.dataDir));
  const lock = lockPath(cfg);
  for (let left = 50; ; left--) {
    try { mkdirSync(lock, { mode: 0o700 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !left) throw error;
      pause(20);
    }
  }
  try { return fn(); } finally { rmdirSync(lock); }
}
// For readers without the lock. A receipt, its commitment and the position are
// three files: a scan that meets a writer between them is repeated.
function settledScan(cfg: Config, quick = false) {
  const batch = projection?.key === resolve(cfg.dataDir) ? projection : undefined;
  if (batch?.state) return batch.state;
  const until = performance.now() + 500;
  for (let first = true; ; first = false) {
    const before = exists(lockPath(cfg)), late = performance.now() >= until;
    try {
      const state = scan(cfg, batch ? false : quick, first || before && !late);
      if (batch) batch.state = state;
      return state;
    } catch (error) {
      if (!first && (late || !before && !exists(lockPath(cfg)))) throw error;
      pause(20);
    }
  }
}

// A single synchronous, read-only projection can consult multiple original
// readers. Verify the complete witness on the first lookup, then answer
// from that exact version. No snapshot escapes into a subsequent request.
type Projection = { key: string; state?: ReturnType<typeof scan> };
let projection: Projection | undefined;
export function withVerifiedHistory<T>(cfg: Config, read: () => T): T {
  ensure(!projection);
  const batch: Projection = { key: resolve(cfg.dataDir) };
  projection = batch;
  let result: T;
  try {
    result = read();
    ensure(typeof (result as { then?: unknown } | undefined)?.then !== "function");
  } finally { projection = undefined; }
  if (batch.state) {
    const latest = settledScan(cfg, true);
    ensure(latest.pos.head === batch.state.pos.head && latest.interrupted === batch.state.interrupted);
  }
  return result;
}
function commit(cfg: Config, ref: Reference) {
  write(join(witnessPath(cfg), slot(ref.sequence)), ref);
  advance(cfg, { sequence: ref.sequence, head: fingerprint(ref) });
}
function duplicate(): never {
  throw Object.assign(Error("Protected request already claimed"), { code: "EEXIST" });
}
const keyFor = (type: string, value: string) => fingerprint(["action-history/v1", type, value]);

function append(cfg: Config, input: Input, event?: ActionEvent, once?: string, binding?: string) {
  historyDays(cfg.actionHistoryDays);
  return exclusive(cfg, () => {
    const state = scan(cfg);
    ensure(!state.interrupted && state.rows.size === state.refs.size - state.removed.size);
    if (once !== undefined) {
      ensure(hash(once) && (binding === undefined || hash(binding)));
      if (state.once.has(once)) {
        ensure(state.once.get(once) === binding);
        return false;
      }
    }
    const sequence = state.pos.sequence + 1, previous = state.pos.head;
    const receipt = { ...input, sequence };
    validate(receipt);
    const row: Entry = { ...(event ?? { type: "lifecycle" as const }), previous, receipt };
    const ref: Extract<Reference, { type: "commit" }> = {
      type: "commit", sequence, previous, digest: fingerprint(row), ...(once && { once, binding }),
    };
    const request = keyFor("request", input.request);
    const effect = input.effect && keyFor("effect", input.effect);
    if (event?.type === "attempt") {
      const approval = event.exact && input.approval ? keyFor("approval", input.approval) : undefined;
      if (state.claims.has(request) || approval && state.claims.has(approval) || effect && state.outstanding.has(effect))
        duplicate();
      ref.claim = { request, approval, effect };
    }
    if (effect && state.outstanding.get(effect) === request &&
        (event?.type === "outcome" && event.result === "stopped" && !event.response ||
         input.kind === "reconciled" && input.reason === "absent")) ref.release = { effect, request };
    const dir = events(cfg);
    if (!directory(dir)) {
      mkdirSync(dir, { mode: 0o700 });
      syncDirectory(cfg.dataDir);
    }
    write(join(dir, slot(sequence)), row);
    commit(cfg, ref);
    return true;
  });
}

export function hasReceipt(cfg: Config, once: string, binding?: string) {
  ensure(hash(once));
  const state = settledScan(cfg, true);
  return state.once.has(once) && (binding === undefined || state.once.get(once) === binding);
}
export function appendReceipt(cfg: Config, input: Input, once?: string, binding?: string) {
  return append(cfg, input, undefined, once, binding);
}

function current(cfg: Config, now: number) {
  const days = historyDays(currentConfig(cfg).actionHistoryDays);
  ensure(time(now));
  const state = all(settledScan(cfg));
  const retained = state.rows.filter(({ receipt }) => !expired(receipt.at, now, days));
  return { ...state, days, retained };
}

function forItem(cfg: Config, item: string, now: number) {
  const days = historyDays(currentConfig(cfg).actionHistoryDays);
  ensure(time(now));
  const state = settledScan(cfg);
  const retained = [...(state.items.get(item) ?? [])].filter(({ receipt }) => !expired(receipt.at, now, days));
  return { days, retained, pruned: !!state.removed.size || expired(state.oldest, now, days) };
}

// Check completeness even when an entire checkpoint directory disappeared.
// Return no history or identifiers. Older entries may have expired, in which
// case the caller must also check the surviving opaque witness keys.
export function verifyCheckpoints(cfg: Config, service: string, present: ReadonlySet<string>) {
  ensure(hash(service));
  const state = current(cfg, Date.now());
  ensure(!state.interrupted && !state.purge.length);
  for (const { receipt } of state.retained)
    if (receipt.service === service && receipt.reason === "checkpoint") ensure(present.has(receipt.item));
  return { pruned: !!state.removed.size || state.retained.length !== state.rows.length };
}

export function inspectHistory(cfg: Config, item: string, now = Date.now()): HistoryView {
  try {
    ensure(hash(item));
    const state = forItem(cfg, item, now);
    const ledger = effectLedger(cfg.dataDir);
    const rows = state.retained.map(e => {
      const r = e.receipt;
      // An action journal write can succeed just before a crash recording
      // the execution outcome. Do not project success across that gap.
      if (e.type === "outcome" && e.execution && (e.result === "observed" || e.result === "changed")) {
        const settled = ledger.read(e.execution.effect, r.request);
        if (settled?.claim.binding !== e.execution.binding || settled.state !== e.result)
          return { ...r, kind: "unknown", reason: "unknown", result: undefined };
      }
      return r;
    });
    const until = rows.reduce((n, r) => Math.min(n, r.at + state.days * day), Infinity);
    return {
      status: state.pruned ? "pruned" : rows.length ? "verified" : "empty",
      ...(state.days && time(until) ? { expiresAt: until } : {}), rows,
    };
  } catch (e) { return e instanceof Damage ? { status: "damaged", range: e.range, rows: [] } : { status: "unavailable", rows: [] }; }
}

export function historyStatus(cfg: Config, now = Date.now()) {
  try {
    const state = current(cfg, now);
    return {
      status: state.removed.size ? "pruned" : state.rows.length ? "verified" : "empty",
      sequence: state.pos.sequence, retained: state.retained.length, pruned: state.removed.size,
      due: state.rows.length - state.retained.length + state.purge.length,
      pending: state.interrupted || !!state.purge.length, days: state.days,
    };
  } catch (e) { return e instanceof Damage ? { status: "damaged", range: e.range } : { status: "unavailable" }; }
}

// Retention is based on each event's time, never directory order, file mtime
// or the lifetime of a related grant. Never accept a cutoff from a client.
export function pruneHistory(cfg: Config, now = Date.now()) {
  ensure(time(now));
  const days = historyDays(currentConfig(cfg).actionHistoryDays);
  return exclusive(cfg, () => {
    const state = all(scan(cfg));
    if (state.interrupted) advance(cfg, state.pos);
    const ranges: Range[] = [];
    const purge = [...state.purge];
    for (const { receipt } of state.rows) {
      if (!expired(receipt.at, now, days)) continue;
      const n = receipt.sequence, last = ranges.at(-1);
      if (last && last.last + 1 === n) last.last = n;
      else ranges.push({ first: n, last: n });
      purge.push(n);
    }
    ensure(historyDays(currentConfig(cfg).actionHistoryDays) === days);
    if (ranges.length) commit(cfg, {
      type: "prune", sequence: state.pos.sequence + 1, previous: state.pos.head, at: now, days, ranges,
    });
    if (purge.length) {
      // Verify the independent authorisation before removing even one file.
      const authorised = scan(cfg);
      for (const n of purge) {
        ensure(authorised.removed.has(n));
        unlinkSync(join(events(cfg), slot(n)));
      }
      syncDirectory(events(cfg));
    }
    return purge.length;
  });
}

export function sweepHistory(cfg: Config, unavailable: () => void) {
  try {
    if (!exists(position(cfg)) && !exists(witnessPath(cfg)) && !exists(events(cfg))) return;
    const status = historyStatus(cfg);
    if (status.status === "damaged" || status.status === "unavailable") return unavailable();
    if (status.due || status.pending) pruneHistory(cfg);
  } catch { unavailable(); }
}

// Keep #178 activity, review and owner controls on the same verified read.
// No separate unpruned index or dashboard snapshot. The verified copy above
// answers only after the files were checked again.
export function actionEvents(cfg: Config, item: string, now: number) {
  return forItem(cfg, item, now).retained.flatMap(({ receipt, previous, ...event }) =>
    event.type !== "lifecycle" ? [event as ActionEvent] : []);
}

export function verifyIntent(cfg: Config, decision: string, descriptor: string, request: string, now: number) {
  const state = current(cfg, now);
  const pair = state.retained.filter(e => e.type !== "lifecycle" && e.decision === decision &&
    e.descriptor === descriptor && e.request === request);
  return !state.interrupted && !state.purge.length && pair.length === 2 &&
    pair[0].type === "decision" && pair[0].status === "allow" && pair[1].type === "attempt";
}

// Receipts also drive the earlier call and restriction projections. Reject
// extra fields even from an adapter, including inside the compatibility data.
function validateEvent(e: ActionEvent) {
  const shape = (value: object, allowed: string[]) => Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(k => allowed.includes(k));
  const extra = e.type === "decision" ? ["status", "reasons"] : e.type === "review" ? ["status"] :
    e.type === "outcome" ? ["result", "resultRef", "response"] : [];
  ensure(shape(e, ["type", "format", "at", "request", "decision", "actor", "service", "item", "scope", "policy",
    "evidence", "descriptor", "correlation", "sources", "detail", "exact", "execution", "call", "approval", "grant", ...extra]));
  ensure(e.format === "factory-action-event/v1" && e.sources.every(hash) && /^[a-f0-9-]{36}$/.test(e.decision) &&
    (e.exact === undefined || typeof e.exact === "boolean") &&
    shape(e.detail, ["attempt", "projects", "payload", "audience", "target", "rule", "mandate"]));
  if (e.execution !== undefined) ensure(shape(e.execution, ["effect", "binding", "attempt", "run", "parent"]) &&
    hash(e.execution.binding) && e.execution.attempt === e.detail.attempt);
  const c = e.call;
  if (c !== undefined) ensure(shape(c, ["session", "operation", "purpose", "cuts"]) &&
    ["build", "accept", "check", "export", "triage", "improvement", "workbench", "other"].includes(c.purpose) &&
    c.cuts.every(cut => shape(cut, ["field", "value"]) && hash(cut.value) &&
      ["source", "provider", "model", "tool", "destination"].includes(cut.field)));
  if (e.type === "decision") ensure(["allow", "deny", "review"].includes(e.status) &&
    e.reasons.length && e.reasons.every(code => reasons.includes(code)));
  else if (e.type === "review") ensure(e.status === "required");
  else if (e.type === "outcome") ensure(["observed", "changed", "unknown", "stopped"].includes(e.result) &&
    (e.resultRef === undefined || e.result === "observed" && hash(e.resultRef) &&
      (e.call?.operation === "model" || e.call?.operation === "source-read")) &&
    (e.response === undefined || e.result === "stopped" && e.call?.operation === "model" &&
      ["refused", "invalid", "provider", "limit"].includes(e.response)));
  else ensure(e.type === "attempt");
}

export function recordAction(cfg: Config, e: ActionEvent) {
  validateEvent(e);
  const kind = e.type === "decision" ? e.status === "allow" ? "allowed" : e.status === "deny" ? "blocked" : "pending"
    : e.type === "attempt" ? "dispatch" : e.type === "outcome" ? e.result : "review";
  // An explicit remote response confirms delivery, even without usable
  // output. Preserve the distinction from a stop before the request left.
  const reason = e.type === "decision" ? e.reasons[0] : e.type === "outcome" && e.response ? "observed" : kind;
  const r: Input = {
    ...e.detail, item: e.item, actor: e.actor, service: e.service, request: e.request,
    correlation: e.correlation, policy: e.policy, evidence: e.evidence, scope: e.scope, descriptor: e.descriptor,
    operation: e.call?.operation ?? "unsupported", kind, reason: reasons.includes(reason) ? reason : "unavailable",
    at: e.at, source: fingerprint(e.sources), session: e.call?.session, grant: e.grant, approval: e.approval,
    ...(e.execution && { run: e.execution.run, effect: e.execution.effect, parent: e.execution.parent }),
    ...(e.type === "outcome" && { result: e.resultRef ?? fingerprint([e.request, e.descriptor, e.result]) }),
  };
  append(cfg, r, e);
}
