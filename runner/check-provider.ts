// Host-only GitHub Actions reader. The reviewed workflow and its checkout
// mode are inputs, never inferred from a job name or a webhook.
import { validSource } from "../admin/workspace-contribution-store.ts";
import type { ExpectedCI, ObservedCI } from "./engineering-ci.ts";
import type { Change } from "./engineering-contract.ts";
import { fingerprint } from "./security-action-storage.ts";

export type CheckGet = (path: string) => Promise<unknown>;
export type ActionProfile = {
  name: string; workflowId: number; path: string; appId: number; steps: string[]; subject: "head" | "merge";
};
export type ActionCheck = ExpectedCI & ActionProfile;

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const label = (s: string) => typeof s === "string" && s.trim() === s && s.length > 0 && s.length <= 200 &&
  s.isWellFormed() && !/[\x00-\x1f\x7f]|:\/\/|\bbearer\s|github_pat_|gh[pousr]_/i.test(s);
const sha = (s?: string) => typeof s === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s);
const code = (s: unknown) => typeof s === "string" && /^[a-z][a-z_]{0,63}$/.test(s);
export function validActionCheck(value: unknown): value is ActionProfile {
  const v = value as ActionProfile;
  return !!v && label(v.name) && positive(v.workflowId) && positive(v.appId) &&
    typeof v.path === "string" && /^\.github\/workflows\/[a-zA-Z0-9_.-]{1,128}\.ya?ml$/.test(v.path) &&
    (v.subject === "head" || v.subject === "merge") &&
    Array.isArray(v.steps) && v.steps.length > 0 && v.steps.length <= 32 &&
    new Set(v.steps).size === v.steps.length && [...v.steps].every(label);
}

// A changed interpretation or lifetime is a different source policy, not
// a contradictory report from the same immutable provider attempt.
export function actionSource(change: Change, job: ActionProfile, ttlMs: number) {
  const { appId,workflowId,path,name,subject,steps } = job;
  return "app-" + appId + ":" + fingerprint([change,workflowId,path,name,subject,steps,ttlMs]);
}

type Repo = { id: number; node_id: string; full_name: string };
type Ref = { repo: Repo; sha: string };
type Pull = { id: number; number: number; base: Ref; head: Ref };
type Run = {
  id: number; workflow_id: number; path: string; event: string; check_suite_id: number; run_number: number;
  run_attempt: number; repository: Repo; pull_requests: Pull[]; head_sha: string;
};
type Result = { name: string; status: string; conclusion: string | null };
type Job = Result & {
  id: number; run_id: number; run_attempt?: number; head_sha: string; check_run_url: string;
  started_at: string; completed_at: string | null; steps: Result[];
};
type CheckRun = Result & { id: number; app: { id: number; slug: string }; check_suite: { id: number }; head_sha: string };
const moved = Symbol("stale");
function requireRead(ok: unknown): asserts ok {
  if (!ok) throw Error("Unverified GitHub result");
}

// Use fixed local paths, never links returned in the payload. A changing count,
// duplicate ID, truncated page or exceeded budget means incomplete coverage.
async function pages<T extends { id: number }>(get: CheckGet, path: string, key: "workflow_runs" | "jobs") {
  const rows: T[] = [], seen = new Set<number>();
  let count: number | undefined;
  for (let page = 1; ; page++) {
    const response = await get(path + "per_page=100&page=" + page) as { total_count: number } & Record<typeof key, T[]>;
    count ??= response.total_count;
    const batch = response[key];
    requireRead(Number.isSafeInteger(count) && count >= 0 && count <= 500 && response.total_count === count &&
      Array.isArray(batch) && batch.length === Math.min(100, count - rows.length));
    for (const row of batch) {
      requireRead(positive(row.id) && !seen.has(row.id));
      rows.push(row);
      seen.add(row.id);
    }
    if (rows.length === count) return rows;
  }
}

async function currentPull(change: Change, get: CheckGet) {
  const pr = change.pr!;
  const pull = await get("/repos/" + pr.repo + "/pulls/" + pr.number) as Pull & {
    node_id: string; state: string; merge_commit_sha: string | null;
  };
  requireRead(positive(pull.id) && pull.number === pr.number && pull.node_id === pr.sourceId &&
    [pull.base.repo, pull.head.repo].every(r => r.node_id === pr.repoId && r.full_name === pr.repo &&
      positive(r.id) && r.id === pull.base.repo.id));
  if (pull.state !== "open" || pull.head.sha !== pr.head || pull.base.sha !== pr.base ||
      pr.merge && pull.merge_commit_sha !== pr.merge) throw moved;
  return pull;
}

async function latestRun(get: CheckGet, pull: Pull, spec: ActionCheck) {
  const repo = pull.base.repo;
  const runs = await pages<Run>(get, "/repos/" + repo.full_name + "/actions/workflows/" + spec.workflowId +
    "/runs?event=pull_request&head_sha=" + spec.check.revision + "&", "workflow_runs");
  const numbers = new Set<number>();
  let latest: Run | undefined;
  for (const r of runs) {
    requireRead(r.repository.node_id === repo.node_id && r.repository.id === repo.id && r.repository.full_name === repo.full_name &&
      r.workflow_id === spec.workflowId && r.path === spec.path && r.event === "pull_request" &&
      positive(r.run_attempt) && positive(r.run_number) && positive(r.check_suite_id) && !numbers.has(r.run_number));
    numbers.add(r.run_number);
    if (!latest || r.run_number > latest.run_number) latest = r;
  }
  if (!latest) return;
  // Never fall back to an older successful run if the newest association
  // cannot be proved. Earlier runs can legitimately have a different base.
  requireRead(Array.isArray(latest.pull_requests) && latest.pull_requests.length === 1);
  const [link] = latest.pull_requests;
  requireRead(link.number === pull.number && link.id === pull.id &&
    link.head.repo.id === repo.id && link.base.repo.id === repo.id);
  if (latest.head_sha !== spec.check.revision || link.base.sha !== pull.base.sha || link.head.sha !== pull.head.sha) throw moved;
  return latest;
}

function time(text: string) {
  requireRead(typeof text === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(text));
  const ms = Date.parse(text);
  requireRead(positive(ms) && ms <= Date.now());
  return ms;
}

async function observe(get: CheckGet, spec: ActionCheck, run: Run, job: Job, ttlMs: number): Promise<ObservedCI> {
  const { name, appId, check: { producer, source, revision } } = spec;
  const { full_name: repo, node_id: repoId } = run.repository;
  const path = "/repos/" + repo + "/check-runs/" + job.id;
  requireRead(job.check_run_url === "https://api.github.com" + path && job.run_id === run.id &&
    (job.run_attempt === undefined || job.run_attempt === run.run_attempt));
  const check = await get(path) as CheckRun;
  requireRead(check.id === job.id && check.app.id === appId && check.app.slug === producer &&
    check.check_suite.id === run.check_suite_id && check.name === name &&
    code(job.status) && check.status === job.status && check.conclusion === job.conclusion &&
    (job.status === "completed" ? code(job.conclusion) && job.completed_at != null :
      job.conclusion == null && job.completed_at == null));
  if (job.head_sha !== revision || check.head_sha !== revision) throw moved;
  // Hash only the reviewed outcomes. Runner labels, links and the contents
  // of unrelated steps can change without changing a terminal result.
  const steps = spec.steps.map(name => {
    const matches = (job.steps ?? []).filter(s => s.name === name);
    requireRead(matches.length <= 1);
    const [s] = matches;
    return { name, status: s?.status, conclusion: s?.conclusion };
  });
  // A documentation-only OFF run is green but never ran the tests.
  const green = job.status === "completed" && job.conclusion === "success";
  if (green) requireRead(steps.every(s => s.status === "completed" && code(s.conclusion)));
  const step = green ? steps.find(s => s.conclusion !== "success") : undefined;
  const startedAt = time(job.started_at);
  const completedAt = job.completed_at == null ? undefined : time(job.completed_at);
  const expiresAt = (completedAt ?? startedAt) + ttlMs;
  requireRead(positive(expiresAt) && (completedAt === undefined || completedAt >= startedAt));
  return {
    repo, repoId, type: "run", name, id: job.id, revision, producer, source,
    run: String(run.id), attempt: String(run.run_attempt), startedAt, completedAt, expiresAt,
    status: job.status, conclusion: step?.conclusion ?? job.conclusion,
    ...(step && { step: step.name, jobConclusion: job.conclusion }),
    jobDigest: fingerprint([repoId, revision, producer, appId, run.workflow_id, run.path, run.check_suite_id,
      run.id, run.run_attempt, job.id, name, job.status, job.conclusion, startedAt, completedAt, steps]),
    url: "https://github.com/" + repo + "/actions/runs/" + run.id + "/job/" + job.id,
  };
}

// Pin the newest attempt even before a job exists. A delayed page for a
// previous attempt must never restore that attempt's green result.
function advance(pin: ExpectedCI, run: Run, index: number) {
  const { check } = pin;
  if (check.run !== "pending" && (Number(check.run) > run.id ||
      Number(check.run) === run.id && Number(check.attempt) > run.run_attempt)) throw moved;
  if (String(run.id) !== check.run || String(run.run_attempt) !== check.attempt) {
    check.run = String(run.id);
    check.attempt = String(run.run_attempt);
    pin.id = Number.MAX_SAFE_INTEGER - index;
  }
}

// Only a complete empty search means missing. An unavailable source never
// returns an older success. Keep the previous pin for the next refresh.
export async function readActionChecks(change: Change, expected: readonly ActionCheck[], get: CheckGet, ttlMs: number) {
  const ci: ExpectedCI[] = expected.map(({ name, type, check, id, steps }) => ({ name, type, check: { ...check }, id, steps }));
  const rows: ObservedCI[] = [], unavailable: string[] = [], stale: string[] = [];
  const mark = (error: unknown) => error === moved ? stale : unavailable;
  try {
    const { pr, origin: { issue, specification }, candidate } = change;
    requireRead(pr && validSource(pr) && pr.type === "pr" && validSource(issue) && issue.type === "issue" &&
      pr.repo === issue.repo && pr.repoId === issue.repoId && pr.number !== issue.number && pr.sourceId !== issue.sourceId &&
      sha(pr.head) && sha(pr.base) && pr.base === specification.commit &&
      (pr.merge === undefined || sha(pr.merge) && pr.merge !== pr.head) &&
      candidate?.commit === pr.head && sha(candidate.tree) && positive(ttlMs) && ci.length > 0 && ci.length <= 128);
    const base = "/repos/" + pr.repo;
    const pull = await currentPull(change, get);
    const linked = await get(base + "/issues/" + issue.number) as { number: number; node_id: string; pull_request?: unknown };
    requireRead(linked.number === issue.number && linked.node_id === issue.sourceId && !linked.pull_request);
    const commit = await get(base + "/git/commits/" + pr.head) as { sha: string; tree: { sha: string } };
    requireRead(commit.sha === pr.head && commit.tree.sha === candidate.tree);
    const cache = new Map<string, Promise<unknown>>();
    const read: CheckGet = path => {
      if (!cache.has(path)) cache.set(path, get(path));
      return cache.get(path)!;
    };
    const observations = new Map<number, { run: Run; row: ObservedCI }>();
    for (const [index, spec] of expected.entries()) {
      const { check, name } = spec;
      try {
        requireRead(validActionCheck(spec) && spec.type === "run" && check.kind === "check" &&
          check.source === actionSource(change,spec,ttlMs) && check.producer === "github-actions" &&
          check.revision === pr[spec.subject] && sha(check.revision));
        const run = await latestRun(read, pull, spec);
        if (!run) continue;
        advance(ci[index], run, index);
        const jobs = await pages<Job>(read, base + "/actions/runs/" + run.id +
          "/attempts/" + run.run_attempt + "/jobs?", "jobs");
        const found = jobs.filter(job => job.name === name);
        requireRead(found.length <= 1);
        if (!found.length) continue;
        const [job] = found;
        requireRead(ci[index].id === Number.MAX_SAFE_INTEGER - index || job.id === ci[index].id);
        const row = await observe(read, spec, run, job, ttlMs);
        ci[index].id = job.id;
        observations.set(index, { run, row });
      } catch (error) { mark(error).push(check.control); }
    }
    // A rerun can start during pagination or while checking the App.
    cache.clear();
    for (const [index, { run, row }] of observations) {
      try {
        const fresh = await latestRun(read, pull, expected[index]);
        if (!fresh) throw moved;
        advance(ci[index], fresh, index);
        if (fresh.id !== run.id || fresh.run_attempt !== run.run_attempt || fresh.check_suite_id !== run.check_suite_id)
          throw moved;
        rows.push(row);
      } catch (error) { mark(error).push(ci[index].check.control); }
    }
    if ((await currentPull(change, get)).id !== pull.id) throw moved;
  } catch (error) {
    rows.length = unavailable.length = stale.length = 0;
    mark(error).push(...ci.map(c => c.check.control));
  }
  return { ci, rows, unavailable, stale };
}
