// Software Factory – Runner: Job-Container starten (launch) und auswerten (finish)

import { lstatSync, appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { containerName } from "./control.ts";
import { checkRequest, pendingRecovery, recoveryHold, requestCurrent, stopRequested, type RecoveryRequest } from "./session-actions.ts";
import { type Config, type Issue, type Container, type Phase, type Mode, currentConfig, runModel } from "./config.ts";
import { atomic, LAUNCH_FAILED, type Session } from "./sessions.ts";
import { capture, render, saveVerification } from "./session-history.ts";
import { attemptDir, containerWork, evidence, legacyDir, mounts, quarantine, revisionOf, scenarioSource, sessions, specificationOf } from "./session-work.ts";
import { checkedEffects, log, gh, docker } from "./shell.ts";
import { REFUSED_LOG, bindRunSession, canPush, endRunToken, logRefusals, runGitHub } from "./run-tokens.ts";
import { legacyEffects, legacyGate, requireLegacy } from "./agent-gate.ts";
import { handoverHeld } from "./handover-store.ts";
import { uploadScreenshots } from "./screenshots.ts";
import { CONTAINER_UID, readJobFile, writeJobFile, readJobJson, redact } from "./jobfiles.ts";
import { baseline, checkRemote, deliver, published, readRemote, terminal, type Intent, type Remote } from "./reconciliation.ts";
import { inventoryDecision, checkBinding, RecoveryError, recoveryDecision, roleFor, runtimeBinding } from "./recovery.ts";
import { providerFailure, retryAt, MAX_RESUMES, limitResumeAt, setLimitUntil } from "./limit.ts";
import { texts, projectLanguage } from "./language.ts";
import { MARK, getState, setState, setStage, stageOf, comment, isFactoryComment, keptState, humanCommentsSinceFactory } from "./issues.ts";
import { startGate } from "./ci.ts";
import { InvalidReport, reportEvents, reportIdentity, reportProtocol, type ReportEvent } from "./report-events.ts";
import { acceptMoved, noteOverruled, prepareReport, reportPull, reportRemote, settleReport, StaleReport, takenOver } from "./report-publication.ts";
import { syncBoard } from "./board.ts";
import { type BranchCommit, checkBuild } from "./build-check.ts";
import { buildPrompt } from "./prompt.ts";
import { redactDeep, reportData } from "./report.ts";

// ---------- Jobs ----------

export { containerName } from "./control.ts";
export const jobDir = legacyDir;
/** Dateien, die ein Lauf im Job-Ordner hinterlässt und die der Runner auswertet. Der Klon (repo/) bleibt. */
export const JOB_OUTPUTS = ["status.json", "verify.json", "verify.md", "claude.jsonl", "claude.err", "setup.log", "steps.jsonl", "ci-failed.log", REFUSED_LOG];
/** Prüfergebnis des letzten bestandenen Baus (Kopie von verify.json und verify.md): Die Abnahme übernimmt es für genau
 *  diesen Commit, statt factory-verify noch einmal laufen zu lassen (#60). Bleibt beim Aufräumen der Ausgaben erhalten. */
export const BUILD_VERIFY = { json: "build-verify.json", md: "build-verify.md" };
/** Die Dateien für die Abnahme, wenn der Bau genau `head` geprüft hat; sonst null */
export const reusableVerify = evidence;
export const agentLimits = (cfg: Config) => ["--memory", cfg.containerMemory, "--memory-swap", cfg.containerMemory, "--pids-limit", "4096", "--shm-size", "1g"];

export async function listContainers(): Promise<Container[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=software-factory=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Container[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    result.push({
      sessionId: info.Config.Labels["sf.session"],
      name, repo: info.Config.Labels["sf.repo"], issue: Number(info.Config.Labels["sf.issue"]),
      phase: (info.Config.Labels["sf.phase"] ?? "build") as Phase,
      mode: info.Config.Labels["sf.mode"] ?? "new",
      ...(info.Config.Labels["sf.model"] ? { model: info.Config.Labels["sf.model"] } : {}),
      ...(info.Config.Labels["sf.effort"] ? { effort: info.Config.Labels["sf.effort"] } : {}),
      ...attemptLabels(info.Config.Labels),
      finishedAt: info.State.FinishedAt,
      running: info.State.Running, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode,
    });
  }
  return result;
}

/** Job-Image für ein Repo: Standard-Image oder, falls das Repo .factory/Dockerfile hat, ein darauf aufbauendes eigenes.
 *  `strict`: nur ein bestätigtes 404 heißt "kein eigenes Image"; jeder andere Fehler bricht ab (Aktivierung, #103). */
export async function imageFor(cfg: Config, repo: string, strict = false): Promise<string> {
  let file: { sha: string; content: string };
  try { file = JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/Dockerfile`])); }
  catch (e) {
    if (strict && !/HTTP 404\b/.test(String(e))) throw e;
    return cfg.image;
  }
  if (strict && !/^[a-f0-9]{40}$/.test(file?.sha)) throw new Error("Unverified project image");
  const base = (await docker(["image", "inspect", cfg.image, "--format", "{{.Id}}"])).trim().replace("sha256:", "").slice(0, 12);
  const tag = `sf-job-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}:${file.sha.slice(0, 12)}-${base}`;
  const exists = await docker(["image", "inspect", tag]).then(() => true).catch(() => false);
  if (!exists) {
    const dir = join(cfg.dataDir, "images", repo.replace("/", "__"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Dockerfile"), Buffer.from(file.content, "base64").toString("utf8"));
    log("image:building", { repo, tag });
    await docker(["build", "-q", "-t", tag, dir], undefined, 45 * 60_000);
    log("image:built", { repo, tag });
  }
  return tag;
}

// ---------- Fakten je Versuch (#86) ----------
// Ein Versuch ist ein Container-Lauf. Sein Schlüssel verbindet die Zeile in metrics.jsonl, die Zusammenfassung in runs/ und
// die Statuswechsel in events.jsonl. Er steht als Label am Container (sf.attempt) und übersteht so einen Neustart des Runners;
// der Container bekommt ihn als ATTEMPT (factory-report schreibt ihn in steps.jsonl und status.json).

/** Neuer Schlüssel: Repo, Issue, Phase, Startzeit und 6 Zufallsziffern (eindeutig auch bei zwei Starts in derselben Millisekunde) */
export const newAttempt = (repo: string, n: number, phase: Phase, now = new Date()) =>
  `${repo.replace("/", "__")}-${n}-${phase}-${now.toISOString().replace(/[-:.]/g, "")}-${randomBytes(3).toString("hex")}`;
/** Container von vor #86 ohne Label: Schlüssel aus Name und Docker-Start, bei jedem Auswerten derselbe (keine doppelten Fakten) */
export const legacyAttempt = (c: Pick<Container, "repo" | "issue" | "phase" | "startedAt">) =>
  `${c.repo.replace("/", "__")}-${c.issue}-${c.phase}-${(sourceTime(c.startedAt) ?? "unknown").replace(/[-:.]/g, "")}-docker`;
export const ATTEMPT_KEY = /^[A-Za-z0-9._-]{1,200}$/;
/** Zeitpunkt einer Quelle (Docker, factory-report, GitHub) als ISO-Zeit; ungültig oder Dockers "0001-01-01…": null */
export function sourceTime(s: unknown): string | null {
  const ms = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isFinite(ms) && ms > Date.UTC(2000, 0, 1) ? new Date(ms).toISOString() : null;
}
/** Commit-SHA (hex, 7 bis 64 Zeichen) oder null */
export const shaOf = (s: unknown): string | null => (typeof s === "string" && /^[0-9a-f]{7,64}$/i.test(s) ? s.toLowerCase() : null);

function attemptLabels(labels: Record<string, string>): Partial<Container> {
  const out: Partial<Container> = {};
  const key = (k: string) => (ATTEMPT_KEY.test(labels[k] ?? "") ? labels[k] : undefined);
  if (key("sf.attempt")) out.attempt = labels["sf.attempt"];
  if (key("sf.continues")) out.continues = labels["sf.continues"];
  if (/^(check|build|accept)$/.test(labels["sf.origin"] ?? "")) out.origin = labels["sf.origin"];
  if (/^[a-z-]{1,40}$/.test(labels["sf.origin-mode"] ?? "")) out.originMode = labels["sf.origin-mode"];
  const answerAt = sourceTime(labels["sf.answer-at"]), readyAt = sourceTime(labels["sf.ready-at"]), head = shaOf(labels["sf.head"]);
  if (answerAt) out.answerAt = answerAt;
  if (readyAt) out.readyAt = readyAt;
  if (head) out.head = head;
  if (labels["sf.slot-wait"] === "1" || labels["sf.slot-wait"] === "0") out.slotWait = labels["sf.slot-wait"] === "1";
  return out;
}

/** Ein Schrittwechsel aus steps.jsonl */
export type StepChange = { step: string; at: string };
/**
 * Die Schrittwechsel eines Laufs in der Reihenfolge der Meldungen, wiederholte Schritte einzeln. Nur Namen aus Kleinbuchstaben
 * (die Datei schreibt der Container), Zeilen eines anderen Versuchs fallen weg. Höchstens 500 Einträge. Keine: null.
 */
export function stepLog(text: string | null, attempt?: string): StepChange[] | null {
  const out: StepChange[] = [];
  for (const line of (text ?? "").split("\n")) {
    let x: any;
    try { x = JSON.parse(line); } catch { continue; }
    const at = sourceTime(x?.at);
    if (!at || typeof x.step !== "string" || !/^[a-z][a-z-]{0,39}$/.test(x.step)) continue;
    if (attempt && typeof x.attempt === "string" && x.attempt && x.attempt !== attempt) continue;
    out.push({ step: x.step, at });
    if (out.length >= 500) break;
  }
  return out.length ? out : null;
}

/** Wartet ein Issue nur auf einen freien Platz: seit wann der Lauf (Phase, Modus) starten könnte, einmal je Phase und Modus */
export function markReady(cfg: Config, repo: string, n: number, phase: Phase, mode: Mode, now = new Date()) {
  const s = getState(cfg, repo, n);
  if (s.ready?.phase === phase && s.ready.mode === mode) return;
  setState(cfg, repo, n, { ...s, ready: { phase, mode, at: now.toISOString() } });
}

/** Sekunden je Schritt eines Bau-Laufs aus steps.jsonl (eine Zeile je `factory-report architecture|implementing|verifying`).
 *  Ein Schritt dauert bis zum nächsten bzw. bis `end` (Endmeldung oder Ende des Containers); wiederholte Schritte addieren sich. */
export function stepSeconds(text: string | null, end: number): Record<string, number> | null {
  const steps = (text ?? "").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((x) => x && typeof x.step === "string" && x.step && Number.isFinite(Date.parse(x.at)))
    .map((x) => ({ step: String(x.step), at: Date.parse(x.at) }));
  if (!steps.length) return null;
  const out: Record<string, number> = {};
  steps.forEach((s, i) => {
    const until = i + 1 < steps.length ? steps[i + 1].at : end;
    if (Number.isFinite(until) && until >= s.at) out[s.step] = (out[s.step] ?? 0) + Math.round((until - s.at) / 1000);
  });
  return out;
}

/** Startet einen Lauf. `files`: zusätzliche Dateien für /work (z. B. ci-failed.log), geschrieben nach dem Aufräumen.
 *  `opts.head`: Head-Commit des PRs beim Start einer Abnahme (#86: für diesen Commit gilt ihre Entscheidung). */
const launching = new Set<string>();
/** Attempts already reported as reattached: one log line per attempt and runner process, not one per tick */
const reattached = new Set<string>();

// Bind both the scheduled and operator paths to the same recovery point.
// A different pause, delivery or reservation invalidates the preparation.
function checkOwner(cfg: Config, repo: string, n: number, before: ReturnType<typeof getState>) {
  const owner = (s: typeof before) => JSON.stringify([s.restoreHold, s.active, s.delivery, s.resume, s.lastSession, s.retry]);
  if (owner(getState(cfg, repo, n)) !== owner(before))
    throw new RecoveryError({ action: "wait", code: "stale", reason: "The attempt owner changed." });
}

// A lost docker run response is ambiguous. Only the next successful Docker
// inventory can prove absence. Never replace a container by name.
export async function launch(...params: Parameters<typeof start>) {
  const [cfg, repo, issue] = params;
  const key = join(cfg.dataDir, containerName(repo, issue.number));
  const state = getState(cfg, repo, issue.number);
  const mode = params[4], manual = params[8]?.recovery;
  const session = state.resume?.sessionId ?? (mode === "resume" || mode === "retry" ? state.lastSession : undefined);
  const check = () => {
    const gate = legacyGate(cfg, repo, session, mode === "retry" ? "retry" : undefined);
    if (!gate.allowed) throw new RecoveryError({ action: "wait", code: "held", reason: "Runtime lacks per-call controls" });
    if (handoverHeld(cfg, repo, issue.number))
      throw new RecoveryError({ action: "wait", code: "held", reason: "Legacy cannot verify clearance for this issue." });
    if (stopRequested(cfg, repo, issue.number) || (manual && !requestCurrent(cfg, repo, issue.number, manual)))
      throw new RecoveryError({ action: "wait", code: "denied", reason: "Recovery stopped or no longer authorised." });
    return gate.would;
  };
  const would = check();
  if (state.delivery) throw new Error("Pending publication");
  if (launching.has(key) || state.active) throw new Error("Attempt already reserved");
  launching.add(key);
  try {
    if ((await listContainers()).some(c => c.name === containerName(repo, issue.number) || (c.repo === repo && c.issue === issue.number))) throw new Error("Container already exists");
    checkOwner(cfg, repo, issue.number, state);
    await checkedEffects(check, () => legacyEffects(cfg, repo, undefined, () => start(...params)));
    // One line per run that enforcePolicies would have held, to see the effect before switching it on
    if (would) log("policy:observed", { repo, issue: issue.number, phase: params[3], would });
  } finally { launching.delete(key); }
}

export const runningStage = (phase: Phase) => phase === "check" ? "checking" : phase === "build" ? "working" : "accepting";

export async function reconcile(cfg: Config, repo: string, issue: Issue, inventory: Container[]) {
  if (handoverHeld(cfg, repo, issue.number)) return true;
  const state = getState(cfg, repo, issue.number);
  const session = state.active?.sessionId ?? state.resume?.sessionId ?? (state.delivery ? state.lastSession : undefined);
  if (session && (state.active || state.delivery || stageOf(issue) !== "paused") && !legacyGate(cfg, repo, session).allowed) return true;
  if (state.delivery) {
    if (state.delivery.report) await settleReport(cfg, repo, issue.number);
    else await deliver(cfg, repo, issue, state);
    return true;
  }
  const ref = state.active;
  const name = containerName(repo, issue.number);
  if (!ref) {
    // A failed resume can leave its active label behind. Never let lostJob turn
    // the durable pause into a fresh retry with today's defaults.
    const r = state.resume;
    if (!r?.sessionId || stageOf(issue) !== runningStage(r.phase)) return false;
    const s = sessions(cfg).load(r.sessionId);
    if (s.status === "paused" && s.repo === repo && s.issue === issue.number && s.phase === r.phase &&
        !inventory.some(c => c.name === name || (c.repo === repo && c.issue === issue.number))) {
      await setStage(cfg, repo, issue, "paused", { attempt: r.attempt });
      await syncBoard(cfg, issue.url, "paused");
    }
    return true;
  }
  if (launching.has(join(cfg.dataDir, name))) return true;
  const owners = inventory.filter(c => c.name === name || (c.repo === repo && c.issue === issue.number));
  if (owners.length > 1) throw Error("Multiple containers for reserved issue");
  const c = owners[0];
  const store = sessions(cfg), s = store.load(ref.sessionId);
  if (s.repo !== repo || s.issue !== issue.number) throw new Error("Reservation mismatch");
  if (c) {
    if (c.name !== name || c.repo !== repo || c.issue !== issue.number || c.phase !== s.phase ||
        c.sessionId !== ref.sessionId || c.attempt !== ref.attempt) throw new Error("Container reservation mismatch");
    if (!c.running) return true; // finish failed earlier in this tick
    if (!reattached.has(ref.attempt)) {
      reattached.add(ref.attempt);
      log("session:recovery", { repo, issue: issue.number,
        ...inventoryDecision({ live: true, published: false, uncertain: false, checkpoint: false, stopped: false }) });
    }
    return false;
  }
  const last = store.attempts(s).at(-1);
  if (last && last.attempt !== ref.attempt && last.outcome === "running") throw Error("Mismatched running attempt");
  const lost: Container = { repo, issue: issue.number, phase: s.phase, name, sessionId: s.sessionId, attempt: ref.attempt,
    mode: s.originalMode, model: s.model, effort: s.effort === "default" ? undefined : s.effort, head: ref.head,
    running: false, exitCode: 137, startedAt: last?.startedAt ?? s.createdAt, finishedAt: new Date().toISOString() };
  let work: string | undefined;
  if (last?.attempt === ref.attempt && lstatSync(join(attemptDir(store, s, ref.attempt), "work"), { throwIfNoEntry: false }))
    work = containerWork(cfg, lost);
  const evidence = work && ["cli-version", "report-000001.json", "report-intent.json", "checkpoint.json", "status.json", "claude.jsonl"]
    .some(file => lstatSync(join(work!, file), { throwIfNoEntry: false }));
  if (ref.launchFailed && !evidence && !ref.stop) {
    // docker run failed and the inventory shows no container: the attempt never started, no work exists.
    await abandonLaunch(cfg, repo, issue.number, ref.attempt, "docker run failed");
    await endRunToken(cfg, name);
    return true;
  }
  if (work && evidence) {
    await finish(cfg, lost, undefined, { lost: issue }); // a recorded stop is read from the reservation
    return true;
  }
  if (last?.attempt === ref.attempt && last.outcome === "running") {
    // A launch can fail before its work mount exists.
    try { capture(store, s, true); } catch { log("checkpoint:unavailable", { sessionId: s.sessionId }); }
    store.finishAttempt(ref.sessionId, ref.attempt, "failed", new Date().toISOString());
  }
  render(store, store.update(s.sessionId, { status: "failed" }));
  await endRunToken(cfg, name);
  await deliver(cfg, repo, issue, { ...state, active: undefined, resume: undefined, lastSession: s.sessionId,
    delivery: { stage: "failed", marker: `failed:${s.phase}`, attempt: ref.attempt, text: texts(await projectLanguage(repo)).reservationLost } });
  return true;
}

/**
 * A start that provably produced no container (#108): nothing ran, so nothing is lost. A fresh session is closed as
 * failed. A continuation goes back to paused and stays resumable. Reconciliation restores the label if needed.
 * A retry with a model the operator chose keeps that choice for its one automatic restart (IssueState.retry).
 */
async function abandonLaunch(cfg: Config, repo: string, n: number, attempt: string, reason: string) {
  const state = getState(cfg, repo, n), ref = state.active;
  if (!ref || ref.attempt !== attempt) return;
  const store = sessions(cfg), s = store.load(ref.sessionId);
  const resumed = state.resume?.sessionId === ref.sessionId;
  const last = store.attempts(s).at(-1), recorded = last?.attempt === ref.attempt;
  if (recorded && last.outcome === "running") {
    store.finishAttempt(s.sessionId, ref.attempt, resumed ? "interrupted" : "failed", new Date().toISOString());
    atomic(join(attemptDir(store, s, ref.attempt), "facts.json"), JSON.stringify({ reason: LAUNCH_FAILED + redact(reason).slice(0, 300) }));
  }
  render(store, store.update(s.sessionId, { status: resumed ? "paused" : "failed" }));
  setState(cfg, repo, n, { ...state, active: undefined,
    ...(!resumed && ref.retryModel ? { retry: { model: ref.retryModel, phase: s.phase } } : {}),
    ...(resumed && recorded ? { resume: { ...state.resume!, attempt: ref.attempt } } : {}) });
  log("job:launch-abandoned", { repo, issue: n, sessionId: s.sessionId, attempt: ref.attempt, reason: redact(reason).slice(0, 300) });
}

/** First token of `claude --version` in an image, as the job entrypoint records it; "" when it cannot be read */
export async function imageCliVersion(image: string) {
  try {
    const out = await docker(["run", "--rm", "--network", "none", "--entrypoint", "claude", image, "--version"], undefined, 120_000);
    const v = out.split("\n")[0]?.trim().split(/\s+/)[0] ?? "";
    return /^[\w][\w.-]{0,99}$/.test(v) ? v : "";
  } catch { return ""; }
}

async function start(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string, files: Record<string, string> = {},
  opts: { head?: string; recovery?: RecoveryRequest; model?: string } = {}) {
  const name = containerName(repo, issue.number);
  // Token nur für dieses Repo und diese Phase (#76). Fortsetzung nach dem Limit: Rechte des unterbrochenen Modus.
  // Plattform-Spec entscheidet der Runner aus der Spec auf dem Standard-Branch, nicht der Agent.
  const before = getState(cfg, repo, issue.number);
  const language = await projectLanguage(repo);
  if (before.active) throw new Error("Attempt already reserved");
  if (before.restoreHold) throw new Error("Factory restore requires offline review");
  if (before.resume?.restored && !opts.recovery) throw new Error("Restored session requires an admin request");
  const paused = mode === "resume" ? before.resume : undefined;
  const store = sessions(cfg);
  const { revision, platform } = await specificationOf(cfg, repo, issue);
  const image = await imageFor(cfg, repo);
  const imageDigest = (await docker(["image", "inspect", image, "--format", "{{.Id}}"])).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(imageDigest)) throw new Error("Invalid job image ID");
  const identity = await reportProtocol(cfg, repo, imageDigest);
  const attempt = newAttempt(repo, issue.number, phase);
  // Everything that can fail without side effects runs before the reservation (#108)
  for (const f of Object.keys(files)) {
    if (!(phase === "accept" && ["verify.json", "verify.md"].includes(f)) && !(phase === "build" && f === "ci-failed.log"))
      throw new Error("Unexpected phase input");
  }
  if (phase === "accept") scenarioSource(cfg, repo, issue.number, revision);
  const manual = opts.recovery;
  const remote = await readRemote(repo, issue.number, !!manual);
  const guard = (current = remote, spec = revision) => {
    checkOwner(cfg, repo, issue.number, before);
    if (manual && (mode !== manual.action || phase !== manual.phase || spec !== revision ||
        (phase === "accept" && (current.pull?.headRefOid !== opts.head || current.pull?.url !== prUrl)) ||
        !checkRequest(cfg, repo, issue.number, manual, current, spec)))
      throw new RecoveryError({ action: "wait", code: "stale", reason: "The recovery request is no longer current." });
    const queued = pendingRecovery(cfg, repo, issue.number);
    if (manual && (queued?.sessionId !== manual.sessionId || queued.at !== manual.at))
      throw new RecoveryError({ action: "wait", code: "cancelled", reason: "The operator withdrew the request." });
    if (stopRequested(cfg, repo, issue.number) || recoveryHold(currentConfig(cfg), repo) || (!manual && queued))
      throw new RecoveryError({ action: "wait", code: "held", reason: "A hold, stop or operator request is pending." });
  };
  guard();
  if (manual && phase === "build") prUrl = remote.pull?.url;
  // Resume on the admin page confirms the account like "/factory resume" on the issue. checkBinding still compares it.
  const request = { revalidated: manual?.action === "resume" || humanCommentsSinceFactory(cfg, issue, repo).at(-1)?.body.trim() === "/factory resume",
    action: mode as "resume" | "retry", repo, issue: issue.number, phase, revision, imageDigest, head: opts.head };
  let decision = mode === "resume" || mode === "retry" ? recoveryDecision(store, before, request) : undefined;
  let imageCli: string | undefined;
  if (decision?.action === "blocked" && decision.code === "image_changed") {
    imageCli = await imageCliVersion(imageDigest);
    decision = recoveryDecision(store, before, { ...request, imageCli });
  }
  if (decision?.action === "blocked" || decision?.action === "wait") throw new RecoveryError(decision);
  const resume = decision?.action === "resume" ? decision : undefined;
  const initial = baseline(cfg, repo, remote);
  const tokenMode = resume?.session.originalMode ?? mode;
  const checkout = remote.branch ?? remote.defaultBranch?.target.oid;
  if (identity && (!remote.defaultBranch?.name || !checkout || !/^[a-f0-9]{40}$/.test(checkout) ||
      remote.ambiguous || remote.pull?.isCrossRepository || (prUrl && remote.pull?.url !== prUrl) ||
      (phase === "accept" && (!prUrl || !opts.head || opts.head !== remote.branch || opts.head !== remote.pull?.headRefOid))))
    throw Error("Cannot bind report to current checkout and PR");
  const reporting = identity ? { version: 1 as const, identity, mode: tokenMode, base: remote.defaultBranch!.name,
    checkout: checkout!, pr: remote.pull?.url } : undefined;
  const run = resume ? { model: resume.session.model, effort: resume.session.effort === "default" ? undefined : resume.session.effort }
    : runModel(cfg, phase, mode);
  const chosen = mode === "retry" ? manual?.model ?? opts.model : undefined;
  if (chosen) run.model = chosen;
  const prompt = buildPrompt(cfg, repo, issue, phase, tokenMode, prUrl, extra, language, !!resume);
  let session: Session;
  const github = await runGitHub(cfg, name, repo, { kind: "job", phase, mode: tokenMode, platform,
    session: resume?.session.sessionId, reservation: { issue: issue.number, attempt, operator: manual?.login } });
  let ran = false;
  try {
    const binding = runtimeBinding(cfg, repo, github);
    if (resume) {
      checkBinding(store.path(resume.session.sessionId), binding);
      await checkRemote(cfg, repo, phase, paused!, remote);
    }
    // A merge or new spec during CLI, authentication or CI checks invalidates the click.
    if (manual) {
      const fresh = await readRemote(repo, issue.number, true);
      guard(fresh, await revisionOf(cfg, repo, fresh.issue!));
    } else guard();
    if (decision) {
      const current = recoveryDecision(store, before, { ...request, imageCli });
      if (current.action === "blocked" || current.action === "wait") throw new RecoveryError(current);
      if (JSON.stringify(current) !== JSON.stringify(decision))
        throw new RecoveryError({ action: "wait", code: "stale", reason: "The checkpoint changed during recovery." });
    }
    if (resume) {
      checkBinding(store.path(resume.session.sessionId), runtimeBinding(currentConfig(cfg), repo, github));
      session = store.update(resume.session.sessionId, { status: "active" });
    } else {
      quarantine(cfg, repo, issue.number);
      session = store.create({ repo, issue: issue.number, phase, originalMode: mode as Session["originalMode"],
        role: roleFor(phase),
        driver: "claude-code", model: run.model, effort: run.effort ?? "default",
        ...(decision?.action === "retry" && decision.parentSessionId ? { parentSessionId: decision.parentSessionId } : {}),
      }, "# " + issue.title + "\n\n" + (issue.body ?? ""));
    }
    const sessionId = session.sessionId;
    if (github.app) bindRunSession(cfg, name, sessionId);
    setState(cfg, repo, issue.number, { ...before, platform, ready: undefined, resume: paused, recoveryBlocked: undefined, retry: undefined,
      active: { sessionId, attempt, revision, baseline: initial, head: opts.head, reporting, ...(chosen ? { retryModel: chosen } : {}) }, ...(phase === "check" ? { scenarios: undefined } : {}) });
    // A fresh retry replaces a paused session for good: stop it, so merge cleanup and backup lifetimes apply to it.
    // Its files stay inspectable.
    if (decision?.action === "retry" && decision.parentSessionId) {
      try {
        if (store.load(decision.parentSessionId).status === "paused") store.update(decision.parentSessionId, { status: "stopped" });
      } catch (e) { log("session:stop-error", { sessionId: decision.parentSessionId, error: String(e).slice(0, 300) }); }
    }
    if (!resume) atomic(join(store.path(sessionId), "runtime.sha256"), binding);
    session = store.recordAttempt(sessionId, { sessionId, schemaVersion: 1, attempt, continues: paused?.attempt,
      imageDigest, cliVersion: resume?.cliVersion ?? "unknown", ...(resume ? { nativeId: resume.nativeId } : {}), outcome: "running", startedAt: new Date().toISOString() }, prompt);
    render(store, session);
    const { work: dir, args } = mounts(cfg, session, revision);
    writeJobFile(join(dir, "prompt.md"), prompt);
    for (const [f, content] of Object.entries(files)) writeJobFile(join(dir, f), content);
    if (phase === "check" && !issue.comments.some((c) => isFactoryComment(c, cfg, repo) && c.body.includes(`${MARK}claimed`))) {
      await comment(repo, issue.number, "claimed", texts(language).claimed);
    }
    const status = runningStage(phase);
    const readyAt = before.ready?.phase === phase && before.ready.mode === mode ? sourceTime(before.ready.at) : null;

    const answers = ["answer", "change-request", "retry", "resume"].includes(mode) ? humanCommentsSinceFactory(cfg, issue, repo) : [];
    const answerAt = sourceTime(answers[answers.length - 1]?.createdAt);
    const head = shaOf(opts.head);
    const facts = [
      "--label", `sf.session=${sessionId}`, "-e", `FACTORY_SESSION=${sessionId}`,
      "--label", `sf.attempt=${attempt}`, "--label", `sf.origin=${paused?.phase ?? phase}`,
      ...(paused?.attempt && ATTEMPT_KEY.test(paused.attempt) ? ["--label", `sf.continues=${paused.attempt}`] : []),
      ...(paused?.mode && /^[a-z-]{1,40}$/.test(paused.mode) ? ["--label", `sf.origin-mode=${paused.mode}`] : []),
      ...(answerAt ? ["--label", `sf.answer-at=${answerAt}`] : []),
      "--label", `sf.ready-at=${readyAt ?? new Date().toISOString()}`, "--label", `sf.slot-wait=${readyAt ? 1 : 0}`,
      ...(head ? ["--label", `sf.head=${head}`] : []),
    ];
    await setStage(cfg, repo, issue, status, { attempt });
    await syncBoard(cfg, issue.url, status);

    const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
    requireLegacy(cfg, repo, sessionId);
    const owned = getState(cfg, repo, issue.number).active;
    if (owned?.sessionId !== sessionId || owned.attempt !== attempt || owned.stop || stopRequested(cfg, repo, issue.number))
      throw new RecoveryError({ action: "wait", code: "cancelled", reason: "The reservation was cancelled." });
    ran = true;
    await docker([
      "run", "-d", "--name", name,
      "--label", "software-factory=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issue.number}`, "--label", `sf.phase=${phase}`, "--label", `sf.mode=${mode}`,
      "--label", `sf.model=${run.model}`, ...(run.effort ? ["--label", `sf.effort=${run.effort}`] : []), ...facts,
      ...agentLimits(cfg),
      "-e", `REPO=${repo}`, "-e", `ISSUE=${issue.number}`, "-e", `BRANCH=factory/${issue.number}`,
      "-e", `MODEL=${run.model}`, ...(run.effort ? ["-e", `EFFORT=${run.effort}`] : []),
      "-e", `WORKFLOW=${cfg.workflow}`, "-e", `PHASE=${phase}`, "-e", `FACTORY_LANGUAGE=${language}`, "-e", `ATTEMPT=${attempt}`,
      ...(reporting ? ["-e", "FACTORY_REPORT_PROTOCOL=1", "-e", `MODE=${tokenMode}`] : []),
      ...(resume ? ["-e", "RESUME=1", "-e", `RESUME_NATIVE=${resume.nativeId}`, "-e", `RESUME_CLI=${resume.cliVersion}`,
        "-e", `RESUME_WORKSPACE=${resume.fingerprint}`] : []),
      ...(phase === "accept" && head ? ["-e", `ACCEPT_HEAD=${head}`] : []),
      // GitHub: im App-Modus Token als Datei (#76), sonst GH_TOKEN. Werte kommen aus der Umgebung, nicht aus der Kommandozeile.
      ...github.args, ...(github.app && !canPush(github.permissions!) ? ["-e", "FACTORY_SCREENSHOT_UPLOAD=runner"] : []),
      "-e", authVar,
      ...args, imageDigest,
    ], github.env);
  } catch (e) {
    if (!ran) {
      // No docker run: provably no container. Roll back so a transient error does not fail the issue.
      await abandonLaunch(cfg, repo, issue.number, attempt, String(e))
        .catch((x) => log("job:abandon-error", { repo, issue: issue.number, error: String(x).slice(0, 300) }));
      await endRunToken(cfg, name).catch(() => {});
    } else {
      // The response of docker run is ambiguous; reconcile decides after the next inventory.
      const st = getState(cfg, repo, issue.number);
      if (st.active?.attempt === attempt) setState(cfg, repo, issue.number, { ...st, active: { ...st.active, launchFailed: true } });
    }
    throw e;
  }
  log("job:started", { execution: "legacy", repo, issue: issue.number, phase, mode, container: name, model: run.model, effort: run.effort ?? null, attempt });
}

/**
 * Wertet einen beendeten Container aus und räumt ihn weg. `reason` = Grund, warum der Runner ihn beendet hat.
 * `stopped`: Der Runner hat den Lauf abgebrochen, weil er überholt ist (z. B. Abnahme bei rotem CI-Gate): nur
 * festhalten (runs/, metrics.jsonl mit Ergebnis "stopped"), Status und Kommentare setzt der Aufrufer.
 */
export async function finish(cfg: Config, c: Container, reason?: string, opts: { stopped?: boolean; lost?: Issue } = {}) {
  const session = c.sessionId ?? getState(cfg, c.repo, c.issue).active?.sessionId;
  return legacyEffects(cfg, c.repo, session, () => finishLegacy(cfg, c, reason, opts));
}

async function finishLegacy(cfg: Config, c: Container, reason: string | undefined, opts: { stopped?: boolean; lost?: Issue }) {
  const dir = containerWork(cfg, c);
  const reservation = getState(cfg, c.repo, c.issue).active;
  if (c.sessionId && (reservation?.sessionId !== c.sessionId || reservation.attempt !== c.attempt)) {
    if (!reservation && getState(cfg, c.repo, c.issue).lastSession === c.sessionId) {
      await docker(["rm", c.name]);
      return;
    }
    throw new Error("Unexpected session completion");
  }
  const originalMode = c.sessionId ? sessions(cfg).load(c.sessionId).originalMode : c.originMode ?? c.mode;
  const reporting = reservation?.reporting;
  if (reporting && (reporting.mode !== originalMode || reporting.identity !== reportIdentity(cfg, c.repo)))
    throw Error("Report identity or original mode changed");
  let fingerprint: string | undefined, own: string[] = [];
  // Der Lauf ist vorbei: seine Tokens widerrufen (#76), abgelehnte Aufrufe einmal melden, Screenshots einer lesenden Phase hochladen
  await endRunToken(cfg, c.name).catch((e) => log("github:revoke-error", { container: c.name, error: String(e).slice(0, 200) }));
  logRefusals(dir, { repo: c.repo, issue: c.issue, phase: c.phase, mode: originalMode });
  if (!reporting && !opts.lost) await uploadScreenshots(c.repo, c.issue, dir).catch((e) => log("screenshot:error", { repo: c.repo, issue: c.issue, error: redact(String(e)).slice(0, 300) }));
  let events: ReportEvent[] = [], invalid: string | undefined;
  if (reporting && !opts.stopped && !reason) {
    try { events = reportEvents(dir, c, reservation!); }
    catch (e) {
      if (!(e instanceof InvalidReport)) throw e;
      invalid = e.field;
      log("job:invalid-report", { repo: c.repo, issue: c.issue, attempt: c.attempt, field: e.field });
    }
  }
  const event = events.at(-1);
  // status.json and report-intent.json are compatibility mirrors, never a fallback for v1.
  let status: Partial<Intent> = reporting ? event ?? {} : readJobJson(join(dir, "status.json")) ?? {};
  const view = async (): Promise<Issue> => opts.lost ?? JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo,
    "--json", "number,title,body,url,labels,comments"]));
  if (reservation?.stop && !reason) reason = texts(await projectLanguage(c.repo)).stoppedBy("?");
  const intentFile = join(dir, "report-intent.json");
  // Before report-sending exists no comment has left the container: only the label may have changed, nothing is published
  const intended = !reporting && c.sessionId && lstatSync(intentFile, { throwIfNoEntry: false }) &&
    lstatSync(join(dir, "report-sending"), { throwIfNoEntry: false });
  const crashed = !!opts.lost || c.exitCode === 137 || c.exitCode === 143;
  let confirmed = false, uncertain = false;
  // An ordinary successful terminal report follows the existing validation
  // path (including re-verification when someone pushed after the build).
  const intent = intended ? readJobJson(intentFile) : undefined;
  const incomplete = intended && (!intent || status.attempt !== c.attempt || !status.status ||
    status.status !== intent.status || status.at !== intent.at || c.exitCode !== 0);
  if (!reporting && c.sessionId && !reason && !opts.stopped && (incomplete || (crashed && terminal(c.phase, originalMode, status.status)))) {
    const report = intended ? intent : status;
    const issue = await view();
    const remote = await readRemote(c.repo, c.issue);
    confirmed = !!report && reservation?.revision === await revisionOf(cfg, c.repo, issue) &&
      published(cfg, c, issue, remote, report, readJobJson(join(dir, "verify.json"))?.sha);
    if (confirmed) status = report;
    else uncertain = true;
  }
  let result: any = {};
  const tail = readJobFile(join(dir, "claude.jsonl"), 500_000) ?? "";
  try { result = JSON.parse(tail.trim().split("\n").pop() ?? ""); } catch {}

  const language = await projectLanguage(c.repo);
  const t = texts(language);
  let problem = reason ?? null;
  if (!problem && !terminal(c.phase, originalMode, status.status)) problem = invalid ? t.invalidReport(invalid) : t.noResult;
  if (!problem && !confirmed && (c.exitCode !== 0 || result.is_error)) problem = t.cliError(c.exitCode);
  if (uncertain) problem = t.recoveryReasons.uncertain_write;
  // Auch nach dem Update gilt: Checks grün auf genau dem gepushten Stand, keine Merge-Commits, Spec unverändert.
  // Haben andere seit der Prüfung auf den Branch gepusht: kein Fehlschlag, sondern ein kurzer Lauf, der erneut prüft.
  let reverify: BranchCommit[] | null = null;
  // Bauprüfung als Fakt (#86): Ergebnis, der geprüfte volle SHA aus verify.json, Zeitpunkt der Bestätigung
  let buildCheck: { result: "passed" | "failed" | "reverify"; sha: string | null; at: string } | null = null;
  // GitHub, when a human gave the issue another status during the run. That decision wins, whatever else has changed.
  let overruled: Remote | undefined;
  if (event && !problem && !opts.stopped) {
    const remote = await reportRemote(c.repo, c.issue);
    if (takenOver(remote, runningStage(c.phase))) overruled = remote;
  }
  if (!overruled && !problem && c.phase === "build" && (status.status === "accepting" || status.status === "review")) {
    let url = status.pr;
    if (event) {
      try { url = reportPull(cfg, c, reservation!, event, await reportRemote(c.repo, c.issue)); }
      catch (e) {
        if (!(e instanceof StaleReport)) throw e;
        problem = t.pullChanged;
      }
    }
    const check = problem ?? (event && event.sha !== readJobJson(join(dir, "verify.json"))?.sha ? t.noVerify
      : await checkBuild(c.repo, c.issue, dir, t, url, !!reporting));
    if (check && typeof check === "object") reverify = check.reverify;
    else problem = check;
    buildCheck = { result: reverify ? "reverify" : problem ? "failed" : "passed", sha: shaOf(readJobJson(join(dir, "verify.json"))?.sha), at: new Date().toISOString() };
  }
  let delivery: Awaited<ReturnType<typeof prepareReport>> | undefined;
  // GitHub moved on during the run: where the issue goes instead of the reported outcome
  let moved: { stage: string; marker: string; text: string } | undefined;
  let failedPhase = c.phase;
  if (event && !problem && !opts.stopped && !reverify && !overruled) {
    try {
      delivery = await prepareReport(cfg, c, reservation!, event, language, await reportRemote(c.repo, c.issue));
      if (c.phase !== "build") await uploadScreenshots(c.repo, c.issue, dir, true);
      if (delivery.marker === "update:accept") status = { ...status, status: "working", update: true };
    } catch (e) {
      if (e instanceof InvalidReport) problem = t.invalidReport(e.field);
      else if (!(e instanceof StaleReport)) throw e; // GitHub unavailable: keep the reservation and retry.
      else if (e.why === "status") overruled = e.remote; // in the moment since the look above
      else if (e.why === "task") problem = t.taskChanged;
      else if (e.why === "pull") problem = t.pullChanged;
      else if (c.phase !== "accept") throw e; // pushed after the build check above: the next pass checks the new commits
      else {
        const next = await acceptMoved(cfg, c.repo, e.remote.issue!, e.remote.pull!);
        if ("problem" in next) { problem = next.problem; failedPhase = next.phase; }
        else moved = next;
      }
      if (!overruled) log("job:report-refused", { repo: c.repo, issue: c.issue, attempt: c.attempt,
        ...(e instanceof StaleReport ? { why: e.why } : { field: (e as InvalidReport).field }) });
    }
  }
  if (overruled) {
    log("job:report-refused", { repo: c.repo, issue: c.issue, attempt: c.attempt, why: "status" });
    opts = { ...opts, stopped: true };
  }
  const ended = !problem && !opts.stopped;
  const errTail = redact(readJobFile(join(dir, "claude.err"), 1500) ?? "");
  // Vom Nutzungslimit unterbrochen (nicht vom Runner beendet): später mit demselben Arbeitsstand fortsetzen
  const state = getState(cfg, c.repo, c.issue);
  const message = (typeof result.result === "string" ? result.result : "") + "\n" + errTail;
  const interrupted = !ended && !reason && !opts.stopped && !confirmed;
  const limit = interrupted && !uncertain ? limitResumeAt(message) : null;
  const resumeCount = (state.resume?.count ?? 0) + 1;
  const cause = !interrupted ? undefined : uncertain ? "uncertain_write" : limit ? "limit" :
    // Only a failed CLI run counts: a normal answer may mention "HTTP 500" of the project's own code
    c.sessionId ? (c.exitCode !== 0 || result.is_error ? providerFailure(message) : undefined) ?? (crashed ? "lost" : undefined) : undefined;
  const manual = cause === "model_unavailable" || cause === "credentials" || cause === "uncertain_write";
  const resumeAt = limit ?? (manual ? new Date() : cause ? retryAt(resumeCount) : null);
  const pause = !!resumeAt && resumeCount <= MAX_RESUMES;
  if (cause && !pause) problem = t.limitExhausted(limit ? MAX_RESUMES : 3);
  // Abnahme bestanden, aber erst noch ein Update des Branches (Status working): zählt als bestanden, nicht als Rückgabe
  const metricStatus = opts.stopped ? "stopped" : ended
    ? (reverify || moved ? "reverify" : status.status === "review" && status.unresolved ? "unresolved" : c.phase === "accept" && status.update ? "review" : status.status)
    : pause ? "paused" : "failed";

  // Tatsächlich genutzt (Labels des Containers); Läufe von vor #61 haben keine, dann das Modell der Config
  const model = c.model ?? cfg.model;
  const effort = c.effort ?? null;
  const attempt = c.attempt ?? legacyAttempt(c);
  log("job:finished", {
    repo: c.repo, issue: c.issue, phase: c.phase, exitCode: c.exitCode, status: metricStatus, problem, model, effort,
    minutes: result.duration_ms ? Math.round(result.duration_ms / 60000) : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null,
  });
  // Bricht der Job vor Claude ab (Klonen, Checkout …), steht der Grund nur im Log des Containers
  const containerLog = opts.lost ? "" : redact((await docker(["logs", "--tail", "40", c.name]).catch(() => "")).slice(-1500));
  // Zeit je Schritt eines Bau-Laufs (#59): bis zur Endmeldung, sonst bis zum Ende des Containers
  const stepInput = reporting ? events.filter(e => e.step).map(({ step, at, attempt }) => JSON.stringify({ step, at, attempt })).join("\n")
    : readJobFile(join(dir, "steps.jsonl"), 100_000);
  const steps = c.phase === "build"
    ? stepSeconds(stepInput, Number.isFinite(Date.parse(status.at ?? "")) ? Date.parse(status.at!) : Date.parse(c.finishedAt))
    : null;
  // Fakten des Versuchs (#86), gleich in runs/ und metrics.jsonl: Sie überstehen das Aufräumen des Job-Ordners bei done.
  // Abnahme: die Entscheidung für den Head beim Start (sonst den SHA aus verify.json, auch die übernommene Kopie des Baus).
  const decision = c.phase === "accept" && ended && !moved
    ? (status.status === "review" ? (status.unresolved ? "unresolved" : "passed") : status.status === "working" ? (status.update ? "passed" : "rework") : null)
    : null;
  const stepChanges = stepLog(stepInput, attempt);
  const facts = redactDeep({
    ...(c.sessionId ? { sessionId: c.sessionId } : {}),
    attempt, origin: c.origin ?? c.phase, ...(c.continues ? { continues: c.continues } : {}), ...(c.originMode ? { originMode: c.originMode } : {}),
    startedAt: sourceTime(c.startedAt), endedAt: sourceTime(c.finishedAt), reportedAt: sourceTime(status.at),
    ...(c.answerAt ? { answerAt: c.answerAt } : {}), ...(c.readyAt ? { readyAt: c.readyAt } : {}), ...(c.slotWait !== undefined ? { slotWait: c.slotWait } : {}),
    ...(stepChanges ? { stepLog: stepChanges } : {}), ...(buildCheck ? { buildCheck } : {}),
    ...(decision ? { acceptance: { decision, sha: c.head ?? shaOf(readJobJson(join(dir, "verify.json"))?.sha), at: new Date().toISOString() } } : {}),
  });
  // Kurze Zusammenfassung des Laufs dauerhaft festhalten: Grundlage für den Verbesserungs-Lauf und das Board.
  // Die strukturierten Felder (#46) geprüft oben, status.json als `reported`, beides ohne Zugangsdaten.
  try {
    const runsDir = join(cfg.dataDir, "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}__${c.repo.replace("/", "__")}__${c.issue}__${c.phase}.json`), JSON.stringify({
      repo: c.repo, issue: c.issue, phase: c.phase, mode: originalMode, model, effort, exitCode: c.exitCode,
      status: metricStatus, problem, ...reportData(status), reported: redactDeep(reporting ? { ...status, body: undefined } : status),
      result: typeof result.result === "string" ? redact(result.result.slice(0, 4000)) : null,
      turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, ...(steps ? { steps } : {}), errTail, containerLog, ...facts,
    }, null, 2));
  } catch (e) { log("runs:error", { error: String(e) }); }
  // Dauerhaft festhalten, auch nach dem Aufräumen: Grundlage für factory-stats
  const seconds = Math.max(0, Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000));
  appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({
    t: new Date().toISOString(), repo: c.repo, issue: c.issue, phase: c.phase, mode: originalMode,
    status: metricStatus, exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? seconds : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, model, effort, ...(steps ? { steps } : {}), ...facts,
  }) + "\n");

  if (c.sessionId && reservation) {
    const store = sessions(cfg), s = store.load(c.sessionId);
    const outcome = opts.stopped || reservation.stop ? "stopped" : pause ? "interrupted" : ended && status.status !== "failed" ? "completed" : "failed";
    const last = store.attempts(s).at(-1)!;
    capture(store, s, true);
    const record = attemptDir(store, s, attempt);
    let observed = readJobJson(join(record, "workspace.json"));
    if (crashed && !observed?.fingerprint) observed = readJobJson(join(record, "checkpoint.json"));
    fingerprint = observed?.fingerprint;
    own = [observed?.head, observed?.pushed].filter(x => typeof x === "string");
    if (crashed || confirmed || uncertain) {
      const decision = inventoryDecision({ live: false, stopped: !!opts.stopped || !!reason, published: confirmed && ended,
        uncertain: uncertain || (confirmed && !ended), checkpoint: !!fingerprint });
      log("session:recovery", { repo: c.repo, issue: c.issue, attempt, ...decision });
    }
    const cli = readJobFile(join(dir, "cli-version"), 128)?.trim();
    const native = readJobFile(join(dir, "native-id"), 128)?.trim();
    if (last.outcome === "running") store.finishAttempt(s.sessionId, attempt, outcome, new Date().toISOString(), {
      ...(cli && /^[\w][\w.-]{0,99}$/.test(cli) ? { cliVersion: cli } : {}),
      ...(native && /^[\w-]{1,100}$/.test(native) ? { nativeId: native } : {}),
    });
    const exitReason = pause ? cause : opts.stopped || reservation.stop ? "stopped" : "exit " + c.exitCode;
    const pr = typeof status.pr === "string" && status.pr.startsWith("https://github.com/" + c.repo + "/pull/") &&
      /\/pull\/\d+$/.test(status.pr) ? status.pr : undefined;
    atomic(join(attemptDir(store, s, attempt), "facts.json"), JSON.stringify({ reason: exitReason, buildCheck, pr }));
    const head = buildCheck?.sha ?? c.head;
    const done = store.update(s.sessionId, { status: outcome === "interrupted" ? "paused" : outcome,
      branch: "factory/" + c.issue, ...(head && /^[0-9a-f]{40}$/.test(head) ? { headSha: head } : {}) });
    if (buildCheck?.result === "passed" && head && saveVerification(store, done, dir, head))
      state.verification = s.sessionId;
    if (c.phase === "check" && outcome === "completed" && ["approved", "waiting"].includes(status.status ?? ""))
      state.scenarios = { sessionId: s.sessionId, revision: reservation.revision };
    render(store, done);
    state.lastSession = s.sessionId;
    delete state.active;
  }
  // Release the reservation together with the next durable state or publication intent.
  const publish = async (stage: string, marker: string, text: string) => {
    const issue = await view();
    if (c.sessionId && reservation) return deliver(cfg, c.repo, issue, { ...state, delivery: { stage, marker, text, attempt } });
    await setStage(cfg, c.repo, issue, stage, { attempt });
    await syncBoard(cfg, issue.url, stage);
    await comment(c.repo, c.issue, marker, text);
  };
  if (opts.stopped) {
    if (c.sessionId) setState(cfg, c.repo, c.issue, keptState(state));
    // Überholt: Status und Kommentar setzt der Aufrufer
    if (overruled) await noteOverruled(c.repo, c.issue, overruled, event!.stage, event!.summary);
  } else if (ended && moved) {
    delete state.resume;
    delete state.reportGate;
    await publish(moved.stage, moved.marker, moved.text);
  } else if (ended && delivery) {
    // Release the attempt, save the verification/CI binding and queue both comments atomically.
    // A retry after this write only delivers, never finishes or counts the attempt a second time.
    const next = keptState(state);
    if (buildCheck?.result === "passed" && buildCheck.sha) next.ci = { sha: buildCheck.sha, since: buildCheck.at };
    if (delivery.report?.target && ["accepting:build", "updated:build", "passed:accept", "unresolved:accept"].includes(delivery.marker))
      next.reportGate = { ...delivery.report.target, marker: delivery.marker, key: delivery.report.key };
    setState(cfg, c.repo, c.issue, { ...next, delivery });
    await settleReport(cfg, c.repo, c.issue);
  } else if (ended) {
    // Für welchen Stand des Standard-Branches der PR schon aktualisiert wurde, bleibt (sonst entstünde eine Schleife),
    // ebenso das CI-Gate des Head-Commits und die Art der Spec
    if (!reverify) setState(cfg, c.repo, c.issue, keptState(state));
    // Gebaut und geprüft: ab jetzt wartet der Runner auf die Checks genau dieses Commits (#59)
    const verified = c.phase === "build" && !reverify && (status.status === "accepting" || status.status === "review")
      ? readJobJson(join(dir, "verify.json")) : null;
    if (verified?.sha) {
      startGate(cfg, c.repo, c.issue, String(verified.sha), Number.isFinite(Date.parse(verified.at)) ? verified.at : undefined);
      // Für die Abnahme desselben Commits aufheben (#60)
      if (!c.sessionId) try {
        writeJobFile(join(dir, BUILD_VERIFY.json), readJobFile(join(dir, "verify.json"), 200_000) ?? "");
        writeJobFile(join(dir, BUILD_VERIFY.md), readJobFile(join(dir, "verify.md"), 200_000) ?? "");
      } catch (e) { log("verify:copy-error", { repo: c.repo, issue: c.issue, error: String(e) }); }
    }
    if (reverify) {
      // Statt Abnahme: erst ein Lauf, der rebased und erneut prüft (Modus reverify, über den Marker beim nächsten Durchlauf)
      delete state.resume;
      await publish("working", "reverify:build", t.reverifying(reverify.map((x) => `\`${x.sha}\` ${x.subject} (${x.author})`)));
      log("build:reverify", { repo: c.repo, issue: c.issue, commits: reverify.map((x) => x.sha) });
    }
  } else if (pause && resumeAt) {
    if (limit) setLimitUntil(cfg, resumeAt);
    state.resume = { at: resumeAt.toISOString(), phase: c.phase, count: resumeCount, cause, baseline: reservation?.baseline, own,
      model, ...(effort ? { effort } : {}), attempt, mode: originalMode, fingerprint, head: c.head, sessionId: c.sessionId, revision: reservation?.revision };
    if (!c.sessionId) setState(cfg, c.repo, c.issue, state);
    const when = resumeAt.toISOString().replace("T", " ").slice(0, 16) + " UTC";
    await publish("paused", `paused:${c.phase}`, limit ? t.paused(when, resumeCount, MAX_RESUMES) :
      manual ? t.recoveryReasons[cause!] : t.interrupted(when, resumeCount));
  } else {
    // The issue is visible to subsequent phases. Check and acceptance logs are private.
    let detail = typeof result.result === "string" ? result.result.slice(-1500) : "";
    if (!detail) detail = errTail.slice(-800);
    if (!detail) detail = containerLog.slice(-800);
    if (c.phase !== "build" || reporting) detail = "";
    detail = redact(detail).replace(/```/g, "'''").trim();
    delete state.resume;
    if (!c.sessionId) setState(cfg, c.repo, c.issue, state);
    await publish("failed", `failed:${failedPhase}`, t.failed(problem ?? "", detail));
  }
  if (!opts.lost) await docker(["rm", c.name]).catch(() => {});
}
