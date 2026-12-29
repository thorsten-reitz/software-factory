// Read-only staging evidence for a fresh Legacy issue. This does not
// schedule work, publish reports or grant protected execution authority.
import { join } from "node:path";
import { legacyGate } from "./agent-gate.ts";
import { regular } from "./archive-files.ts";
import { currentConfig, isPaused, REPO_NAME, type Config, type Phase } from "./config.ts";
import { getState } from "./issues.ts";
import { roleFor } from "./recovery.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionMetadata } from "./sessions.ts";

export type LegacyTarget = { repo: string; issue: number; pr: number; head: string };
const number = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
function requireProof(ok: unknown): asserts ok {
  if (!ok) throw Error("Incomplete Legacy evidence");
}
function time(value: unknown) {
  requireProof(typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) > 0);
  return Date.parse(value);
}

// The runner records the phase decision and CI observation in metrics,
// and independently retains the role, attempt, PR and tested revision.
function retained(cfg: Config, { repo, issue, pr, head }: LegacyTarget) {
  const state = getState(cfg, repo, issue);
  requireProof(!state.active && !state.delivery && !state.resume && !state.reportGate && !state.restoreHold &&
    !state.recoveryBlocked && !state.retry && !state.rebased && state.ci?.result === "green" && state.ci.sha === head);
  const history = sessionMetadata(cfg.dataDir);
  const { sessions, incomplete } = history.scan((r, n) => r === repo && n === issue);
  requireProof(!incomplete && sessions.length === 3);
  const metrics = regular(join(cfg.dataDir, "metrics.jsonl"), 32 * 1024 * 1024).data.toString("utf8")
    .trim().split("\n").map(line => JSON.parse(line)).filter(m => m.repo === repo && m.issue === issue);
  const rows = metrics.filter(m => !m.kind);
  const ci = metrics.filter(m => m.kind === "ci");
  requireProof(rows.length === 3 && ci.length === 1 && ci[0].checks === "required" && ci[0].head === head &&
    ci[0].result === "green" && ci[0].t === state.ci.at);
  const attempts = new Set<string>();
  let first = 0, last = 0;
  function phase(name: Phase, index: number, id: string | undefined, result: string) {
    const s = sessions.find(x => x.phase === name && x.sessionId === id);
    requireProof(s && s.status === "completed" && s.role === roleFor(name) && s.driver === "claude-code" &&
      !s.parentSessionId && s.originalMode === "new" && s.attempts.length === 1 &&
      s.taskDigest === sessions[0].taskDigest && legacyGate(cfg, repo, s.sessionId).allowed);
    const [attempt] = history.attempts(s);
    const row = rows[index];
    requireProof(attempt.outcome === "completed" && !attempts.has(attempt.attempt) &&
      row.attempt === attempt.attempt && row.sessionId === id && row.phase === name && row.status === result &&
      row.exitCode === 0 && time(attempt.startedAt) >= last && time(row.startedAt) >= time(attempt.startedAt) &&
      time(row.endedAt) >= time(row.startedAt) && time(row.endedAt) <= time(attempt.endedAt));
    attempts.add(attempt.attempt);
    first ||= time(attempt.startedAt);
    last = time(attempt.endedAt);
    const root = join(cfg.dataDir, "sessions", s.sessionId);
    const facts = JSON.parse(regular(join(root, "attempts", attempt.attempt, "facts.json"), 16384).data.toString());
    requireProof(facts.reason === "exit 0");
    if (name !== "check") requireProof(s.headSha === head && facts.pr === "https://github.com/" + repo + "/pull/" + pr);
    if (name === "build") {
      const verified = JSON.parse(regular(join(root, "evidence", "verify.json"), 200000).data.toString());
      requireProof(verified.ok === true && verified.sha === head && row.buildCheck?.result === "passed" &&
        row.buildCheck.sha === head && fingerprint(row.buildCheck) === fingerprint(facts.buildCheck));
    }
    if (name === "accept") requireProof(row.acceptance?.decision === "passed" && row.acceptance.sha === head);
    return fingerprint([s, attempt, row, facts]);
  }
  const check = phase("check", 0, state.scenarios?.sessionId, "approved");
  const build = phase("build", 1, state.verification, "accepting");
  const acceptance = phase("accept", 2, state.lastSession, "review");
  requireProof(time(ci[0].t) >= first);
  return { check, build, acceptance, ci: fingerprint(ci[0]), first, last: Math.max(last, time(ci[0].t)) };
}

// Use the same sources of required checks as ci.ts. For this proof require
// actual successful check runs. No grace period, skipped job or generic status.
async function requiredRuns(get: (path: string) => Promise<any>, base: string, head: string) {
  const branch = encodeURIComponent(base);
  const classic = await get("branches/" + branch);
  const rules = await get("rules/branches/" + branch + "?per_page=100");
  requireProof(classic.name === base && Array.isArray(rules));
  const protection = classic.protection?.required_status_checks;
  const required = new Map<string, number | undefined>();
  function add(context: string, app?: number) {
    requireProof(typeof context === "string" && context.trim());
    const prior = required.get(context);
    if (app != null && app !== -1 && app !== 0) {
      requireProof(number(app) && (!prior || prior === app));
      required.set(context, app);
    } else if (!prior) required.set(context, undefined);
  }
  for (const name of protection?.contexts ?? []) add(name);
  for (const c of protection?.checks ?? []) add(c.context, c.app_id);
  for (const rule of rules) if (rule.type === "required_status_checks")
    for (const c of rule.parameters.required_status_checks) add(c.context, c.integration_id);
  requireProof(required.size > 0);
  const checks = await get("commits/" + head + "/check-runs?filter=latest&per_page=100");
  requireProof(Array.isArray(checks.check_runs) && checks.total_count === checks.check_runs.length);
  return [...required].map(([name, app]) => {
    const matches = checks.check_runs.filter((c: any) => c.name === name);
    const run = matches[0];
    requireProof(matches.length === 1 && run.head_sha === head && number(run.id) && number(run.app?.id) &&
      (app ? run.app?.id === app : run.app?.slug === "github-actions") &&
      run.status === "completed" && run.conclusion === "success");
    return { name, id: run.id, app: run.app.id, completed: time(run.completed_at) };
  });
}

export async function inspectReleaseLegacy(snapshot: Config, target: LegacyTarget) {
  const token = process.env.SF_WORKBENCH_LEGACY_READ_TOKEN;
  if (!token || token.trim() !== token) return;
  const repo = target?.repo;
  return inspectScopedLegacy(snapshot, target, async path => {
    const response = await fetch("https://api.github.com/repos/" + repo + "/" + path, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { authorization: "Bearer " + token, accept: "application/vnd.github+json", "user-agent": "factory-release" },
    });
    requireProof(response.status === 200 && !response.headers.get("link")?.includes('rel="next"'));
    return response.json();
  });
}

// The guided observer owns its own read-only transport. It can supply
// complete GitHub responses, never a verdict or a substitute for retained
// check, build, independent acceptance and CI observations on this host.
export async function inspectScopedLegacy(snapshot: Config, target: LegacyTarget, read: (path: string) => Promise<any>) {
  try {
    const { repo, issue, pr, head } = target;
    const installation = snapshot.agentExecution?.target;
    requireProof(typeof repo === "string" && REPO_NAME.test(repo) && number(issue) && number(pr) &&
      issue !== pr && typeof head === "string" && /^[a-f0-9]{40}$/.test(head));
    requireProof(snapshot.agentExecution?.deployment === "staging");
    function staging() {
      const cfg = currentConfig(snapshot);
      requireProof(cfg.agentExecution?.deployment === "staging" && cfg.agentExecution.target === installation &&
        cfg.repos.includes(repo) && !isPaused(cfg, repo) && legacyGate(cfg, repo).allowed);
      return cfg;
    }
    const local = retained(staging(), target);
    async function get(path: string) {
      staging();
      return read(path);
    }
    async function pull() {
      const p = await get("pulls/" + pr);
      requireProof(p.number === pr && p.state === "open" && p.merged === false && p.draft === false &&
        p.head.sha === head && p.head.ref === "factory/" + issue && p.head.repo.full_name === repo &&
        p.base.repo.full_name === repo && p.base.repo.id === p.head.repo.id && number(p.base.repo.id) &&
        p.base.ref === p.base.repo.default_branch && typeof p.base.ref === "string" && !/^\.{0,2}$/.test(p.base.ref) &&
        typeof p.base.sha === "string" && /^[a-f0-9]{40}$/.test(p.base.sha));
      return { id: p.base.repo.id, base: p.base.ref, sha: p.base.sha };
    }
    const before = await pull();
    const ticket = await get("issues/" + issue);
    requireProof(ticket.number === issue && !ticket.pull_request && ticket.state === "open" &&
      ticket.labels.filter((l: any) => l.name.startsWith("factory:")).length === 1 &&
      ticket.labels.some((l: any) => l.name === "factory:review"));
    const events = await get("issues/" + issue + "/events?per_page=100");
    function labelled(name: string) {
      const rows = events.filter((e: any) => e.event === "labeled" && e.label.name === name);
      requireProof(rows.length === 1);
      return time(rows[0].created_at);
    }
    const startedAt = labelled("factory:new"), finishedAt = labelled("factory:review");
    // GitHub event times have second precision. Admit only sub-second rounding.
    requireProof(startedAt <= local.first && local.last < finishedAt + 1000 && finishedAt <= Date.now());
    const runs = await requiredRuns(get, before.base, head);
    requireProof(runs.every(run => startedAt <= run.completed && run.completed < finishedAt + 1000) &&
      fingerprint(before) === fingerprint(await pull()) &&
      fingerprint(local) === fingerprint(retained(staging(), target)));
    return { mode: "legacy" as const, pr, head, startedAt, finishedAt, check: local.check, build: local.build,
      acceptance: local.acceptance, ci: fingerprint([target, before, local.ci, runs]) };
  } catch { return; } // A partial observation must never clear the gate or leak request details.
}
