// Private host snapshots. Each successful append binds the entire prefix to
// the independent action witness. Only digests enter the shared history.
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendReceipt, hasReceipt, verifyCheckpoints } from "./action-history.ts";
import { regular } from "./archive-files.ts";
import { sessionKey } from "./agent-limits.ts";
import type { State } from "./workbench-session-plan.ts";
import type { Config } from "./config.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";

const limit = 2 * 1024 * 1024, slots = 256;
const service = fingerprint("workbench-session/v1");
const slotKey = (id: string, n: number) => fingerprint([service, id, n]);
export function supervisedSession(cfg: Config, sessionKey: string) {
  return hasReceipt(cfg, slotKey(fingerprint([service, sessionKey]), 1));
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Session checkpoint unavailable");
}
function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  check(stat.isDirectory() && (process.platform === "win32" || stat.uid === process.getuid!() && !(stat.mode & 0o077)));
  return true;
}

export function sessionStore<T>(cfg: Config, key: string) {
  check(cfg.dataDir && typeof key === "string" && !!key.trim());
  return byId<T>(cfg, fingerprint([service, key]));
}

function byId<T>(cfg: Config, id: string) {
  const root = join(cfg.dataDir, "workbench-sessions"), dir = join(root, id);
  const slot = (n: number) => slotKey(id, n);
  const file = (n: number) => join(dir, n + ".json");

  function latest() {
    const count = directory(root) && directory(dir) ? readdirSync(dir).length : 0;
    check(count <= slots);
    let head = id, at = 0, value: T | undefined;
    for (let i = 1; i <= count; i++) {
      const path = file(i);
      if (process.platform !== "win32") check(lstatSync(path).uid === process.getuid!());
      const bytes = regular(path, limit, true).data;
      const row = JSON.parse(bytes.toString("utf8"));
      check(row.previous === head && row.at >= at && Object.hasOwn(row, "value"));
      head = digest(bytes);
      at = row.at;
      value = row.value;
    }
    // A lost suffix (including a deleted directory) cannot reset the turn.
    check((!count || hasReceipt(cfg, slot(count), head)) && !hasReceipt(cfg, slot(count + 1)));
    return { version: count, head, at, value };
  }
  function read() {
    try {
      const { version, value } = latest();
      return version ? { version, value: value! } : undefined;
    } catch { throw Error("Session checkpoint unavailable"); }
  }
  function append(expectedVersion: number, value: T, at: number) {
    try {
      const before = latest();
      if (before.version !== expectedVersion || before.version >= slots) return false;
      check(value !== undefined && Number.isSafeInteger(at) && at >= before.at && at <= 8640000000000000);
      const bytes = canonicalJSON({ previous: before.head, at, value });
      check(Buffer.byteLength(bytes) <= limit);
      for (const path of [root, dir]) {
        mkdirSync(path, { recursive: true, mode: 0o700 });
        check(directory(path));
      }
      syncDirectory(cfg.dataDir);
      syncDirectory(root);
      // Two workers starting from the same version compete for one slot.
      // An interrupted or unwitnessed write must stay held, never overwritten.
      const n = before.version + 1, request = slot(n), head = digest(bytes);
      writeFileSync(file(n), bytes, { flag: "wx", mode: 0o600, flush: true });
      syncDirectory(dir);
      return appendReceipt(cfg, {
        operation: "control", kind: "observed", reason: "checkpoint", at, item: id,
        actor: service, service, projects: [], correlation: id, scope: id, request, attempt: request,
        policy: service, evidence: before.head, descriptor: head,
      }, request, head);
    } catch { return false; }
  }
  return { read, append, slots, limit, updatedAt: () => latest().at };
}

// Assistant process only. Both projections include withdrawn deployments.
// Failure to verify a head makes the report unavailable, never a zero total.
export function* attributedSessions(cfg: Config) {
  const root = join(cfg.dataDir, "workbench-sessions");
  const ids = new Set(directory(root) ? readdirSync(root) : []);
  const { pruned } = verifyCheckpoints(cfg, service, ids);
  if (pruned) {
    // After retention, the witness keeps one-way slot keys only. Check all
    // registered sessions, including models no longer in the active list.
    const registrations = join(cfg.dataDir, "agent-limits");
    for (const key of directory(registrations) ? readdirSync(registrations) : [])
      check(ids.has(fingerprint([service, key])) || !supervisedSession(cfg, key));
  }
  for (const id of ids) {
    check(/^[a-f0-9]{64}$/.test(id));
    const state = byId<State>(cfg, id).read()?.value;
    if (!state?.attribution || !state?.session?.session) continue;
    check(id === fingerprint([service, sessionKey(state.session.session)]));
    yield state;
  }
}

// Operator status only. Do not expose any author, content or account.
export function installedUsage(cfg: Config) {
  const totals = new Map<string, { model: string; input: number; output: number; unknown: number }>();
  for (const state of attributedSessions(cfg)) {
    const model = state.session.model;
    const row = totals.get(model) ?? { model, input: 0, output: 0, unknown: 0 };
    for (const step of state.steps) {
      if ("id" in step.result) continue;
      const usage = step.result.result.usage;
      if (usage?.input === undefined || !usage.output) row.unknown++;
      else {
        row.input += usage.input;
        row.output += usage.output;
        check(Number.isSafeInteger(row.input) && Number.isSafeInteger(row.output));
      }
    }
    if (state.pending?.intent.operation === "model" && (state.sent || state.status === "running")) row.unknown++;
    totals.set(model, row);
  }
  return [...totals.values()].sort((a, b) => a.model.localeCompare(b.model));
}
