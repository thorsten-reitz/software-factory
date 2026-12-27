// The runner is the sole publisher. A durable Unknown receipt precedes the
// network call. Following any uncertainty, even a crash, only observe GitHub.
import { legacyGate } from "./agent-gate.ts";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { loadConfig, type Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { getState, trustedByRunner } from "./issues.ts";
import { ghWithConfig, log } from "./shell.ts";
import { findAnswer, readClarification } from "./clarification.ts";
import {
  answerTarget, buildAnswer, claimFile, decision, entryAt, pendingDir, pendingFile, recordFile,
  saveEntry, slotFor, type RecordEntry,
} from "./answer-request.ts";

const github = {
  question: readClarification,
  observe: findAnswer,
  post: (cfg: Config, repo: string, issue: number, body: string) =>
    ghWithConfig(cfg, ["issue", "comment", String(issue), "-R", repo, "--body-file", "-"], body),
};

function permitted(cfg: Config, r: RecordEntry) {
  const actor = workspacePrincipal(cfg, r.login);
  return legacyGate(cfg, r.repo).allowed && actor?.revision === r.revision && actor.repositories.some(binding =>
    binding.repo === r.repo && binding.projects.includes(r.project) && binding.answer) &&
    trustedByRunner(cfg, r.login, r.repo, readRunnerState(cfg).login) &&
    !getState(cfg, r.repo, r.issue).restoreHold;
}

async function processAnswer(cfg: Config, slot: string, key: string, current: () => Config, api: typeof github) {
  const pending = pendingFile(cfg, slot);
  const r = entryAt(pending, key);
  if (!r || slotFor(r) !== slot) return;
  const record = recordFile(cfg, r.id);
  const claim = claimFile(cfg, r);
  const owner = entryAt(claim, key);
  let receipt = entryAt(record, key) ?? (owner?.id === r.id ? owner : null);
  const { text, option, ...summary } = r;
  const finish = (status: "posted" | "refused", reason: string, url?: string) => {
    const decisions = [...(receipt ?? r).decisions, decision(status, reason)];
    saveEntry(record, key, { ...summary, decisions, url });
    rmSync(pending, { force: true });
  };
  const observe = (c: Config) => api.observe(c, r.repo, r.issue, r.repoId, r.sourceId, r.login, r.id, r.bodyHash);
  const active = () => {
    const next = current();
    if (next.dataDir !== cfg.dataDir) throw new Error("Data directory changed");
    return next;
  };

  const before = active();
  if (receipt) {
    if (["posted", "refused"].includes(receipt.decisions.at(-1)!.status)) {
      // A terminal receipt survived a crash before cleanup.
      rmSync(pending, { force: true });
      return;
    }
    // Repair a crash between exclusive claim and redacting the pending payload.
    if (r.text !== undefined) {
      saveEntry(record, key, receipt);
      saveEntry(pending, key, receipt);
    }
    if (!before.admin?.workspace?.enabled || !before.repos.includes(r.repo)) return;
    const seen = await observe(before);
    if (seen) finish("posted", "observed", seen);
    return;
  }
  if (!permitted(before, r)) return finish("refused", "authority");
  if (owner) {
    // Another valid request already reached the write boundary. Hold later
    // answers until observation proves the outcome, even across restarts.
    const earlier = entryAt(recordFile(cfg, owner.id), key);
    if (earlier?.decisions.at(-1)?.status === "posted") finish("refused", "answered");
    return;
  }
  const uncertain = { ...summary, decisions: [...r.decisions, decision("unknown", "awaiting-observation")] };
  const seen = await observe(before);
  if (seen) {
    saveEntry(claim, key, uncertain, true);
    return finish("posted", "observed", seen);
  }
  const question = await api.question(before, r.repo, r.issue);
  const fresh = active();
  if (!permitted(fresh, r)) return finish("refused", "authority");
  if (!question?.details || typeof text !== "string" || typeof option !== "string") return finish("refused", "changed");
  const target = answerTarget(fresh, r, r.project, r.repo, r.issue, question);
  if (!target || Object.entries(target).some(([k, value]) => r[k as keyof RecordEntry] !== value))
    return finish("refused", "changed");
  const answer = buildAnswer(fresh, target, question.details.options, r.id, option, text);
  if (!answer.request || answer.request.bodyHash !== r.bodyHash) return finish("refused", "changed");

  receipt = uncertain;
  if (!saveEntry(claim, key, receipt, true)) return;
  saveEntry(record, key, receipt);
  saveEntry(pending, key, receipt);
  try { await api.post(fresh, r.repo, r.issue, answer.body); }
  catch { /* Timeout and provider errors may follow a successful post. */ }
  const observed = await observe(fresh);
  if (observed) finish("posted", "observed", observed);
}

export async function workspaceAnswers(cfg: Config, current: () => Config = loadConfig, api = github) {
  let files: string[];
  try { files = readdirSync(pendingDir(cfg)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
  const key = readFileSync(join(cfg.dataDir, "admin", "secret"), "utf8").trim();
  if (key.length < 32) throw new Error("Workspace key unavailable");
  const queue = files.flatMap(file => {
    if (!/^[0-9a-f]{64}\.json$/.test(file)) return [];
    try {
      const entry = entryAt(join(pendingDir(cfg), file), key);
      return entry ? [{ file, at: entry.decisions[0].at }] : [];
    } catch { log("workspace:answer-invalid", {}); return []; }
  });
  for (const {file} of queue.sort((a, b) => a.at.localeCompare(b.at))) {
    try { await processAnswer(cfg, file.slice(0, -5), key, current, api); }
    catch { log("workspace:answer-deferred", {}); } // Never log provider output, reply text or credentials.
  }
}
