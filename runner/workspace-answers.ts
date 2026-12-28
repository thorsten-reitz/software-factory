// The runner is the sole publisher. A durable Unknown receipt precedes the
// network call. Following any uncertainty, even a crash, only observe GitHub.
// Only an error that rules out a comment puts the answer back into the queue.
import { legacyGate } from "./agent-gate.ts";
import { handoverHeld } from "./handover-store.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { loadConfig, type Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { getState, trustedByRunner } from "./issues.ts";
import { RESEND_MS } from "./reconciliation.ts";
import { ghWithConfig, log, neverStarted } from "./shell.ts";
import { findAnswer, readClarification } from "./clarification.ts";
import {
  answerKey, answerTarget, buildAnswer, claimFile, decision, entryAt, pendingDir, pendingFile, pendingNames, recordFile,
  releaseFile, saveEntry, slotFor, type Decision, type RecordEntry,
} from "./answer-request.ts";

export const github = {
  question: readClarification,
  observe: findAnswer,
  // One single request, so that its error tells whether the comment can exist.
  post: (cfg: Config, repo: string, issue: number, body: string) =>
    ghWithConfig(cfg, ["api", "-X", "POST", "repos/" + repo + "/issues/" + issue + "/comments", "--input", "-"], JSON.stringify({ body })),
};

// Both ends come after about three and a half hours, with waits of 3, 6, 12 … 60 minutes.
/** Tries that certainly posted nothing. Then the answer is refused. */
const MAX_TRIES = 8;
/** Lookups after an uncertain post, the first three on successive passes. Then an operator has to settle it. */
const MAX_LOOKUPS = 10;
const later = (now: number, step: number) =>
  new Date(now + (step < 0 ? 0 : Math.min(RESEND_MS * 2 ** step, 60 * 60_000))).toISOString();

/**
 * Why did this error certainly leave no comment on GitHub? Undefined whenever one may exist, as after a timeout, a lost
 * connection or a server error. The result goes into the log and never quotes the provider.
 */
function unsent(e: unknown) {
  if (neverStarted(e)) return "not started";
  const text = String(e), refused = text.match(/: gh: [^\n]*\(HTTP (4(?!08)\d\d)\)/);
  if (refused) return "HTTP " + refused[1];
  if (/: error connecting to |: dial tcp /.test(text)) return "no connection";
  return /run: {1,2}gh auth login/.test(text) ? "no login" : undefined;
}

function permitted(cfg: Config, r: RecordEntry) {
  const actor = workspacePrincipal(cfg, r.login);
  return legacyGate(cfg, r.repo).allowed && !handoverHeld(cfg, r.repo, r.issue) &&
    actor?.revision === r.revision && actor.repositories.some(binding =>
    binding.repo === r.repo && binding.projects.includes(r.project) && binding.answer) &&
    trustedByRunner(cfg, r.login, r.repo, readRunnerState(cfg).login) &&
    !getState(cfg, r.repo, r.issue).restoreHold;
}

async function processAnswer(cfg: Config, slot: string, key: string, current: () => Config, api: typeof github, now: number) {
  const pending = pendingFile(cfg, slot);
  const r = entryAt(pending, key);
  if (!r || slotFor(r) !== slot) return;
  const record = recordFile(cfg, r.id), claim = claimFile(cfg, r), release = releaseFile(cfg, r.id);
  let owner = entryAt(claim, key);
  let receipt = entryAt(record, key) ?? (owner?.id === r.id ? owner : null);
  const { text, option, due, ...summary } = r;
  const about = { repo: r.repo, issue: r.issue, id: r.id };
  const free = () => { if (entryAt(claim, key)?.id === r.id) rmSync(claim, { force: true }); };
  const clear = (last: Decision) => {
    // Nothing was posted, so the question is open for the next answer.
    if (last.status === "refused") free();
    rmSync(release, { force: true });
    rmSync(pending, { force: true });
  };
  const settle = (last: Decision, url?: string) => {
    saveEntry(record, key, { ...summary, decisions: [...(receipt ?? r).decisions, last], url });
    clear(last);
  };
  const finish = (status: "posted" | "refused", reason: string, url?: string) => settle(decision(status, reason), url);
  const observe = (c: Config) => api.observe(c, r.repo, r.issue, r.repoId, r.sourceId, r.login, r.id, r.bodyHash);
  // A failed lookup counts as well: one that can never work must end too.
  async function lookUp(c: Config | null, entry: RecordEntry, released?: Decision) {
    const seen = c && await observe(c).catch(() => { log("workspace:answer-deferred", {}); return null; });
    if (seen) return finish("posted", "observed", seen);
    if (released) {
      log("workspace:answer-released", about);
      return settle(released);
    }
    const lookups = (entry.lookups ?? 0) + 1, last = lookups >= MAX_LOOKUPS;
    receipt = { ...entry, lookups, due: last ? undefined : later(now, lookups - 3),
      decisions: last ? [...entry.decisions, decision("unknown", "unconfirmed")] : entry.decisions };
    saveEntry(record, key, receipt);
    if (!last) return;
    saveEntry(pending, key, receipt);
    log("workspace:answer-stuck", about);
  }
  // Nothing was posted: the request waits with its text, and the question is free for others meanwhile.
  const postpone = (why: string, decisions: Decision[]) => {
    const tries = (r.tries ?? 0) + 1;
    log("workspace:answer-unsent", { ...about, tries, why });
    if (tries >= MAX_TRIES) return finish("refused", "unsent");
    // First the request, then the receipt and the claim. A crash in between is finished on the next pass.
    saveEntry(pending, key, { ...r, tries, due: later(now, tries - 1), decisions: [...decisions, decision("requested", "unsent")] });
    rmSync(record, { force: true });
    free();
  };
  const active = () => {
    const next = current();
    if (next.dataDir !== cfg.dataDir) throw new Error("Data directory changed");
    return next;
  };

  const before = active();
  if (receipt && r.decisions.length > receipt.decisions.length) {
    // The last post certainly failed, but a crash kept its receipt. The request itself knows more.
    rmSync(record, { force: true });
    free();
    owner = receipt = null;
  }
  if (receipt) {
    const last = receipt.decisions.at(-1)!;
    // A terminal receipt survived a crash before cleanup.
    if (["posted", "refused"].includes(last.status)) return clear(last);
    // Repair a crash between exclusive claim and redacting the pending payload.
    if (r.text !== undefined) {
      saveEntry(record, key, receipt);
      saveEntry(pending, key, receipt);
    }
    const released = entryAt(release, key)?.decisions.at(-1);
    const readable = !!before.admin?.workspace?.enabled && before.repos.includes(r.repo);
    const waiting = !readable || (receipt.lookups ?? 0) >= MAX_LOOKUPS || !!receipt.due && now < Date.parse(receipt.due);
    if (released || !waiting) await lookUp(readable ? before : null, receipt, released);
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
  if (due && now < Date.parse(due)) return;
  const uncertain = { ...summary, decisions: [...r.decisions, decision("unknown", "awaiting-observation")] };
  let seen: string | null, question: Awaited<ReturnType<typeof api.question>> = null;
  try {
    seen = await observe(before);
    if (!seen) question = await api.question(before, r.repo, r.issue);
  } catch { return postpone("GitHub unavailable", r.decisions); }
  if (seen) {
    saveEntry(claim, key, uncertain, true);
    return finish("posted", "observed", seen);
  }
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
  catch (e) {
    // Timeout and provider errors may follow a successful post. Those are looked up below.
    const why = unsent(e);
    if (why) return postpone(why, receipt.decisions);
  }
  await lookUp(fresh, receipt);
}

export async function workspaceAnswers(cfg: Config, current: () => Config = loadConfig, api = github, now = Date.now()) {
  const files = pendingNames(cfg);
  if (!files.length) return;
  const key = answerKey(cfg);
  const queue = files.flatMap(file => {
    try {
      const entry = entryAt(join(pendingDir(cfg), file), key);
      return entry ? [{ file, at: entry.decisions[0].at }] : [];
    } catch { log("workspace:answer-invalid", {}); return []; }
  });
  for (const {file} of queue.sort((a, b) => a.at.localeCompare(b.at))) {
    try { await processAnswer(cfg, file.slice(0, -5), key, current, api, now); }
    catch { log("workspace:answer-deferred", {}); } // Never log provider output, reply text or credentials.
  }
}
