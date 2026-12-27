import { appFor } from "./github-app.ts";
// Software Factory – Runner: Issues auf GitHub (Status-Labels, Kommentare, Marker, Zustand pro Issue)

import { atomic } from "./sessions.ts";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config, Comment, Issue, Phase } from "./config.ts";
import { repositoryFromUrl, log, gh } from "./shell.ts";
import { recordStatus } from "./events.ts";
import { boardText } from "./language.ts";

export const MARK = "<!-- software-factory:";

/** Farben der Labels factory:<status> im Repo (wie in scripts/add-repo.sh) */
const LABEL_COLORS: Record<string, string> = {
  new: "D4C5F9", checking: "BFD4F2", question: "FBCA04", rejected: "B60205", waiting: "C5DEF5", approved: "8250DF",
  working: "F9A03F", accepting: "1D76DB", review: "E99695", done: "0E8A16", failed: "D93F0B", paused: "EDEDED",
};

/** For this long after it was closed, an issue with a status other than done or rejected is checked for a merged pull request */
const CLOSED_DAYS = 90;
/**
 * Closed issues the factory has not finished, latest change first. Usually their pull request was merged in `review`, but
 * a human may merge earlier, e.g. during acceptance. Older ones without a merge are not asked about on every pass.
 */
export async function closedUnfinished(repo: string, now = Date.now()): Promise<Issue[]> {
  const labels = Object.keys(LABEL_COLORS).filter((s) => s !== "done" && s !== "rejected").map((s) => `"factory:${s}"`);
  const since = new Date(now - CLOSED_DAYS * 86400_000).toISOString().slice(0, 10);
  const found: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--state", "closed", "--search",
    `label:${labels.join(",")} closed:>=${since} sort:updated-desc`, "--json", "number,title,body,url,labels,comments", "--limit", "20"]));
  return found.filter((i) => stageOf(i) !== "done"); // the search can be behind the last label change
}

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
/** resume.attempt, resume.mode: Versuch und Modus des unterbrochenen Laufs (#86, die Fortsetzung nennt ihn als `continues`) */
/** ready: seit wann der nächste Lauf (Phase, Modus) starten könnte und nur auf einen freien Platz wartet (#86); gelöscht beim Start */
/** resume.own: commits the interrupted build recorded as its own HEAD and pushed branch (#101) */
/** launchFailed: docker run returned an error. Whether a container exists is unknown until the next inventory (#108). */
export type Reservation = { sessionId: string; attempt: string; revision: string; launchFailed?: boolean; retryModel?: string; baseline?: import("./reconciliation.ts").Baseline; head?: string; stop?: boolean;
  /** Absent on existing containers and login-mode jobs. Only the host selects the protocol. */
  reporting?: import("./report-events.ts").Reporting };
export type IssueState = {
  /** #114: never infer new work from ambiguous/restored GitHub state. Cleared only after offline review. */
  restoreHold?: string;
  active?: Reservation;
  delivery?: import("./reconciliation.ts").Delivery;
  /** CI may advance only the exact PR and commit the controller reported. */
  reportGate?: { pr: string; sha: string; base: string; marker: string; key: string };
  /** #110: a retry from the admin page whose start was rolled back. Its one further start keeps the chosen model. */
  retry?: { model: string; phase: Phase };
  lastSession?: string;
  scenarios?: { sessionId: string; revision: string };
  verification?: string;
  /** #101: why the paused session cannot continue (one comment per code, checked again after 15 minutes) */
  recoveryBlocked?: { code: string; at: string };
  lostRetries?: number; resume?: { restored?: "manual" | "retry"; baseline?: import("./reconciliation.ts").Baseline; own?: string[]; cause?: string; fingerprint?: string; head?: string; sessionId?: string; revision?: string; at: string; phase: Phase; count: number; model?: string; effort?: string; attempt?: string; mode?: string };
  updatedFor?: string; ci?: CiState; platform?: boolean;
  rebased?: RebaseState; noRebaseFor?: string; ready?: { phase: Phase; mode: string; at: string };
};
/** Was nach einem beendeten Lauf vom Zustand bleibt: Update-Stand, CI-Gate, Art der Spec */
export const keptState = (s: IssueState): IssueState => ({
  ...(s.scenarios ? { scenarios: s.scenarios } : {}),
  ...(s.verification ? { verification: s.verification } : {}),
  ...(s.lastSession ? { lastSession: s.lastSession } : {}),
  ...(s.updatedFor ? { updatedFor: s.updatedFor } : {}), ...(s.noRebaseFor ? { noRebaseFor: s.noRebaseFor } : {}),
  ...(s.ci ? { ci: s.ci } : {}), ...(typeof s.platform === "boolean" ? { platform: s.platform } : {}),
});
export const stateFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.json`);
export function getState(cfg: Config, repo: string, n: number): IssueState {
  try { return JSON.parse(readFileSync(stateFile(cfg, repo, n), "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return {}; throw e; }
}
export function setState(cfg: Config, repo: string, n: number, s: IssueState) {
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  atomic(stateFile(cfg, repo, n), JSON.stringify(s));
}

// ---------- GitHub ----------

export const stageOf = (issue: { labels: { name: string }[] }) =>
  issue.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length);

/** `opts.attempt`: Versuch, zu dem der Wechsel gehört (#86); steht dann in der Zeile von events.jsonl */
export async function setStage(cfg: Config, repo: string, issue: Issue, stage: string, opts: { attempt?: string; needs?: number[] } = {}) {
  const args = ["issue", "edit", String(issue.number), "-R", repo, "--add-label", `factory:${stage}`];
  for (const l of issue.labels) if (l.name.startsWith("factory:") && l.name !== `factory:${stage}`) args.push("--remove-label", l.name);
  const before = stageOf(issue) ?? null;
  await gh(args);
  recordStatus(cfg, repo, issue.number, stage, { before, ...opts });
  issue.labels = issue.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: `factory:${stage}` });
}

export async function comment(repo: string, n: number, stage: string, text: string) {
  await gh(["issue", "comment", String(n), "-R", repo, "--body-file", "-"], `${MARK}${stage} -->\n${text}`);
}

export const loginOf = (c: Comment) => c.author?.login ?? "";
/**
 * Ist `actual` der Login `expected`? Ein Bot heißt je nach Quelle verschieden: REST "slug[bot]", GraphQL und
 * `gh issue list/view` "slug", `gh pr view` "app/slug". Für den Bot einer App (`expected` endet auf [bot]) zählen alle
 * drei Formen. Annahme: Kein anderes Konto trägt den Namen der App (GitHub lehnt einen App-Namen ab, den schon ein Konto
 * trägt). Menschliche Logins: genau, ohne Groß/klein.
 */
export function sameLogin(actual: string | undefined | null, expected: string | undefined | null): boolean {
  if (!actual || !expected) return false;
  const a = actual.toLowerCase(), e = expected.toLowerCase();
  if (!e.endsWith("[bot]")) return a === e;
  const bot = (l: string) => l.replace(/^app\//, "").replace(/\[bot\]$/, "");
  return bot(a) === bot(e);
}
/** A migrated repository trusts its bot and pre-cutover status comments from its previous login. */
export function factoryLoginFor(cfg: Config | undefined, repo: string | undefined, runnerLogin = FACTORY_LOGIN) {
  const app = cfg && repo ? appFor(cfg, repo) : undefined;
  return app ? (app.slug ? `${app.slug}[bot]` : "") : runnerLogin;
}
export function isFactoryComment(c: Comment, cfg?: Config, repo?: string, runnerLogin = FACTORY_LOGIN) {
  if (!c.body.includes(MARK)) return false;
  const login = factoryLoginFor(cfg, repo, runnerLogin);
  if (sameLogin(loginOf(c), login)) return true;
  return isLegacyFactoryComment(c, cfg, repo);
}

function isLegacyFactoryComment(c: Comment, cfg?: Config, repo?: string) {
  const app = cfg && repo ? appFor(cfg, repo) : undefined;
  return !!app?.legacyLogin && (c.updatedAt !== undefined || !c.includesCreatedEdit) && loginOf(c).toLowerCase() === app.legacyLogin.toLowerCase() &&
    Date.parse(c.updatedAt ?? c.createdAt) < Date.parse(app.legacyMarkersBefore ?? "");
}
/** Darf diese Person der Factory antworten oder Änderungen wünschen? */
export const isTrusted = (cfg: Config, login: string, repo?: string) =>
  trustedByRunner(cfg, login, repo, FACTORY_LOGIN);

// The workspace uses the same rule with the runner's last reported login,
// without changing the process-wide identity used for issue comments.
export const trustedByRunner = (cfg: Config, login: string, repo: string | undefined, runnerLogin: string | undefined) =>
  !!login && ((!repo || !appFor(cfg, repo)) && login === runnerLogin ||
    (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === login.toLowerCase()));

// ---------- Kommentare für Aktionen vom Board der Admin-Seite (#48) ----------
// Der Runner schreibt sie mit seinem Login für einen Menschen, der auf dem Board gehandelt hat. Ganz vorn steht der
// Marker <!-- software-factory-board: <login> <anfrage> -->. Er ist kein Status-Marker (anderes Präfix: isFactoryComment
// gilt nicht) und zählt nur in Kommentaren vom Login der Factory. Ein solcher Kommentar spricht für den genannten Login:
// Er zählt als Antwort eines Menschen genau dann, wenn diesem Login vertraut wird. Ein Marker in einem Kommentar eines
// anderen Accounts ändert nichts: Der Kommentar zählt wie jeder andere dieses Accounts.

export const BOARD_MARK = "<!-- software-factory-board:";
/** GitHub-Login (Buchstaben, Ziffern, Bindestrich, höchstens 39 Zeichen) */
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** Kennung einer Anfrage vom Board (runner/actions.ts → requestId) */
export const REQUEST_ID = /^[0-9a-f]{16}$/;
export const boardMarker = (login: string, id: string) => `${BOARD_MARK} ${login} ${id} -->`;
const BOARD_MARKER_RE = /^<!-- software-factory-board: ([A-Za-z0-9][A-Za-z0-9-]{0,38}) ([0-9a-f]{16}) -->/;
/** Login und Anfrage eines Board-Kommentars, nur wenn der Runner ihn geschrieben hat (Login der Factory, Marker vorn) */
export function boardComment(c: Comment, cfg?: Config, repo?: string, runnerLogin = FACTORY_LOGIN): { login: string; id: string } | null {
  const login = factoryLoginFor(cfg, repo, runnerLogin);
  const current = sameLogin(loginOf(c), login);
  if (!current && !isLegacyFactoryComment(c, cfg, repo)) return null;
  const m = c.body.match(BOARD_MARKER_RE);
  return m ? { login: m[1], id: m[2] } : null;
}
/** Für wen ein Kommentar spricht: bei einem Board-Kommentar der Login, der ihn geschickt hat, sonst der Autor */
export const speakerOf = (c: Comment, cfg?: Config, repo?: string, runnerLogin = FACTORY_LOGIN) =>
  boardComment(c, cfg, repo, runnerLogin)?.login ?? loginOf(c);

/** Kommentar des Incident-Intakes (Alarm vorbei, doppelt): kein Status der Factory und keine Antwort eines Menschen. */
export const isIntakeComment = (c: Comment) => c.body.includes(`${MARK}incident:`);

/** Letzter Kommentar der Factory: Status und Phase aus dem Marker. */
export function lastFactoryMarker(issue: Issue, cfg?: Config, repo = repositoryFromUrl(issue.url)): { status: string; phase?: Phase } | null {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (!isFactoryComment(issue.comments[i], cfg, repo) || isIntakeComment(issue.comments[i])) continue;
    const m = issue.comments[i].body.match(/<!-- software-factory:(\w+)(?::(\w+))? -->/);
    if (m) return { status: m[1], phase: m[2] as Phase | undefined };
  }
  return null;
}

/** Wie oft die Abnahme seit der letzten Freigabe bzw. dem letzten Review zurückgegeben hat. */
export function reworksSinceApproval(issue: Issue, cfg?: Config, repo = repositoryFromUrl(issue.url)): number {
  let n = 0;
  for (const c of issue.comments.filter((c) => isFactoryComment(c, cfg, repo))) {
    if (c.body.includes(`${MARK}approved:`) || c.body.includes(`${MARK}review:`)) n = 0;
    else if (c.body.includes(`${MARK}rework:`)) n++;
  }
  return n;
}

/** Letzter Kommentar der Factory mit Status-Marker (ohne die des Incident-Intakes) */
export function lastFactoryComment(issue: Issue, cfg?: Config, repo = repositoryFromUrl(issue.url)): Comment | null {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (isFactoryComment(issue.comments[i], cfg, repo) && !isIntakeComment(issue.comments[i])) return issue.comments[i];
  }
  return null;
}

/** Kommentare berechtigter Menschen nach dem letzten Kommentar der Factory. Board-Kommentare zählen für ihren Absender. */
export function humanCommentsSinceFactory(cfg: Config, issue: Issue, repo = repositoryFromUrl(issue.url)): Comment[] {
  let last = -1;
  issue.comments.forEach((c, i) => { if (isFactoryComment(c, cfg, repo) && !isIntakeComment(c)) last = i; });
  return issue.comments.slice(last + 1).filter((c) => !c.body.includes(MARK) && isTrusted(cfg, speakerOf(c, cfg, repo), repo));
}

/**
 * Pull requests of a branch of this repository, newest first. `gh pr list --head` compares only the name, and in a public
 * repository anybody can open a pull request from a fork whose branch has the same one. Never look one up without this.
 * The limit is above gh's 30, so that pull requests from forks cannot push the real one out of the list.
 */
export async function ownPrs<T extends object>(repo: string, branch: string, state: "open" | "merged" | "all", fields: string): Promise<T[]> {
  const prs = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", branch, "--state", state, "--limit", "1000",
    "--json", `${fields},isCrossRepository`]) || "[]");
  return prs.filter((p: { isCrossRepository?: boolean }) => p.isCrossRepository === false);
}

export async function findPr(repo: string, n: number, state: "open" | "merged" | "all") {
  return (await ownPrs<{ number: number; url: string; state: string }>(repo, `factory/${n}`, state, "number,url,state")).at(0);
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
