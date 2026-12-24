// Build the admin view from host facts. SESSION.md can contain private agent
// notes, so neither it nor the job's writable directories are input here.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readJobJson } from "../runner/jobfiles.ts";
import { attemptDir } from "../runner/session-work.ts";
import { type Session, type SessionStore, validateSession } from "../runner/sessions.ts";
import type { Lang } from "../runner/strings.ts";
import { ADMIN_TEXT } from "./strings.ts";

type Checkpoint = { at: string; freshness: "current" | "stale" | "unknown" };
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const fingerprint = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

function record(dir: string, name: "checkpoint" | "workspace" | "facts") {
  const path = join(dir, name + ".json");
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st?.isFile() || st.nlink !== 1 || st.size > 8192) return null;
  return readJobJson(path, 8192);
}

export function interruption(value: unknown) {
  return typeof value === "string" && ["credentials", "lost", "limit", "outage", "uncertain_write", "model_unavailable"].includes(value)
    ? value : undefined;
}

export function sessionSummary(store: SessionStore, s: Session, lang: Lang = "en") {
  const T: Record<string, string> = ADMIN_TEXT[lang];
  const word = (prefix: string, key: string) => T[prefix + key] ?? key;
  const line = (key: string, vars: Record<string, string | undefined>) => T[key].replace(/\{(\w+)\}/g, (_, n) => vars[n] ?? "");
  validateSession(s, s.sessionId);
  const { sessionId, phase, role, originalMode, driver, model, effort, status, updatedAt, parentSessionId } = s;
  const attempts = store.attempts(s).map(({ attempt, startedAt, endedAt, outcome, continues }) =>
    ({ attempt, startedAt, endedAt, outcome, continues }));
  let checkpoint: Checkpoint | undefined, head = s.headSha, verification: string | undefined;
  let cause: string | undefined;
  for (const a of attempts) {
    const dir = attemptDir(store, s, a.attempt);
    const note = record(dir, "checkpoint"), git = record(dir, "workspace");
    if (sha(git?.head)) head = git.head;
    const facts = record(dir, "facts");
    cause = interruption(facts?.reason);
    const check = facts?.buildCheck;
    if (["passed", "failed", "reverify"].includes(check?.result))
      verification = line("summaryCheck", { result: word("summaryCheck_", check.result) }) + (sha(check.sha) ? ` · ${check.sha}` : "");
    const at = note?.at;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at) continue;
    const freshness = a.attempt !== s.attempts.at(-1) ? "stale" :
      !a.endedAt || !fingerprint(note.fingerprint) || !fingerprint(git?.fingerprint) ? "unknown" :
      note.fingerprint === git.fingerprint ? "current" : "stale";
    checkpoint = { at, freshness };
  }

  const summary = [
    `${s.repo}#${s.issue} · ${line("summarySession", { id: sessionId })}`,
    parentSessionId && line("summaryRetryOf", { id: parentSessionId }),
    `${word("phase_", phase)} / ${role} / ${word("mode_", originalMode)} · ${driver} / ${model} / ${effort}`,
    `${word("session_", status)} · ${line("summaryUpdated", { at: updatedAt })}`,
    checkpoint ? line("summaryCheckpoint", { at: checkpoint.at, freshness: word("session_", checkpoint.freshness) }) : T.sessionNoCheckpoint,
    cause && line("sessionCause", { reason: word("session_", cause) }),
    head && `Head ${head}`,
    verification,
    line("sessionAttempts", { n: String(attempts.length) }),
    ...attempts.map(a => `${a.attempt} · ${a.startedAt} → ${a.endedAt ?? T.session_running} · ${word("session_", a.outcome)}` +
      (a.continues ? " " + line("sessionContinues", { id: a.continues }) : "")),
  ].filter(Boolean).join("\n");
  return { sessionId, phase, role, originalMode, driver, model, effort, status, updatedAt, parentSessionId, summary, attempts, checkpoint, cause };
}
