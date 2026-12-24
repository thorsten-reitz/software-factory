import { runModel, type Config } from "../runner/config.ts";
import { getState, humanCommentsSinceFactory, type IssueState } from "../runner/issues.ts";
import { listContainers } from "../runner/jobs.ts";
import { recoveryDecision, RecoveryError } from "../runner/recovery.ts";
import { checkRemote, readRemote } from "../runner/reconciliation.ts";
import { enqueueRecovery, pendingRecovery, recoveryHeld, recoveryToken, retryModels } from "../runner/session-actions.ts";
import { revisionOf, sessions } from "../runner/session-work.ts";
import type { Session, SessionStore } from "../runner/sessions.ts";
import { TEXT, type Lang } from "../runner/strings.ts";
import { interruption, sessionSummary } from "./session-summary.ts";

const messages = {
  resumable: ["Der Runner prüft Zugang, Image und Arbeitsstand vor dem Start erneut.", "The runner will recheck credentials, image and workspace before launch."],
  completed: ["Abgeschlossen. Die Zusammenfassung bleibt verfügbar.", "Completed. You can still inspect the summary."],
  stopped: ["Gestoppt. Dieser Lauf wird nicht fortgesetzt.", "Stopped. This run will not resume."],
  active: ["Der Runner verwaltet den aktiven Versuch.", "The runner owns the active attempt."],
  queued: ["Angefordert. Der Runner prüft die Aktion beim nächsten Durchlauf.", "Queued for the runner to check on its next pass."],
  held: ["Pausiert oder Stopp angefordert. Freigabe abwarten.", "On hold or stopping. Wait for release."],
  stale: ["Status oder Pull Request passt nicht mehr. Issue und PR prüfen.", "This session is no longer current. Check the issue and pull request."],
  cooldown: ["Die Wartezeit läuft noch.", "Waiting for the retry window."],
  checking: ["Status nicht prüfbar. Später erneut laden.", "Unable to verify current state. Refresh later."],
  failed: ["Fehlgeschlagen. Ein neuer Versuch beginnt in einer eigenen Session.", "Failed. A retry starts a separate session."],
  blocked: ["Fortsetzung gesperrt. Issue und Runner-Protokoll prüfen.", "Resume blocked. Check the issue and runner log."],
};

function eligibility(lang: Lang, status: string, code = status) {
  const message = Object.hasOwn(messages, code) ? messages[code as keyof typeof messages][lang === "de" ? 0 : 1] :
    Object.hasOwn(TEXT[lang].recoveryReasons, code) ? TEXT[lang].recoveryReasons[code] : messages.blocked[lang === "de" ? 0 : 1];
  return { eligibility: status, explanation: message, canResume: false, canRetry: false, models: [] as string[], defaultModel: "", token: "" };
}

// Host-only preview. No credential issuance, image builds or native conversations in the admin service.
async function controls(cfg: Config, store: SessionStore, s: Session, state: IssueState, lang: Lang) {
  const { repo, issue, sessionId, phase } = s;
  if (s.status !== "paused" && s.status !== "failed") return eligibility(lang, s.status);
  if ((state.resume?.sessionId ?? state.lastSession) !== sessionId) return eligibility(lang, "blocked", "stale");
  if (state.active || state.delivery || recoveryHeld(cfg, repo, issue)) return eligibility(lang, "waiting", "held");
  if (pendingRecovery(cfg, repo, issue)) return eligibility(lang, "queued");
  try {
    const remote = await readRemote(repo, issue, true);
    const task = remote.issue!;
    const revision = await revisionOf(cfg, repo, task);
    const token = recoveryToken(cfg, s, state, remote, revision);
    if (!token) return eligibility(lang, "blocked", "stale");
    const imageDigest = store.attempts(s).at(-1)?.imageDigest ?? "";
    const request = { repo, issue, phase, revision, imageDigest, head: remote.pull?.headRefOid,
      revalidated: humanCommentsSinceFactory(cfg, task, repo).at(-1)?.body.trim() === "/factory resume" };
    const retry = recoveryDecision(store, state, { ...request, action: "retry" });
    const models = retryModels(cfg, s, state);
    const canRetry = retry.action === "retry" && retry.parentSessionId === sessionId && !!models.length;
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
        else view = { ...eligibility(lang, "resumable"), canResume: true };
      } catch (e) {
        if (!(e instanceof RecoveryError)) throw e;
        view = eligibility(lang, e.decision.action === "wait" ? "waiting" : "blocked", e.decision.code);
      }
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
      const summary = sessionSummary(store, s);
      const pause = state.resume?.sessionId === s.sessionId ? state.resume : undefined;
      views.push({ ...summary, ...await controls(cfg, store, s, state, lang),
        cause: interruption(pause?.cause) ?? summary.cause });
    } catch { /* A corrupt record must not expose raw errors or hide other sessions. */ }
  }
  return views;
}

export async function requestRecovery(cfg: Config, login: string, body: any) {
  const { repo, issue, sessionId, action, token, model } = body;
  if (typeof sessionId !== "string" || typeof token !== "string" || !token || !["resume", "retry"].includes(action) ||
      (action === "resume" ? model !== undefined : typeof model !== "string") ||
      Object.keys(body).some(k => !["repo", "issue", "sessionId", "action", "token", "model"].includes(k))) return false;
  const store = sessions(cfg);
  const s = store.load(sessionId);
  if (s.repo !== repo || s.issue !== issue) return false;
  if ((await listContainers()).some(c => c.repo === repo && c.issue === issue)) return false;
  const view = await controls(cfg, store, s, getState(cfg, repo, issue), "en");
  if (view.token !== token || !(action === "resume" ? view.canResume : view.canRetry && view.models.includes(model))) return false;
  return store.withSnapshot(sessionId, current => {
    const state = getState(cfg, repo, issue);
    return current.status === s.status && current.attempts.at(-1) === s.attempts.at(-1) &&
      !state.active && !state.delivery && (state.resume?.sessionId ?? state.lastSession) === sessionId &&
      !recoveryHeld(cfg, repo, issue) &&
      enqueueRecovery(cfg, { repo, issue, sessionId, token, phase: s.phase, action, model, login, at: Date.now() });
  });
}
