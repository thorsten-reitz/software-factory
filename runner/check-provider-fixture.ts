// Recorded REST shapes with synthetic IDs. Only the workflow, job and step
// names reflect off-checks-inspire-tn/.github/workflows/ci.yml.
import { randomUUID } from "node:crypto";
import type { Change } from "./engineering-contract.ts";
import { actionSource, type ActionCheck, type CheckGet } from "./check-provider.ts";

export function actionFixture(change: Change, subject: "head" | "merge" = "merge",
    controls: [string, string] = ["ci", "ci25"]) {
  const { pr, origin: { issue }, candidate } = change;
  if (!pr || !candidate || !pr[subject]) throw Error("Missing PR subject");
  const revision = pr[subject]!, base = "/repos/" + pr.repo;
  const repo = { id: 4001, node_id: pr.repoId, full_name: pr.repo };
  const pull = { id: 2001, node_id: pr.sourceId, number: pr.number, state: "open", merge_commit_sha: pr.merge,
    head: { repo, sha: pr.head }, base: { repo, sha: pr.base } };
  const linked = { number: issue.number, node_id: issue.sourceId };
  const commit = { sha: pr.head, tree: { sha: candidate.tree } };
  const run = { id: 789, run_number: 15, run_attempt: 2, check_suite_id: 101, workflow_id: 500,
    event: "pull_request", path: ".github/workflows/ci.yml", head_sha: revision, repository: repo,
    pull_requests: [structuredClone(pull)] };
  const expected: ActionCheck[] = [21, 25].map((java, i) => ({
    name: "Checks (Java " + java + ")", workflowId: run.workflow_id, appId: 123, path: run.path, type: "run",
    steps: ["Set up Java " + java + " (Temurin)", "Run all checks from .factory/setup.json"],
    subject, id: Number.MAX_SAFE_INTEGER - i, check: { kind: "check", control: controls[i], producer: "github-actions",
      source: "app-123", run: "pending", attempt: "1", revision,
      execution: { phase: "build", session: randomUUID(), attempt: "build-1" } },
  }));
  for (const job of expected) job.check.source = actionSource(change,job,3600000);
  const jobs = expected.map(({ name, steps }, i) => ({
    id: 800 + i, run_id: run.id, run_attempt: run.run_attempt, head_sha: revision, name,
    check_run_url: "https://api.github.com" + base + "/check-runs/" + (800 + i),
    status: "completed", conclusion: "success" as string | null, started_at: new Date(Date.now() - 4000).toISOString(),
    completed_at: new Date(Date.now() - 1000).toISOString() as string | null,
    steps: steps.map((name, i) => ({ name, number: i + 4, status: "completed", conclusion: "success" })),
  }));
  const checks = jobs.map(({ id, name, status, conclusion }) => ({
    id, name, status, conclusion, head_sha: revision, check_suite: { id: run.check_suite_id },
    app: { id: 123, slug: "github-actions" },
  }));
  const runPath = base + "/actions/workflows/500/runs?event=pull_request&head_sha=" + revision + "&per_page=100&page=1";
  const jobPath = base + "/actions/runs/789/attempts/2/jobs?per_page=100&page=1";
  const responses = new Map<string, unknown>([
    [base + "/pulls/" + pr.number, pull], [base + "/issues/" + issue.number, linked],
    [base + "/git/commits/" + pr.head, commit], [runPath, { total_count: 1, workflow_runs: [run] }],
    [jobPath, { total_count: jobs.length, jobs }],
  ]);
  for (const check of checks) responses.set(base + "/check-runs/" + check.id, check);
  const get: CheckGet = async path => {
    if (!responses.has(path)) throw Error("Unrecorded GET");
    return structuredClone(responses.get(path));
  };
  return { expected, get, responses, base, pull, linked, commit, run, jobs, checks, runPath, jobPath };
}
