import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { validateAttempt, validateSession, type Session } from "./sessions.ts";
import { attemptFiles, type Snapshot } from "./archive-capture.ts";
import { Files, materialise, regular, safe, type Entry } from "./archive-files.ts";
import { gitFile, verifyGit } from "./archive-git.ts";
import { maxArchive, openEnvelope, requireValid, type OpenKeys } from "./archive-envelope.ts";

type Expected = { repo: string; sessionId: string };
function historyPath(path: string, s: Session, metadata: boolean) {
  if (path === "session.json") return true;
  const parts = path.split("/");
  if (parts[0] === "attempts") return parts.length === 3 && s.attempts.includes(parts[1]) &&
    (metadata ? parts[2] === "attempt.json" : attemptFiles.includes(parts[2]));
  return !metadata && ["SESSION.md", "task.md", "decisions.md", "evidence/verify.json", "evidence/verify.md"].includes(path);
}
function recoveryPath(path: string, s: Session, native: boolean) {
  if (path.startsWith("workspace/")) {
    const p = path.slice(10);
    return p.startsWith(".git/") ? gitFile.test(p.slice(5)) : !p.toLowerCase().split("/").includes(".git");
  }
  if (path.startsWith("native/")) return native && (path.endsWith(".jsonl") || path === "native/.factory-current");
  if (path === "recovery/resume.json") return true;
  return s.phase === "check" && (path === "restricted/binding.json" || path.startsWith("restricted/scenarios/"));
}
function content(files: Map<string, Entry>, name: string) {
  const file = files.get(name);
  requireValid(file, "Missing required file: " + name);
  return Buffer.from(file.data, "base64");
}

export function verifyArchive(path: string, keys: OpenKeys, expected?: Expected, historyOnly = false) {
  const snapshot = openEnvelope(regular(path, maxArchive).data, keys) as Snapshot;
  requireValid(snapshot?.version === 1 && ["factory", "metadata", "history", "recoverable"].includes(snapshot.kind) &&
    typeof snapshot.createdAt === "string" && Number.isFinite(Date.parse(snapshot.createdAt)) &&
    Array.isArray(snapshot.entries), "Unsupported archive schema");
  const checked = new Files();
  for (const entry of snapshot.entries) {
    safe(entry && Object.keys(entry).sort().join(",") === "data,executable,path" &&
      typeof entry.executable === "boolean" && typeof entry.data === "string");
    const bytes = Buffer.from(entry.data, "base64");
    safe(bytes.toString("base64") === entry.data);
    checked.add(entry.path, bytes, entry.executable);
  }
  const files = new Map(checked.entries.map(e => [e.path, e]));
  for (const path of files.keys()) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) safe(!files.has(parts.slice(0, i).join("/")));
  }
  const json = (name: string) => JSON.parse(content(files, name).toString("utf8"));
  if (snapshot.kind === "factory") {
    requireValid(!expected && json("factory/version.json").sessionSchema === 1 && Array.isArray(json("factory/config.json").repos),
      "Expected a session or incompatible factory archive");
    for (const path of files.keys()) safe(/^factory\/(?:(?:config|version)\.json|(?:runs|state)\/[^/]+\.json|(?:events|metrics)\.jsonl)$/.test(path));
    return { snapshot };
  }
  const s = validateSession(json("session.json"), snapshot.sessionId!);
  requireValid(s.repo === snapshot.repo && s.role === snapshot.role && s.phase === snapshot.phase && s.issue === snapshot.issue &&
    s.preserve === snapshot.preserve && s.status !== "active" &&
    (!expected || (expected.repo === s.repo && expected.sessionId === s.sessionId)), "Archive identity mismatch");
  const metadata = snapshot.kind === "metadata";
  for (const path of files.keys()) {
    safe(historyPath(path, s, metadata) || (snapshot.kind === "recoverable" && recoveryPath(path, s, snapshot.policy?.native === true)),
      "Unexpected path for session role or history type");
  }
  for (const [i, id] of s.attempts.entries()) {
    const a = validateAttempt(json("attempts/" + id + "/attempt.json"), s.sessionId, id, s.attempts[i - 1]);
    requireValid(a.outcome !== "running", "Incomplete attempt");
    if (!metadata) content(files, "attempts/" + id + "/prompt.md");
  }
  if (!metadata) {
    content(files, "SESSION.md");
    content(files, "decisions.md");
    const hash = createHash("sha256").update(content(files, "task.md")).digest("hex");
    requireValid("sha256:" + hash === s.taskDigest, "Task digest mismatch");
  }
  if (snapshot.kind === "recoverable" && !historyOnly) {
    for (const name of ["restricted/binding.json", "recovery/resume.json"]) {
      if (files.has(name)) requireValid(json(name).sessionId === s.sessionId, "Mismatched recovery binding");
    }
    verifyGit(checked.entries);
  }
  return { snapshot, session: s };
}

export function restoreSession(path: string, keys: OpenKeys, expected: Expected, dataDir: string,
  options: { dryRun: true; historyOnly?: boolean } | { staging: string; historyOnly?: boolean }) {
  const { snapshot, session } = verifyArchive(path, keys, expected, options.historyOnly);
  requireValid(session && (options.historyOnly || snapshot.kind === "recoverable"), "History cannot restore a workspace");
  const entries = snapshot.entries.filter(e => !options.historyOnly || historyPath(e.path, session, snapshot.kind === "metadata"));
  if ("staging" in options) {
    const target = resolve(options.staging);
    const parent = realpathSync.native(dirname(target));
    const dest = join(parent, basename(target));
    const live = existsSync(dataDir) ? realpathSync.native(dataDir) : resolve(dataDir);
    const rel = relative(live, dest);
    requireValid((isAbsolute(rel) || rel.startsWith(".." + sep)) && !lstatSync(dest, { throwIfNoEntry: false }),
      "Choose a new staging path outside the live factory");
    mkdirSync(dest, { mode: 0o700 });
    try {
      materialise(dest, entries);
      if (!options.historyOnly) {
        for (const p of ["workspace/.git/refs", "evidence", "attempts"]) mkdirSync(join(dest, p), { recursive: true, mode: 0o700 });
      }
    } catch (e) { rmSync(dest, { recursive: true, force: true }); throw e; }
  }
  return { sessionId: session.sessionId, repo: session.repo, kind: snapshot.kind, files: entries.length,
    action: "dryRun" in options ? "verified" : "staged", activated: false };
}
