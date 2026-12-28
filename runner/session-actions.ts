// Private admin -> runner requests. The UI never changes issue state or starts containers.
import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentConfig, isPaused, modelConfigErrors, runModel, type Comment, type Config, type Phase } from "./config.ts";
import { legacyIssueGate } from "./agent-gate.ts";
import { containerName, heldUntil, stopRequests } from "./control.ts";
import { boardComment, getState, GITHUB_LOGIN, isFactoryComment, isTrusted, loginOf, stageOf, type IssueState } from "./issues.ts";
import { limitUntil } from "./limit.ts";
import { type Remote } from "./reconciliation.ts";
import { sessions } from "./session-work.ts";
import { atomic, type Session } from "./sessions.ts";
import { log } from "./shell.ts";

export type RecoveryRequest = {
  repo: string; issue: number; sessionId: string; token: string; phase: Phase;
  login: string; at: number; action: "resume" | "retry"; model?: string;
};

/** Nothing starts for now, but a request can wait until the provider limit or the hold ends */
export function recoveryHold(cfg: Config, repo: string): { code: "limited" | "held"; until?: number } | undefined {
  const until = limitUntil(cfg);
  if (until > Date.now()) return { code: "limited", until };
  if (isPaused(cfg, repo) || heldUntil(cfg)) return { code: "held" };
}
export const stopRequested = (cfg: Config, repo: string, issue: number) => stopRequests(cfg).has(containerName(repo, issue));

export function retryModels(cfg: Config, s: Session, state: IssueState) {
  if (modelConfigErrors(cfg).length) return [];
  const models = [runModel(cfg, s.phase, "retry").model, cfg.model, ...Object.values(cfg.models ?? {}).map(v => v.model)];
  return [...new Set(models)].filter((m): m is string =>
    !!m && !(state.resume?.cause === "model_unavailable" && m === s.model));
}

// Bind the click to this attempt and to what matters on GitHub: task, branch, PR, and what the factory or a trusted
// person wrote. A request may wait for hours, so slot accounting, backup bookkeeping, a bot's comment or a changed
// title must not cancel the operator's decision.
export function recoveryToken(cfg: Config, s: Session, state: IssueState, remote: Remote, revision: string) {
  const issue = remote.issue;
  const paused = s.status === "paused" && state.resume?.sessionId === s.sessionId;
  const failed = s.status === "failed" && !state.resume && state.lastSession === s.sessionId;
  if ((!paused && !failed) || state.active || state.delivery || (state.lastSession && state.lastSession !== s.sessionId) ||
      !issue || issue.number !== s.issue || issue.state !== "OPEN" || !issue.labels.some(l => l.name === cfg.label) ||
      stageOf(issue) !== s.status || issue.labels.filter(l => l.name.startsWith("factory:")).length !== 1 ||
      remote.ambiguous || remote.latest?.state === "MERGED" || (s.phase === "accept" && !remote.pull) ||
      (remote.pull && (remote.pull.isCrossRepository || remote.pull.headRefOid !== remote.branch))) return "";
  const relevant = (comments: Comment[] = []) => comments.filter(c => isFactoryComment(c, cfg, s.repo) ||
    !!boardComment(c, cfg, s.repo) || isTrusted(cfg, loginOf(c), s.repo));
  return createHash("sha256").update(JSON.stringify([
    s.repo, s.issue, s.sessionId, s.status, s.attempts, state.resume, state.recoveryBlocked, revision,
    remote.latest, remote.branch, remote.pull?.url, remote.pull?.baseRefName,
    relevant(remote.comments), relevant(remote.pull?.comments.nodes),
    cfg.workflow, cfg.model, cfg.models,
  ])).digest("hex");
}

const directory = (cfg: Config) => join(cfg.dataDir, "recovery");
const file = (cfg: Config, repo: string, issue: number) => join(directory(cfg), repo.replace("/", "__") + "__" + issue + ".json");
/** An unreadable file (e.g. cut off by a power loss) counts as an invalid request: the runner refuses and removes it. */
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

/** What became of the last request, for the admin page: "started", or why not (a RecoveryError code or one of our own) */
export type RecoveryResult = { sessionId: string; action: "resume" | "retry"; at: number; code: string };
const resultFile = (cfg: Config, repo: string, issue: number) =>
  join(directory(cfg), "results", repo.replace("/", "__") + "__" + issue + ".json");
export function lastResult(cfg: Config, repo: string, issue: number): RecoveryResult | undefined {
  try {
    const r = JSON.parse(readFileSync(resultFile(cfg, repo, issue), "utf8"));
    if (typeof r?.sessionId === "string" && ["resume", "retry"].includes(r.action) && Number.isFinite(r.at) && typeof r.code === "string") return r;
  } catch { /* no result, or not readable: nothing to show */ }
}

export function finishRequest(cfg: Config, repo: string, issue: number, r: RecoveryRequest, code: string) {
  // The operator may have withdrawn this request and queued another one meanwhile
  const queued = pendingRecovery(cfg, repo, issue);
  if (queued && queued.sessionId === r.sessionId && queued.at === r.at) rmSync(file(cfg, repo, issue), { force: true });
  log("session:request", { repo, issue, login: r.login, action: r.action, result: code });
  if (!r.sessionId) return;
  mkdirSync(join(directory(cfg), "results"), { recursive: true, mode: 0o700 });
  atomic(resultFile(cfg, repo, issue), JSON.stringify({ sessionId: r.sessionId, action: r.action, at: Date.now(), code } satisfies RecoveryResult));
}

/** The operator withdraws a request that still waits. One that is already starting is not stopped by this. */
export function cancelRecovery(cfg: Config, repo: string, issue: number, sessionId: string) {
  const queued = pendingRecovery(cfg, repo, issue);
  if (!queued || queued.sessionId !== sessionId) return false;
  finishRequest(cfg, repo, issue, queued, "cancelled");
  return true;
}

/** The issue is merged: nothing left to request or to explain */
export function clearRequests(cfg: Config, repo: string, issue: number) {
  for (const f of [file(cfg, repo, issue), resultFile(cfg, repo, issue)]) rmSync(f, { force: true });
}

/** Still valid as a request: well-formed and from someone who may ask. It has no expiry; the token decides at launch. */
export function recoveryOperator(cfg: Config, repo: string, login: string) {
  return cfg.repos.includes(repo) && GITHUB_LOGIN.test(login) &&
    cfg.admin?.users.some(u => u.toLowerCase() === login.toLowerCase()) && isTrusted(cfg, login, repo);
}

export function requestCurrent(snapshot: Config, repo: string, issue: number, r: RecoveryRequest) {
  const cfg = currentConfig(snapshot);
  return r.repo === repo && r.issue === issue && recoveryOperator(cfg, repo, r.login) &&
    ["build", "check", "accept"].includes(r.phase) && (r.action === "resume" || r.action === "retry") &&
    typeof r.sessionId === "string" && Number.isFinite(r.at);
}

// Re-read the local owner after asynchronous preparation, immediately before reserving a new attempt.
export function checkRequest(snapshot: Config, repo: string, issue: number, r: RecoveryRequest, remote: Remote, revision: string) {
  const cfg = currentConfig(snapshot);
  if (!requestCurrent(cfg, repo, issue, r) || !legacyIssueGate(cfg, repo, issue, r.sessionId, r.action).allowed) return false;
  const state = getState(cfg, repo, issue);
  const s = sessions(cfg).load(r.sessionId);
  return s.repo === repo && s.issue === issue && s.phase === r.phase && !!r.token &&
    r.token === recoveryToken(cfg, s, state, remote, revision) &&
    (r.action === "resume" ? s.status === "paused" && r.model === undefined : !!r.model && retryModels(cfg, s, state).includes(r.model));
}
