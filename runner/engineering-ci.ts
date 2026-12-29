// Read-only OFF adapter over a complete, trusted GitHub snapshot. Resolve
// expectations independently of the list of results or any delivery event.
import { validSource } from "../admin/workspace-contribution-store.ts";
import { runResult, statusState } from "./ci.ts";
import type { Change, Check, EngineeringHost, Result } from "./engineering-contract.ts";
import { fingerprint } from "./security-action-storage.ts";

export type ExpectedCI = { check: Check; name: string; id: number; type: "run" | "status"; steps?: string[] };
export type ObservedCI = Pick<ExpectedCI, "name" | "id" | "type"> &
  Pick<Check, "revision" | "producer" | "source" | "run" | "attempt"> & {
    repo: string; repoId: string; status: string; conclusion?: string | null;
    startedAt: number; completedAt?: number; expiresAt: number; url?: string;
    jobDigest?: string; step?: string; jobConclusion?: string | null;
  };

type Resolved = { check: Check; original: ReturnType<EngineeringHost["original"]>; url?: string; step?: string };
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
const attempt = (s: string) => typeof s === "string" && /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s));
const code = (s: string) => typeof s === "string" && /^[a-z][a-z_]{0,63}$/.test(s);

// A details URL is never a source of identity. Only exact GitHub locators
// for this repository and result may reach a separately authorised reader.
function checkUrl({ repo, run, id, url, type, attempt: n }: ObservedCI) {
  if (!url) return;
  const root = "https://github.com/" + repo;
  if (type === "run" && url === root + "/runs/" + id) return url;
  const workflow = root + "/actions/runs/" + run;
  if (attempt(run) && (url === workflow || url === workflow + "/attempts/" + n ||
      type === "run" && url === workflow + "/job/" + id)) return url;
}

function outcome(row: ObservedCI): Result | undefined {
  const { status, conclusion, completedAt, type } = row;
  if (!code(status)) return;
  if (type === "status") {
    if (conclusion != null) return;
    const state = statusState(status);
    if (state === "pending" && status !== "pending" && status !== "expected") return "unknown";
    return state;
  }
  if (status === "completed") {
    if (typeof conclusion !== "string" || !code(conclusion) || !completedAt) return;
  } else {
    if (conclusion != null || completedAt !== undefined) return;
    if (!["queued", "requested", "pending", "waiting", "in_progress"].includes(status)) return "unknown";
  }
  return runResult(status, conclusion);
}

// The receiver supplies source timestamps, never the current page-load time.
// Preserve expired originals so #243 can show exactly which proof went stale.
export function resolveCI(change: Change, expected: ExpectedCI,
    rows: readonly ObservedCI[] | "unavailable" | "withdrawn"): Resolved {
  const { name, type, id } = expected, check = structuredClone(expected.check);
  const unavailable: Resolved = { check, original: "unavailable" };
  const { pr, origin: { issue } } = change;
  if (!pr || !validSource(pr) || pr.type !== "pr" || pr.repo !== issue.repo || pr.repoId !== issue.repoId ||
      change.candidate?.commit && change.candidate.commit !== pr.head ||
      check.kind !== "check" || !check.producer || !check.source || !check.run || !check.control ||
      !attempt(check.attempt) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(check.revision) ||
      check.revision !== pr.head && check.revision !== pr.merge ||
      !Number.isSafeInteger(id) || id <= 0 || (type !== "run" && type !== "status") ||
      typeof name !== "string" || !name.trim() || name.length > 512) return unavailable;
  if (rows === "unavailable" || rows === "withdrawn") return { check, original: rows };
  if (!Array.isArray(rows)) return unavailable;

  let match: ObservedCI | undefined, stale = false;
  for (const row of rows) {
    if (!row || row.repo !== pr.repo || row.repoId !== pr.repoId ||
        row.name !== name && (row.type !== type || row.id !== id)) continue;
    if (row.revision !== check.revision) { stale = true; continue; }
    if (row.type !== type || row.name !== name || row.source !== check.source ||
        row.producer !== check.producer || row.run !== check.run || !attempt(row.attempt)) return unavailable;
    // Keep earlier attempts as history. A newer attempt invalidates an
    // older expectation even when the previous success arrives last.
    if (Number(row.attempt) < Number(check.attempt)) { stale = true; continue; }
    if (match || row.attempt !== check.attempt || row.id !== id) return unavailable;
    match = row;
  }
  if (!match) return { check, original: stale ? "withdrawn" : "missing" };

  const { startedAt, completedAt, expiresAt, status, conclusion } = match;
  const result = outcome(match);
  const observedAt = completedAt ?? startedAt;
  if (!result || !time(startedAt) || !time(observedAt) || !time(expiresAt) || observedAt < startedAt ||
      observedAt > Date.now() || expiresAt <= observedAt || (result === "pending") !== (completedAt === undefined))
    return unavailable;
  const url = checkUrl(match);
  const raw = conclusion ?? status;
  const { jobDigest, step } = match;
  if (jobDigest !== undefined && !/^[0-9a-f]{64}$/.test(jobDigest) ||
      step !== undefined && (!jobDigest || match.jobConclusion !== "success" ||
        !expected.steps?.includes(step) || result === "success" ||
        !step.trim() || step.length > 200 || /[\x00-\x1f\x7f]/.test(step))) return unavailable;
  const original = fingerprint([pr.repoId, check, type, name, id, status, conclusion, startedAt, completedAt, expiresAt, url,
    ...(jobDigest ? [jobDigest, step, match.jobConclusion] : [])]);
  return { check, original: { format: "factory-engineering-observation/v1", change: structuredClone(change),
    check, raw, startedAt, observedAt, expiresAt, original, result }, ...(url && { url }), ...(step && { step }) };
}
