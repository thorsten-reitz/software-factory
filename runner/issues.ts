// Software Factory – Runner: Issues auf GitHub (Status-Labels, Kommentare, Marker, Zustand pro Issue)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, Comment, Issue, Phase } from "./config.ts";
import { log, gh } from "./shell.ts";
import { recordStatus } from "./events.ts";
import { boardText } from "./language.ts";

export const MARK = "<!-- software-factory:";

/** Farben der Labels factory:<status> im Repo (wie in scripts/add-repo.sh) */
const LABEL_COLORS: Record<string, string> = {
  new: "D4C5F9", checking: "BFD4F2", question: "FBCA04", rejected: "B60205", waiting: "C5DEF5", approved: "8250DF",
  working: "F9A03F", accepting: "1D76DB", review: "E99695", done: "0E8A16", failed: "D93F0B", paused: "EDEDED",
};

// Alte Labels (vor dem neuen Status-Modell) → neue. "waiting" ist seit dem Status "Wartet" wieder ein eigener Status;
// ein altes factory:waiting ohne Abhängigkeiten verhält sich wie früher eine Rückfrage (wartet auf einen Kommentar).
export const LEGACY: Record<string, string> = {
  queued: "new", triage: "checking", investigating: "working", implementing: "working",
  verifying: "working", pr: "review",
};

/** GitHub-Login, unter dem die Factory kommentiert. Nur Marker dieses Logins zählen als Factory-Zustand. */
export let FACTORY_LOGIN = "";
export const setFactoryLogin = (login: string) => { FACTORY_LOGIN = login; };

// ---------- Dauerhafter Zustand pro Issue (nur für den Runner) ----------

/** resume: Lauf wurde vom Nutzungslimit unterbrochen und wird ab `at` mit demselben Arbeitsstand fortgesetzt. */
/** updatedFor: Stand des Standard-Branches (SHA), für den der PR im Review zuletzt aktualisiert wurde (keine Schleifen) */
/** ci: CI-Gate für den Head-Commit `sha` (#59): seit wann gewartet wird und, sobald bekannt, das Ergebnis */
/** platform: die Spec des Issues ist eine Plattform-Spec (Abnahme erst, wenn das Gate ein Ergebnis hat) */
export type CiState = {
  sha: string; since: string; result?: "green" | "red" | "none" | "timeout"; at?: string;
  /** Der Commit ist der eigene Rebase des Runners (#60) */
  rebase?: boolean;
  failing?: { name: string; state: string; url: string | null; app?: string; id?: number; summary?: string }[]; pending?: string[];
};
/** rebased: PR im Review, den GitHub auf Bitte des Runners rebased (#60): alter Head, Stand des Standard-Branches,
 *  Zeitpunkt; `sha` der neue Head, sobald er als eigener Rebase erkannt ist; `verified`: Pflicht-Checks darauf grün */
/** noRebaseFor: Stand des Standard-Branches, für den der GitHub-Rebase nicht ging: dafür der Update-Lauf des Agents */
export type RebaseState = { from: string; base: string; at: string; sha?: string; verified?: boolean };
export type IssueState = {
  lostRetries?: number; resume?: { at: string; phase: Phase; count: number; model?: string; effort?: string }; updatedFor?: string; ci?: CiState; platform?: boolean;
  rebased?: RebaseState; noRebaseFor?: string;
};
/** Was nach einem beendeten Lauf vom Zustand bleibt: Update-Stand, CI-Gate, Art der Spec */
export const keptState = (s: IssueState): IssueState => ({
  ...(s.updatedFor ? { updatedFor: s.updatedFor } : {}), ...(s.noRebaseFor ? { noRebaseFor: s.noRebaseFor } : {}),
  ...(s.ci ? { ci: s.ci } : {}), ...(typeof s.platform === "boolean" ? { platform: s.platform } : {}),
});
export const stateFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.json`);
export function getState(cfg: Config, repo: string, n: number): IssueState {
  try { return JSON.parse(readFileSync(stateFile(cfg, repo, n), "utf8")); } catch { return {}; }
}
export function setState(cfg: Config, repo: string, n: number, s: IssueState) {
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(stateFile(cfg, repo, n), JSON.stringify(s));
}

// ---------- GitHub ----------

export const stageOf = (issue: { labels: { name: string }[] }) =>
  issue.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length);

export async function setStage(cfg: Config, repo: string, issue: Issue, stage: string) {
  const args = ["issue", "edit", String(issue.number), "-R", repo, "--add-label", `factory:${stage}`];
  for (const l of issue.labels) if (l.name.startsWith("factory:") && l.name !== `factory:${stage}`) args.push("--remove-label", l.name);
  const before = stageOf(issue) ?? null;
  await gh(args);
  recordStatus(cfg, repo, issue.number, stage, { before });
  issue.labels = issue.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: `factory:${stage}` });
}

export async function comment(repo: string, n: number, stage: string, text: string) {
  await gh(["issue", "comment", String(n), "-R", repo, "--body-file", "-"], `${MARK}${stage} -->\n${text}`);
}

export const loginOf = (c: Comment) => c.author?.login ?? "";
/** Kommentar der Factory selbst: Marker zählen nur, wenn sie vom Login der Factory stammen. */
export const isFactoryComment = (c: Comment) => !!FACTORY_LOGIN && loginOf(c) === FACTORY_LOGIN && c.body.includes(MARK);
/** Darf diese Person der Factory antworten oder Änderungen wünschen? */
export const isTrusted = (cfg: Config, login: string) =>
  !!login && (login === FACTORY_LOGIN || (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === login.toLowerCase()));

/** Kommentar des Incident-Intakes (Alarm vorbei, doppelt): kein Status der Factory und keine Antwort eines Menschen. */
export const isIntakeComment = (c: Comment) => c.body.includes(`${MARK}incident:`);

/** Letzter Kommentar der Factory: Status und Phase aus dem Marker. */
export function lastFactoryMarker(issue: Issue): { status: string; phase?: Phase } | null {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (!isFactoryComment(issue.comments[i]) || isIntakeComment(issue.comments[i])) continue;
    const m = issue.comments[i].body.match(/<!-- software-factory:(\w+)(?::(\w+))? -->/);
    if (m) return { status: m[1], phase: m[2] as Phase | undefined };
  }
  return null;
}

/** Wie oft die Abnahme seit der letzten Freigabe bzw. dem letzten Review zurückgegeben hat. */
export function reworksSinceApproval(issue: Issue): number {
  let n = 0;
  for (const c of issue.comments.filter(isFactoryComment)) {
    if (c.body.includes(`${MARK}approved:`) || c.body.includes(`${MARK}review:`)) n = 0;
    else if (c.body.includes(`${MARK}rework:`)) n++;
  }
  return n;
}

/** Kommentare berechtigter Menschen nach dem letzten Kommentar der Factory. */
export function humanCommentsSinceFactory(cfg: Config, issue: Issue): Comment[] {
  let last = -1;
  issue.comments.forEach((c, i) => { if (isFactoryComment(c) && !isIntakeComment(c)) last = i; });
  return issue.comments.slice(last + 1).filter((c) => !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)));
}

export async function findPr(repo: string, n: number, state: "open" | "merged" | "all") {
  const prs = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${n}`, "--state", state, "--json", "number,url,state"]));
  return prs[0] as { number: number; url: string; state: string } | undefined;
}

/** Legt fehlende Labels factory:<status> an (einmal pro Repo und Runner-Start). Ohne Label scheitert jeder Statuswechsel dorthin. */
const statusLabelsReady = new Set<string>();
export async function ensureStatusLabels(cfg: Config, repo: string) {
  if (statusLabelsReady.has(repo)) return;
  const have = new Set((JSON.parse(await gh(["label", "list", "-R", repo, "--limit", "500", "--json", "name"])) as { name: string }[]).map((l) => l.name));
  const text = boardText(cfg);
  for (const [status, color] of Object.entries(LABEL_COLORS)) {
    if (have.has(`factory:${status}`)) continue;
    const description = `Factory: ${text.status[status]?.description ?? status}`.slice(0, 100);
    await gh(["label", "create", `factory:${status}`, "-R", repo, "--color", color, "--description", description]);
    log("label:created", { repo, label: `factory:${status}` });
  }
  statusLabelsReady.add(repo);
}
