import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { recordCiWait } from "./ci.ts";
import type { Config } from "./config.ts";
import { getState, setState } from "./issues.ts";
import { roleFor } from "./recovery.ts";
import { SessionStore } from "./sessions.ts";
import { inspectReleaseLegacy } from "./workbench-release-legacy.ts";

const repo = "pilot/off-disposable", issue = 42, pr = 43, head = "b".repeat(40);
const target = { repo, issue, pr, head };
const credential = "SF_WORKBENCH_LEGACY_READ_TOKEN";

function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-off-legacy-"));
  const old = process.env[credential];
  process.env[credential] = "PRIVATE_TEST";
  t.after(() => {
    if (old === undefined) delete process.env[credential];
    else process.env[credential] = old;
    rmSync(dataDir, { recursive: true, force: true });
  });
  const cfg = { dataDir, repos: [repo], enforcePolicies: true,
    agentExecution: { deployment: "staging", target: "pilot-1", mandates: [] } } as Config;
  const now = Date.now() - 60000;
  const iso = (seconds: number) => new Date(now + 1000 * seconds).toISOString();
  const store = new SessionStore(dataDir);
  const rows = (["check", "build", "accept"] as const).map((phase, i) => {
    const { sessionId } = store.create({ repo, issue, phase, role: roleFor(phase), driver: "claude-code",
      model: "synthetic", effort: "default", originalMode: "new" }, "PRIVATE_TASK");
    const attempt = "PRIVATE_" + phase, startedAt = iso(10 * i + 1), endedAt = iso(10 * i + 6);
    store.recordAttempt(sessionId, { schemaVersion: 1, attempt, sessionId, outcome: "running",
      cliVersion: "synthetic", imageDigest: "sha256:" + "a".repeat(64), startedAt }, "PRIVATE_PROMPT");
    store.finishAttempt(sessionId, attempt, "completed", endedAt);
    store.update(sessionId, { status: "completed", branch: "factory/" + issue, ...(i && { headSha: head }) });
    const buildCheck = i === 1 ? { result: "passed", sha: head, at: endedAt } : undefined;
    const acceptance = i === 2 ? { decision: "passed", sha: head, at: endedAt } : undefined;
    const root = store.path(sessionId);
    if (buildCheck) writeFileSync(join(root, "evidence", "verify.json"), JSON.stringify({ sha: head, ok: true }));
    writeFileSync(join(root, "attempts", attempt, "facts.json"), JSON.stringify({
      reason: "exit 0", buildCheck, ...(i && { pr: "https://github.com/" + repo + "/pull/" + pr }),
    }));
    return { repo, issue, phase, sessionId, attempt, startedAt, endedAt, buildCheck, acceptance,
      status: ["approved", "accepting", "review"][i], exitCode: 0 };
  });
  const ci = { sha: head, since: iso(16), result: "green" as const, at: iso(27) };
  setState(cfg, repo, issue, { scenarios: { sessionId: rows[0].sessionId, revision: "synthetic" },
    verification: rows[1].sessionId, lastSession: rows[2].sessionId, ci });
  const metrics = () => {
    writeFileSync(join(dataDir, "metrics.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    recordCiWait(cfg, repo, issue, ci, "green", Date.parse(ci.at), "required");
  };
  metrics();
  const repository = { id: 123, full_name: repo, default_branch: "main" };
  const pull = { number: pr, state: "open", merged: false, draft: false,
    base: { repo: repository, ref: "main", sha: "a".repeat(40) },
    head: { repo: { ...repository }, ref: "factory/42", sha: head } };
  const name = "PRIVATE_CHECK";
  const run = { id: 760, name, app: { id: 45, slug: "github-actions" }, head_sha: head, completed_at: iso(23),
    status: "completed", conclusion: "success", output: "PRIVATE_OUTPUT" };
  const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: name, integration_id: 45 }] } }];
  const checks = { total_count: 1, check_runs: [run] };
  const events = ["factory:new", "factory:review"].map((label, i) =>
    ({ event: "labeled", label: { name: label }, created_at: iso(i * 30) }));
  const branch: any = { name: "main", protection: {} };
  const responses = new Map<string, unknown>([
    ["pulls/43", pull], ["issues/42", { number: issue, state: "open", labels: [{ name: "factory:review" }] }],
    ["issues/42/events?per_page=100", events], ["branches/main", branch],
    ["rules/branches/main?per_page=100", rules], ["commits/" + head + "/check-runs?filter=latest&per_page=100", checks],
  ]);
  const calls: string[] = [];
  const hooks = { afterRead() {} };
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    calls.push(url);
    const prefix = "https://api.github.com/repos/" + repo + "/";
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer PRIVATE_TEST");
    assert.ok(url.startsWith(prefix) && responses.has(url.slice(prefix.length)));
    const response = Response.json(responses.get(url.slice(prefix.length)));
    hooks.afterRead();
    return response;
  });
  return { cfg, metrics, rows, pull, run, rules, branch, checks, events, calls, hooks, now,
    inspect: () => inspectReleaseLegacy(cfg, target) };
}

test("#233 staging Legacy binds all phases, required CI and an open PR without exposing private evidence", async t => {
  const { inspect, calls, now, rules, branch, run } = fixture(t);
  const proof = await inspect();
  assert.ok(proof);
  assert.deepEqual([proof.mode, proof.pr, proof.head, proof.startedAt, proof.finishedAt], ["legacy", pr, head, now, now + 30000]);
  for (const r of [proof.check, proof.build, proof.acceptance, proof.ci]) assert.match(r, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(proof), /PRIVATE|pilot|off-disposable/);
  assert.equal(calls.filter(c => c.endsWith("/pulls/43")).length, 2);
  rules.length = 0;
  assert.equal(await inspect(), undefined);
  branch.protection.required_status_checks = { contexts: [run.name] };
  assert.deepEqual(await inspect(), proof);
});

test("#233 staging Legacy refuses unsupported deployments, scopes, missing credentials and policy holds before GET", async t => {
  const { cfg, calls, inspect } = fixture(t);
  for (const deployment of ["production", "test"] as const) {
    assert.equal(await inspectReleaseLegacy({ ...cfg, agentExecution: { ...cfg.agentExecution!, deployment } }, target), undefined);
  }
  assert.equal(await inspectReleaseLegacy({ ...cfg, securityProfiles: { mode: "managed" } }, target), undefined);
  for (const wrong of [{ repo: "../other" }, { repo: "pilot/other" }, { issue: 1 }, { pr: 55 }, { head: "a".repeat(40) }])
    assert.equal(await inspectReleaseLegacy(cfg, { ...target, ...wrong }), undefined);
  delete process.env[credential];
  assert.equal(await inspect(), undefined);
  assert.deepEqual(calls, []);
});

test("#233 staging Legacy withholds a replayed, ambiguous or mismatched attempt even with green GitHub checks", async t => {
  const { cfg, rows, metrics, inspect, calls } = fixture(t);
  const accept = rows[2];
  for (const mutation of [{ sha: head, decision: "unresolved" }, { sha: "a".repeat(40), decision: "passed" }]) {
    Object.assign(accept.acceptance!, mutation);
    metrics();
    assert.equal(await inspect(), undefined);
  }
  accept.acceptance!.sha = head;
  rows.push(accept);
  metrics();
  assert.equal(await inspect(), undefined);
  rows.pop();
  metrics();
  setState(cfg, repo, issue, { ...getState(cfg, repo, issue), lastSession: rows[1].sessionId });
  assert.equal(await inspect(), undefined);
  assert.deepEqual(calls, []);
});

test("#233 staging Legacy rejects a fork, moved head, missing label, untrusted, skipped or incomplete checks", async t => {
  const { inspect, pull, events, checks, run, hooks, calls } = fixture(t);
  pull.head.repo.full_name = "another/repo";
  assert.equal(await inspect(), undefined);
  pull.head.repo.full_name = repo;
  const label = events.pop()!;
  assert.equal(await inspect(), undefined);
  events.push(label);
  for (const change of [{ head_sha: "c".repeat(40) }, { conclusion: "skipped" }, { conclusion: "neutral" },
    { app: { id: 999, slug: "fake" } }, { status: "queued" }, { conclusion: "failure" },
    { completed_at: "2001-01-01T00:00:00Z" }]) {
    checks.check_runs[0] = { ...run, ...change };
    assert.equal(await inspect(), undefined);
  }
  checks.check_runs[0] = run;
  checks.total_count = 2;
  assert.equal(await inspect(), undefined);
  checks.total_count = 1;
  hooks.afterRead = () => { if (calls.at(-1)?.endsWith("/pulls/43")) pull.head.sha = "a".repeat(40); };
  assert.equal(await inspect(), undefined);
  assert.ok(calls.at(-1)?.endsWith("/pulls/43"));
});

test("#233 staging Legacy rechecks eligibility and host evidence through the final GET", async t => {
  const { cfg, hooks, calls, inspect } = fixture(t);
  hooks.afterRead = () => { cfg.securityProfiles = { mode: "managed" }; };
  assert.equal(await inspect(), undefined);
  assert.equal(calls.length, 1);
  cfg.securityProfiles = { mode: "foss" };
  hooks.afterRead = () => {
    if (calls.at(-1)?.includes("check-runs"))
      setState(cfg, repo, issue, { ...getState(cfg, repo, issue), restoreHold: "paused" });
  };
  assert.equal(await inspect(), undefined);
  assert.ok(calls.at(-1)?.endsWith("/pulls/43"));
});
