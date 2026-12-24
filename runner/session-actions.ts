// Private admin -> runner requests. The UI never changes issue state or starts containers.
import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPaused, modelConfigErrors, runModel, type Config, type Phase } from "./config.ts";
import { containerName, heldUntil, stopRequests } from "./control.ts";
import { getState, GITHUB_LOGIN, isTrusted, stageOf, type IssueState } from "./issues.ts";
import { limitUntil } from "./limit.ts";
import { type Remote } from "./reconciliation.ts";
import { sessions } from "./session-work.ts";
import type { Session } from "./sessions.ts";
import { log } from "./shell.ts";

export type RecoveryRequest = {
  repo: string; issue: number; sessionId: string; token: string; phase: Phase;
  login: string; at: number; action: "resume" | "retry"; model?: string;
};

export function recoveryHeld(cfg: Config, repo: string, issue: number) {
  return isPaused(cfg, repo) || !!heldUntil(cfg) || limitUntil(cfg) > Date.now() ||
    stopRequests(cfg).has(containerName(repo, issue));
}

export function retryModels(cfg: Config, s: Session, state: IssueState) {
  if (modelConfigErrors(cfg).length) return [];
  const models = [runModel(cfg, s.phase, "retry").model, cfg.model, ...Object.values(cfg.models ?? {}).map(v => v.model)];
  return [...new Set(models)].filter((m): m is string =>
    !!m && !(state.resume?.cause === "model_unavailable" && m === s.model));
}

// Bind the click to this attempt and the observed GitHub state. Slot accounting and
// backup bookkeeping may change without changing the operator's decision.
export function recoveryToken(cfg: Config, s: Session, state: IssueState, remote: Remote, revision: string) {
  const issue = remote.issue;
  const paused = s.status === "paused" && state.resume?.sessionId === s.sessionId;
  const failed = s.status === "failed" && !state.resume && state.lastSession === s.sessionId;
  if ((!paused && !failed) || state.active || state.delivery || (state.lastSession && state.lastSession !== s.sessionId) ||
      !issue || issue.number !== s.issue || issue.state !== "OPEN" || !issue.labels.some(l => l.name === cfg.label) ||
      stageOf(issue) !== s.status || issue.labels.filter(l => l.name.startsWith("factory:")).length !== 1 ||
      remote.ambiguous || remote.latest?.state === "MERGED" || (s.phase === "accept" && !remote.pull) ||
      (remote.pull && (remote.pull.isCrossRepository || remote.pull.headRefOid !== remote.branch))) return "";
  return createHash("sha256").update(JSON.stringify([
    s.repo, s.issue, s.sessionId, s.status, s.attempts, state.resume, state.recoveryBlocked, revision,
    issue.updatedAt, remote.latest, remote.branch, remote.pull?.url, remote.pull?.baseRefName,
    remote.comments, remote.pull?.comments,
    cfg.workflow, cfg.model, cfg.models,
  ])).digest("hex");
}

const directory = (cfg: Config) => join(cfg.dataDir, "recovery");
const file = (cfg: Config, repo: string, issue: number) => join(directory(cfg), repo.replace("/", "__") + "__" + issue + ".json");
/** An unreadable file (e.g. cut off by a power loss) counts as an expired request: the runner refuses and removes it. */
export function pendingRecovery(cfg: Config, repo: string, issue: number): RecoveryRequest | undefined {
  let text: string;
  try { text = readFileSync(file(cfg, repo, issue), "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
  try {
    const r = JSON.parse(text);
    if (r && typeof r === "object" && !Array.isArray(r)) return r;
  } catch { /* refused below */ }
  return { repo, issue, sessionId: "", token: "", phase: "build", login: "", at: 0, action: "resume" };
}

// Publish one complete file per issue, with no overwrite window between processes.
export function enqueueRecovery(cfg: Config, r: RecoveryRequest) {
  mkdirSync(directory(cfg), { recursive: true, mode: 0o700 });
  const tmp = join(directory(cfg), randomUUID() + ".tmp");
  try {
    writeFileSync(tmp, JSON.stringify(r), { flag: "wx", mode: 0o600, flush: true });
    linkSync(tmp, file(cfg, r.repo, r.issue));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally { rmSync(tmp, { force: true }); }
}

export function finishRequest(cfg: Config, repo: string, issue: number, r: RecoveryRequest, result: string) {
  rmSync(file(cfg, repo, issue), { force: true });
  log("session:request", { repo, issue, login: r.login, action: r.action, result });
}

export function requestCurrent(cfg: Config, repo: string, issue: number, r: RecoveryRequest) {
  return r.repo === repo && r.issue === issue && cfg.repos.includes(repo) && GITHUB_LOGIN.test(r.login) &&
    cfg.admin?.users.some(u => u.toLowerCase() === r.login.toLowerCase()) && isTrusted(cfg, r.login, repo) &&
    ["build", "check", "accept"].includes(r.phase) && (r.action === "resume" || r.action === "retry") &&
    Number.isFinite(r.at) && Date.now() - r.at < 15 * 60_000 && !recoveryHeld(cfg, repo, issue);
}

// Re-read the local owner after asynchronous preparation, immediately before reserving a new attempt.
export function checkRequest(cfg: Config, repo: string, issue: number, r: RecoveryRequest, remote: Remote, revision: string) {
  if (!requestCurrent(cfg, repo, issue, r)) return false;
  const state = getState(cfg, repo, issue);
  const s = sessions(cfg).load(r.sessionId);
  return s.repo === repo && s.issue === issue && s.phase === r.phase && !!r.token &&
    r.token === recoveryToken(cfg, s, state, remote, revision) &&
    (r.action === "resume" ? s.status === "paused" && r.model === undefined : !!r.model && retryModels(cfg, s, state).includes(r.model));
}
