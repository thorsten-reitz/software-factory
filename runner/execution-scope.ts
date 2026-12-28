// The runner owns durable attempts and the receiver ledger. Workspace readers
// get fixed vocabulary and a correlation reference. An owner can append only
// a stop intent, never a replacement action, result or grant.
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { runReceipt } from "./action-lifecycle.ts";
import { witnessPath } from "./action-history.ts";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { owns, registration, sessionKey } from "./agent-limits.ts";
import { agentRoutes, type AgentRoute } from "./agent-routes.ts";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { effectLedger, type EffectEntry } from "./execution-effects.ts";
import { fingerprint, syncDirectory } from "./security-action-events.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { supervisedSession } from "./workbench-session-store.ts";
import type { Session } from "./sessions.ts";

export type ExecutionView = {
  status: "queued" | "stopped" | "blocked" | "in-flight" | "unknown" | "confirmed";
  reason: "waiting" | "cancelled" | "revoked" | "policy" | "approval" | "checkpoint" |
    "running" | "uncertain" | "received" | "permission" | "unavailable";
  at: number; correlation: string; stop?: string; stopRequested?: boolean;
  last?: { operation: string; at: number; result: "observed" | "changed" };
};
export type Hold = "revoked" | "policy" | "checkpoint" | "permission" | "unavailable";
export type Restrictions = { operations: string[]; models: string[]; tools: string[]; audiences: string[]; destinations: string[] };
export type Run = {
  id: string; at: number; session: string; attempt: string; item: string; principal: string;
  project: string; repo: string; correlation: string; checkpoint: string; plan: string; registration: string;
  mode: "initial" | "child" | "resume" | "restore" | "retry";
  authority?: { actor: string; service: string; projects: string[]; mandate?: string };
  previous?: string; limits: Restrictions[];
  steps: { effect: string; operation: string; route: AgentRoute; request: string; basis: string; approval?: string }[];
};
type Stop = { at: number; actor: string; reference: string; run?: string };
type Block = { at: number; reason: Hold };
// One immutable request per host plan. Only selection offsets and bindings
// cross the request boundary. No executable steps, file paths or draft text.
export type WorkbenchIntent = {
  plan: string; draft: string; start: number; end: number; lang: "en" | "de"; at: number; proposalId: string;
};
export type ContinuationSettings = { driver: string; provider: string; model: string; effort: string };
export type ContinuationIntent = {
  action: "resume" | "retry"; settings: ContinuationSettings; request: string; base: string;
  actor: string; draft: string; policy: string; source: string; at: number;
  transfer?: boolean; material?: string;
};
const root = (cfg: Config) => resolve(cfg.dataDir, "execution-runs");
const hash = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Execution state unavailable");
}
function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  check(stat.isDirectory() && (process.platform === "win32" || (stat.uid === process.getuid!() && !(stat.mode & 0o077))));
  return true;
}

// A projection in the dispatcher's process can report a live call. A new
// process sees unknown until the receiver or an observation settles it.
const ledgers = new Map<string, ReturnType<typeof effectLedger>>();
export function currentEffects(cfg: Config) {
  const dir = resolve(cfg.dataDir);
  if (!ledgers.has(dir)) ledgers.set(dir, effectLedger(dir));
  return ledgers.get(dir)!;
}

function live(run: Run) {
  const { item, repo, project, correlation, at } = run;
  return { item, repo, project, correlation, at, run: fingerprint(run) };
}
type Slots = {
  conversation: string;
  workbench: WorkbenchIntent; withdrawal: Stop; refusal: Block;
  continuation: ContinuationIntent; pickup: string; declined: Block; settled: string;
  run: Run; owner: string; chain: string; stop: Stop; block: Block;
  next: string; live: ReturnType<typeof live>; reviewed: string;
};
const pins = ["item", "repo", "project", "correlation"] as const;
const runPins = [...pins, "id", "session", "attempt", "principal", "checkpoint", "plan", "registration"] as const;
const limits = ["operations", "models", "tools", "audiences", "destinations"] as const;
const fields = (v: object, keys: readonly string[]) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).every(k => keys.includes(k));
function validateRun(r: Run, id: string) {
  check(fields(r, [...runPins, "at", "mode", "previous", "steps", "limits", "authority"]) &&
    r.id === id && runPins.every(k => hash(r[k])) && time(r.at) &&
    ["initial", "child", "resume", "restore", "retry"].includes(r.mode) &&
    (r.mode === "initial" ? r.previous === undefined : !!r.previous && hash(r.previous) && r.previous !== id));
  if (r.authority !== undefined) {
    const a = r.authority;
    check(fields(a, ["actor", "service", "projects", "mandate"]) && hash(a.actor) &&
      hash(a.service) && (a.mandate === undefined || hash(a.mandate)) &&
      Array.isArray(a.projects) && a.projects.includes(r.project) && a.projects.every(hash));
  }
  check(Array.isArray(r.limits) && r.limits.every(row => fields(row, limits) &&
    limits.every(k => Array.isArray(row[k]) && row[k].every(hash))));
  check(Array.isArray(r.steps) && r.steps.length && r.steps.length <= 128 && r.steps.every(s =>
    fields(s, ["effect", "request", "route", "operation", "basis", "approval"]) &&
    [s.effect, s.request, s.basis].every(hash) && (s.approval === undefined || hash(s.approval)) &&
    typeof s.route === "string" && Object.hasOwn(agentRoutes, s.route) && agentRoutes[s.route] === s.operation));
  check(new Set(r.steps.map(s => s.effect)).size === r.steps.length &&
    new Set(r.steps.map(s => s.request)).size === r.steps.length);
}
function validate(kind: keyof Slots, id: string, value: Slots[keyof Slots]) {
  check(hash(id));
  if (kind === "run") return validateRun(value as Run, id);
  if (kind === "live") {
    const row = value as Slots["live"];
    check(fields(row, [...pins, "at", "run"]) && pins.every(k => hash(row[k])) && time(row.at) && hash(row.run));
  } else if (kind === "stop" || kind === "withdrawal") {
    const stop = value as Stop;
    check(fields(stop, ["at", "actor", "reference", "run"]) && time(stop.at) && hash(stop.actor) &&
      hash(stop.reference) && (stop.run === undefined || hash(stop.run)));
  } else if (kind === "conversation") {
    // An opaque local message. Only the conversation worker can turn a
    // validated request into a supervised objective.
    check(typeof value === "string" && Buffer.byteLength(value) <= 128 * 1024);
  } else if (kind === "workbench") {
    const intent = value as WorkbenchIntent;
    check(fields(intent, ["plan", "draft", "start", "end", "lang", "at", "proposalId"]) &&
      hash(intent.plan) && hash(intent.draft) && time(intent.at) && ["en", "de"].includes(intent.lang) &&
      typeof intent.proposalId === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(intent.proposalId) &&
      Number.isSafeInteger(intent.start) && Number.isSafeInteger(intent.end) && intent.start >= 0 &&
      intent.start < intent.end && intent.end - intent.start <= 16000);
  } else if (kind === "continuation") {
    const row = value as ContinuationIntent;
    const keys = ["driver", "provider", "model", "effort"] as const;
    check(fields(row, ["action", "settings", "request", "base", "actor", "draft", "policy", "source", "at",
      "transfer", "material"]) && [row.request, row.base, row.actor, row.draft, row.policy, row.source].every(hash) &&
      time(row.at) && fields(row.settings, keys) && keys.every(k => typeof row.settings[k] === "string" &&
        /^[\w][\w.:/+@\[\]-]{0,199}$/.test(row.settings[k])) &&
      (row.action === "resume" ? row.transfer === undefined : row.action === "retry" && typeof row.transfer === "boolean") &&
      (row.transfer ? hash(row.material!) : row.material === undefined));
  } else if (kind === "block" || kind === "refusal" || kind === "declined") {
    const block = value as Block;
    check(fields(block, ["at", "reason"]) && time(block.at) &&
      ["revoked", "policy", "checkpoint", "permission", "unavailable"].includes(block.reason));
  } else check(typeof value === "string" && hash(value) && (kind !== "reviewed" || value === id));
}
function encode(kind: keyof Slots, id: string, value: Slots[keyof Slots]) {
  return canonicalJSON({ value, pin: fingerprint([kind, id, value]) });
}
function read<K extends keyof Slots>(cfg: Config, kind: K, id: string): Slots[K] | undefined {
  check(hash(id));
  if (!directory(root(cfg))) return;
  const dir = join(root(cfg), kind + "-" + id);
  if (!directory(dir)) return;
  check(readdirSync(dir).length === 1);
  const file = join(dir, "entry.json");
  if (process.platform !== "win32") check(lstatSync(file).uid === process.getuid!());
  const raw = regular(file, 512 * 1024, true).data.toString("utf8");
  const { value } = JSON.parse(raw);
  check(raw === encode(kind, id, value));
  validate(kind, id, value);
  return value;
}

// Publish complete records once. A conflicting registration or continuation
// can never replace a previous decision, including after a host restart.
function publish<K extends keyof Slots>(cfg: Config, kind: K, id: string, value: Slots[K]) {
  validate(kind, id, value);
  const existing = read(cfg, kind, id);
  if (existing) return fingerprint(existing) === fingerprint(value);
  const dir = root(cfg);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  check(directory(dir));
  syncDirectory(cfg.dataDir);
  const tmp = join(dir, ".tmp-" + randomUUID());
  const bytes = encode(kind, id, value);
  check(Buffer.byteLength(bytes) <= 512 * 1024);
  mkdirSync(tmp, { mode: 0o700 });
  try {
    writeFileSync(join(tmp, "entry.json"), bytes, { mode: 0o600, flag: "wx", flush: true });
    syncDirectory(tmp);
    const dest = join(dir, kind + "-" + id);
    try { renameSync(tmp, dest); }
    catch (e) { if (!directory(dest)) throw e; }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  syncDirectory(dir);
  return fingerprint(read(cfg, kind, id)) === fingerprint(value);
}

export const runKey = (key: string) => fingerprint(["execution/v1", key]);
export function conversationSlot(cfg: Config, id: string) {
  return {
    read: () => read(cfg, "conversation", id),
    submit: (body: string) => publish(cfg, "conversation", id, body),
  };
}
// The workspace can leave one decision per interrupted attempt. A scheduler
// must win a separate, exclusive pickup before touching retained sessions.
export function continuationRequest(cfg: Config, id: string, intent: ContinuationIntent) {
  return publish(cfg, "continuation", id, intent);
}
export function continuationSlots(cfg: Config, id: string) {
  return {
    read: () => read(cfg, "continuation", id),
    claim: () => publish(cfg, "pickup", id, fingerprint(randomUUID())),
    claimed: () => !!read(cfg, "pickup", id),
    decline: (reason: Hold, at: number) => publish(cfg, "declined", id, { at, reason }),
    declined: () => read(cfg, "declined", id),
    settle: (request: string) => publish(cfg, "settled", id, request),
    settled: () => read(cfg, "settled", id),
  };
}
export function workbenchRequests(cfg: Config, id: string) {
  return {
    read: () => read(cfg, "workbench", id),
    start: (intent: WorkbenchIntent) => publish(cfg, "workbench", id, intent),
    withdraw(reference: string, reader: string) {
      const intent = read(cfg, "workbench", id);
      if (!intent || reference !== fingerprint(["withdraw", id, intent])) return false;
      const stop = { reference, run: id, actor: fingerprint(reader.toLowerCase()), at: Date.now() };
      if (!publish(cfg, "withdrawal", id, stop)) return false;
      // Pickup can race a withdrawal from another process. The attempt and
      // all descendants observe this same stop even if activation finishes later.
      interrupt(cfg, id);
      const run = loadRun(cfg, id);
      if (run && active(cfg, run)) recordHolds(cfg, run);
      return true;
    },
    withdrawn: () => read(cfg, "withdrawal", id),
    refused: () => read(cfg, "refusal", id),
    refuse: (reason: Hold, at: number) => publish(cfg, "refusal", id, { reason, at }),
  };
}
export const executionItem = (repo: string, issue: number) => fingerprint(policyWorkItem(repo, "issue", issue));
export function loadRun(cfg: Config, id: string) {
  return read(cfg, "run", id);
}
/**
 * Does this session belong to the supervised runtime? "unknown": the records cannot be read right now, for example while
 * the assistant is writing a receipt. Nothing may start or publish then, but it is no evidence against a running job.
 */
export function supervision(cfg: Config, session: string, workbench = false): "free" | "held" | "unknown" {
  try {
    const runs = directory(root(cfg));
    // A missing local journal or checkpoint after restore does not erase
    // an enrolment. Older installations without a history keep their routes.
    const live = !workbench && [witnessPath(cfg), join(cfg.dataDir, "workbench-sessions"),
      join(cfg.dataDir, "action-position"), join(cfg.dataDir, "action-events")]
      .some(path => lstatSync(path, { throwIfNoEntry: false }));
    if (!runs && !live) return "free";
    let id = sessionKey(session);
    for (let i = 0; i <= 128; i++) {
      if (runs && read(cfg, "owner", id) || live && supervisedSession(cfg, id)) return "held";
      const grant = registration(cfg, id);
      if (!grant) return i > 0 ? "held" : "free";
      if (!grant.parent) return "free";
      id = grant.parent;
    }
    return "held";
  } catch { return "unknown"; }
}
export const executionHeld = (cfg: Config, session: string, workbench = false) =>
  supervision(cfg, session, workbench) !== "free";

const continuation = (r: Run) => r.mode === "resume" || r.mode === "restore";
const chainKey = (r: Run) => fingerprint([r.item, r.correlation]);
function predecessor(cfg: Config, run: Run) {
  if (run.mode === "initial") return;
  const prior = run.previous && loadRun(cfg, run.previous);
  check(prior && prior.id !== run.id && prior.attempt !== run.attempt &&
    prior.principal === run.principal && pins.every(k => run[k] === prior[k]));
  if (continuation(run)) check(prior.session === run.session && prior.registration === run.registration &&
    prior.checkpoint === run.checkpoint);
  else check(prior.session !== run.session);
  return prior;
}
function registered(cfg: Config, row: Run) {
  const grant = registration(cfg, row.session);
  return !!grant && fingerprint(grant) === row.registration && fingerprint(grant.repo) === row.repo &&
    executionItem(grant.repo, grant.issue) === row.item && (continuation(row) ||
      (row.mode === "child" ? grant.parent === predecessor(cfg, row)?.session : !grant.parent));
}
function active(cfg: Config, row: Run) {
  const record = read(cfg, "live", row.id);
  return record && fingerprint(record) === fingerprint(live(row));
}

// The caller has already verified the current issue and repository grants.
// Follow this session's indexes only. No controls, effects or receipts are
// needed to enforce the additional, original grants of a protected run.
export function sessionReadable(cfg: Config, s: Pick<Session, "sessionId" | "repo" | "issue">,
                                project: string, memberships: string[]): boolean {
  if (!memberships.includes(project)) return false;
  try {
    const key = sessionKey(s.sessionId), grant = registration(cfg, key), owner = read(cfg, "owner", key);
    if (!grant && !owner) return true; // Plain SessionStore history.
    check(grant && grant.repo === s.repo && grant.issue === s.issue && owner);
    const scope = read(cfg, "live", owner);
    check(scope && scope.repo === fingerprint(s.repo) && scope.item === executionItem(s.repo, s.issue));
    if (scope.project !== fingerprint(project)) return false;
    const readable = new Set(memberships.map(fingerprint));
    const first = loadRun(cfg, owner);
    check(first && first.session === key && !continuation(first));
    function permitted(run: Run) {
      check(active(cfg, run) && registered(cfg, run) && run.authority);
      return run.authority.projects.every(id => readable.has(id));
    }

    // Children inherit the original scope. A fresh retry has its own scope
    // and must not acquire access to its predecessor's separate history.
    for (const run of lineage(cfg, first)) {
      if (!permitted(run)) return false;
      if (!continuation(run)) check(read(cfg, "owner", run.session) === run.id);
      if (run.mode === "initial") check(read(cfg, "chain", chainKey(run)) === run.id);
      else if (run.mode !== "child") check(read(cfg, "next", predecessor(cfg, run)!.id) === run.id);
    }

    // Resume and restore share a session. Every such attempt must be
    // readable before even the number of attempts can be disclosed.
    let row = first;
    for (let depth = 0; depth <= 128; depth++) {
      const next = read(cfg, "next", row.id);
      if (!next) return true;
      const successor = loadRun(cfg, next);
      check(successor && predecessor(cfg, successor)?.id === row.id);
      if (successor.mode === "retry") return true;
      check(continuation(successor));
      if (!permitted(successor)) return false;
      row = successor;
    }
  } catch { /* Never propagate raw state, parse failures or host paths. */ }
  throw Error("Session scope unavailable");
}

export function saveRun(cfg: Config, run: Run) {
  validateRun(run, run.id);
  check(registered(cfg, run));
  const prior = predecessor(cfg, run);
  if (prior) {
    const next = read(cfg, "next", prior.id);
    check(active(cfg, prior) && (!next || next === run.id));
  } else {
    const origin = read(cfg, "chain", chainKey(run));
    check(!origin || origin === run.id);
  }
  if (continuation(run)) check(read(cfg, "owner", run.session));
  else check(publish(cfg, "owner", run.session, run.id));
  // A different session cannot start the same work again as an initial
  // attempt, even under new step names or while the first run is queued.
  if (run.mode === "initial") check(publish(cfg, "chain", chainKey(run), run.id));
  const old = loadRun(cfg, run.id);
  const saved = old ? { ...run, at: old.at } : run;
  check(publish(cfg, "run", run.id, saved));
  if (run.previous && run.mode !== "child") check(publish(cfg, "next", run.previous, run.id));
  // Only activate after all parent and session records have been sealed.
  check(publish(cfg, "live", run.id, live(saved)));
}

const interrupts = new Map<string, Set<AbortController>>();
export function watchRun(cfg: Config, run: Run) {
  const controller = new AbortController();
  const refs = lineage(cfg, run).map(r => join(root(cfg), r.id));
  for (const ref of refs) {
    const active = interrupts.get(ref) ?? new Set();
    active.add(controller);
    interrupts.set(ref, active);
  }
  // The workspace and the dispatcher may be different processes. An
  // in-process stop signals synchronously, a remote stop is durable first.
  const timer = setInterval(() => {
    try {
      if (interruption(cfg, run)) controller.abort();
    } catch { controller.abort(); }
  }, 250);
  timer.unref();
  function release() {
    clearInterval(timer);
    for (const ref of refs) {
      const active = interrupts.get(ref);
      active?.delete(controller);
      if (!active?.size) interrupts.delete(ref);
    }
  }
  return { signal: controller.signal, release };
}
function interrupt(cfg: Config, id: string) {
  for (const controller of interrupts.get(join(root(cfg), id)) ?? []) controller.abort();
}

export function blockRun(cfg: Config, run: Run, reason: Hold, at: number) {
  const recorded = publish(cfg, "block", run.id, { at, reason });
  interrupt(cfg, run.id);
  // A failure of the independent history cannot undo a safety stop.
  // The scheduler will retry the receipt against the durable local block.
  if (recorded) {
    try { runReceipt(cfg, run, reason, at); } catch { /* Still blocked. */ }
  }
}

// A temporary witness outage must not delay an operational stop. On
// scheduler recheck complete the original receipt once, at the original time.
export function recordHolds(cfg: Config, run: Run) {
  const stop = read(cfg, "stop", run.session) ?? read(cfg, "withdrawal", run.id);
  if (stop?.run === run.id) runReceipt(cfg, run, "cancelled", stop.at, stop.actor);
  const block = read(cfg, "block", run.id);
  if (block) runReceipt(cfg, run, block.reason, block.at);
}

export function lineage(cfg: Config, run: Run) {
  const chain = [run];
  for (let cursor = run; cursor.previous && cursor.mode !== "retry";) {
    const prior = predecessor(cfg, cursor);
    check(prior && chain.length <= 128 && !chain.some(r => r.id === prior.id));
    chain.push(prior);
    cursor = prior;
  }
  return chain;
}

function interruptsRun(cfg: Config, run: Run): Block | { at: number; reason: "cancelled" } | undefined {
  const chain = lineage(cfg, run);
  const origin = read(cfg, "chain", chainKey(run));
  const initial = origin && loadRun(cfg, origin);
  const first = chain[chain.length - 1];
  if (!initial || initial.mode !== "initial" || !active(cfg, initial) ||
      initial.principal !== run.principal || !pins.every(k => initial[k] === run[k]) ||
      (first.mode !== "retry" && first.id !== origin)) return { at: run.at, reason: "unavailable" };
  for (const [i, row] of chain.entries()) {
    const link = read(cfg, "next", row.id);
    const expected = i && chain[i - 1].mode !== "child" ? chain[i - 1].id : undefined;
    if (!active(cfg, row) || link !== expected ||
        (row.mode === "retry" && read(cfg, "next", predecessor(cfg, row)!.id) !== row.id))
      return { at: row.at, reason: "checkpoint" };
    // Continuations hold the same session. Its first registration is
    // checked when walking back to the child, retry or initial run.
    if (!registered(cfg, row) || (!continuation(row) && read(cfg, "owner", row.session) !== row.id))
      return { at: row.at, reason: "unavailable" };
    const stop = read(cfg, "stop", row.session) ?? read(cfg, "withdrawal", row.id);
    if (stop) return { at: stop.at, reason: "cancelled" };
    const block = read(cfg, "block", row.id);
    if (block) return block;
  }
}

// A continuation may intentionally carry a previously confirmed step.
// Only the same bound request can take credit for that confirmation.
function matches(step: Run["steps"][number], entry: EffectEntry) {
  return entry.state === "stopped" || entry.state === "absent" ||
    (entry.claim.binding === step.basis && entry.claim.request === step.request);
}
export function interruption(cfg: Config, run: Run) {
  const halted = interruptsRun(cfg, run);
  if (halted) return halted;
  const ledger = currentEffects(cfg);
  for (const step of run.steps) {
    const entry = ledger.read(step.effect);
    if (entry && !matches(step, entry)) return { at: run.at, reason: "checkpoint" as const };
  }
}

export function markReviewed(cfg: Config, step: Run["steps"][number]) {
  if (step.approval) check(publish(cfg, "reviewed", step.approval, step.approval));
}
export function hasReviewed(cfg: Config, approval: string) {
  return read(cfg, "reviewed", approval) === approval;
}

// Parent and child share the chain prefix. The suffix distinguishes the
// individual owner controls without exposing a session or request key.
const reference = (correlation: string, id: string) => correlation.slice(0, 16) + "-" + id.slice(0, 12);
export function viewRun(cfg: Config, run: Run, ledger = currentEffects(cfg)): ExecutionView {
  const halted = interruptsRun(cfg, run);
  const view: ExecutionView = { status: "queued", reason: "waiting", at: run.at, correlation: reference(run.correlation, run.id) };
  let next: Run["steps"][number] | undefined;
  for (const step of run.steps) {
    const entry = ledger.read(step.effect);
    if (entry && !matches(step, entry)) {
      next ??= step;
      if (view.status === "queued") {
        view.status = "blocked";
        view.reason = "checkpoint";
      }
      continue;
    }
    if (entry) view.at = Math.max(view.at, entry.at);
    const state = entry?.state;
    if (state === "observed" || state === "changed") {
      const at = entry.at;
      if (!view.last || at >= view.last.at) view.last = { operation: step.operation, at, result: state };
      continue;
    }
    next ??= step;
    if (state === "unknown" || (state === "in-flight" && view.status !== "unknown")) {
      view.status = state;
      view.reason = state === "unknown" ? "uncertain" : "running";
    } else if (entry?.claim.attempt === run.attempt && view.status === "queued") {
      view.status = "blocked";
      view.reason = "checkpoint";
    }
  }
  // Cancellation does not retract accepted bytes or decide an outstanding call.
  if (view.status === "unknown" || view.status === "in-flight") {
    if (halted?.reason === "cancelled") {
      view.stopRequested = true;
      view.at = Math.max(view.at, halted.at);
    }
    return view;
  }
  if (!next) return { ...view, status: "confirmed", reason: "received" };
  if (halted) return { ...view, status: halted.reason === "cancelled" ? "stopped" : "blocked",
    reason: halted.reason, at: Math.max(view.at, halted.at) };
  if (view.status === "queued" && next.approval && !hasReviewed(cfg, next.approval))
    return { ...view, status: "blocked", reason: "approval" };
  return view;
}

function visibleRuns(cfg: Config, reader: string, revision: string, repo: string, issue: number, project?: string) {
  const member = workspacePrincipal(cfg, reader);
  const grant = member?.repositories.find(g => g.repo === repo);
  if (!grant || member?.revision !== revision || !directory(root(cfg))) return [];
  const readable = new Set(member.memberships.map(m => fingerprint(m.id)));
  const projects = new Set(grant.projects.filter(p => project === undefined || p === project).map(fingerprint));
  const item = executionItem(repo, issue);
  const results: { view: ExecutionView; run?: Run }[] = [];
  for (const file of readdirSync(root(cfg))) {
    if (!/^live-[a-f0-9]{64}$/.test(file)) continue;
    const id = file.slice(5);
    // Unactivated attempts have no visibility. Without a trusted scope we
    // cannot even show a failure to the reader. Isolate each failed read.
    let scope: Slots["live"] | undefined;
    try { scope = read(cfg, "live", id); } catch { continue; }
    if (!scope || scope.item !== item || scope.repo !== fingerprint(repo) || !projects.has(scope.project)) continue;
    try {
      const successor = read(cfg, "next", id);
      if (successor && read(cfg, "live", successor)) continue;
      const run = loadRun(cfg, id);
      check(run && fingerprint(live(run)) === fingerprint(scope));
      if (run.authority?.projects.some(p => !readable.has(p))) continue;
      const view = viewRun(cfg, run);
      const session = registration(cfg, run.session);
      if (session && session.repo === repo && session.issue === issue && owns(cfg, session, reader, revision) &&
          !interruption(cfg, run) && view.status !== "confirmed") {
        view.stop = fingerprint(["stop", reader.toLowerCase(), revision, run, view]);
      }
      results.push({ run, view });
    } catch {
      results.push({ view: { status: "blocked", reason: "unavailable", at: scope.at,
        correlation: reference(scope.correlation, id) } });
    }
  }
  return results;
}
export function projectExecutions(cfg: Config, reader: string, revision: string, repo: string, issue: number, project?: string) {
  return visibleRuns(cfg, reader, revision, repo, issue, project).map(r => r.view);
}
export function requestExecutionStop(cfg: Config, reader: string, revision: string, repo: string, issue: number,
                                     stop: string, project?: string, now = Date.now) {
  if (!hash(stop)) return false;
  const target = visibleRuns(cfg, reader, revision, repo, issue, project).find(r => r.view.stop === stop);
  if (!target?.run) return false;
  const { run } = target;
  const at = now(), actor = fingerprint(reader.toLowerCase());
  if (!publish(cfg, "stop", run.session, { at, actor, reference: stop, run: run.id })) return false;
  interrupt(cfg, run.id);
  runReceipt(cfg, run, "cancelled", at, actor);
  return true;
}
