import { appFor } from "./github-app.ts";
import { requestHandoverReview } from "./review.ts";
// Software Factory – Runner: CI-Gate (#59). Nicht der Agent wartet auf die Checks eines Pull Requests, sondern der Runner:
// Er liest bei jedem Durchlauf die Checks des Head-Commits, und Review gibt es erst, wenn die Abnahme bestanden hat und
// das Gate grün ist. Rot: zurück in die Entwicklung mit dem Log, höchstens MAX_CI_RETURNS-mal je Freigabe.
//
// Welche Checks zählen:
//   - die Pflicht-Checks des Standard-Branches (Rulesets: GET repos/{repo}/rules/branches/{base}, klassischer
//     Branch-Schutz: GET repos/{repo}/branches/{base} → protection.required_status_checks), falls es welche gibt;
//     ein Pflicht-Check, der noch gar nicht angelegt ist, gilt als laufend;
//   - sonst alle Checks des Commits (Check-Runs: GET repos/{repo}/commits/{sha}/check-runs, Status: …/status);
//   - gar keine Checks: bestanden, aber erst NO_CHECKS_GRACE_MS nach dem Push (vorher hat CI ihn evtl. noch nicht gesehen).

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Config, Issue } from "./config.ts";
import { repositoryFromUrl, log, gh } from "./shell.ts";
import { redact } from "./jobfiles.ts";
import { MARK, getState, setState, setStage, comment, isFactoryComment, isTrusted, speakerOf, type CiState } from "./issues.ts";
import { syncBoard } from "./board.ts";
import { texts, projectLanguage } from "./language.ts";

export type CheckState = "pending" | "success" | "failure";
/** Ein Check des Head-Commits: Check-Run einer App (z. B. GitHub Actions) oder Commit-Status */
export type CiCheck = { name: string; state: CheckState; url: string | null; app?: string; id?: number; startedAt?: string; summary?: string };
export type GateResult = "green" | "red" | "pending" | "none";
export type Gate = {
  result: GateResult;
  /** Pflicht-Checks (leer: es zählen alle Checks des Commits) */
  required: string[];
  failing: CiCheck[];
  /** Namen der noch laufenden (oder noch nicht angelegten) Checks */
  pending: string[];
  /** Frühester Start eines Checks (ms), null ohne Angabe */
  startedAt: number | null;
};

/** Ohne einen einzigen Check gilt das Gate erst so lange nach dem Push als bestanden */
export const NO_CHECKS_GRACE_MS = 5 * 60_000;
/** Wartezeit auf ein Ergebnis der Checks in Minuten (config.json → ciWaitMinutes, Standard 60) */
export const ciWaitMinutes = (cfg: Config) => (Number.isFinite(cfg.ciWaitMinutes) && cfg.ciWaitMinutes > 0 ? cfg.ciWaitMinutes : 60);
/** So oft gibt ein rotes Gate je Freigabe zurück in die Entwicklung, danach entscheidet der Mensch */
export const MAX_CI_RETURNS = 2;

// Keep the original distinctions until the caller applies its own gate.
// The Legacy summary continues to group skipped and neutral with success.
export function runResult(status: string | null | undefined, conclusion: string | null | undefined) {
  if (status !== "completed") return "pending" as const;
  switch (conclusion) {
    case "success": case "neutral": case "skipped": case "cancelled": case "stale": return conclusion;
    case "failure": case "timed_out": case "action_required": case "startup_failure": return "failure" as const;
    default: return "unknown" as const;
  }
}
const OK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
export function runState(status: string | null | undefined, conclusion: string | null | undefined): CheckState {
  const result = runResult(status, conclusion);
  return result === "pending" ? "pending" : OK_CONCLUSIONS.has(result) ? "success" : "failure";
}
export const statusState = (state: string | null | undefined): CheckState =>
  state === "success" ? "success" : state === "failure" || state === "error" ? "failure" : "pending";

/** Das Gate aus Pflicht-Checks und den Checks des Commits. Reine Funktion, ohne GitHub. */
export function evaluateGate(required: string[], checks: CiCheck[], sinceMs: number, now = Date.now()): Gate {
  // Gleicher Name mehrmals (erneut gestartet): der zuletzt gestartete zählt
  const latest = new Map<string, CiCheck>();
  for (const c of [...checks].sort((a, b) => Date.parse(a.startedAt ?? "") - Date.parse(b.startedAt ?? "") || 0)) latest.set(c.name, c);
  const all = [...latest.values()];
  const starts = all.map((c) => Date.parse(c.startedAt ?? "")).filter(Number.isFinite);
  const startedAt = starts.length ? Math.min(...starts) : null;
  const relevant = required.length
    ? required.map((name) => latest.get(name) ?? { name, state: "pending" as const, url: null })
    : all;
  const failing = relevant.filter((c) => c.state === "failure");
  const pending = relevant.filter((c) => c.state === "pending").map((c) => c.name);
  let result: GateResult;
  if (!required.length && !all.length) result = now - sinceMs >= NO_CHECKS_GRACE_MS ? "none" : "pending";
  else if (failing.length) result = "red";       // ein roter Check entscheidet, auch wenn andere noch laufen
  else if (pending.length) result = "pending";
  else result = "green";
  return { result, required, failing, pending, startedAt };
}

// ---------- GitHub (nur lesend) ----------

const lines = (out: string) => out.split("\n").map((l) => l.trim()).filter(Boolean);

/** Namen der Pflicht-Checks für den Standard-Branch aus Rulesets und klassischem Branch-Schutz */
export async function requiredChecks(repo: string, base: string): Promise<string[]> {
  const names = new Set<string>();
  const rules = await gh(["api", "--paginate", `repos/${repo}/rules/branches/${encodeURIComponent(base)}`,
    "--jq", `.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[]?.context`]);
  for (const n of lines(rules)) names.add(n);
  const classic = await gh(["api", `repos/${repo}/branches/${encodeURIComponent(base)}`,
    "--jq", `(.protection.required_status_checks // {}) | ((.contexts // [])[]), ((.checks // [])[] | .context)`]);
  for (const n of lines(classic)) names.add(n);
  return [...names];
}

/** Alle Checks eines Commits: Check-Runs (jeweils der neueste je Name) und Commit-Status (neuester je Kontext) */
export async function headChecks(repo: string, sha: string): Promise<CiCheck[]> {
  const out: CiCheck[] = [];
  const runs = await gh(["api", "--paginate", `repos/${repo}/commits/${sha}/check-runs?per_page=100`, "--jq",
    `.check_runs[] | {name, status, conclusion, id, url: (.details_url // .html_url), app: .app.slug, startedAt: .started_at, summary: (.output.title // .output.summary)} | @json`]);
  for (const l of lines(runs)) {
    try {
      const r = JSON.parse(l);
      out.push({ name: String(r.name), state: runState(r.status, r.conclusion), url: r.url ?? null, ...(r.app ? { app: r.app } : {}),
        ...(Number.isSafeInteger(r.id) ? { id: r.id } : {}), ...(r.startedAt ? { startedAt: r.startedAt } : {}), ...(r.summary ? { summary: String(r.summary).slice(0, 500) } : {}) });
    } catch {}
  }
  const statuses = await gh(["api", `repos/${repo}/commits/${sha}/status`, "--jq",
    `.statuses[] | {name: .context, state, url: .target_url, startedAt: .created_at, summary: .description} | @json`]);
  for (const l of lines(statuses)) {
    try {
      const s = JSON.parse(l);
      out.push({ name: String(s.name), state: statusState(s.state), url: s.url ?? null, ...(s.startedAt ? { startedAt: s.startedAt } : {}),
        ...(s.summary ? { summary: String(s.summary).slice(0, 500) } : {}) });
    } catch {}
  }
  return out;
}

/** Job-ID eines Checks von GitHub Actions: aus dem Link (…/job/<id>), sonst die ID des Check-Runs */
export function actionsJobId(c: CiCheck): number | null {
  const m = String(c.url ?? "").match(/\/job\/(\d+)/);
  if (m) return Number(m[1]);
  return c.app === "github-actions" && c.id ? c.id : null;
}

/** Für den Lauf, der ein rotes Gate behebt: je rotem Check Name, Link und das Ende seines Logs (bereinigt) */
export async function failingLog(repo: string, failing: CiCheck[], maxLines = 150): Promise<string> {
  const parts: string[] = [];
  for (const c of failing.slice(0, 5)) {
    let body = c.summary ? `${c.summary}\n` : "";
    const job = actionsJobId(c);
    if (job) {
      try {
        const text = await gh(["api", `repos/${repo}/actions/jobs/${job}/logs`]);
        body += text.split("\n").slice(-maxLines).join("\n");
      } catch (e) { body += `(log not readable: ${String(e).slice(0, 200)})`; }
    } else body += "(no log available through the API; open the link)";
    parts.push(`=== ${c.name}${c.url ? ` (${c.url})` : ""}\n${body.trim()}`);
  }
  if (!parts.length) parts.push("(no failing check recorded; look at the checks of the pull request)");
  return redact(parts.join("\n\n")).slice(-30_000);
}

// ---------- Zustand je Issue und Messung ----------

/** Rückgaben wegen roter CI seit der letzten Freigabe (Marker cifailed der Factory nach dem letzten approved) */
export function ciReturnsSinceApproval(issue: Issue, cfg?: Config, repo?: string): number {
  let n = 0;
  for (const c of issue.comments.filter((c) => isFactoryComment(c, cfg, repo))) {
    if (c.body.includes(`${MARK}approved:`)) n = 0;
    else if (c.body.includes(`${MARK}cifailed:`)) n++;
  }
  return n;
}

/** Wartezeit auf CI festhalten: eine Zeile in metrics.jsonl je Commit und Ergebnis. `sha` bleibt kurz (alte Leser), `head` ist
 *  der volle SHA (#86): Ein Ergebnis gilt nur für genau diesen Commit, auch nachdem state/ beim Merge gelöscht ist. */
export function recordCiWait(cfg: Config, repo: string, issue: number, ci: CiState, result: string, at: number, checks: "required" | "all") {
  try {
    mkdirSync(cfg.dataDir, { recursive: true });
    const seconds = Math.max(0, Math.round((at - Date.parse(ci.since)) / 1000));
    appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({
      t: new Date(at).toISOString(), kind: "ci", repo, issue, sha: ci.sha.slice(0, 7), head: ci.sha, result, seconds, checks, ...(ci.rebase ? { rebase: true } : {}),
    }) + "\n");
  } catch (e) { log("metrics:error", { error: String(e) }); }
}

/** Beginn der Wartezeit für einen neuen Head-Commit (der Bau hat gepusht oder der Runner hat rebased) */
export function startGate(cfg: Config, repo: string, issue: number, sha: string, since = new Date().toISOString(), opts: { rebase?: boolean } = {}) {
  const s = getState(cfg, repo, issue);
  setState(cfg, repo, issue, { ...s, ci: { sha, since, ...(opts.rebase ? { rebase: true } : {}) } });
}

// ---------- Rebase eines PRs im Review durch GitHub (#60) ----------

/**
 * Bittet GitHub, den Branch eines PRs auf seine Basis zu rebasen ("Update with rebase" auf der PR-Seite). Die Methode
 * steht fest im Text: Ohne updateMethod würde GitHub mergen, und diese Funktion darf nie einen Merge auslösen.
 * expectedHeadOid: nur, wenn der Branch noch auf dem gesehenen Stand ist. Rückgabe: Head laut Antwort (kann noch der alte
 * sein, wenn GitHub den Rebase später ausführt). Konflikt oder fehlende Rechte: Fehler.
 */
export const REBASE_MUTATION = "mutation($id: ID!, $head: GitObjectID!) { updatePullRequestBranch(input: {pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE}) { pullRequest { headRefOid } } }";
export async function requestRebase(pr: { id: string; headRefOid: string }, repo?: string): Promise<string> {
  if (!/updateMethod: REBASE\b/.test(REBASE_MUTATION) || /MERGE/.test(REBASE_MUTATION)) throw new Error("rebase mutation must use REBASE");
  return (await gh(["api", "graphql", "-f", `query=${REBASE_MUTATION}`, "-f", `id=${pr.id}`, "-f", `head=${pr.headRefOid}`,
    "--jq", ".data.updatePullRequestBranch.pullRequest.headRefOid"], undefined, repo)).trim();
}

/** So lange wartet der Runner, bis GitHub den erbetenen Rebase ausgeführt hat; danach übernimmt ein Update-Lauf */
export const REBASE_WAIT_MS = 10 * 60_000;

/**
 * Das Gate für den Head-Commit eines PRs. Ein Ergebnis (grün, rot, keine Checks, Zeit abgelaufen) wird einmal festgehalten
 * und bleibt für diesen Commit; danach fragt der Runner GitHub für ihn nicht mehr. Fehler beim Lesen: "pending".
 */
export async function ciGate(cfg: Config, repo: string, issue: number, pr: { headRefOid: string; baseRefName: string }, now = Date.now()):
  Promise<{ result: GateResult | "timeout"; ci: CiState }> {
  const s = getState(cfg, repo, issue);
  let ci: CiState = s.ci?.sha === pr.headRefOid ? s.ci : { sha: pr.headRefOid, since: new Date(now).toISOString() };
  if (ci.result) return { result: ci.result, ci };
  let gate: Gate;
  try {
    gate = evaluateGate(await requiredChecks(repo, pr.baseRefName), await headChecks(repo, pr.headRefOid), Date.parse(ci.since), now);
  } catch (e) {
    log("ci:error", { repo, issue, error: String(e).slice(0, 500) });
    if (ci !== s.ci) setState(cfg, repo, issue, { ...s, ci });
    return { result: "pending", ci };
  }
  // Der Push liegt vor dem ersten Check: früheren Beginn übernehmen
  if (gate.startedAt !== null && gate.startedAt < Date.parse(ci.since)) ci = { ...ci, since: new Date(gate.startedAt).toISOString() };
  let result: GateResult | "timeout" = gate.result;
  if (result === "pending" && now - Date.parse(ci.since) > ciWaitMinutes(cfg) * 60_000) result = "timeout";
  if (result !== "pending") {
    ci = { ...ci, result, at: new Date(now).toISOString(),
      ...(gate.failing.length ? { failing: gate.failing } : {}), ...(result === "timeout" ? { pending: gate.pending } : {}) };
    recordCiWait(cfg, repo, issue, ci, result, now, gate.required.length ? "required" : "all");
    log(`ci:${result}`, { repo, issue, sha: ci.sha.slice(0, 7), failing: gate.failing.map((c) => c.name), pending: gate.pending });
  } else ci = { ...ci, pending: gate.pending };
  setState(cfg, repo, issue, { ...getState(cfg, repo, issue), ci });
  return { result, ci };
}

// ---------- Plattform-Specs ----------

export const PLATFORM_TYPE = /^\*\*(Typ|Type):\*\*\s*(Plattform|Platform)\b/im;

/** App reports contain untrusted agent prose, even when the controller publishes them.
 *  Only the handover or a trusted human (including a board reply) can supply a new spec. */
export function specPath(cfg: Config, issue: Issue, repo = repositoryFromUrl(issue.url)): string | null {
  const re = /^\s*Spec:\s*`?(features\/[^\s`]+\/spec\.md)`?/m;
  let path = issue.body?.match(re)?.[1] ?? null;
  for (const c of issue.comments) {
    if (isFactoryComment(c, cfg, repo)) {
      if (repo && appFor(cfg, repo)) continue;
    } else if (!isTrusted(cfg, speakerOf(c, cfg, repo), repo)) continue;
    const m = c.body.match(re);
    if (m) path = m[1];
  }
  return path;
}

export function readSpec(repo: string, path: string, read = gh) {
  if (!/^features\/(?:[\w.-]+\/)+spec\.md$/.test(path) || path.split("/").some(p => p === "." || p === ".."))
    throw new Error("Unsafe spec path");
  return read(["api", "-H", "Accept: application/vnd.github.raw", `repos/${repo}/contents/${path}`]);
}

export const platformType = (text: string) => PLATFORM_TYPE.test(text.split("\n").slice(0, 30).join("\n"));

/**
 * Plattform-Spec? Ihre Abnahme liest den CI-Lauf als Beleg, deshalb startet sie erst, wenn das Gate ein Ergebnis hat.
 * Nur als Hinweis für das CI-Gate zwischengespeichert. Laufrechte werden beim Start neu bestimmt.
 */
export async function isPlatformSpec(cfg: Config, repo: string, issue: Issue): Promise<boolean> {
  const s = getState(cfg, repo, issue.number);
  if (typeof s.platform === "boolean") return s.platform;
  const path = specPath(cfg, issue, repo);
  if (!path) { setState(cfg, repo, issue.number, { ...s, platform: false }); return false; }
  try {
    const platform = platformType(await readSpec(repo, path));
    setState(cfg, repo, issue.number, { ...getState(cfg, repo, issue.number), platform });
    return platform;
  } catch (e) {
    log("ci:spec-error", { repo, issue: issue.number, path, error: String(e).slice(0, 300) });
    return false;
  }
}

// ---------- Statuswechsel am Gate ----------

function clearReportGate(cfg: Config, repo: string, issue: Issue) {
  const state = getState(cfg, repo, issue.number);
  if (state.reportGate) setState(cfg, repo, issue.number, { ...state, reportGate: undefined });
}

const checkList = (ci: CiState) => (ci.failing ?? []).map((c) => (c.url && /^https:\/\//.test(c.url) ? `[${c.name}](${c.url})` : `\`${c.name}\``));

/** Gate grün (oder keine Checks) nach bestandener Abnahme bzw. fertigem Update: Review. Marker review:<phase> setzt die Runden zurück. */
export async function gateToReview(cfg: Config, repo: string, issue: Issue, prUrl: string, phase: "accept" | "build", ci: CiState) {
  const app = appFor(cfg, repo);
  if (app) {
    await requestHandoverReview(repo, issue.number, prUrl, app.reviewFallback).catch(() =>
      log("review:request-error", { repo, issue: issue.number }));
  }
  await setStage(cfg, repo, issue, "review");
  await syncBoard(cfg, issue.url, "review");
  await comment(repo, issue.number, `review:${phase}`, texts(await projectLanguage(repo)).ciGreen(prUrl, ci.result === "none"));
  clearReportGate(cfg, repo, issue);
  log("ci:review", { repo, issue: issue.number, sha: ci.sha.slice(0, 7), result: ci.result });
}

/** Gate rot: zurück in die Entwicklung (Marker cifailed, Bau im Modus ci-failed), nach MAX_CI_RETURNS Rückgaben an den Menschen */
export async function gateRed(cfg: Config, repo: string, issue: Issue, ci: CiState) {
  const t = texts(await projectLanguage(repo));
  const n = ciReturnsSinceApproval(issue, cfg, repo);
  if (n >= MAX_CI_RETURNS) {
    await setStage(cfg, repo, issue, "failed");
    await syncBoard(cfg, issue.url, "failed");
    await comment(repo, issue.number, "failed:build", t.ciRedFinal(checkList(ci), MAX_CI_RETURNS));
    clearReportGate(cfg, repo, issue);
    log("ci:red-final", { repo, issue: issue.number, sha: ci.sha.slice(0, 7) });
    return;
  }
  await setStage(cfg, repo, issue, "working");
  await syncBoard(cfg, issue.url, "working");
  await comment(repo, issue.number, "cifailed:build", t.ciRed(checkList(ci), n + 1, MAX_CI_RETURNS));
  clearReportGate(cfg, repo, issue);
  log("ci:return", { repo, issue: issue.number, sha: ci.sha.slice(0, 7), n: n + 1 });
}

/** Gate ohne Ergebnis nach ciWaitMinutes: fehlgeschlagen; ein Kommentar startet einen neuen Bau-Versuch */
export async function gateTimeout(cfg: Config, repo: string, issue: Issue, ci: CiState) {
  await setStage(cfg, repo, issue, "failed");
  await syncBoard(cfg, issue.url, "failed");
  await comment(repo, issue.number, "failed:build", texts(await projectLanguage(repo)).ciTimeout(ciWaitMinutes(cfg), ci.pending ?? []));
  clearReportGate(cfg, repo, issue);
}
