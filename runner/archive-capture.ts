import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_NAME, type Config } from "./config.ts";
import { SessionStore, type Session } from "./sessions.ts";
import { directory, eachLine, Files, regular, safe, UnsafeSnapshot, walk, type Entry } from "./archive-files.ts";
import { capturePause } from "./archive-pause.ts";
import { BUNDLE, captureGit } from "./archive-git.ts";
import { requireValid, seal, type SealKeys } from "./archive-envelope.ts";

type Policy = NonNullable<Config["archives"]>[string];
export type Kind = "metadata" | "history" | "recoverable";
export type Snapshot = {
  version: 1; createdAt: string; kind: Kind | "factory"; entries: Entry[];
  repo?: string; sessionId?: string; role?: string; phase?: string; issue?: number;
  policy?: Policy; preserve?: boolean;
};

export function policy(cfg: Config, repo: string): Policy {
  const p = cfg.archives?.[repo] ?? { mode: "history" };
  requireValid(["off", "metadata", "history", "recoverable"].includes(p.mode), "Invalid archive mode");
  const result: Policy = { mode: p.mode, native: p.native === true };
  for (const key of ["localHistoryDays", "localRecoveryDays", "remoteHistoryDays", "remoteRecoveryDays"] as const) {
    const days = p[key];
    if (days === undefined) continue;
    requireValid(Number.isSafeInteger(days) && days >= 0, "Invalid archive lifetime");
    result[key] = days;
  }
  return result;
}

function jsonFile(path: string) {
  return JSON.parse(regular(path, 8 * 1024 * 1024).data.toString());
}
function pick(value: any, names: string) {
  return Object.fromEntries(names.split(" ").filter(k => Object.hasOwn(value, k)).map(k => [k, value[k]]));
}
function mapValues<T>(source: Record<string, T> = {}, fn: (v: T) => unknown) {
  return Object.fromEntries(Object.entries(source).map(([k, v]) => [k, fn(v)]));
}
const issueFields = "restoreHold active lastSession scenarios verification lostRetries resume updatedFor ci platform rebased noRebaseFor ready";
const runFields = "repo issue phase mode model effort exitCode status attempt sessionId origin originMode continues startedAt endedAt reportedAt answerAt readyAt slotWait stepLog buildCheck acceptance pr prs turns costUsd";
/** Metrics and timeline events in a factory archive: the last 30 days, one file per UTC day */
export const FACTORY_HISTORY_DAYS = 30;
function factoryFiles(cfg: Config, release: string, now: number) {
  const f = new Files();
  const refs = cfg.infisical?.references;
  const config = {
    ...pick(cfg, "repos label language maxParallel model workflow pollSeconds jobTimeoutMinutes image containerMemory maxReworks ciWaitMinutes allowedUsers factoryRepo pipelinesRepo releaseImage sessionLocalDays"),
    backup: cfg.backup && pick(cfg.backup, "enabled endpoint bucket region intervalMinutes staleMinutes minFreeMiB factoryLocalDays factoryRemoteDays"),
    models: mapValues(cfg.models, m => pick(m, "model effort")),
    project: cfg.project && pick(cfg.project, "owner number"),
    paused: mapValues(cfg.paused, p => pick(p, "by at")),
    archives: Object.fromEntries(cfg.repos.map(repo => [repo, policy(cfg, repo)])),
    githubApps: mapValues(cfg.githubApps, a => pick(a, "appId installationId slug keyRef legacyLogin legacyMarkersBefore reviewFallback")),
    infisical: cfg.infisical && { ...pick(cfg.infisical, "url projectId environment"),
      references: { github: mapValues(refs?.github, r => pick(r, "name path")), backup: mapValues(refs?.backup, r => pick(r, "name path")) } },
  };
  f.json("factory/config.json", config);
  f.json("factory/version.json", { release, sessionSchema: 1, archiveSchema: 1 });
  const allowed = cfg.repos.filter(r => REPO_NAME.test(r) && policy(cfg, r).mode !== "off");
  const include = (record: any) => allowed.includes(record?.repo);
  // Exactly <owner>__<repo>__<n>.json: a prefix match would let an allowed one/app pick up an opted-out one/app__x
  const stateOf = (file: string) => allowed.some(r => file.length > r.length + 2 && file.startsWith(r.replace("/", "__") + "__") &&
    /^\d+\.json$/.test(file.slice(r.length + 3)));
  for (const name of ["state", "runs"]) {
    const root = join(cfg.dataDir, name);
    if (!existsSync(root)) continue;
    for (const file of readdirSync(directory(root)).sort()) {
      if (!file.endsWith(".json")) continue;
      if (name === "state" && !stateOf(file)) continue;
      const record = jsonFile(join(root, file));
      if (name === "state") f.json("factory/state/" + file, {
        ...pick(record, issueFields),
        // Reconcile a possible publication by its receipt. The body must never be sent again on import.
        delivery: record.delivery && pick(record.delivery, "attempt stage marker"),
      });
      else if (include(record)) f.json("factory/runs/" + file, {
        ...pick(record, runFields), reported: record.reported && pick(record.reported, "status pr at attempt step assessment criteria unresolved update"),
      });
    }
  }
  // The whole files only grow. Keep the recent window, split by day, so no single read or entry grows without bound.
  const cutoff = now - FACTORY_HISTORY_DAYS * 86400000;
  for (const name of ["metrics", "events"]) {
    const path = join(cfg.dataDir, name + ".jsonl");
    if (!existsSync(path)) continue;
    const days = new Map<string, string[]>();
    eachLine(path, 16 * 1024 * 1024 * 1024, line => {
      let v: any = null;
      try { v = JSON.parse(line); } catch { return; } // a line torn by a crash during append is not a record
      const at = Date.parse(v?.t ?? v?.at);
      if (!v || typeof v !== "object" || !include(v) || !Number.isFinite(at) || at < cutoff || at > now + 86400000) return;
      const day = new Date(at).toISOString().slice(0, 10);
      if (!days.has(day)) days.set(day, []);
      days.get(day)!.push(JSON.stringify(pick(v, runFields + " t at kind from to needs sha head result seconds steps checks")));
    });
    for (const day of [...days.keys()].sort()) f.add(`factory/${name}/${day}.jsonl`, Buffer.from(days.get(day)!.join("\n") + "\n"));
  }
  return f.entries;
}

export const attemptFiles = ["attempt.json", "prompt.md", "handover.md", "report.json", "steps.jsonl",
  "checkpoint.json", "workspace.json", "facts.json"];
function sessionFiles(cfg: Config, root: string, s: Session, kind: Kind, p: Policy) {
  const files = new Files();
  files.copy(root, "session.json");
  for (const id of s.attempts) {
    for (const name of kind === "metadata" ? ["attempt.json"] : attemptFiles) {
      const path = "attempts/" + id + "/" + name;
      if (name === "attempt.json" || name === "prompt.md" || existsSync(join(root, path))) files.copy(root, path);
    }
  }
  if (kind === "metadata") return files.entries;
  for (const file of ["task.md", "SESSION.md", "decisions.md"]) files.copy(root, file);
  for (const name of ["verify.json", "verify.md"]) {
    if (existsSync(join(root, "evidence", name))) files.copy(root, "evidence/" + name);
  }
  if (kind === "history") return files.entries;
  const state = join(cfg.dataDir, "state");
  const file = s.repo.replace("/", "__") + "__" + s.issue + ".json";
  if (existsSync(state) && existsSync(join(directory(state), file))) {
    const current = jsonFile(join(state, file));
    requireValid(!current.active, "Capture deferred: issue has an active reservation");
    if (current.resume?.sessionId === s.sessionId) {
      requireValid(!current.delivery, "Capture deferred: publication pending");
      files.json("recovery/resume.json", capturePause(cfg, root, s, current.resume));
    }
    if (current.scenarios?.sessionId === s.sessionId && s.phase === "check")
      files.json("restricted/binding.json", pick(current.scenarios, "sessionId revision"));
  }
  captureGit(root, files);
  if (p.native && existsSync(join(root, "native"))) {
    walk(join(root, "native"), (path, dir) => dir || path.endsWith(".jsonl") || path === ".factory-current",
      file => files.copy(root, "native/" + file));
  }
  if (s.phase === "check" && existsSync(join(root, "scenarios"))) {
    walk(join(root, "scenarios"), () => true, path => files.copy(root, "scenarios/" + path, "restricted/scenarios/" + path));
  }
  return files.entries;
}

export function archiveRoot(cfg: Config) {
  const root = join(cfg.dataDir, "archives");
  if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
  return directory(root);
}

// Two reads must agree. The bundle bytes are not deterministic; the Git manifest pins its commits and objects instead.
function stable(collect: () => Entry[]) {
  const entries = collect();
  const digest = (files: Entry[]) => createHash("sha256").update(JSON.stringify(files.filter(e => e.path !== BUNDLE))).digest("hex");
  requireValid(digest(entries) === digest(collect()), "Capture deferred: source changed");
  return entries;
}

function publish(root: string, snapshot: Snapshot, keys: SealKeys) {
  const bytes = seal(snapshot, keys);
  const path = join(root, randomUUID() + ".sfa"), tmp = path + ".partial";
  try {
    writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, path);
    return path;
  } finally { rmSync(tmp, { force: true }); }
}

// A rejected capture leaves only a private incident receipt, never a plaintext
// second copy of unsafe input. Keep quarantined sessions out of merge cleanup.
function guarded(cfg: Config, keys: SealKeys, id: string | undefined, collect: () => Snapshot) {
  const root = archiveRoot(cfg);
  try { return publish(root, collect(), keys); }
  catch (e) {
    if (e instanceof UnsafeSnapshot) {
      if (id) new SessionStore(cfg.dataDir).markQuarantined(id, e.message);
      const q = join(root, "quarantine");
      if (!existsSync(q)) mkdirSync(q, { mode: 0o700 });
      writeFileSync(join(directory(q), randomUUID() + ".json"), JSON.stringify({
        at: new Date().toISOString(), source: id ?? "factory", reason: e.message,
      }), { flag: "wx", mode: 0o600 });
    }
    throw e;
  }
}

export function archiveSession(cfg: Config, id: string, keys: SealKeys, requested?: Kind) {
  const store = new SessionStore(cfg.dataDir);
  return store.withSnapshot(id, (s, root) => {
    const p = policy(cfg, s.repo);
    const kinds = ["metadata", "history", "recoverable"];
    const kind = requested ?? p.mode;
    requireValid(kind !== "off" && kinds.includes(kind) && kinds.indexOf(kind) <= kinds.indexOf(p.mode), "Archive policy disallows capture");
    requireValid(s.status !== "active" && !store.attempts(s).some(a => a.outcome === "running"),
      "Capture deferred: wait for the attempt to stop");
    return guarded(cfg, keys, id, () => ({
      version: 1, createdAt: new Date().toISOString(), kind, repo: s.repo, sessionId: id,
      issue: s.issue, phase: s.phase, role: s.role, preserve: s.preserve, policy: p,
      entries: stable(() => sessionFiles(cfg, root, s, kind, p)),
    }));
  });
}

export function archiveFactory(cfg: Config, release: string, keys: SealKeys, now = Date.now()) {
  return guarded(cfg, keys, undefined, () => ({
    version: 1, createdAt: new Date(now).toISOString(), kind: "factory",
    entries: stable(() => factoryFiles(cfg, release, now)),
  }));
}
