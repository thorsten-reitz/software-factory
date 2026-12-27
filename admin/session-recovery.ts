import { runModel, type Config } from "../runner/config.ts";
import { legacyGate } from "../runner/agent-gate.ts";
import { getState, type IssueState } from "../runner/issues.ts";
import { listContainers } from "../runner/jobs.ts";
import { recoveryDecision, RecoveryError } from "../runner/recovery.ts";
import { checkRemote, readRemote } from "../runner/reconciliation.ts";
import { cancelRecovery, enqueueRecovery, lastResult, pendingRecovery, recoveryHold, recoveryToken, retryModels, stopRequested } from "../runner/session-actions.ts";
import { revisionOf, sessions } from "../runner/session-work.ts";
import type { Session, SessionStore } from "../runner/sessions.ts";
import { TEXT, type Lang } from "../runner/strings.ts";
import { interruption, sessionSummary } from "./session-summary.ts";

const messages = {
  resumable: ["Der Runner prüft Zugang, Image und Arbeitsstand vor dem Start erneut.", "The runner will recheck credentials, image and workspace before launch."],
  completed: ["Abgeschlossen. Die Zusammenfassung bleibt verfügbar.", "Completed. You can still inspect the summary."],
  stopped: ["Gestoppt. Dieser Lauf wird nicht fortgesetzt.", "Stopped. This run will not resume."],
  active: ["Der Runner verwaltet den aktiven Versuch.", "The runner owns the active attempt."],
  queued: ["Startet, sobald ein Platz frei ist und weder Nutzungslimit noch Pause gilt. Der Runner prüft den Stand vorher erneut.",
    "Starts once a slot is free and no usage limit or hold applies. The runner rechecks the state first."],
  stopping: ["Stopp angefordert.", "Stop requested."],
  publishing: ["Der Runner schließt gerade eine Meldung auf GitHub ab.", "The runner is finishing a report on GitHub."],
  limited: ["Nutzungslimit erreicht, bis dahin startet nichts. Eine Anfrage wartet darauf:", "Usage limit reached, nothing starts until then. A request waits for it:"],
  held: ["Die Factory oder dieses Repo ist angehalten. Eine Anfrage wartet bis zur Freigabe.", "The factory or this repository is on hold. A request waits for the release."],
  on_hold: ["Nach dem Umzug angehalten. Zuerst das Issue auf dem Board freigeben.", "Held after the move. Release the issue on the board first."],
  restricted: ["Dieser Runner darf die Sitzung nicht fortsetzen. Die Ausführungsrechte prüfen.", "This runner cannot continue the session. Check its execution permissions."],
  confirm_account: ["Die Anmeldung beim Anbieter war fehlgeschlagen. Fortsetzen bestätigt, dass dasselbe Konto wieder funktioniert.",
    "Provider authentication failed. Resume confirms that the same account works again."],
  stale: ["Status oder Pull Request passt nicht mehr. Issue und PR prüfen.", "This session is no longer current. Check the issue and pull request."],
  cooldown: ["Die Wartezeit läuft noch.", "Waiting for the retry window."],
  checking: ["Status nicht prüfbar. Später erneut laden.", "Unable to verify current state. Refresh later."],
  failed: ["Fehlgeschlagen. Ein neuer Versuch beginnt in einer eigenen Session.", "Failed. A retry starts a separate session."],
  blocked: ["Fortsetzung gesperrt. Issue und Runner-Protokoll prüfen.", "Resume blocked. Check the issue and runner log."],
};

// Why the last request did not start. Codes without an entry here are explained like the session itself.
const results = {
  stale: ["Issue, Branch, Pull Request oder Sitzung haben sich seit der Anfrage geändert.", "The issue, branch, pull request or session changed after the request."],
  denied: ["Wer die Anfrage gestellt hat, darf das nicht mehr.", "The person who asked is no longer allowed to."],
  stopped: ["Ein Stopp wurde angefordert.", "A stop was requested."],
  cancelled: ["Zurückgezogen.", "Withdrawn."],
  launch_failed: ["Der Container konnte nicht gestartet werden. Einzelheiten stehen im Runner-Protokoll.", "The container could not be started. See the runner log for details."],
};
const say = (lang: Lang, [de, en]: string[]) => lang === "de" ? de : en;
function explain(lang: Lang, code: string) {
  return Object.hasOwn(messages, code) ? say(lang, messages[code as keyof typeof messages]) :
    Object.hasOwn(TEXT[lang].recoveryReasons, code) ? TEXT[lang].recoveryReasons[code] : say(lang, messages.blocked);
}

type Queued = { action: "resume" | "retry"; model?: string; at: string };
function eligibility(lang: Lang, status: string, code = status) {
  return { eligibility: status, explanation: explain(lang, code), canResume: false, canRetry: false, models: [] as string[],
    defaultModel: "", token: "", queued: undefined as Queued | undefined };
}

/** The last request for this session if it did not start. A later attempt or status change makes it history. */
function refusal(cfg: Config, s: Session, lang: Lang) {
  const r = lastResult(cfg, s.repo, s.issue);
  if (!r || r.sessionId !== s.sessionId || r.code === "started" || r.at < Date.parse(s.updatedAt)) return undefined;
  return { action: r.action, at: new Date(r.at).toISOString(),
    reason: Object.hasOwn(results, r.code) ? say(lang, results[r.code as keyof typeof results]) : explain(lang, r.code) };
}

// Host-only preview. No credential issuance, image builds or native conversations in the admin service.
async function controls(cfg: Config, store: SessionStore, s: Session, state: IssueState, lang: Lang) {
  const { repo, issue, sessionId, phase } = s;
  if (s.status !== "paused" && s.status !== "failed") return eligibility(lang, s.status);
  if (state.restoreHold) return eligibility(lang, "blocked", "on_hold");
  if ((state.resume?.sessionId ?? state.lastSession) !== sessionId) return eligibility(lang, "blocked", "stale");
  if (state.active) return eligibility(lang, "waiting", "active");
  if (state.delivery) return eligibility(lang, "waiting", "publishing");
  if (stopRequested(cfg, repo, issue)) return eligibility(lang, "waiting", "stopping");
  const pending = pendingRecovery(cfg, repo, issue);
  const allowed = legacyGate(cfg, repo, sessionId, pending?.action).allowed;
  if (pending) return { ...(allowed ? eligibility(lang, "queued") : eligibility(lang, "blocked", "restricted")), queued: pending.sessionId === sessionId ?
    { action: pending.action, model: pending.model, at: new Date(pending.at).toISOString() } : undefined };
  if (!legacyGate(cfg, repo, sessionId, "retry").allowed) return eligibility(lang, "blocked", "restricted");
  const hold = recoveryHold(cfg, repo);
  try {
    const remote = await readRemote(repo, issue, true);
    const task = remote.issue!;
    const revision = await revisionOf(cfg, repo, task);
    const token = recoveryToken(cfg, s, state, remote, revision);
    if (!token) return eligibility(lang, "blocked", "stale");
    const imageDigest = store.attempts(s).at(-1)?.imageDigest ?? "";
    // The Resume button itself confirms the account after a failed login; "/factory resume" is not needed here
    const request = { repo, issue, phase, revision, imageDigest, head: remote.pull?.headRefOid, revalidated: true };
    const retry = recoveryDecision(store, state, { ...request, action: "retry" });
    const models = retryModels(cfg, s, state);
    const canRetry = retry.action === "retry" && retry.parentSessionId === sessionId && !!models.length;
    if (!allowed) return { ...eligibility(lang, "blocked", "restricted"), token, canRetry, models, defaultModel: runModel(cfg, phase, "retry").model };
    const decision = recoveryDecision(store, state, { ...request, action: "resume" });
    let view = eligibility(lang, "blocked", s.status === "failed" ? "failed" : decision.code);
    if (decision.action === "wait") {
      view = eligibility(lang, "waiting", decision.code);
      if (decision.code === "cooldown") view.explanation += " " + new Date(state.resume!.at).toISOString();
    } else if (decision.action === "resume") {
      try {
        await checkRemote(cfg, repo, phase, state.resume!, remote);
        // Runtime identity and CLI compatibility can only be established by the runner.
        const code = state.recoveryBlocked?.code;
        if (code && ["runtime_changed", "runtime_incompatible", "image_changed"].includes(code))
          view = eligibility(lang, "blocked", code);
        else view = { ...eligibility(lang, "resumable", state.resume?.cause === "credentials" ? "confirm_account" : "resumable"), canResume: true };
      } catch (e) {
        if (!(e instanceof RecoveryError)) throw e;
        view = eligibility(lang, e.decision.action === "wait" ? "waiting" : "blocked", e.decision.code);
      }
    }
    if (hold) {
      const note = explain(lang, hold.code) + (hold.until ? " " + new Date(hold.until).toISOString() : "");
      // During a usage limit the session's own cooldown says the same; a real obstacle stays named first
      view.explanation = decision.code === "cooldown" || view.eligibility === "resumable" && state.resume?.cause !== "credentials"
        ? note : view.explanation + " " + note;
      if (view.eligibility === "resumable") view.eligibility = "waiting";
    }
    return { ...view, token, canRetry, models, defaultModel: runModel(cfg, phase, "retry").model };
  } catch { return eligibility(lang, "waiting", "checking"); }
}

export async function sessionViews(cfg: Config, repo: string, issue: number, lang: Lang) {
  const store = sessions(cfg), state = getState(cfg, repo, issue);
  const history = store.list().sessions.filter(s => s.repo === repo && s.issue === issue)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const views = [];
  for (const s of history) {
    try {
      const summary = sessionSummary(store, s, lang);
      const pause = state.resume?.sessionId === s.sessionId ? state.resume : undefined;
      views.push({ ...summary, ...await controls(cfg, store, s, state, lang),
        cause: interruption(pause?.cause) ?? summary.cause, refused: refusal(cfg, s, lang) });
    } catch { /* A corrupt record must not expose raw errors or hide other sessions. */ }
  }
  return views;
}

export async function requestRecovery(cfg: Config, login: string, body: any) {
  const { repo, issue, sessionId, action, token, model } = body;
  if (action === "cancel") return typeof sessionId === "string" && cancelRecovery(cfg, repo, issue, sessionId);
  if (typeof sessionId !== "string" || typeof token !== "string" || !token || !["resume", "retry"].includes(action) ||
      (action === "resume" ? model !== undefined : typeof model !== "string") ||
      Object.keys(body).some(k => !["repo", "issue", "sessionId", "action", "token", "model"].includes(k))) return false;
  const store = sessions(cfg);
  const s = store.load(sessionId);
  if (s.repo !== repo || s.issue !== issue || !legacyGate(cfg, repo, sessionId, action).allowed) return false;
  if ((await listContainers()).some(c => c.repo === repo && c.issue === issue)) return false;
  const view = await controls(cfg, store, s, getState(cfg, repo, issue), "en");
  if (view.token !== token || !(action === "resume" ? view.canResume : view.canRetry && view.models.includes(model))) return false;
  return store.withSnapshot(sessionId, current => {
    const state = getState(cfg, repo, issue);
    return current.status === s.status && current.attempts.at(-1) === s.attempts.at(-1) &&
      !state.active && !state.delivery && (state.resume?.sessionId ?? state.lastSession) === sessionId &&
      !stopRequested(cfg, repo, issue) && legacyGate(cfg, repo, sessionId, action).allowed &&
      enqueueRecovery(cfg, { repo, issue, sessionId, token, phase: s.phase, action, model, login, at: Date.now() });
  });
}
