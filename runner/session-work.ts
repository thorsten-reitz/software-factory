// Only the host creates these paths. The writable mounts are leaves, never
// ancestors of metadata or of another mount source.
import { chownSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Config, Container, Issue } from "./config.ts";
import { platformType, readSpec, specPath } from "./ci.ts";
import { gh, log } from "./shell.ts";
import { CONTAINER_UID, readJobFile } from "./jobfiles.ts";
import { eligibleFor, SessionStore, type Session } from "./sessions.ts";
import { getState } from "./issues.ts";

export const sessions = (cfg: Config) => new SessionStore(cfg.dataDir, cfg.sessionLocalDays, repo =>
  cfg.backup?.enabled === true && cfg.repos.includes(repo) && cfg.archives?.[repo]?.mode !== "off");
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

// Bind the role and revision to one read of the default branch. A cached CI
// decision or a platform declaration in the issue itself cannot grant writes.
export async function specificationOf(cfg: Config, repo: string, issue: Issue, read = gh) {
  const path = specPath(cfg, issue, repo);
  // Only the specification counts: the spec file if the issue has one, otherwise the issue body. A title edit or a
  // comment never invalidates scenarios or a pause (#108: bound to the check and the spec revision).
  const text = path ? await readSpec(repo, path, read) : issue.body ?? "";
  const material = path ? ["spec", path, text] : ["body", text];
  const revision = createHash("sha256").update(JSON.stringify(material)).digest("hex");
  return { revision, platform: !!path && platformType(text) };
}

export async function revisionOf(cfg: Config, repo: string, issue: Issue) {
  return (await specificationOf(cfg, repo, issue)).revision;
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

/**
 * The scenario folder an acceptance of this spec revision may read, or null. Scenarios of another revision are stale:
 * acceptance then derives its scenarios from the current spec, as it does without a check. An unsafe folder throws.
 * The runner calls this before reserving an attempt, so a refusal never leaves a reservation behind.
 */
export function scenarioSource(cfg: Config, repo: string, issue: number, revision: string) {
  const ref = getState(cfg, repo, issue).scenarios;
  if (!ref) return null;
  const store = sessions(cfg);
  let source: Session | null = null;
  try { source = store.load(ref.sessionId); } catch { source = null; }
  if (!source || !eligibleFor("accept", "scenarios") || source.phase !== "check" || source.status !== "completed" ||
      source.repo !== repo || source.issue !== issue || ref.revision !== revision) {
    log("scenarios:stale", { repo, issue, sessionId: ref.sessionId });
    return null;
  }
  return checkedDir(join(store.path(ref.sessionId), "scenarios"));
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
    const source = scenarioSource(cfg, s.repo, s.issue, revision);
    if (source) mount(source, "/scenarios", true);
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
