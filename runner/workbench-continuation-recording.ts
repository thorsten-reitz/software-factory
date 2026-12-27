// Isolated OFF recording. Exercise the real retained session and protected
// execution stores without running a native client, a Git process or a model.
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { inspectHistory } from "./action-history.ts";
import { itemId } from "./action-reviews.ts";
import { recordingAgent } from "./agent-calls.ts";
import { owns, registration, registerSession, sessionKey } from "./agent-limits.ts";
import { regular } from "./archive-files.ts";
import { loadRun, runKey, sessionReadable, viewRun } from "./execution-scope.ts";
import type { ExecutionSpec } from "./execution-runner.ts";
import type { IssueState } from "./issues.ts";
import { checkBinding, recoveryDecision } from "./recovery.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { guide } from "./security-source-fixture.ts";
import { capture } from "./session-history.ts";
import { attemptDir, checkedDir } from "./session-work.ts";
import { atomic, sessionMetadata, SessionStore, type Session } from "./sessions.ts";
import { recordingPlan } from "./workbench-recording.ts";

const settings = { driver: "claude-code", provider: "example-assistant", model: "example-model", effort: "default" };
const options = [settings, { ...settings, model: "review-model" }];
const imageDigest = "sha256:" + "a".repeat(64), cliVersion = "1.0";
const now = () => new Date().toISOString();
const note = "I inspected the road guide. Connectivity checks are still pending.";
const release = { name: "guides/road-network.md", revision: "1" };
const read = (file: string) => regular(file, 4096).data.toString("utf8");
function requireState(condition: unknown): asserts condition {
  if (!condition) throw Error("Recording unavailable");
}

function start(store: SessionStore, s: Session, attempt: string, prompt: string) {
  return store.recordAttempt(s.sessionId, {
    schemaVersion: 1, sessionId: s.sessionId, attempt, continues: s.attempts.at(-1),
    outcome: "running", startedAt: now(), imageDigest, cliVersion,
  }, prompt);
}

export async function continuationRecording(t?: TestContext) {
  const f = await recordingPlan(t);
  const { cfg, source, target, documents, host, spec, key, runner, records } = f;
  const { project, repo, issue, sourceRevision } = records[0].record;
  const owner = "owner", identity = { repo, issue, role: "builder", phase: "build" as const };
  const store = new SessionStore(cfg.dataDir);
  const first = store.create({ ...identity, originalMode: "new", driver: settings.driver,
    model: settings.model, effort: settings.effort }, "OFF_PRIVATE_TASK");
  const id = first.sessionId, root = store.path(id);
  const attempt = "off-first", nativeId = "off-native-1";
  const started = start(store, first, attempt, "OFF_PRIVATE_PROMPT");
  const dir = attemptDir(store, started, attempt), work = join(dir, "work");
  const workspace = join(root, "workspace"), worktree = join(workspace, "roads.md");
  const head = "a".repeat(40), branch = "factory/" + issue;
  // The recording checkout consists of exactly one file and a branch marker.
  // Hash both and the directory listings on each eligibility check.
  function snapshot() {
    const git = checkedDir(join(checkedDir(workspace), ".git"));
    return fingerprint([readdirSync(workspace).sort(), readdirSync(git).sort(), read(join(git, "HEAD")), read(worktree)]);
  }
  mkdirSync(join(workspace, ".git"), { recursive: true });
  atomic(join(workspace, ".git", "HEAD"), "ref: refs/heads/" + branch);
  atomic(worktree, "OFF_PRIVATE_WORKTREE");
  mkdirSync(join(root, "native", "off"), { recursive: true });
  atomic(join(root, "native", ".factory-current"), nativeId);
  atomic(join(root, "native", "off", nativeId + ".jsonl"), '"OFF_PRIVATE_TRANSCRIPT"\n');
  const runtime = fingerprint([settings, cfg.workflow, owner, f.revision]);
  atomic(join(root, "runtime.sha256"), runtime);
  const git = { fingerprint: snapshot(), head, dirty: false };
  const at = now(), checkpoint = join(dir, "checkpoint.json");
  mkdirSync(work);
  atomic(join(work, "checkpoint.json"), JSON.stringify({ attempt, at, git, text: note }));
  atomic(join(work, "workspace.json"), JSON.stringify({ attempt, at, git }));
  capture(store, started, true);

  // Seed a completed guide read and one unclaimed model operation. Reuse the
  // first effect on both paths. The tool in the #207 demo is not part of this plan.
  registerSession(cfg, { session: id, repo, issue, owner });
  spec.steps.splice(1, 1);
  spec.checkpoint = fingerprint([id, at, git, runtime]);
  spec.head = head;
  for (const row of records) Object.assign(row.record, { session: id, attempt });
  requireState(runner.queue(key) && (await runner.dispatch(key)).last?.operation === "source-read");
  store.finishAttempt(id, attempt, "interrupted", now(), { nativeId });
  const original = store.update(id, { status: "paused", branch, headSha: head });
  const interrupted = store.attempts(original)[0];
  const inputs = () => fingerprint([host.work(key), spec.steps.map(s => host.lookup(s.key))]);
  const expected = inputs();
  const state: IssueState = { lastSession: id, resume: { sessionId: id, at, count: 1, attempt, phase: "build",
    mode: "new", model: settings.model, effort: settings.effort, fingerprint: git.fingerprint, revision: sourceRevision } };
  const request = { repo, issue, phase: original.phase, revision: sourceRevision, imageDigest };

  // Independent, pre-reviewed recording inputs for each signed model. No
  // handover means the receiver sees only the task from the current issue.
  const title = source.title;
  const task = documents.attach("issue-42-task", title, documents.live.get("road-guide")!.handling);
  const variants = options.flatMap(({ model }) => [guide, title].map(text => {
    const facts = structuredClone(records[2]);
    facts.root = text === guide ? facts.root : task;
    facts.record.model = model;
    facts.record.payload = Buffer.from(text);
    facts.record.request = "inspect-" + model + "-" + facts.root.id;
    facts.evidence[0].inputs = { ...facts.evidence[0].inputs, model, payloadDigest: digest(text) };
    facts.limits[0].models = [settings.provider + "/" + model];
    return facts;
  }));
  const catalogue = [records[0], ...variants];
  // A service's permission to read a payload does not release it to the
  // author. Repeat the reader check under the destination claim as well.
  const visible = () => catalogue.every(row => host.visible(owner, row.root));
  const lookup = (k: string) => {
    const facts = catalogue.find(row => row.record.request === k);
    requireState(facts);
    return structuredClone(facts);
  };
  function assess() {
    const bases: string[] = [];
    const agent = recordingAgent({ ...host, lookup, execution: {
      check(_, __, ___, basis, approval) { bases.push(basis); return !approval; },
      claim: () => false, recorded: async () => { throw Error("Inspection only"); },
    } }, catalogue.map(({ record }, i) => ({ key: record.request, route: i ? "model" : "source" })));
    return agent.ready ? fingerprint(bases) : undefined;
  }

  const alias = (session: string) => fingerprint([owner, f.revision, project, source.sourceId, session]);
  function retained() {
    const member = workspacePrincipal(cfg, owner);
    requireState(member?.revision === f.revision);
    const metadata = sessionMetadata(cfg.dataDir);
    const scan = metadata.scan((name, n) => name === repo && n === issue);
    requireState(!scan.incomplete);
    return scan.sessions.filter(s => {
      if (s.sessionId !== id && s.parentSessionId !== id) return false;
      const grant = registration(cfg, sessionKey(s.sessionId));
      return grant && owns(cfg, grant, owner, f.revision) &&
        sessionReadable(cfg, s, project, member.memberships.map(m => m.id));
    }).sort((a, b) => Number(!!a.parentSessionId) - Number(!!b.parentSessionId))
      .map(s => ({ s, attempts: metadata.attempts(s) }));
  }

  const historyForIssue = () => inspectHistory(cfg, itemId(records[0].record));
  function result(token: string, rows = retained(), history = historyForIssue()) {
    const run = loadRun(cfg, runKey(token));
    if (!run || run.previous !== runKey(key) || run.attempt !== fingerprint(token) ||
        viewRun(cfg, run).status !== "confirmed") return false;
    const step = run.steps[1];
    if (history.status !== "verified" || !history.rows.some(r => r.kind === "observed" && r.operation === "model" &&
        r.attempt === run.attempt && r.request === step.request && r.run === run.id && r.effect === step.effect)) return false;
    return rows.some(({ s, attempts }) => run.session === sessionKey(s.sessionId) &&
      s.status === "completed" && attempts.some(a => a.attempt === token && a.outcome === "completed"));
  }

  function checkpointState(): { state: "current" | "missing" | "stale" | "corrupt"; at?: string } {
    try {
      const saved = JSON.parse(read(checkpoint));
      return saved?.at === at && saved?.head === head && saved?.fingerprint === git.fingerprint &&
        read(join(dir, "handover.md")) === note ? { state: "current", at } : { state: "stale" };
    } catch (e) { return { state: (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "corrupt" }; }
  }
  const unchanged = () => snapshot() === git.fingerprint &&
    fingerprint(JSON.parse(read(join(dir, "workspace.json")))) === fingerprint(git);
  function inspect() {
    const rows = retained();
    requireState(rows[0]?.s.sessionId === id);
    const sessions = rows.map(({ s, attempts }) => ({
      id: alias(s.sessionId), ...(s.parentSessionId === id && { retryOf: alias(id) }),
      phase: s.phase, status: s.status, settings: { ...(options.find(o => o.model === s.model) ?? settings) },
      attempts: attempts.map(({ outcome, startedAt, endedAt }, index) => ({ sequence: index + 1, outcome, startedAt, endedAt })),
    }));
    const reasons: string[] = [];
    const live = documents.live.get("road-guide");
    if (!target.current() || source.title !== title || live?.revision !== release.revision) reasons.push("source");
    if (!visible() || !live?.access || !records[0].resourceAccess || !records[2].resourceAccess) reasons.push("permission");
    const current = inputs();
    if (current !== expected && !reasons.length) reasons.push("settings");
    const basis = assess();
    if (!basis && !reasons.length) reasons.push("policy");
    const last = rows.at(-1)!.attempts.at(-1)?.attempt;
    const history = historyForIssue();
    const completed = !!last && last !== attempt && result(last, rows, history);
    const status = runner.status(key);
    if (!completed && (status.status !== "queued" || status.last?.operation !== "source-read")) reasons.push("outstanding");
    if (history.status !== "verified") reasons.push("unavailable");
    const cp = checkpointState();
    if (cp.state !== "current") reasons.push("checkpoint");
    let clean = false;
    try { clean = unchanged(); } catch { /* A missing checkout cannot be used to resume. */ }
    if (!clean) reasons.push("worktree");
    if (!completed) {
      const check = recoveryDecision(store, state, { ...request, action: "resume" });
      if (check.action !== "resume" || check.fingerprint !== git.fingerprint ||
          fingerprint(rows[0].s) !== fingerprint(original) ||
          fingerprint(rows[0].attempts[0]) !== fingerprint(interrupted)) reasons.push("settings");
      try { checkBinding(root, fingerprint([settings, cfg.workflow, owner, f.revision])); }
      catch { reasons.push("settings"); }
    }
    const released = reasons.every(reason => reason === "checkpoint");
    return {
      binding: fingerprint([current, original, cp, sessions, basis, reasons, release, digest(guide)]),
      settings: { ...settings }, options: structuredClone(options), checkpoint: cp, reasons, sessions,
      observed: { ...(clean && { head, dirty: false }), ...(history.status === "verified" &&
        { last: completed ? "model" : status.last?.operation }) },
      outstanding: completed ? "" : "Check road connectivity.",
      ...(released && { handover: guide, handoverSource: { ...release } }),
      ...(released && cp.state === "current" && { statement: note }),
    };
  }

  async function apply(choice: { action: "resume" | "retry"; settings: typeof settings }, token: string,
                       handover?: string, verify?: () => void) {
    requireState(/^[a-f0-9]{64}$/.test(token));
    const { action, settings: selected } = choice;
    const resume = action === "resume";
    const view = inspect();
    requireState(view.reasons.every(reason => !resume && reason === "checkpoint") &&
      (resume ? fingerprint(selected) === fingerprint(settings) && handover === undefined :
        action === "retry" && options.some(o => fingerprint(o) === fingerprint(selected)) &&
          (handover === undefined || !!view.handover && handover === view.handover)));
    const decision = recoveryDecision(store, state, { ...request, action });
    requireState(resume ? decision.action === "resume" && decision.session.sessionId === id :
      decision.action === "retry" && decision.parentSessionId === id);
    const input = resume || handover ? guide : title;
    const model = variants.find(row => row.record.model === selected.model && row.root.fingerprint === digest(input));
    requireState(model && !loadRun(cfg, runKey(token)) && runner.status(key).status === "queued");
    verify?.();
    requireState(inspect().binding === view.binding);
    const next = resume ? store.update(id, { status: "active" }) :
      store.create({ ...identity, originalMode: "retry", parentSessionId: id, driver: selected.driver,
        effort: selected.effort, model: selected.model }, title);
    const session = next.sessionId;
    if (!resume) registerSession(cfg, { session, repo, issue, owner });
    const plan: ExecutionSpec = { ...spec, mode: action, previous: key, model: selected.model,
      steps: spec.steps.map(s => ({ ...s, key: s.key + "-" + token })) };
    const nextRecords = [records[0], model].map((row, i) => {
      const facts = structuredClone(row);
      facts.limits = structuredClone(model.limits);
      Object.assign(facts.record, { session, attempt: token, request: plan.steps[i].key });
      return facts;
    });
    const originalWork = host.work, originalLookup = host.lookup;
    host.work = k => {
      if (k !== token) return originalWork(k);
      // Rechecked by the executor under the effect claim, including the
      // source operation already confirmed in the earlier attempt.
      requireState(target.current() && source.title === title && inputs() === expected && visible() && unchanged() &&
        (!resume || checkpointState().state === "current") && assess());
      return plan;
    };
    host.lookup = k => structuredClone(nextRecords.find(r => r.record.request === k) ?? originalLookup(k));
    requireState(runner.queue(token));
    start(store, next, token, resume ? "Continue the interrupted recording." : input);
    requireState((await runner.dispatch(token)).status === "confirmed");
    store.finishAttempt(session, token, "completed", now());
    store.update(session, { status: "completed" });
    requireState(result(token));
  }
  const adapter = {
    inspect, apply,
    result(token: string) {
      try { return result(token); } catch { return false; } // Missing evidence cannot confirm delivery.
    },
  };
  return { ...f, store, original, checkpoint, worktree, adapter };
}
