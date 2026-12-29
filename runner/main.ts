import { disableLegacyForProcess, legacyEffects, legacyGate, legacyIssueGate } from "./agent-gate.ts";
import { handoverFilter } from "./handover-store.ts";
import type { PickupHost } from "./pickup-scope.ts";
import { pickupOccupancy, schedulePickups, stopPickups } from "./supervised-pickup.ts";
import { recheckExecutions } from "./execution-runner.ts";
import { sweepHistory } from "./action-history.ts";
import { processLimits } from "./agent-limits.ts";
import { pollContextSources } from "./context-watch-access.ts";
import { pollContextProposals } from "./context-proposal.ts";
import { pollFeatureReviews } from "./feature-repository.ts";
import { pollOriginalChecks } from "./check-collector.ts";
import { registeredChecks } from "./check-scope.ts";
import { tickProjectSetup } from "./project-setup-worker.ts";
import { appFor } from "./github-app.ts";
// Software Factory – Runner
// Läuft dauerhaft auf dem Server. Holt GitHub Issues mit dem Label "factory",
// startet pro Issue einen Docker-Container mit Claude Code und hält Labels und Board aktuell.
// Er schreibt selbst nie Code. Das macht der Agent im Container.

import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Config, type Issue, type Container, type Phase, type Mode, CONFIG_PATH, currentConfig, EFFORTS, FACTORY_DIR, isPaused, loadConfig, modelConfigErrors } from "./config.ts";
import { configureGitHub, isolated, log, run, gh, docker } from "./shell.ts";
import { CONTAINER_UID, setContainerUid, readJobJson } from "./jobfiles.ts";
import { deliver } from "./reconciliation.ts";
import { reportEvents } from "./report-events.ts";
import { acceptMoved, currentReport, reportRemote } from "./report-publication.ts";
import { clearRequests, finishRequest, pendingRecovery, requestCurrent, type RecoveryRequest } from "./session-actions.ts";
import { RecoveryError, retryRequested } from "./recovery.ts";
import { limitUntil } from "./limit.ts";
import { heldUntil, stopDir, stopRequests, updateRunnerState } from "./control.ts";
import { recordStatus } from "./events.ts";
import { texts, projectLanguage } from "./language.ts";
import {
  LEGACY, FACTORY_LOGIN, setFactoryLogin, stateFile, getState, setState, stageOf, setStage, comment, lastFactoryMarker,
  reworksSinceApproval, humanCommentsSinceFactory, findPr, ownPrs, closedUnfinished, ensureStatusLabels,
} from "./issues.ts";
import { incidentIntake, heartbeat } from "./incidents.ts";
import { ensureBoard, syncBoard } from "./board.ts";
import { waitingFor, type DependencyState, dependencyStates } from "./dependencies.ts";
import { syncIndex } from "./feature-index.ts";
import { pipelinesPass } from "./pipelines.ts";
import { pollPolicy } from "./security-poll.ts";
import { reconcileAdoptions } from "./security-adoption.ts";
import { branchRules, isOwnRebase, reviewUpdateReason } from "./build-check.ts";
import { capture } from "./session-history.ts";
import { containerWork, quarantine, sessions } from "./session-work.ts";
import { containerName, runningStage, reconcile, listContainers, launch as startJob, finish, reusableVerify, markReady } from "./jobs.ts";
import {
  type CiCheck, REBASE_WAIT_MS, ciGate, failingLog, gateRed, gateTimeout, gateToReview, isPlatformSpec, requestRebase, requiredChecks, startGate,
} from "./ci.ts";
import type { RebaseState } from "./issues.ts";
import { previewLink, pruneDetachedPreviews, syncPreviews } from "./previews.ts";
import { improveRunning, maybeImprove } from "./improve.ts";
import { endRunToken, maintainRunTokens } from "./run-tokens.ts";
import { draining } from "./migration-host.ts";
import { maybeTriage, syncTriage } from "./triage.ts";
import { answerLine, chosenOption } from "./report.ts";
import { boardActions } from "./actions.ts";
import { workspaceAnswers } from "./workspace-answers.ts";

/** Exit-Code bei Konfigurationsfehlern (EX_CONFIG). Die systemd-Unit startet den Runner danach nicht neu. */
export const EXIT_CONFIG = 78;

// ---------- Hauptschleife ----------

/** Ein Lauf ging verloren (z. B. Server-Neustart): einmal automatisch neu starten, danach entscheidet der Mensch. */
async function lostJob(cfg: Config, repo: string, issue: Issue): Promise<boolean> {
  const s = getState(cfg, repo, issue.number);
  if ((s.lostRetries ?? 0) < 1) { setState(cfg, repo, issue.number, { ...s, lostRetries: (s.lostRetries ?? 0) + 1 }); return true; }
  await setStage(cfg, repo, issue, "failed");
  await syncBoard(cfg, issue.url, "failed");
  await comment(repo, issue.number, `failed:${lastFactoryMarker(issue, cfg, repo)?.phase ?? "build"}`, texts(await projectLanguage(repo)).lost);
  // Keep the link to the last session, so the admin page can offer Retry and a later retry names its predecessor.
  // An active one would block every retry (recoveryDecision), so it is left out.
  const last = sessions(cfg).list().sessions.filter((x) => x.repo === repo && x.issue === issue.number)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
  setState(cfg, repo, issue.number, last && last.status !== "active" ? { lastSession: last.sessionId } : {});
  return false;
}

/** Offener PR des Factory-Branches mit Head-Commit (für das CI-Gate) und Zustand gegenüber dem Standard-Branch */
type OpenPr = { id: string; url: string; number: number; headRefOid: string; baseRefName: string; mergeable?: string; mergeStateStatus?: string };
async function openPr(repo: string, n: number): Promise<OpenPr | undefined> {
  return (await ownPrs<OpenPr>(repo, `factory/${n}`, "open", "id,url,number,headRefOid,baseRefName,mergeable,mergeStateStatus")).at(0);
}

/**
 * PR im Review, den GitHub auf Bitte des Runners rebased hat (#60). Der neue Head zählt als eigener Stand, wenn auf dem
 * Branch nur Commits der Factory liegen; er muss dieselben Regeln erfüllen wie ein Bau (Spec, Merge-Commits, Ausnahmen vom
 * Secret-Scan), und grüne Pflicht-Checks ersetzen für ihn factory-verify. Kein Kommentar, solange alles grün ist.
 * Rückgabe true: Das Issue ist für diesen Durchlauf erledigt.
 */
async function followRebase(cfg: Config, repo: string, issue: Issue, pr: OpenPr, r: RebaseState): Promise<boolean> {
  const n = issue.number;
  const drop = (extra = {}) => setState(cfg, repo, n, { ...getState(cfg, repo, n), rebased: undefined, ...extra });
  if (!r.sha) {
    if (pr.headRefOid === r.from) {
      if (Date.now() - Date.parse(r.at) < REBASE_WAIT_MS) { await syncBoard(cfg, issue.url, "review", "ci"); return true; }
      // GitHub hat (noch) nicht rebased: für diesen Stand des Standard-Branches übernimmt der Update-Lauf des Agents
      drop({ updatedFor: undefined, noRebaseFor: r.base });
      log("review:rebase-missing", { repo, issue: n, base: r.base.slice(0, 7) });
      return false;
    }
    if (!(await isOwnRebase(repo, pr.baseRefName, pr.headRefOid))) {
      drop();
      log("review:rebase-foreign", { repo, issue: n, head: pr.headRefOid.slice(0, 7) });
      return false;
    }
    r = { ...r, sha: pr.headRefOid };
    setState(cfg, repo, n, { ...getState(cfg, repo, n), rebased: r });
    startGate(cfg, repo, n, r.sha!, r.at, { rebase: true });
    // Eine Zeile je Rebase im Log; im Issue kein Kommentar
    log("review:rebased", { repo, issue: n, from: r.from.slice(0, 7), to: r.sha!.slice(0, 7), base: r.base.slice(0, 7) });
    const t = texts(await projectLanguage(repo));
    const rules = await branchRules(repo, n, t, pr.url);
    if (typeof rules === "string") {
      await setStage(cfg, repo, issue, "failed");
      await syncBoard(cfg, issue.url, "failed");
      await comment(repo, n, "failed:build", t.rebaseRejected(rules));
      return true;
    }
    if (rules) {
      await setStage(cfg, repo, issue, "working");
      await syncBoard(cfg, issue.url, "working");
      await comment(repo, n, "reverify:build", t.reverifying(rules.reverify.map((x) => `\`${x.sha}\` ${x.subject} (${x.author})`)));
      return true;
    }
  }
  if (pr.headRefOid !== r.sha) { drop(); return false; }                                          // seitdem neu gepusht
  const gate = await ciGate(cfg, repo, n, pr);
  if (gate.result === "red") { await gateRed(cfg, repo, issue, gate.ci); return true; }
  if (gate.result === "timeout") { await gateTimeout(cfg, repo, issue, gate.ci); return true; }
  if (gate.result === "pending") { await syncBoard(cfg, issue.url, "review", "ci"); return true; }
  // Grüne Pflicht-Checks: der Rebase gilt als geprüft, der PR bleibt im Review
  setState(cfg, repo, n, { ...getState(cfg, repo, n), rebased: { ...r, verified: gate.result === "green" } });
  log("review:rebase-verified", { repo, issue: n, sha: r.sha!.slice(0, 7), result: gate.result });
  return false;
}

/** Bricht einen überholten Lauf ab (z. B. Abnahme bei rotem CI-Gate) und hält ihn als "stopped" fest, ohne Fehlschlag */
async function stopRun(cfg: Config, c: Container, why: string) {
  log("job:stopped", { repo: c.repo, issue: c.issue, reason: why });
  await docker(["kill", c.name]);
  await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() }, why, { stopped: true });
}

/** A paused session that cannot continue is checked again after this long (sooner on /factory retry) */
const RECOVERY_RECHECK_MS = 15 * 60_000;

/**
 * #101: tell the human once per reason why a session cannot continue, and how to start fresh. The comment carries the
 * issue's current status marker, so it never changes the factory state the board and the runner read from markers.
 */
async function recoveryBlocked(cfg: Config, repo: string, issue: Issue, phase: Phase, code: string) {
  const state = getState(cfg, repo, issue.number);
  const recoveryBlocked = { code, at: new Date().toISOString() };
  if (code !== "reserved" && state.recoveryBlocked?.code !== code) {
    const t = texts(await projectLanguage(repo));
    const status = stageOf(issue) === "failed" ? "failed" : "paused";
    const attempt = (state.resume?.attempt ?? state.lastSession ?? "legacy") + "-blocked-" + code;
    await deliver(cfg, repo, issue, { ...state, recoveryBlocked, delivery: {
      attempt, stage: status, marker: `${status}:${phase}`, text: t.resumeBlocked(t.recoveryReasons[code] ?? code),
    } });
    return;
  }
  setState(cfg, repo, issue.number, { ...state, recoveryBlocked });
}

// A dropped or changed container label cannot detach a run from its host
// reservation. Hold the one issue even if the rest of its repo is legacy.
function containerGate(cfg: Config, c: Container) {
  const gate = legacyIssueGate(cfg, c.repo, c.issue, c.sessionId);
  if (!gate.allowed && gate.reason !== "unavailable") return gate;
  try {
    const ref = getState(cfg, c.repo, c.issue).active;
    if (!ref || ref.sessionId === c.sessionId) return gate;
    const reserved = legacyGate(cfg, c.repo, ref.sessionId);
    return reserved.allowed ? gate : reserved;
  } catch { return { allowed: false, reason: "reservation" }; }
}

/**
 * Undecided is not refused: a map or setting that cannot be read right now must not end the runs of every repository.
 * The runner starts and publishes nothing until it can decide. A stop and the time limit still apply.
 */
function undecided(cfg: Config, c: Container, reason: string, stopped: boolean) {
  return reason === "unavailable" && c.running && !stopped && !getState(cfg, c.repo, c.issue).active?.stop &&
    (Date.now() - Date.parse(c.startedAt)) / 60000 <= cfg.jobTimeoutMinutes;
}

async function tickRepo(cfg: Config, repo: string, containers: Container[], slots: { free: number; held: boolean; stopped: ReadonlySet<string> }) {
  // Ineligibility affects only this issue. It does not consume a slot or
  // change the paused session into a failure or an implicit fresh run.
  async function launch(recovery: RecoveryRequest | undefined, ...args: Parameters<typeof startJob>) {
    if (draining(cfg, false)) return; // a handover may have arrived during this tick
    let result = "launch_failed";
    const state = getState(cfg, repo, args[2].number);
    const owner = (s: typeof state) => JSON.stringify([s.active, s.resume, s.retry]);
    try {
      if (recovery) args[8] = { ...args[8], recovery };
      else if (args[4] === "retry" && state.retry) args[8] = { ...args[8], model: state.retry.model };
      await startJob(...args);
      slots.free--;
      result = "started";
      return true;
    } catch (e) {
      if (!(e instanceof RecoveryError)) {
        // Nothing was reserved (e.g. GitHub unreachable): keep the request, the next pass checks it again
        if (owner(getState(cfg, repo, args[2].number)) === owner(state)) result = "";
        throw e;
      }
      const { action, code, reason } = e.decision;
      result = code === "held" ? "" : code; // a hold that began during this pass: the request waits
      log("session:recovery", { repo, issue: args[2].number, action, code, reason });
      if (action === "blocked") await recoveryBlocked(cfg, repo, args[2], args[3], code);
    } finally {
      if (recovery && result) finishRequest(cfg, repo, args[2].number, recovery, result);
    }
  }
  // Auch Issues mit "incident" oder "deploy-failed": Setzt der Mensch das Label "factory", übernimmt die Factory sie
  const listed: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", cfg.label, "--state", "open",
    "--json", "number,title,body,url,labels,comments", "--limit", "100"]));
  // A protected handover may already be visible while its producer still
  // lacks the issue number. Never normalise its labels or schedule it here.
  // Keep it in the open inventory so a hold cannot mean "issue closed".
  function legacyIssues(list: Issue[]) {
    if (!list.length) return list;
    const held = handoverFilter(cfg, repo);
    return list.filter(i => !held(i.number));
  }
  const openNumbers = new Set(listed.map((i) => i.number));
  const issues = legacyIssues(listed);
  issues.sort((a, b) => a.number - b.number); // älteste zuerst
  try { await ensureStatusLabels(cfg, repo); } catch (e) { log("label:error", { repo, error: String(e) }); }

  // An error about one issue must not stop the others of the repository. The issue itself waits for the next pass.
  const failed = new Set<number>();
  const each = async (issue: number, work: () => Promise<unknown>) => {
    if (!failed.has(issue) && !(await isolated("issue:error", { repo, issue },
      () => legacyEffects(cfg, repo, undefined, work, issue)))) failed.add(issue);
  };

  // Label entfernt oder Issue geschlossen → laufenden Job stoppen und als beendet erfassen
  const kept = new Set<number>(); // a policy holds the run: its issue waits for that decision
  for (const c of containers.filter((c) => c.repo === repo && !openNumbers.has(c.issue))) await each(c.issue, async () => {
    if (!containerGate(cfg, c).allowed) { kept.add(c.issue); return; }
    log("job:stopped", { repo, issue: c.issue, reason: "Label entfernt oder Issue geschlossen" });
    if (c.running) await docker(["kill", c.name]);
    if (c.sessionId) await finish(cfg, { ...c, running: false, finishedAt: new Date().toISOString(), exitCode: 137 }, "Issue closed or detached", { stopped: true });
    else await docker(["rm", c.name]);
    if (!slots.held) slots.free++;
  });

  // Alte Labels aus der ersten Version umstellen
  for (const issue of issues) {
    const legacy = LEGACY[stageOf(issue) ?? ""];
    if (legacy) await each(issue.number, () => setStage(cfg, repo, issue, legacy));
  }

  // PR gemergt → Fertig. Beim geschlossenen Issue zählt der Merge in jedem Status, auch vor dem Ende der Abnahme
  const closed = legacyIssues(await closedUnfinished(repo)).filter((i) => !openNumbers.has(i.number) && !kept.has(i.number));
  const merged: Issue[] = [];
  for (const issue of [...closed, ...issues.filter((i) => stageOf(i) === "review")]) await each(issue.number, async () => {
    if (await findPr(repo, issue.number, "merged")) {
      const before = stageOf(issue);
      if (containers.some(c => c.repo === repo && c.issue === issue.number && c.running && openNumbers.has(c.issue))) return;
      merged.push(issue);
      await setStage(cfg, repo, issue, "done");
      await syncBoard(cfg, issue.url, "done");
      quarantine(cfg, repo, issue.number);
      for (const f of sessions(cfg).markMerged(repo, issue.number)) log("retention:error", { repo, issue: issue.number, ...f });
      rmSync(stateFile(cfg, repo, issue.number), { force: true });
      clearRequests(cfg, repo, issue.number);
      log("job:done", { repo, issue: issue.number, ...(before !== "review" && { before }) });
    }
  });
  // Status in features/INDEX.md: nach einem Merge gleich, sonst als Nachholen alle 30 Minuten
  try { await syncIndex(cfg, repo, merged); } catch (e) { log("index:error", { repo, error: String(e).slice(0, 500) }); }

  async function advance(issue: Issue) {
    // A reservation that does not match its session or container concerns only this issue, not the whole repo
    try {
      // Imported pauses require a new admin request. Never replay an old comment or automatic reset.
      const state = getState(cfg, repo, issue.number);
      if (state.restoreHold) return;
      const session = state.active?.sessionId ?? state.resume?.sessionId ?? state.lastSession;
      // Only an explicit fresh retry can leave temporary session limits
      // behind. launch() verifies that independently before dispatch.
      if (session && !legacyGate(cfg, repo, session, state.active || state.delivery ? undefined : "retry").allowed) return;
      if (state.resume?.restored && !state.active && !state.delivery && !pendingRecovery(cfg, repo, issue.number)) return;
      if (await reconcile(cfg, repo, issue, containers)) return;
    }
    catch (e) { log("session:reconcile-error", { repo, issue: issue.number, error: String(e).slice(0, 300) }); return; }
    const status = stageOf(issue);
    const running = containers.find((c) => c.repo === repo && c.issue === issue.number && openNumbers.has(c.issue));
    // Wechsel durch andere (factory-report im Lauf, ein Mensch) seit dem letzten Durchlauf; im Lauf mit dessen Versuch (#86)
    if (status) recordStatus(cfg, repo, issue.number, status, {
      ...(status === "waiting" ? { needs: waitingFor(issue, cfg, repo) } : {}), ...(running?.attempt ? { attempt: running.attempt } : {}) });
    const recovery = pendingRecovery(cfg, repo, issue.number);
    const allowed = recovery && requestCurrent(cfg, repo, issue.number, recovery);
    if (recovery && (running || !["paused", "failed"].includes(status ?? "") || !allowed)) {
      finishRequest(cfg, repo, issue.number, recovery, allowed ? "stale" : "denied");
      if (!running) return;
    }
    if (running) {
      // Genauen Schritt aus dem laufenden Job aufs Board bringen
      const work = containerWork(cfg, running);
      const ref = getState(cfg, repo, issue.number).active;
      let step: string | undefined;
      if (ref?.reporting) {
        try { step = reportEvents(work, running, ref).filter(e => e.step).at(-1)?.step; }
        catch { /* A malformed queue cannot drive the board. finish rejects it after exit. */ }
      } else step = readJobJson(join(work, "status.json"), 10_000)?.step || undefined;
      if (status) await syncBoard(cfg, issue.url, status, step);
      // CI rot während der Abnahme: Ihr Commit wird sich ändern, also anhalten und zurück in die Entwicklung (#59)
      if (running.phase === "accept" && status === "accepting") {
        const pr = await openPr(repo, issue.number);
        const gate = pr && (!ref?.reporting || (pr.url === ref.reporting.pr && pr.headRefOid === ref.head))
          ? await ciGate(cfg, repo, issue.number, pr) : null;
        if (gate?.result === "red") {
          await stopRun(cfg, running, "CI red");
          if (!slots.held) slots.free++;
          await gateRed(cfg, repo, issue, gate.ci);
        }
      }
      return;
    }
    if (!status) { await setStage(cfg, repo, issue, "new"); }
    const current = stageOf(issue)!;
    let marker = lastFactoryMarker(issue, cfg, repo);
    const answers = humanCommentsSinceFactory(cfg, issue, repo);
    const answered = answers.length > 0;

    // CI-Gate (#59): Review erst, wenn die Abnahme bestanden hat (bzw. das Update fertig ist) und die Checks des
    // Head-Commits grün sind. Rot: zurück in die Entwicklung. Plattform-Specs: Abnahme erst mit einem Ergebnis.
    let gatePr: OpenPr | undefined;
    const state = getState(cfg, repo, issue.number);
    const bound = state.reportGate;
    if (current === "accepting" || (current === "working" && (marker?.status === "updated" ||
        (bound?.marker === "updated:build" && marker?.status !== "cifailed")))) {
      gatePr = await openPr(repo, issue.number);
      if (bound && !currentReport(cfg, repo, issue, bound, gatePr)) {
        // issue list may truncate the most recent comment. Never reuse a decision for another head.
        issue.comments = (await reportRemote(repo, issue.number)).comments;
        marker = lastFactoryMarker(issue, cfg, repo);
        if (!currentReport(cfg, repo, issue, bound, gatePr)) {
          const samePr = gatePr?.url === bound.pr && gatePr.baseRefName === bound.base;
          const decided = current === "working" || marker?.status === "passed" || marker?.status === "unresolved";
          if (samePr && gatePr!.headRefOid === bound.sha && !decided) {
            // Same commit, only another comment since (e.g. a retry that did not start). Nothing is accepted yet.
            setState(cfg, repo, issue.number, { ...state, reportGate: undefined });
          } else {
            const t = texts(await projectLanguage(repo));
            const next = samePr && gatePr!.headRefOid !== bound.sha ? await acceptMoved(cfg, repo, issue, gatePr!)
              : { problem: samePr ? t.recoveryReasons.publication_changed : t.pullChanged, phase: "build" };
            log("report:stale", { repo, issue: issue.number, marker: bound.marker, why: samePr ? "head" : "pull" });
            await deliver(cfg, repo, issue, { ...state, reportGate: undefined, delivery: { attempt: bound.key,
              ...("problem" in next ? { stage: "failed", marker: "failed:" + next.phase, text: t.failed(next.problem, "") } : next) } });
            return;
          }
        }
      }
      if (gatePr) {
        const done = current === "working" || marker?.status === "passed" || marker?.status === "unresolved";
        const gate = await ciGate(cfg, repo, issue.number, gatePr);
        if (gate.result === "red") { await gateRed(cfg, repo, issue, gate.ci); return; }
        if (gate.result === "timeout") { await gateTimeout(cfg, repo, issue, gate.ci); return; }
        const result = gate.result;
        if (done && (result === "green" || result === "none")) {
          await gateToReview(cfg, repo, issue, gatePr.url, current === "working" ? "build" : "accept", gate.ci);
          return;
        }
        if (done || (result === "pending" && await isPlatformSpec(cfg, repo, issue))) {
          await syncBoard(cfg, issue.url, current, "ci");                                     // "Wartet auf CI"
          return;
        }
      }
    }
    // Eigener Rebase im Review (#60), solange kein Änderungswunsch vorgeht
    const rebased = current === "review" && !answered ? getState(cfg, repo, issue.number).rebased : undefined;
    if (rebased && !rebased.verified) {
      const pr = await openPr(repo, issue.number);
      if (pr && await followRebase(cfg, repo, issue, pr, rebased)) return;
    }
    await syncBoard(cfg, issue.url, current);
    if (current === "done") return;

    // Was als Nächstes zu tun ist
    let phase: Phase | null = null;
    let mode: Mode = "new";
    let prUrl: string | undefined;
    let lost = false;
    let released: number[] | null = null;                                                       // Abhängigkeiten gemergt
    let reviewUpdate: { why: "conflict" | "behind"; base: string; sha: string } | null = null;  // PR im Review veraltet
    const again = getState(cfg, repo, issue.number).retry;
    if (recovery) {
      phase = recovery.phase;
      mode = recovery.action;
      if (phase !== "check") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    } else if (again && ["paused", "failed", runningStage(again.phase)].includes(current)) {
      // The operator's retry was rolled back before its container started: one more start, then the human decides (lostJob)
      phase = again.phase; mode = "retry"; lost = true;
      if (phase !== "check") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    } else if (current === "new") phase = "check";
    else if (current === "checking") { phase = "check"; mode = "retry"; lost = true; }          // Prüf-Job verloren
    else if (current === "approved") phase = "build";
    else if (current === "working") {
      phase = "build";
      // Rückgabe aus der Abnahme, Update vor dem Review (Abnahme bestanden, Standard-Branch weiter), CI rot oder Job verloren
      mode = marker?.status === "rework" ? "rework" : marker?.status === "update" ? "update" : marker?.status === "reverify" ? "reverify"
        : marker?.status === "cifailed" ? "ci-failed" : "retry";
      lost = mode === "retry";
      if (mode !== "retry") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    }
    else if (current === "accepting") { phase = "accept"; prUrl = gatePr?.url ?? (await findPr(repo, issue.number, "open"))?.url; }
    else if (answered && current === "question") { phase = (marker?.phase as Phase) ?? "check"; mode = "answer"; }
    else if (answered && current === "rejected") { phase = "check"; mode = "answer"; }
    else if (current === "waiting") {
      if (answered) { phase = "check"; mode = "answer"; }                                       // der Mensch hat etwas ergänzt: neu prüfen
      else {
        const needs = waitingFor(issue, cfg, repo);
        if (!needs.length) return;                                                            // ohne Angabe: wartet wie eine Rückfrage
        let states: Record<number, DependencyState>;
        try { states = await dependencyStates(repo, needs); }
        catch (e) { log("waiting:error", { repo, issue: issue.number, error: String(e) }); return; }
        const broken = needs.filter((n) => states[n] === "closed" || states[n] === "missing");
        if (broken.length) {                                                                    // würde nie gemergt: der Mensch entscheidet
          await setStage(cfg, repo, issue, "question");
          await syncBoard(cfg, issue.url, "question");
          await comment(repo, issue.number, "question:check", texts(await projectLanguage(repo)).dependencyBroken(broken));
          log("waiting:broken", { repo, issue: issue.number, broken });
          return;
        }
        if (needs.some((n) => states[n] !== "done")) return;                                  // noch nicht alle gemergt
        phase = "check"; mode = "dependencies-merged"; released = needs;
      }
    }
    else if (answered && current === "failed") { phase = (marker?.phase as Phase) ?? "build"; mode = "retry"; }
    else if (current === "paused") {
      const r = getState(cfg, repo, issue.number).resume;
      const retry = retryRequested(answers.at(-1)?.body);
      if (!retry && (r?.cause === "model_unavailable" || r?.cause === "uncertain_write" ||
          (r?.cause === "credentials" && answers.at(-1)?.body.trim() !== "/factory resume"))) return;
      if (r && !retry && Date.now() < Date.parse(r.at)) return;
      const blockedAt = Date.parse(getState(cfg, repo, issue.number).recoveryBlocked?.at ?? "");
      if (!retry && Number.isFinite(blockedAt) && Date.now() - blockedAt < RECOVERY_RECHECK_MS) return;
      phase = r?.phase ?? (marker?.phase as Phase) ?? "build";
      // An explicit retry needs no resume state: it starts fresh (e.g. after a rolled-back retry or a pre-session pause)
      if (!retry && !r?.sessionId) {
        quarantine(cfg, repo, issue.number);
        await setStage(cfg, repo, issue, "failed");
        await syncBoard(cfg, issue.url, "failed");
        await comment(repo, issue.number, `failed:${phase}`, texts(await projectLanguage(repo)).legacyPaused);
        return;
      }
      mode = retry ? "retry" : "resume";
      if (phase !== "check") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    }
    else if (answered && current === "review") {
      prUrl = (await findPr(repo, issue.number, "open"))?.url;
      if (prUrl) { phase = "build"; mode = "change-request"; }
    }
    else if (current === "review") {
      // Im Review veraltet (die Pflicht-Checks verlangen einen aktuellen Branch) oder im Konflikt: die Factory aktualisiert
      // selbst, höchstens einmal je Stand des Standard-Branches. Nur PRs der Factory (Branch factory/<nr>).
      const pr = await openPr(repo, issue.number);
      const why = pr ? reviewUpdateReason(pr) : null;
      if (!pr || !why) return;
      const sha = (await gh(["api", `repos/${repo}/git/ref/heads/${pr.baseRefName}`, "--jq", ".object.sha"])).trim();
      const st = getState(cfg, repo, issue.number);
      if (!sha || st.updatedFor === sha) return;
      // Nur veraltet, ohne Konflikt, und Pflicht-Checks prüfen den neuen Stand: GitHub rebased, ohne Agent und ohne Platz (#60).
      // Ohne Pflicht-Checks würde nichts den neuen Commit prüfen: dann wie bisher der Update-Lauf.
      if (why === "behind" && st.noRebaseFor !== sha) {
        let required: string[] | null = null;
        try { required = await requiredChecks(repo, pr.baseRefName); }
        catch (e) { log("review:required-error", { repo, issue: issue.number, error: String(e).slice(0, 300) }); return; }
        if (required.length) {
          try {
            await requestRebase(pr, repo);
            setState(cfg, repo, issue.number, { ...getState(cfg, repo, issue.number), updatedFor: sha,
              rebased: { from: pr.headRefOid, base: sha, at: new Date().toISOString() } });
            return;
          } catch (e) {
            // z. B. Konflikt, den GitHub erst jetzt sieht, oder fehlende Rechte: dann der Update-Lauf des Agents
            log("review:rebase-error", { repo, issue: issue.number, error: String(e).slice(0, 300) });
          }
        }
      }
      phase = "build"; mode = "update"; prUrl = pr.url; reviewUpdate = { why, base: pr.baseRefName, sha };
    }
    if (!phase) return;
    // Ein gemeinsamer Platz-Pool für alle Phasen. Ohne freien Platz bleibt das Issue in seinem Status und kommt beim nächsten Durchlauf dran.
    if (slots.stopped.has(containerName(repo, issue.number))) return;
    if (slots.free <= 0) { markReady(cfg, repo, issue.number, phase, mode); return; }          // nur ein Fakt (#86), kein Einfluss auf den Ablauf
    if (lost && !(await lostJob(cfg, repo, issue))) return;

    if (phase === "accept") {
      if (mode === "resume" || mode === "retry" || mode === "answer") {
        gatePr = await openPr(repo, issue.number);
        if (!gatePr?.headRefOid) {
          log("session:recovery", { repo, issue: issue.number, action: "blocked", code: "missing_pr",
            reason: "Acceptance needs an open pull request with a known head." });
          if (recovery) finishRequest(cfg, repo, issue.number, recovery, "missing_pr");
          else await recoveryBlocked(cfg, repo, issue, phase, "missing_pr");
          return;
        }
        prUrl = gatePr.url;
      }
      if (!prUrl) prUrl = (await findPr(repo, issue.number, "open"))?.url;
      const reworks = reworksSinceApproval(issue, cfg, repo);
      const last = reworks >= cfg.maxReworks;
      // Hat der Bau genau den Head des PRs geprüft, übernimmt die Abnahme dieses Ergebnis (#60)
      const reuse = reusableVerify(cfg, repo, issue.number, gatePr?.headRefOid);
      await launch(recovery, cfg, repo, issue, "accept", mode, prUrl,
        `Acceptance round: ${reworks + 1}${last ? " (last round: no more returns. Passed → accepted, otherwise unresolved)" : ""}` +
        (reuse ? `\n- Verification: factory-verify was green on exactly this commit (${gatePr!.headRefOid.slice(0, 7)}) in the build run. ` +
          `Its result is in /work/verify.json and /work/verify.md. Do not run factory-verify again; say in your report that you reused it.` : ""),
        reuse ?? {}, { head: gatePr?.headRefOid });
    } else if (reviewUpdate) {
      const started = await launch(recovery, cfg, repo, issue, phase, mode, prUrl, reviewUpdate.why === "conflict"
        ? "Reason: the PR conflicts with the default branch."
        : "Reason: the default branch has new commits, and the required checks need an up-to-date branch.");
      if (started) {
        setState(cfg, repo, issue.number, { ...getState(cfg, repo, issue.number), updatedFor: reviewUpdate.sha });
        await comment(repo, issue.number, "update:review", texts(await projectLanguage(repo)).updating(reviewUpdate.why, reviewUpdate.base));
        log("review:update", { repo, issue: issue.number, why: reviewUpdate.why, base: reviewUpdate.sha.slice(0, 7) });
      }
    } else if (mode === "ci-failed" || (mode === "resume" && getState(cfg, repo, issue.number).resume?.mode === "ci-failed")) {
      // Der Lauf bekommt die roten Checks mit dem Ende ihrer Logs (/work/ci-failed.log)
      const failing = (getState(cfg, repo, issue.number).ci?.failing ?? []) as CiCheck[];
      await launch(recovery, cfg, repo, issue, phase, mode, prUrl, undefined, { "ci-failed.log": await failingLog(repo, failing) });
    } else if (released) {
      if (await launch(recovery, cfg, repo, issue, phase, mode, prUrl, `Merged dependencies: ${released.map((n) => `#${n}`).join(", ")}`)) {
        await comment(repo, issue.number, "released:check", texts(await projectLanguage(repo)).released(released));
        log("waiting:released", { repo, issue: issue.number, needs: released });
      }
    } else {
      // Antwort auf eine Rückfrage mit Optionen nur mit dem Buchstaben (#46): der Auftrag nennt den Text der Option
      const choice = mode === "answer" && marker?.status === "question" ? chosenOption(cfg, repo, issue) : null;
      await launch(recovery, cfg, repo, issue, phase, mode, prUrl, choice ? answerLine(choice) : undefined);
    }
  }

  const pending = issues.filter((issue) => !merged.includes(issue));
  for (const issue of pending) await each(issue.number, () => advance(issue));

  const admitted = new Set(issues.map(i => i.number));
  const held = listed.filter(i => !admitted.has(i.number)).map(i => i.number);
  await syncPreviews(cfg, repo, issues, held).catch((e) => log("preview:error", { repo, error: String(e) }));
  // Not about one issue any more, e.g. GitHub refuses every write: the repository counts as failed (githubHealth, triage)
  if (pending.length && pending.every((issue) => failed.has(issue.number))) throw new Error("No issue could be processed, see issue:error");
}

/** Since when a drained runner settles its issues, per data folder, and how long it tries (reports are resent after 3 and 6 minutes) */
const settling = new Map<string, number>();
const SETTLE_MS = 15 * 60_000;

/**
 * Before the runner reports itself drained, it finishes what its last runs left behind: a report that may not have
 * reached GitHub, or a reservation without a container. The new host then continues these issues without guessing. What
 * stays open after SETTLE_MS keeps its record, and the import puts exactly that issue on hold.
 */
async function settled(cfg: Config): Promise<boolean> {
  const since = settling.get(cfg.dataDir) ?? Date.now();
  settling.set(cfg.dataDir, since);
  const folder = join(cfg.dataDir, "state");
  const files = existsSync(folder) ? readdirSync(folder) : [];
  const open: string[] = [];
  for (const repo of cfg.repos) {
    const prefix = repo.replace("/", "__") + "__";
    for (const file of files) {
      if (!file.startsWith(prefix) || !/^[1-9]\d*\.json$/.test(file.slice(prefix.length))) continue;
      const n = parseInt(file.slice(prefix.length), 10);
      try {
        const before = getState(cfg, repo, n);
        if (before.restoreHold || !(before.active || before.delivery || before.resume)) continue;
        if (!legacyIssueGate(cfg, repo, n, before.active?.sessionId ?? before.resume?.sessionId ?? before.lastSession).allowed) {
          open.push(`${repo}#${n}`);
          continue;
        }
        const issue = JSON.parse(await gh(["issue", "view", String(n), "-R", repo, "--json", "number,title,body,url,state,labels,comments"])) as Issue & { state?: string };
        if (issue.state === "CLOSED" || !issue.labels.some((l) => l.name === cfg.label)) continue; // no longer the factory's work
        await reconcile(cfg, repo, issue, []);
        const after = getState(cfg, repo, n);
        if (after.active || after.delivery) open.push(`${repo}#${n}`);
      } catch (e) {
        open.push(`${repo}#${n}`);
        log("session:reconcile-error", { repo, issue: n, error: String(e).slice(0, 300) });
      }
    }
  }
  if (!open.length) return true;
  if (Date.now() - since < SETTLE_MS) return false;
  log("migration:unsettled", { issues: open, note: "The import puts these issues on hold." });
  return true;
}

const ticking = new Set<string>(), activating = new Set<string>(), watching = new Set<string>(), reviewing = new Set<string>();
async function tick(cfg: Config, pickups: readonly PickupHost[] = []) {
  if (ticking.has(cfg.dataDir)) return;
  // A session is being activated, or an activation was cut off (#103): schedule nothing until its folder is gone
  const scratch = join(cfg.dataDir, ".activation");
  if (lstatSync(scratch, { throwIfNoEntry: false })) {
    if (!activating.has(scratch)) log("activation:pending", { path: scratch, note: "Nothing starts while this folder exists. See docs/local-archives.md." });
    activating.add(scratch);
    return;
  }
  activating.delete(scratch);
  if (cfg.checkEvidence !== undefined && !draining(cfg, false)) {
    void pollOriginalChecks(cfg).then(status => {
      if (status !== "ready" && status !== "busy") log("checks:" + status);
    });
  }
  if (cfg.projectSetup && !draining(cfg, false))
    void tickProjectSetup(cfg).catch(() => log("workspace:setup-unavailable"));
  // Slow GitHub reviews and watch polls must not delay each other or
  // container supervision.
  if (cfg.featureRepositories && !reviewing.has(cfg.dataDir) && !draining(cfg, false)) {
    reviewing.add(cfg.dataDir);
    void pollFeatureReviews(cfg).catch(() => log("workspace:feature-review-unavailable"))
      .finally(() => reviewing.delete(cfg.dataDir));
  }
  if (cfg.contextSources && !watching.has(cfg.dataDir) && !draining(cfg, false)) {
    watching.add(cfg.dataDir);
    void Promise.all([
      pollContextSources(cfg).catch(() => log("context:watch-unavailable")),
      pollContextProposals(cfg).catch(() => log("context:proposal-unavailable")),
    ])
      .finally(() => watching.delete(cfg.dataDir));
  }
  ticking.add(cfg.dataDir);
  try { await runTick(cfg, pickups); } finally { ticking.delete(cfg.dataDir); }
}

async function runTick(cfg: Config, pickups: readonly PickupHost[]) {
  configureGitHub(cfg, true);
  sweepHistory(cfg, () => log("agent:history-unavailable", {}));
  try { processLimits(cfg); } catch { log("agent:limits-unavailable"); }
  // Board (#77): nur neu einrichten, wenn sich project in der Config geändert hat; ohne Board nichts
  if (cfg.agentExecution?.deployment !== "test") await ensureBoard(cfg).catch((e) => log("board:error", { error: String(e).slice(0, 500) }));
  let containers = await listContainers();
  try { for (const f of sessions(cfg).sweepMerged()) log("retention:error", f); } catch (e) { log("retention:error", { error: String(e) }); }
  const stops = stopRequests(cfg);
  const unrecorded = new Set<string>();
  if (stops.size) {
    try {
      if (!stopPickups(cfg, stops, unrecorded)) for (const name of stops.keys()) unrecorded.add(name);
    } catch { for (const name of stops.keys()) unrecorded.add(name); }
  }
  // Persist stop intent before killing anything, including a container that
  // vanished between the operator request and the first inventory.
  if (stops.size) {
    for (const s of sessions(cfg).list().sessions) {
      const name = containerName(s.repo, s.issue);
      if (!stops.has(name)) continue;
      // An unreadable state concerns only its own issue; it must not end the tick for the whole factory
      try {
        const request = pendingRecovery(cfg, s.repo, s.issue);
        if (request) finishRequest(cfg, s.repo, s.issue, request, "stopped");
        const state = getState(cfg, s.repo, s.issue);
        if (state.active?.sessionId === s.sessionId)
          setState(cfg, s.repo, s.issue, { ...state, active: { ...state.active, stop: true } });
      } catch (e) {
        unrecorded.add(name);
        log("job:stop-error", { repo: s.repo, issue: s.issue, error: String(e).slice(0, 300) });
      }
    }
  }

  // 1. Beendete Container auswerten, auf der Admin-Seite gestoppte und zu lange laufende beenden und als Fehlschlag erfassen
  for (const c of containers) {
    try {
      const gate = containerGate(cfg, c);
      if (undecided(cfg, c, gate.reason, stops.has(c.name))) {
        log("agent:undecided", { repo: c.repo, issue: c.issue });
        continue;
      }
      if (!gate.allowed) {
        // Retain the reservation and stopped container for reconciliation.
        // Finishing in the legacy runtime could publish a comment or image.
        try {
          if (c.running) {
            await docker(["kill", c.name]);
            log("agent:interrupted", { repo: c.repo, issue: c.issue, reason: gate.reason });
          }
        } finally { await endRunToken(cfg, c.name); }
        continue;
      }
      if (!c.running) { await finish(cfg, c); continue; }
      if (c.sessionId) {
        try {
          containerWork(cfg, c);
          const store = sessions(cfg);
          capture(store, store.load(c.sessionId));
        } catch (e) { log("checkpoint:error", { container: c.name, error: String(e) }); }
      }
      const stop = stops.get(c.name);
      if (stop || (c.sessionId && getState(cfg, c.repo, c.issue).active?.stop)) {
        log("job:stopped", { repo: c.repo, issue: c.issue, reason: "Admin-Seite", login: stop?.login });
        await docker(["kill", c.name]);
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          texts(await projectLanguage(c.repo)).stoppedBy(stop?.login || "?"));
        continue;
      }
      const minutes = (Date.now() - Date.parse(c.startedAt)) / 60000;
      if (minutes > cfg.jobTimeoutMinutes) {
        log("job:timeout", { repo: c.repo, issue: c.issue, minutes: Math.round(minutes) });
        await docker(["kill", c.name]);
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() },
          texts(await projectLanguage(c.repo)).timeout(cfg.jobTimeoutMinutes));
      }
    } catch (e) {
      log("finish:error", { repo: c.repo, issue: c.issue, error: String(e) });
    }
  }
  // Erledigte und veraltete Stopp-Anfragen entfernen (der Lauf ist beendet oder existiert nicht mehr)
  for (const name of stops.keys()) if (!unrecorded.has(name)) rmSync(join(stopDir(cfg), `${name}.json`), { force: true });
  containers = await listContainers();
  const improving = await improveRunning(cfg);
  // Tokens der Läufe (#76): laufende vor dem Ablauf erneuern, die beendeter Container widerrufen
  await maintainRunTokens(cfg).catch((e) => log("github:token-error", { error: String(e).slice(0, 500) }));
  // Triage-Läufe (#79): beendete auswerten; laufende belegen Plätze wie jeder andere Lauf
  const triage = await syncTriage(cfg).catch((e) => { log("triage:error", { error: String(e).slice(0, 500) }); return null; });
  // Let existing runs finish and their tokens renew. Do not start jobs or process queued actions during a handover.
  if (draining(cfg, false)) {
    // A held, stopped container cannot be finished through the old route.
    // Let settled() carry its unresolved reservation into migration review.
    const pending = containers.some(c => c.running || containerGate(cfg, c).allowed) || pickupOccupancy(cfg) > 0;
    if (!pending && !watching.has(cfg.dataDir) && !reviewing.has(cfg.dataDir) &&
        !improving && triage?.running === 0 && await settled(cfg)) draining(cfg, true);
    return;
  }
  settling.delete(cfg.dataDir);
  // Nutzungslimit oder Haltesignal der Admin-Seite: keine neuen Läufe und keine Fortsetzungen.
  // Laufende Jobs, Labels und Board werden weiter gepflegt.
  const limited = Date.now() < limitUntil(cfg);
  const held = heldUntil(cfg) > 0;
  const slots = { held: limited || held, stopped: new Set(stops.keys()),
    free: limited || held ? 0 : cfg.maxParallel - containers.filter(c => c.running).length - (improving ? 1 : 0) - (triage?.running ?? 0) };
  schedulePickups(cfg, slots, pickups);

  // Aktionen vom Board der Admin-Seite (#48): vor den Issues, damit z. B. eine Antwort im selben Durchlauf weiterführt.
  // Auch bei Nutzungslimit oder Haltesignal: Sie schreiben nur Kommentare und Labels, sie starten keinen Lauf.
  await boardActions(cfg).catch((e) => log("board:error", { error: String(e).slice(0, 500) }));

  await workspaceAnswers(cfg).catch(() => log("workspace:answers-unavailable", {}));

  // Ein fehlerhaftes Repo darf die anderen nicht blockieren
  const available = new Set<string>();
  const githubHealth: Record<string, "ok" | "error"> = {};
  notePaused(cfg);
  for (const repo of cfg.repos) {
    if (draining(cfg, false)) return;
    // Pausiert (#49): nichts Neues für dieses Repo (Läufe, Folgen des CI-Gates, Rebase und Aktualisierung im Review,
    // Vorschauen). Laufende Läufe werden oben ausgewertet wie alle anderen.
    if (isPaused(cfg, repo)) continue;
    const gate = legacyGate(cfg, repo);
    if (!gate.allowed) {
      log("agent:held", { repo, reason: gate.reason, runtime: "claude-code" });
      continue;
    }
    try {
      await legacyEffects(cfg, repo, undefined, () => tickRepo(cfg, repo, containers, slots));
      available.add(repo);
      if (appFor(cfg, repo)) githubHealth[repo] = "ok";
    } catch (e) {
      if (appFor(cfg, repo)) githubHealth[repo] = "error";
      log("repo:error", { repo, error: String(e) });
    }
  }

  if (draining(cfg, false)) return;
  reconcileAdoptions(cfg, loadConfig, () => log("policy:adoption-unavailable", {}));
  recheckExecutions(cfg.dataDir, () => log("agent:recheck-unavailable", {}));
  pollPolicy(cfg, () => log("policy:refresh-unavailable", {}));
  // Bump-PRs für neue Veröffentlichungen von factory-pipelines (#68): höchstens einmal pro Stunde, ohne Lauf und ohne Platz
  await pipelinesPass(cfg).catch((e) => log("pipelines:error", { error: String(e).slice(0, 500) }));

  // Vorschauen abgehängter Repos beenden (#49): Ihr Repo bekommt keinen Durchlauf mehr, der sie aufräumt
  await pruneDetachedPreviews(cfg).catch((e) => log("preview:error", { error: String(e).slice(0, 500) }));

  if (draining(cfg, false)) return;
  if (await maybeImprove(cfg, slots.free).catch((e) => { log("improve:error", { error: String(e) }); return false; })) slots.free--;
  // Triage bekommt freie Plätze in Repos, deren Issue-Abgleich in diesem Durchlauf gelang.
  if (triage) await maybeTriage(cfg, slots, triage.repos, available).catch((e) => log("triage:error", { error: String(e).slice(0, 500) }));

  // Eine unlesbare Konfiguration hält alle neue Arbeit an: kein Lebenszeichen, damit das auffällt
  currentConfig(cfg);
  // Erst das Lebenszeichen, dann die Alarme: Nach einem Neustart steht der eigene Check sonst noch auf "down"
  await heartbeat(cfg);
  await incidentIntake(cfg).catch((e) => log("incident:error", { error: String(e) }));
  updateRunnerState(cfg, { tickAt: new Date().toISOString(), githubHealth });
}

/** Pause und Fortsetzung eines Repos einmal ins Log, nicht bei jedem Durchlauf */
let pausedBefore: Set<string> | null = null;
function notePaused(cfg: Config) {
  const now = new Set(cfg.repos.filter((r) => isPaused(cfg, r)));
  if (pausedBefore) {
    for (const r of now) if (!pausedBefore.has(r)) log("repo:paused", { repo: r, by: cfg.paused?.[r]?.by ?? null, at: cfg.paused?.[r]?.at ?? null });
    for (const r of pausedBefore) if (!now.has(r) && cfg.repos.includes(r)) log("repo:resumed", { repo: r });
  } else if (now.size) log("repo:paused", { repos: [...now] });
  pausedBefore = now;
}

// ---------- Start ----------

/** Fehler beim Start, den ein Mensch beheben muss. Ergibt eine Log-Zeile config:error und Exit-Code 78, keinen Neustart. */
export class ConfigError extends Error {
  fix?: string;
  constructor(message: string, fix?: string) { super(message); this.fix = fix; }
}

/** Beendet den Runner nach einem Fehler beim Start mit genau einer Log-Zeile statt eines Stacktraces. */
export function startupFailed(e: unknown, exit: (code: number) => void = (code) => process.exit(code)) {
  if (e instanceof ConfigError) {
    log("config:error", { error: e.message, ...(e.fix ? { fix: e.fix } : {}) });
    exit(EXIT_CONFIG);
  } else {
    // Vorübergehende Fehler (Docker oder GitHub nicht erreichbar): systemd startet neu
    log("runner:error", { error: String(e) });
    exit(1);
  }
}

/** Prüft das Job-Image und liest daraus den Container-Nutzer und das Erstellungsdatum. Fehlt das Image: ConfigError. */
export async function inspectJobImage(cfg: Config): Promise<{ uid: number; created: string }> {
  let created: string;
  try {
    created = (await docker(["image", "inspect", cfg.image, "--format", "{{.Created}}"])).trim();
  } catch (e) {
    if (!/no such image/i.test(String(e))) throw e;
    throw new ConfigError(`Job-Image ${cfg.image} fehlt (z. B. nach docker image prune -a)`,
      `cd ${FACTORY_DIR} && sudo docker build -t ${cfg.image} -f image/Dockerfile .`);
  }
  const uid = Number((await docker(["run", "--rm", "--entrypoint", "id", cfg.image, "-u"])).trim());
  if (!Number.isInteger(uid)) throw new ConfigError(`Job-Image ${cfg.image}: Nutzer im Image nicht lesbar`);
  return { uid, created };
}

/**
 * Aufwand-Werte, die Claude Code im Job-Image annimmt, aus `claude --help` ("--effort <level> … (low, medium, …)").
 * [] : Die CLI kennt --effort nicht. null: nicht feststellbar (dann gilt die Liste aus der Doku, EFFORTS).
 */
export async function imageEfforts(image: string): Promise<string[] | null> {
  let help = "";
  try { help = await docker(["run", "--rm", "--entrypoint", "claude", image, "--help"], undefined, 120_000); }
  catch (e) { log("config:warning", { warning: `claude --help im Job-Image nicht lesbar: ${String(e).slice(0, 300)}` }); return null; }
  if (!/--effort\b/.test(help)) return help.includes("--model") ? [] : null;
  const m = help.match(/--effort\b[\s\S]{0,400}?\(([a-z,\s]+)\)/);
  return m ? m[1].split(/[,\s]+/).filter(Boolean) : null;
}

/**
 * Modell und Aufwand je Phase (#61): unbekannte Phase, ungültiges Modell oder ein Aufwand, den Claude Code im Job-Image
 * nicht annimmt, ist ein Konfigurationsfehler beim Start (Exit-Code 78), damit nicht erst die Läufe scheitern.
 * Rückgabe: die Aufwand-Werte, gegen die später neu gelesene Konfigurationen geprüft werden.
 */
export async function checkModelConfig(cfg: Config): Promise<string[]> {
  const fix = `models in ${CONFIG_PATH}: Phasen check, build, accept, update, triage; Felder model, effort (${EFFORTS.join(", ")})`;
  const errors = modelConfigErrors(cfg);
  if (errors.length) throw new ConfigError(`Konfiguration: ${errors.join("; ")}`, fix);
  const wanted = Object.values(cfg.models ?? {}).map((e) => e?.effort).filter((x): x is string => !!x);
  if (!wanted.length) return EFFORTS;
  const known = await imageEfforts(cfg.image);
  if (known && !known.length) {
    throw new ConfigError(`Claude Code im Job-Image ${cfg.image} kennt --effort nicht, models setzt aber einen Aufwand`,
      "Job-Image aktualisieren (factory-rollout) oder effort aus models entfernen");
  }
  const efforts = known ?? EFFORTS;
  const unsupported = modelConfigErrors(cfg, efforts);
  if (unsupported.length) throw new ConfigError(`Konfiguration: ${unsupported.join("; ")}`, fix);
  return efforts;
}

/** Commit der laufenden Factory (kurz). null, wenn der Ordner kein Git-Repo ist. */
export async function factoryVersion(dir = FACTORY_DIR): Promise<string | null> {
  try { return (await run(["git", "-C", dir, "rev-parse", "--short", "HEAD"])).trim() || null; } catch { return null; }
}

/** Wie viele Commits die laufende Factory hinter ihrem Upstream (origin/main) liegt. null, wenn sich das nicht prüfen lässt. */
export async function factoryBehind(dir = FACTORY_DIR): Promise<number | null> {
  try {
    await run(["git", "-C", dir, "fetch", "--quiet", "origin"], { timeoutMs: 60_000 });
    const n = Number((await run(["git", "-C", dir, "rev-list", "--count", "HEAD..@{upstream}"])).trim());
    return Number.isInteger(n) ? n : null;
  } catch (e) {
    log("runner:version-error", { error: String(e) });
    return null;
  }
}

/** Meldet im Log, wenn die laufende Factory veraltet ist (nach dem Merge fehlt `factory-rollout`). */
export async function checkOutdated(dir = FACTORY_DIR) {
  const behind = await factoryBehind(dir);
  if (behind) log("runner:outdated", { behind, version: await factoryVersion(dir), fix: "factory-rollout" });
}

/**
 * Die Konfiguration für den nächsten Durchlauf. Ist die Datei gerade ungültig, geht er mit der letzten gültigen weiter:
 * Stopps und Zeitlimits gelten dann noch. Neues startet nicht, denn agent-gate.ts liest die Datei selbst und hält an.
 */
export function nextConfig(last: Config, efforts: string[], load = loadConfig): Config {
  try {
    const next = load();
    const errors = modelConfigErrors(next, efforts);
    if (!errors.length) return next;
    log("config:warning", { warning: "models ungültig, die Factory arbeitet mit der letzten gültigen Konfiguration", errors });
  } catch (e) {
    log("config:error", { error: `${CONFIG_PATH}: ${e instanceof Error ? e.message : String(e)}`, note: "Neue Läufe warten, bis die Datei wieder gültig ist" });
  }
  return last;
}

const VERSION_CHECK_MS = 24 * 60 * 60_000;

// Workbench runs in another unit. Its model and credentials have no bearing
// on whether this process can launch Claude Code.
export function checkLegacyLogin(cfg: Config, env = process.env) {
  if (cfg.legacyEngineering === false) {
    disableLegacyForProcess();
    return;
  }
  if (!(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY)?.trim()) {
    throw new ConfigError("Weder CLAUDE_CODE_OAUTH_TOKEN noch ANTHROPIC_API_KEY gesetzt", "/etc/software-factory/secrets.env ergänzen");
  }
  if (env.CLAUDE_CODE_OAUTH_TOKEN && env.ANTHROPIC_API_KEY) {
    log("config:warning", { warning: "Beide Login-Arten gesetzt. Es wird nur CLAUDE_CODE_OAUTH_TOKEN an die Jobs gegeben." });
  }
}

async function main() {
  const once = process.argv.includes("--once");
  let cfg: Config;
  try { cfg = loadConfig(); } catch (e) {
    throw new ConfigError(`Konfiguration ${CONFIG_PATH} nicht lesbar: ${e instanceof Error ? e.message : String(e)}`);
  }
  checkLegacyLogin(cfg);
  const image = await inspectJobImage(cfg);
  setContainerUid(image.uid);
  const efforts = await checkModelConfig(cfg);
  configureGitHub(cfg, true);
  if (!Object.keys(cfg.githubApps ?? {}).length || [...cfg.repos, cfg.factoryRepo, cfg.project?.owner].some((target) => target && !appFor(cfg, target))) {
    try { setFactoryLogin((await gh(["api", "user", "--jq", ".login"])).trim()); }
    catch (e) {
      if (!Object.keys(cfg.githubApps ?? {}).length) throw e;
      log("github:legacy-unavailable", { note: "Unmigrated repositories require gh auth login" });
    }
  }
  if (cfg.agentExecution?.deployment !== "test") await ensureBoard(cfg);
  const version = await factoryVersion();
  // login: der Login der Factory, dem der Runner wie allowedUsers vertraut (die Admin-Seite zeigt ihm die Triage, #79)
  updateRunnerState(cfg, { pid: process.pid, version, startedAt: new Date().toISOString(), tickAt: undefined, login: FACTORY_LOGIN });
  log("runner:started", {
    checkEvidence: registeredChecks(cfg)?.provider ?? "unavailable",
    version, image: { name: cfg.image, created: image.created },
    login: FACTORY_LOGIN, allowedUsers: cfg.allowedUsers ?? [],
    preview: cfg.preview ? previewLink(cfg, 1).replace(/:4001$/, ":4001…") : "aus",
    containerUid: CONTAINER_UID, repos: cfg.repos, maxParallel: cfg.maxParallel, model: cfg.model, models: cfg.models ?? {}, workflow: cfg.workflow,
    heartbeat: cfg.heartbeatUrl ? "an" : "aus",
    incidents: cfg.incidents?.enabled
      ? { healthchecks: !!process.env.HEALTHCHECKS_API_KEY, grafana: !!process.env.GRAFANA_TOKEN, projects: Object.keys(cfg.incidents.projects ?? {}) }
      : "aus",
  });
  let versionCheckedAt = 0;
  while (true) {
    try {
      cfg = nextConfig(cfg, efforts);
      await tick(cfg);
    } catch (e) {
      log("tick:error", { error: String(e) });
    }
    if (once) break;
    if (Date.now() - versionCheckedAt >= VERSION_CHECK_MS) {
      versionCheckedAt = Date.now();
      await checkOutdated();
    }
    await Bun.sleep(cfg.pollSeconds * 1000);
  }
}

export { tick }; // für Tests

if ((import.meta as any).main) main().catch((e) => startupFailed(e));
