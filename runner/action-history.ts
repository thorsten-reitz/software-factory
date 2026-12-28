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
function scan(cfg: Config) {
  const witness = witnessPath(cfg);
  ensure(directory(witness));
  const origin = read<Position>(join(witness, "origin"));
  ensure(origin.sequence === 0 && hash(origin.head));
  let local: Position;
  try {
    local = read<Position>(position(cfg));
    ensure(Number.isSafeInteger(local.sequence) && local.sequence >= 0 && hash(local.head));
  } catch { throw new Damage(0); }
  const refs = new Map<number, Extract<Reference, { type: "commit" }>>();
  const once = new Map<string, string | undefined>();
  const claims = new Set<string>(), outstanding = new Map<string, string>(), removed = new Set<number>();
  const files = readdirSync(witness).filter(name => name !== "origin").sort();
  let { head, sequence } = origin;
  let lastPrune = 0;
  for (const name of files) {
    const n = ++sequence;
    try {
      ensure(name === slot(n));
      const ref = read<Reference>(join(witness, name));
      ensure(ref.previous === head && ref.sequence === n);
      if (ref.type === "commit") {
        ensure(hash(ref.digest));
        if (ref.once !== undefined) {
          ensure(hash(ref.once) && !once.has(ref.once) && (ref.binding === undefined || hash(ref.binding)));
          once.set(ref.once, ref.binding);
        }
        if (ref.claim) {
          const { request, approval, effect } = ref.claim;
          for (const key of [request, approval].filter(k => k !== undefined)) {
            ensure(hash(key) && !claims.has(key));
            claims.add(key);
          }
          if (effect) {
            ensure(hash(effect) && !outstanding.has(effect));
            outstanding.set(effect, request);
          }
        }
        if (ref.release) {
          const { effect, request } = ref.release;
          ensure(hash(effect) && hash(request) && outstanding.get(effect) === request);
          outstanding.delete(effect);
        }
        refs.set(n, ref);
      } else {
        ensure(ref.type === "prune" && time(ref.at) && historyDays(ref.days) > 0 && ref.ranges.length);
        for (const { first, last } of ref.ranges) {
          ensure(Number.isSafeInteger(first) && Number.isSafeInteger(last) && first > 0 && first <= last && last < n);
          for (let i = first; i <= last; i++) {
            ensure(refs.has(i) && !removed.has(i));
            removed.add(i);
          }
        }
        lastPrune = n;
      }
      head = fingerprint(ref);
    } catch { throw new Damage(n, Math.max(n, files.length, local.sequence)); }
  }
  // Publishing a prune authorisation precedes erasure. A crash immediately
  // after that publication is recoverable without trusting the local copy.
  const interrupted = sequence > 0 && lastPrune === sequence && local.sequence === sequence - 1 &&
    local.head === read<Reference>(join(witness, slot(sequence))).previous;
  if (!interrupted && (sequence !== local.sequence || head !== local.head))
    throw new Damage(Math.min(sequence, local.sequence) + (sequence === local.sequence ? 0 : 1), Math.max(sequence, local.sequence));

  const dir = events(cfg);
  const names = new Set(directory(dir) ? readdirSync(dir) : []);
  const rows: Entry[] = [], purge: number[] = [];
  for (const [n, ref] of refs) {
    const name = slot(n), present = names.delete(name);
    if (!present && removed.has(n)) continue;
    if (!present) {
      let last = n;
      for (const i of refs.keys()) if (i > n && !removed.has(i) && !names.has(slot(i))) last = i;
      throw new Damage(n, last);
    }
    try {
      const row = read<Entry>(join(dir, name));
      ensure(row.receipt.sequence === n && row.previous === ref.previous && fingerprint(row) === ref.digest);
      validate(row.receipt);
      if (removed.has(n)) purge.push(n);
      else rows.push(row);
    } catch { throw new Damage(n); }
  }
  if (names.size) throw new Damage(sequence + 1, sequence + names.size);
  if (exists(join(witness, slot(sequence + 1)))) throw Error("History changed");
  return { rows, pos: { sequence, head }, once, claims, outstanding, removed, purge, interrupted };
}

// The admin page and the runner share this history. Another process holding
// the lock for one receipt is normal: wait for it briefly. An abandoned lock
// still refuses the write, and damage that stays is still reported.
const lockPath = (cfg: Config) => join(cfg.dataDir, ".action-history-lock");
const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
function exclusive<T>(cfg: Config, fn: () => T) {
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
function settledScan(cfg: Config) {
  for (let left = 5; ; left--) {
    const before = exists(lockPath(cfg));
    try { return scan(cfg); }
    catch (error) {
      if (!left || (!before && !exists(lockPath(cfg)) && left < 5)) throw error;
      pause(20);
    }
  }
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
    ensure(!state.interrupted && !state.purge.length);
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
  const state = settledScan(cfg);
  return state.once.has(once) && (binding === undefined || state.once.get(once) === binding);
}
export function appendReceipt(cfg: Config, input: Input, once?: string, binding?: string) {
  return append(cfg, input, undefined, once, binding);
}

function current(cfg: Config, now: number) {
  const days = historyDays(currentConfig(cfg).actionHistoryDays);
  ensure(time(now));
  const state = settledScan(cfg);
  const retained = state.rows.filter(({ receipt }) => !expired(receipt.at, now, days));
  return { ...state, days, retained };
}
export function inspectHistory(cfg: Config, item: string, now = Date.now()): HistoryView {
  try {
    ensure(hash(item));
    const state = current(cfg, now);
    const ledger = effectLedger(cfg.dataDir);
    const rows = state.retained.filter(e => e.receipt.item === item).map(e => {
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
      status: state.removed.size || state.rows.length !== state.retained.length ? "pruned" : rows.length ? "verified" : "empty",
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
    const state = scan(cfg);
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
// No separate unpruned index, dashboard snapshot or receipt cache.
export function actionEvents(cfg: Config, item: string, now: number) {
  return current(cfg, now).retained.flatMap(({ receipt, previous, ...event }) =>
    receipt.item === item && event.type !== "lifecycle" ? [event as ActionEvent] : []);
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
