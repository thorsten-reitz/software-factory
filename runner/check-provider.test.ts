import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { actionFixture } from "./check-provider-fixture.ts";
import { readActionChecks, validActionCheck, type CheckGet } from "./check-provider.ts";
import { resolveCI } from "./engineering-ci.ts";
import { engineeringFixture } from "./engineering-fixture.ts";

function fixture(t: TestContext, subject: "head" | "merge" = "merge") {
  const { first, second } = engineeringFixture(t);
  const { change } = first.context;
  const f = actionFixture(change, subject);
  const read = (get: CheckGet = f.get) => readActionChecks(change, f.expected, get, 3600000);
  return { ...f, change, other: second.context.change, read };
}

test("#281 OFF Java 21 and 25 retain the tested merge and detect a green docs-only job that skipped its checks", async t => {
  const f = fixture(t);
  const first = await f.read();
  assert.deepEqual(first.unavailable, []);
  assert.deepEqual(first.stale, []);
  assert.deepEqual(first.ci.map(c => [c.name, c.id, c.check.run, c.check.attempt, c.check.revision]), [
    ["Checks (Java 21)", 800, "789", "2", f.change.pr!.merge],
    ["Checks (Java 25)", 801, "789", "2", f.change.pr!.merge],
  ]);
  for (const pin of first.ci) {
    const o = resolveCI(f.change, pin, first.rows).original;
    assert.ok(typeof o === "object" && o.result === "success");
    assert.notEqual(o.check.revision, f.change.pr!.head);
  }
  Object.assign(f.jobs[0], { runner_id: 777, html_url: "https://example.invalid/?token=private" });
  f.jobs[0].steps.push({ name: "Unrelated private data", number: 99, status: "completed", conclusion: "skipped" });
  assert.deepEqual(await f.read(), first);
  for (const job of f.jobs) job.steps[1].conclusion = "skipped";
  const docs = await f.read();
  for (const [i, pin] of docs.ci.entries()) {
    assert.equal(f.jobs[i].conclusion, "success");
    assert.equal(docs.rows[i].jobConclusion,"success");
    assert.equal(docs.rows[i].step, "Run all checks from .factory/setup.json");
    assert.notEqual(docs.rows[i].jobDigest, first.rows[i].jobDigest);
    const o = resolveCI(f.change, pin, docs.rows).original;
    assert.ok(typeof o === "object" && o.result === "skipped" && o.raw === "skipped");
  }
  assert.deepEqual(await f.read(), docs);
});

test("#281 verify the open PR and issue by node ID, base, head, merge and tree, then recheck after reading", async t => {
  const f = fixture(t, "head");
  const initial = await f.read();
  assert.equal(initial.rows[0].revision, f.change.pr!.head);
  const other = actionFixture(f.other, "head");
  assert.equal(f.other.pr!.number, f.change.pr!.number);
  const foreign = await f.read(path => other.get(path.replace(f.base, other.base)));
  assert.deepEqual(foreign.unavailable, ["ci", "ci25"]);
  assert.deepEqual(foreign.rows, []);
  for (const [target, patch] of [[f.linked, { node_id: "different" }], [f.linked, { pull_request: {} }],
    [f.pull, { node_id: "different" }], [f.pull.head.repo, { node_id: "different" }],
    [f.commit, { tree: { sha: "0".repeat(40) } }], [f.run, { workflow_id: 999 }], [f.run, { path: "other.yml" }],
    [f.run, { pull_requests: [] }], [f.run, { event: "push" }]] as const) {
    const id = structuredClone(target);
    Object.assign(target, patch);
    assert.deepEqual((await f.read()).unavailable, ["ci", "ci25"]);
    for (const key of Object.keys(patch)) if (!Object.hasOwn(id, key)) Reflect.deleteProperty(target, key);
    Object.assign(target, id);
  }
  for (const patch of [{ state: "closed" }, { merge_commit_sha: "f".repeat(40) },
    { head: { ...f.pull.head, sha: "e".repeat(40) } }, { base: { ...f.pull.base, sha: "0".repeat(40) } }]) {
    let reads = 0;
    const stale = await f.read(async path => {
      const value = await f.get(path);
      return path.includes("/pulls/") && ++reads === 2 ? { ...f.pull, ...patch } : value;
    });
    assert.deepEqual(stale.rows, []);
    assert.deepEqual(stale.stale, ["ci", "ci25"]);
  }
  f.checks[1].head_sha = f.change.pr!.merge!;
  assert.deepEqual((await f.read()).stale, ["ci25"]);
});

test("#281 one wrong App, absent step, ambiguous job or unavailable check does not erase unrelated evidence", async t => {
  const f = fixture(t);
  for (const patch of [{ app: { id: 1, slug: "github-actions" } }, { app: { id: 123, slug: "lookalike" } },
    { conclusion: "failure" }, { check_suite: { id: 1000 } }, { name: "Different" }]) {
    const result = await f.read(async path => path.endsWith("/check-runs/801") ? { ...f.checks[1], ...patch } : f.get(path));
    assert.deepEqual(result.unavailable, ["ci25"]);
    assert.equal(result.rows[0].id, 800);
  }
  const step = f.jobs[1].steps.pop()!;
  assert.deepEqual((await f.read()).unavailable, ["ci25"]);
  f.jobs[1].steps.push(step, step);
  assert.deepEqual((await f.read()).unavailable, ["ci25"]);
  f.jobs[1].steps.pop();
  step.conclusion = "https://example.invalid/?token=private";
  const malformed = await f.read();
  assert.deepEqual(malformed.unavailable, ["ci25"]);
  assert.doesNotMatch(JSON.stringify(malformed), /private/);
  step.conclusion = "success";
  f.responses.set(f.jobPath, { total_count: 3, jobs: [...f.jobs, { ...f.jobs[1], id: 890 }] });
  assert.deepEqual((await f.read()).unavailable, ["ci25"]);
  f.responses.set(f.jobPath, { total_count: 2, jobs: f.jobs });
  f.responses.delete(f.base + "/check-runs/801");
  assert.deepEqual((await f.read()).unavailable, ["ci25"]);
});

test("#281 fully paginate, distinguish absence from incomplete coverage and never follow receiver URLs", async t => {
  const f = fixture(t);
  const page = f.jobPath.slice(0, -1) + "2";
  const extra = Array.from({ length: 100 }, (_, i) => ({ ...f.jobs[0], id: i + 1, name: "Extra " + i }));
  f.responses.set(f.jobPath, { total_count: 102, jobs: extra });
  const unavailable = await f.read();
  assert.deepEqual(unavailable.unavailable, ["ci", "ci25"]);
  f.responses.set(page, { total_count: 102, jobs: f.jobs });
  const paths: string[] = [];
  const paged = await f.read(async path => { paths.push(path); return f.get(path); });
  assert.equal(paged.rows.length, 2);
  assert.equal(paths.filter(p => p === page).length, 1);
  assert.ok(paths.every(p => p.startsWith(f.base + "/")));
  f.responses.set(page, { total_count: 101, jobs: [f.jobs[0]] });
  assert.deepEqual((await f.read()).unavailable, ["ci", "ci25"]);
  f.responses.set(page, { total_count: 102, jobs: [f.jobs[0], extra[0]] });
  assert.deepEqual((await f.read()).unavailable, ["ci", "ci25"]);
  f.responses.set(f.runPath, { total_count: 0, workflow_runs: [] });
  const empty = await f.read();
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.unavailable, []);
  assert.equal(resolveCI(f.change, empty.ci[0], empty.rows).original, "missing");
  f.responses.delete(f.runPath);
  assert.deepEqual((await f.read()).unavailable, ["ci", "ci25"]);
});

test("#281 a newer attempt or a later workflow run cannot be replaced by an older success", async t => {
  const f = fixture(t);
  const initial = await f.read();
  initial.ci.forEach((pin, i) => Object.assign(f.expected[i], pin));
  const earlier = { ...f.run, id: 700, run_number: 14 };
  f.responses.set(f.runPath, { total_count: 2, workflow_runs: [f.run, earlier] });
  assert.deepEqual(await f.read(), initial);
  f.run.run_attempt = 1;
  assert.deepEqual((await f.read()).stale, ["ci", "ci25"]);
  f.run.run_attempt = 3;
  const pending = { ...f.jobs[0], id: 901, run_attempt: 3, status: "in_progress", conclusion: null,
    completed_at: null, check_run_url: "https://api.github.com" + f.base + "/check-runs/901" };
  f.responses.set(f.jobPath.replace("attempts/2", "attempts/3"), { total_count: 1, jobs: [pending] });
  f.responses.set(f.base + "/check-runs/901", { ...f.checks[0], ...pending });
  const rerun = await f.read();
  assert.equal(rerun.rows.length, 1);
  assert.equal(rerun.ci[1].check.attempt, "3");
  assert.equal(rerun.ci[1].id, Number.MAX_SAFE_INTEGER - 1);
  const o = resolveCI(f.change, rerun.ci[0], rerun.rows).original;
  assert.ok(typeof o === "object" && o.result === "pending" && o.check.attempt === "3");
  assert.equal(resolveCI(f.change, rerun.ci[1], rerun.rows).original, "missing");
  rerun.ci.forEach((pin, i) => Object.assign(f.expected[i], pin));
  f.run.run_attempt = 2;
  assert.deepEqual((await f.read()).stale, ["ci", "ci25"]);
  f.responses.set(f.runPath, { total_count: 1, workflow_runs: [earlier] });
  assert.deepEqual((await f.read()).stale, ["ci", "ci25"]);
});

test("#281 keep the new attempt while a rerun races the read and the next check lookup fails", async t => {
  const f = fixture(t);
  let reads = 0;
  const raced = await f.read(async path => {
    if (path === f.runPath && ++reads === 2) f.run.run_attempt++;
    return f.get(path);
  });
  assert.deepEqual(raced.stale, ["ci", "ci25"]);
  assert.deepEqual(raced.rows, []);
  assert.deepEqual(raced.ci.map(c => c.check.attempt), ["3", "3"]);
  raced.ci.forEach((pin, i) => Object.assign(f.expected[i], pin));
  for (const job of f.jobs) job.run_attempt = 3;
  f.responses.set(f.jobPath.replace("attempts/2", "attempts/3"), { total_count: 2, jobs: f.jobs });
  const partial = await f.read(async path => {
    if (path.endsWith("/check-runs/800")) throw Error("interrupted");
    return f.get(path);
  });
  assert.deepEqual(partial.unavailable, ["ci"]);
  assert.deepEqual(partial.rows.map(r => r.id), [801]);
  partial.ci.forEach((pin, i) => Object.assign(f.expected[i], pin));
  f.run.run_attempt = 2;
  assert.deepEqual((await f.read()).stale, ["ci", "ci25"]);
  f.run.run_attempt = 3;
  assert.deepEqual((await f.read()).rows.map(r => r.id), [800, 801]);
});

test("#281 invalid workflow configuration cannot direct a request outside the trusted repository", async t => {
  const f = fixture(t);
  assert.ok(validActionCheck(f.expected[0]));
  for (const patch of [{ path: "../actions/runs" }, { workflowId: -1 }, { subject: "tag" },
    { name: "a\nb" }, { appId: 0 }, { steps: [] }, { steps: ["test", "test"] }])
    assert.equal(validActionCheck({ ...f.expected[0], ...patch }), false);
  f.change.pr!.repo = "../other";
  let calls = 0;
  assert.deepEqual((await f.read(async () => { calls++; })).unavailable, ["ci", "ci25"]);
  assert.equal(calls, 0);
});
