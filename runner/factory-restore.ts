// Host-only recovery. Trust the explicit selection, signed bytes and fresh local policy, never an extracted tree.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { activateSession, PauseRefusal } from "./archive-activation.ts";
import { policy } from "./archive-capture.ts";
import { maxArchive, Refusal, requireValid, type OpenKeys } from "./archive-envelope.ts";
import { materialise, type Entry } from "./archive-files.ts";
import { historyPath, rebuildSession, verifyArchive } from "./archive-restore.ts";
import { checkObject, hash, type Storage } from "./backup-storage.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { archivedConfig, setupReview } from "./factory-policy.ts";
import { publishFactory } from "./factory-publish.ts";
import { factoryHost, reconcileFactory, type FactoryHost } from "./factory-reconcile.ts";
import { restoreRecords } from "./factory-records.ts";
import { getState, setState, type IssueState } from "./issues.ts";
import { configureGitHub } from "./shell.ts";
import { atomic, validateSession, type Session } from "./sessions.ts";

export type { FactoryHost };
type Source = Pick<Storage, "get">;
type Item = { key: string; repo: string; issue: number; sessionId: string; baseRepo?: string; retryOnly?: boolean };
export type RestorePlan = { version: 1; previousHost: string; factory: string; sessions: Item[] };
/**
 * `move`: a guided move. Its signed handover proves that the source finished and settled all work before the last
 * checkpoint. The coordinator chose the archives and mirrors, so a pause that lacks something is held, not refused.
 */
type Mode = ({ dryRun: true } | { staging: string } | { activate: string; fenced: string; networkReady: boolean }) & { move?: true };
export type CutoverReview = { issues: Awaited<ReturnType<typeof reconcileFactory>>["results"];
  pauses: Awaited<ReturnType<typeof activateSession>>[] };
type Approval = (cutover: CutoverReview) => Promise<void>;
type Selection = { item: Item; file: string; session: Session; eligible: boolean; kind: string; unusable?: string };

function validate(plan: RestorePlan) {
  requireValid(plan?.version === 1 && Object.keys(plan).sort().join() === "factory,previousHost,sessions,version" &&
    typeof plan.previousHost === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(plan.previousHost) &&
    typeof plan.factory === "string" && Array.isArray(plan.sessions) && plan.sessions.length <= 1000, "Invalid restore plan");
  checkObject(plan.factory);
  const seen = new Set<string>();
  for (const item of plan.sessions) {
    requireValid(item && Object.keys(item).every(k => ["key", "repo", "issue", "sessionId", "baseRepo", "retryOnly"].includes(k)) &&
      typeof item.key === "string" && typeof item.repo === "string" && REPO_NAME.test(item.repo) &&
      Number.isSafeInteger(item.issue) && item.issue > 0 && typeof item.sessionId === "string" && !seen.has(item.sessionId) &&
      (item.baseRepo === undefined || typeof item.baseRepo === "string" && isAbsolute(item.baseRepo)) &&
      (item.retryOnly === undefined || typeof item.retryOnly === "boolean"), "Invalid or duplicate session selection");
    checkObject(item.key);
    seen.add(item.sessionId);
  }
}

async function download(source: Source, key: string, file: string) {
  checkObject(key);
  const bytes = await source.get(key);
  requireValid(bytes && bytes.length <= maxArchive, "Missing or oversized recovery object");
  writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
  return hash(bytes);
}

export async function* inventory(source: Pick<Storage, "get" | "list">, keys: OpenKeys) {
  const root = mkdtempSync(join(tmpdir(), "sf-inventory-")), file = join(root, "snapshot");
  try {
    for (const key of await source.list()) {
      try {
        await download(source, key, file);
        const { snapshot, session } = verifyArchive(file, keys, undefined, true);
        yield { key, kind: snapshot.kind, createdAt: snapshot.createdAt, repo: session?.repo, issue: session?.issue,
          sessionId: session?.sessionId, status: session?.status, phase: session?.phase };
      } catch { yield { key, error: "unverified" }; }
      finally { rmSync(file, { force: true }); }
    }
  } finally { rmSync(root, { force: true, recursive: true }); }
}

function workspace(cfg: Config, mode: Mode) {
  const live = existsSync(cfg.dataDir) ? realpathSync.native(cfg.dataDir) : resolve(cfg.dataDir);
  const stage = "staging" in mode ? resolve(mode.staging) : undefined;
  const parent = realpathSync.native(stage ? dirname(stage) : tmpdir());
  const path = join(parent, stage ? basename(stage) : "sf-factory-");
  const rel = relative(live, path);
  requireValid(isAbsolute(rel) || rel.startsWith(".." + sep), "Choose a new staging path outside the factory");
  if (!stage) return mkdtempSync(path);
  mkdirSync(path, { mode: 0o700 });
  return path;
}

/** A pause needs its checkout. A finished session is imported as history, so a checkout matters for inspection only. */
function open(file: string, keys: OpenKeys, item: Item, mode: Mode) {
  const light: ReturnType<typeof verifyArchive> & { unusable?: string } = verifyArchive(file, keys, item, true);
  const paused = light.session?.status === "paused";
  if (light.snapshot.kind !== "recoverable" || !paused && !("staging" in mode)) return light;
  try {
    const full = verifyArchive(file, keys, item, false, item.baseRepo);
    requireValid(full.git === "verified" || !paused, "Provide the local baseRepo containing pushed history");
    return full;
  } catch (e) {
    if (!(e instanceof Refusal) || paused && !mode.move) throw e;
    return paused ? { ...light, unusable: e.message } : light;
  }
}

/**
 * The hidden acceptance scenarios, if the issue still refers to exactly this check. The acceptor reads them as the job
 * image's user, which the import does not know yet. The session folder above stays closed to every other account.
 */
function restoreScenarios(root: string, entries: Entry[], s: Session, ref: IssueState["scenarios"]) {
  const binding = entries.find(e => e.path === "restricted/binding.json");
  const files = entries.filter(e => e.path.startsWith("restricted/scenarios/"));
  if (!ref || ref.sessionId !== s.sessionId || s.phase !== "check" || s.status !== "completed" || !binding || !files.length) return false;
  if (JSON.parse(Buffer.from(binding.data, "base64").toString()).revision !== ref.revision) return false;
  materialise(root, files.map(e => ({ ...e, path: e.path.slice("restricted/".length) })));
  const readable = (dir: string) => {
    chmodSync(dir, 0o755);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) readable(join(dir, entry.name));
      else chmodSync(join(dir, entry.name), 0o644);
    }
  };
  readable(join(root, "scenarios"));
  return true;
}

function restoreHistory(cfg: Config, selection: Selection, keys: OpenKeys, scenarios: IssueState["scenarios"]) {
  const { file, item, session, kind } = selection;
  if (kind === "metadata") return {}; // metadata lacks the task and cannot be a live SessionStore entry
  const { snapshot } = verifyArchive(file, keys, item, true);
  const root = join(cfg.dataDir, "sessions", session.sessionId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  materialise(root, snapshot.entries.filter(e => historyPath(e.path, session, false)));
  // History cannot carry a live pause, a pending backup hold, scenario mounts or the original retention policy.
  const copy = validateSession({ ...session, status: session.status === "paused" ? "stopped" : session.status,
    localDays: cfg.sessionLocalDays?.[session.repo] ?? null, pendingBackup: false }, session.sessionId);
  atomic(join(root, "session.json"), JSON.stringify(copy, null, 2) + "\n");
  return { live: true, scenarios: restoreScenarios(root, snapshot.entries, session, scenarios) };
}

/** What the next phase needs from the old state. Never a reservation, a queued retry or a pending message. */
function carried(state: IssueState | undefined, imported: Map<string, ReturnType<typeof restoreHistory>>, drained: boolean): IssueState {
  if (!state) return {};
  const { scenarios, verification, updatedFor, noRebaseFor, platform, rebased, ci, lostRetries } = state;
  return {
    ...(scenarios && imported.get(scenarios.sessionId)?.scenarios ? { scenarios } : {}),
    ...(drained ? { updatedFor, noRebaseFor, platform, rebased, ci, lostRetries } : {}),
    ...(drained && verification && imported.get(verification)?.live ? { verification } : {}),
  };
}

async function install(cfg: Config, dataDir: string, issues: ReturnType<typeof restoreRecords>["issues"],
  selected: Selection[], keys: OpenKeys, deps: FactoryHost, drained: boolean, approve?: Approval) {
  const dest = { ...cfg, dataDir };
  const recorded = new Map(issues.map(i => [i.repo + "#" + i.issue, i.state]));
  // Even listing sessions creates this directory. Include it in the rollback receipt for history-only plans too.
  mkdirSync(join(dataDir, "sessions"), { mode: 0o700 });
  configureGitHub(cfg);
  await deps.authorize(cfg);
  const before = await reconcileFactory(cfg, issues, selected, deps, drained);
  const pauses: CutoverReview["pauses"] = [];
  for (const outcome of before.results.filter(r => r.pause)) {
    const { item, file } = selected.find(x => x.session.sessionId === outcome.pause)!;
    try { pauses.push(await activateSession(dest, file, keys, item, { ...deps, stopped: () => deps.stopped(cfg) })); }
    catch (e) {
      // Only this issue is affected. Keep its history and let the operator decide, like for every other hold.
      if (!(e instanceof PauseRefusal)) throw e;
      delete outcome.pause;
      Object.assign(outcome, { hold: "unusable_pause", reason: e.message });
    }
  }
  const activated = new Set(pauses.map(p => p.sessionId));
  const imported = new Map<string, ReturnType<typeof restoreHistory>>();
  for (const entry of selected) {
    const { sessionId, repo, issue } = entry.session;
    if (!activated.has(sessionId)) imported.set(sessionId, restoreHistory(dest, entry, keys, recorded.get(repo + "#" + issue)?.scenarios));
  }
  for (const outcome of before.results) {
    const { repo, issue, hold, pause, lastSession } = outcome, saved = recorded.get(repo + "#" + issue);
    const over = hold === "merged" || hold === "detached";
    const state = over ? {} : carried(saved, imported, drained);
    if (saved?.scenarios && !state.scenarios && !over) outcome.scenarios = "not archived";
    const next = pause ? { ...state, ...getState(dest, repo, issue) } : { ...state, restoreHold: hold, lastSession };
    if (Object.values(next).some(v => v !== undefined)) setState(dest, repo, issue, next);
  }
  // Show the actual #103 decisions before any publication. Check GitHub again after the operator responds.
  if (approve) await approve({ issues: before.results, pauses });
  const after = await reconcileFactory(cfg, issues, selected, deps, drained);
  requireValid(before.digest === after.digest, "GitHub changed during factory recovery");
  return { issues: before.results, pauses };
}

export async function restoreFactory(cfg: Config, plan: RestorePlan, keys: OpenKeys, source: Source, mode: Mode,
  deps: FactoryHost = factoryHost, approve?: Approval) {
  const start = Date.now();
  validate(plan);
  requireValid(typeof cfg.dataDir === "string" && isAbsolute(cfg.dataDir), "Expected an absolute data directory");
  if ("activate" in mode) {
    requireValid(mode.fenced === plan.previousHost && mode.networkReady === true,
      "Confirm the old host is fenced and the new DNS, HTTPS and OAuth settings are ready");
  }
  const root = workspace(cfg, mode);
  let keep = false;
  try {
    const sealed = join(root, "sealed"), data = join(root, "data");
    mkdirSync(sealed, { mode: 0o700 });
    mkdirSync(data, { mode: 0o700 });
    const file = join(sealed, "factory.sfa");
    const hashes = [await download(source, plan.factory, file)];
    const { snapshot } = verifyArchive(file, keys);
    requireValid(snapshot.kind === "factory", "Expected a factory archive");
    const config = snapshot.entries.find(e => e.path === "factory/config.json")!;
    const saved = archivedConfig(JSON.parse(Buffer.from(config.data, "base64").toString()));
    const setup = setupReview(saved, cfg);
    const active = saved.repos.filter(repo => cfg.repos?.includes(repo) && policy(cfg, repo).mode !== "off");
    const records = restoreRecords(snapshot, saved.repos, "staging" in mode ? data : undefined, active);
    const selected: Selection[] = [];
    for (const [i, item] of plan.sessions.entries()) {
      const path = join(sealed, i + ".sfa");
      hashes.push(await download(source, item.key, path));
      const archive = open(path, keys, item, mode);
      const { session, git, pause, unusable } = archive, { kind, entries } = archive.snapshot;
      requireValid(session && session.issue === item.issue && saved.repos.includes(session.repo), "Wrong session or archive scope");
      const local = policy(cfg, session.repo);
      if ("activate" in mode) requireValid(active.includes(session.repo) &&
        (kind === "metadata" || local.mode !== "metadata"), "Review repository selection and archive policy");
      const eligible = !!pause && session.status === "paused" && local.mode === "recoverable";
      if ("staging" in mode) {
        const dest = join(root, "sessions", session.sessionId);
        mkdirSync(dest, { recursive: true, mode: 0o700 });
        if (kind === "recoverable" && git === "verified")
          rebuildSession(dest, entries.filter(e => local.native || !e.path.startsWith("native/")), item.baseRepo);
        else materialise(dest, entries.filter(e => kind === "metadata" || historyPath(e.path, session, false) || e.path.startsWith("restricted/")));
      }
      selected.push({ item, file: path, session, eligible, kind, unusable });
    }
    const report = {
      checkpoint: snapshot.createdAt, checkpointAgeMs: Math.max(0, Date.now() - Date.parse(snapshot.createdAt)),
      release: records.release, runs: records.runs, events: records.events, metrics: records.metrics,
      previousHost: plan.previousHost, ...setup, review: setup.required.length ? "" : hash(JSON.stringify([plan, hashes, cfg])),
      sessions: selected.map(({ session: s, kind, eligible, unusable }) => ({ repo: s.repo, issue: s.issue, sessionId: s.sessionId, kind,
        eligible, ...(unusable ? { unusable } : {}) })),
    };
    if ("activate" in mode) {
      requireValid(report.review && mode.activate === report.review, "Missing host setup or stale trust review. Stage and review again");
      const result = await publishFactory(cfg, report.review, deps.stopped, async dir => {
        restoreRecords(snapshot, saved.repos, dir, active);
        return install(cfg, dir, records.issues, selected, keys, deps, !!mode.move, approve);
      });
      return { ...report, ...result, activated: true, elapsedMs: Date.now() - start };
    }
    if ("staging" in mode) {
      rmSync(sealed, { recursive: true });
      atomic(join(root, "config.review.json"), JSON.stringify(saved, null, 2) + "\n");
      atomic(join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
      keep = true;
    }
    return { ...report, activated: false, elapsedMs: Date.now() - start };
  } finally { if (!keep) rmSync(root, { recursive: true, force: true }); }
}
