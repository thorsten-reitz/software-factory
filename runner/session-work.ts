// Only the host creates these paths. The writable mounts are leaves, never
// ancestors of metadata or of another mount source.
import { chownSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Config, Container, Issue } from "./config.ts";
import { specPath } from "./ci.ts";
import { gh } from "./shell.ts";
import { CONTAINER_UID, readJobFile } from "./jobfiles.ts";
import { eligibleFor, SessionStore, type Session } from "./sessions.ts";
import { getState } from "./issues.ts";

export const sessions = (cfg: Config) => new SessionStore(cfg.dataDir, cfg.sessionLocalDays);
export const legacyDir = (cfg: Config, repo: string, n: number, kind = "jobs") =>
  join(cfg.dataDir, kind, repo.replace("/", "__") + "__" + n);

export function quarantine(cfg: Config, repo: string, n: number) {
  for (const kind of ["jobs", "scenarios"]) {
    const from = legacyDir(cfg, repo, n, kind);
    if (!lstatSync(from, { throwIfNoEntry: false })) continue;
    const target = join(cfg.dataDir, "quarantine");
    mkdirSync(target, { recursive: true, mode: 0o700 });
    if (!lstatSync(target).isDirectory()) throw new Error("Unsafe quarantine");
    renameSync(from, join(target, repo.replace("/", "__") + "__" + n + "-" + kind + "-" + randomUUID()));
  }
}

export async function revisionOf(cfg: Config, repo: string, issue: Issue) {
  const path = specPath(cfg, issue, repo);
  if (path && !/^features\/(?:[\w.-]+\/)+spec\.md$/.test(path)) throw new Error("Unsafe spec path");
  if (path?.split("/").includes("..")) throw new Error("Unsafe spec path");
  const spec = path ? await gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${repo}/contents/${path}`]) : "";
  return createHash("sha256").update(JSON.stringify([issue.title, issue.body, path, spec])).digest("hex");
}

export function checkedDir(path: string) {
  if (!lstatSync(path).isDirectory() || /[:,\n\r]/.test(path.slice(process.platform === "win32" ? 2 : 0)))
    throw new Error("Unsafe session mount");
  return path;
}

export function attemptDir(store: SessionStore, s: Session, attempt: string) {
  if (!s.attempts.includes(attempt)) throw new Error("Unknown attempt");
  return checkedDir(join(checkedDir(join(store.path(s.sessionId), "attempts")), attempt));
}

export function containerWork(cfg: Config, c: Container) {
  if (c.sessionId === undefined) return legacyDir(cfg, c.repo, c.issue);
  const store = sessions(cfg), s = store.load(c.sessionId);
  if (s.repo !== c.repo || s.issue !== c.issue || s.phase !== c.phase || !c.attempt || s.attempts.at(-1) !== c.attempt)
    throw new Error("Container/session mismatch");
  return checkedDir(join(attemptDir(store, s, c.attempt), "work"));
}

function writable(path: string, resume = false) {
  if (!resume) {
    mkdirSync(path, { mode: 0o700 });
    chownSync(path, CONTAINER_UID, CONTAINER_UID);
  }
  return checkedDir(path);
}

export function mounts(cfg: Config, s: Session, revision: string) {
  const store = sessions(cfg), root = store.path(s.sessionId);
  const work = writable(join(attemptDir(store, s, s.attempts.at(-1)!), "work"));
  const resume = s.attempts.length > 1;
  const args: string[] = [];
  const mount = (from: string, to: string, ro = false) =>
    args.push("--mount", `type=bind,source=${from},target=${to}${ro ? ",readonly" : ""}`);
  mount(work, "/work");
  mount(writable(join(root, "workspace"), resume), "/work/repo");
  mount(writable(join(root, "native"), resume), "/work/claude-sessions");
  if (s.phase === "check") mount(writable(join(root, "scenarios"), resume), "/scenarios");
  if (s.phase === "accept") {
    const ref = getState(cfg, s.repo, s.issue).scenarios;
    if (ref) {
      const source = store.load(ref.sessionId);
      if (!eligibleFor("accept", "scenarios") || source.phase !== "check" || source.status !== "completed" ||
          source.repo !== s.repo || source.issue !== s.issue || ref.revision !== revision)
        throw new Error("Scenarios no longer match. Run check again.");
      mount(checkedDir(join(store.path(ref.sessionId), "scenarios")), "/scenarios", true);
    }
  }
  return { work, args };
}

export function evidence(cfg: Config, repo: string, issue: number, head?: string) {
  const id = getState(cfg, repo, issue).verification;
  if (!head || !id || !eligibleFor("accept", "verification")) return null;
  const store = sessions(cfg), s = store.load(id);
  if (s.repo !== repo || s.issue !== issue || s.phase !== "build" || s.status !== "completed" || s.headSha !== head) return null;
  const dir = checkedDir(join(store.path(id), "evidence"));
  const json = readJobFile(join(dir, "verify.json"), 200_000);
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    if (v.ok !== true || v.sha !== head) return null;
  } catch { return null; }
  return { "verify.json": json, "verify.md": readJobFile(join(dir, "verify.md"), 200_000) ?? "" };
}
