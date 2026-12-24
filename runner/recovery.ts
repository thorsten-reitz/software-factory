// Local decisions only. The scheduler owns inventory, holds and external reconciliation.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appFor } from "./github-app.ts";
import type { Config, Phase } from "./config.ts";
import type { IssueState } from "./issues.ts";
import type { RunGitHub } from "./run-tokens.ts";
import type { SessionStore, Session } from "./sessions.ts";
import { readJobFile } from "./jobfiles.ts";
import { MAX_RESUMES } from "./limit.ts";

type Request = {
  repo: string; issue: number; phase: Phase; revision: string; imageDigest: string;
  head?: string; now?: number; action: "resume" | "retry";
  /** Claude Code version in the current job image; asked only when the image differs from the interrupted attempt's */
  imageCli?: string;
  revalidated?: boolean;
};
export type InventoryDecision = { action: "reattach" | "complete" | "blocked" | "resume" | "wait"; code: string; reason: string };
export function inventoryDecision(e: { live: boolean; published: boolean; uncertain: boolean; stopped: boolean; checkpoint: boolean }): InventoryDecision {
  if (e.live) return { action: "reattach", code: "live", reason: "The reserved container is still present." };
  if (e.stopped) return { action: "blocked", code: "stopped", reason: "The operator stopped this attempt." };
  if (e.published) return { action: "complete", code: "published", reason: "The attempt's terminal report is on GitHub." };
  if (e.uncertain) return { action: "blocked", code: "uncertain_write", reason: "Publication could not be confirmed." };
  if (!e.checkpoint) return { action: "blocked", code: "no_checkpoint", reason: "No verifiable checkpoint survived." };
  return { action: "resume", code: "interrupted", reason: "Recheck the checkpoint and GitHub before resuming." };
}

type Decision =
  | { action: "wait" | "blocked"; code: string; reason: string }
  | { action: "retry"; code: "fresh"; reason: string; parentSessionId?: string }
  | { action: "resume"; code: "compatible"; reason: string; session: Session;
      nativeId: string; cliVersion: string; fingerprint: string };
const blocked = (code: string, reason: string): Decision => ({ action: "blocked", code, reason });
export class RecoveryError extends Error {
  readonly decision: Decision;
  constructor(decision: Decision) {
    super(decision.reason + (decision.action === "blocked" ? " Explicit retry required." : ""));
    this.decision = decision;
  }
}

export const roleFor = (phase: Phase) => ({ check: "checker", build: "builder", accept: "acceptor" })[phase];
export function retryRequested(body?: string) {
  return body?.trim() === "/factory retry";
}

// Private host-only equality check. Bind rotating app tokens to the installation
// and actual granted scope. For opaque provider/legacy credentials a rotation
// requires a fresh session until the same account can be proven independently.
export function runtimeBinding(cfg: Config, repo: string, github: RunGitHub) {
  const app = appFor(cfg, repo);
  const auth = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  const scope = github.app ? [app?.appId, app?.installationId, github.permissions] : ["legacy", github.env.GH_TOKEN];
  return createHash("sha256").update(JSON.stringify([auth, process.env[auth], scope, cfg.workflow])).digest("hex");
}

export function checkBinding(root: string, binding: string) {
  if (readJobFile(join(root, "runtime.sha256"), 65) !== binding)
    throw new RecoveryError(blocked("runtime_changed", "Runtime identity, workflow or GitHub permissions changed or cannot be verified."));
}

function directory(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
}
function nativePresent(root: string, id: string) {
  const dir = join(root, "native");
  if (!directory(dir) || !/^[a-zA-Z0-9-]{1,100}$/.test(id) ||
      readJobFile(join(dir, ".factory-current"), 128)?.trim() !== id) return false;
  // Claude Code projects are one directory below the mounted native root.
  return readdirSync(dir, { withFileTypes: true }).some(project => {
    if (!project.isDirectory()) return false;
    const file = lstatSync(join(dir, project.name, id + ".jsonl"), { throwIfNoEntry: false });
    return file?.isFile() && file.nlink === 1 && file.size > 0;
  });
}

export function recoveryDecision(store: SessionStore, state: IssueState, req: Request): Decision {
  const r = state.resume;
  if (state.active) return blocked("reserved", "Another attempt already owns the issue.");
  try {
    if (req.action === "retry") {
      // A fresh retry uses nothing of the previous session; the link is provenance only. A session that is gone
      // (retention) or unreadable must not block it.
      let parentSessionId = r?.sessionId ?? state.lastSession;
      let parent: Session | undefined;
      try { parent = parentSessionId ? store.load(parentSessionId) : undefined; } catch { parent = undefined; }
      if (!parent) parentSessionId = undefined;
      else if (parent.repo !== req.repo || parent.issue !== req.issue || parent.status === "active")
        return blocked("invalid_parent", "The previous session is unrelated or still running.");
      return { action: "retry", code: "fresh", reason: "Start a clean checkout with current settings.", parentSessionId };
    }
    if (r?.restored === "retry") return blocked("restore_retry_only", "This restored session permits only a fresh linked retry.");
    if (r?.cause === "model_unavailable") return blocked("model_unavailable", "The provider refused the original model.");
    if (r?.cause === "uncertain_write")
      return blocked("uncertain_write", "Inspect the publication before an explicit retry.");
    if (r?.cause === "credentials" && !req.revalidated)
      return { action: "wait", code: "credentials", reason: "Waiting for operator confirmation of the original credentials." };
    if (!r?.sessionId || !r.revision || r.revision !== req.revision)
      return blocked("task_changed", "Missing session binding or changed specification.");
    const s = store.load(r.sessionId);
    if (s.status !== "paused" || s.repo !== req.repo || s.issue !== req.issue || s.phase !== req.phase ||
        s.role !== roleFor(req.phase) || r.phase !== req.phase || s.originalMode !== r.mode ||
        s.driver !== "claude-code" || s.model !== r.model || s.effort !== (r.effort ?? "default") ||
        (state.lastSession && state.lastSession !== s.sessionId))
      return blocked("identity_mismatch", "The paused session no longer matches the requested execution.");
    if (!Number.isSafeInteger(r.count) || r.count < 1 || r.count > MAX_RESUMES || !Number.isFinite(Date.parse(r.at)))
      return blocked("invalid_budget", "Resume limit exceeded or schedule invalid.");
    if ((req.now ?? Date.now()) < Date.parse(r.at))
      return { action: "wait", code: "cooldown", reason: "Waiting for the provider limit to reset." };
    if (s.phase === "accept" && (!req.head || req.head !== r.head))
      return blocked("head_changed", "The current PR head differs from the interrupted acceptance.");
    const last = store.attempts(s).at(-1);
    if (!last || last.attempt !== r.attempt || last.outcome !== "interrupted" || store.quarantine(s.sessionId))
      return blocked("invalid_attempt", "No matching interrupted attempt or session quarantined.");
    if (last.cliVersion === "unknown") return blocked("runtime_incompatible", "Original CLI version unavailable.");
    // A rebuilt image (rollout, project image) keeps the native conversation usable while the CLI version is the same
    if (last.imageDigest !== req.imageDigest) {
      if (req.imageCli === undefined) return blocked("image_changed", "The job image changed. Its CLI version must be checked.");
      if (req.imageCli !== last.cliVersion) return blocked("runtime_incompatible", "The job image has another Claude Code CLI version.");
    }
    const root = store.path(s.sessionId), workspace = join(root, "workspace");
    if (!directory(workspace) || !directory(join(workspace, ".git")) ||
        readJobFile(join(workspace, ".git", "HEAD"), 256)?.trim() !== "ref: refs/heads/factory/" + req.issue ||
        !r.fingerprint || !/^[a-f0-9]{64}$/.test(r.fingerprint) ||
        (s.phase === "check" && !directory(join(root, "scenarios"))))
      return blocked("workspace_missing", "Missing final observation, checkout, branch or scenario directory.");
    if (!last.nativeId || !nativePresent(root, last.nativeId))
      return blocked("native_missing", "The original native conversation is missing or mismatched.");
    return { action: "resume", code: "compatible", reason: "Continue with the original settings and verify Git state in the container.",
      session: s, nativeId: last.nativeId, cliVersion: last.cliVersion, fingerprint: r.fingerprint };
  } catch {
    return blocked("unreadable", "Required session records are missing or corrupt.");
  }
}
