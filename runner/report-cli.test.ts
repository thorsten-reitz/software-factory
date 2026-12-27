import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Container, Phase } from "./config.ts";
import type { Reservation } from "./issues.ts";
import { parseEvent, reportEvents } from "./report-events.ts";

const cli = fileURLToPath(new URL("../image/bin/factory-report", import.meta.url));
function setup(t: TestContext) {
  const work = mkdtempSync(join(tmpdir(), "sf-report-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const path = (name: string) => join(work, name);
  const read = (name: string) => JSON.parse(readFileSync(path(name), "utf8"));
  const env = { ...process.env, FACTORY_WORK: work, FACTORY_REPORT_PROTOCOL: "1", FACTORY_SESSION: "session",
    ACCEPT_HEAD: "", ATTEMPT: "attempt-1", REPO: "acme/tool", ISSUE: "17", MODE: "new", PHASE: "build", FACTORY_LANGUAGE: "en" };
  mkdirSync(path("repo"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path("repo"), encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false",
    "commit", "-qm", "test", "--allow-empty");
  const head = git("rev-parse", "HEAD");
  const context = (phase: Phase): [Container, Reservation] => {
    const ref: Reservation = { sessionId: env.FACTORY_SESSION, attempt: env.ATTEMPT, revision: "rev", head,
      reporting: { version: 1, identity: "1/2/bot", mode: env.MODE, base: "main", checkout: head } };
    return [{ phase, repo: env.REPO, issue: 17, mode: env.MODE, sessionId: ref.sessionId, attempt: ref.attempt, head,
      name: "job", running: false, startedAt: "", finishedAt: "", exitCode: 0 }, ref];
  };
  return { work, path, read, env, context, head };
}

test("an attempt queues ordered, self-contained events with the checkout SHA and keeps progress visible", t => {
  const { work, path, read, env, context, head } = setup(t);
  const emit = (stage: string, summary: string, step = "") => {
    const status = { phase: "build", status: step ? "working" : "failed", step, summary, question: "",
      attempt: env.ATTEMPT, at: "2026-12-20T01:02:03Z", pr: "", needs: [], update: false, unresolved: false };
    writeFileSync(path("tmp"), JSON.stringify(status));
    return spawnSync(process.execPath, [cli + "-event.mjs", path("tmp"), stage, ""], { env, encoding: "utf8" });
  };
  for (const step of ["architecture", "implementing"]) {
    const r = emit(step, "Prüfung", step);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read("status.json").step, step);
  }
  assert.deepEqual(read("report-000002.json"), { ...read("status.json"), version: 1, sequence: 2, stage: "implementing",
    repo: env.REPO, issue: 17, mode: env.MODE, sha: head, body: "" });
  const steps = readFileSync(path("steps.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(steps.map(s => [s.step, s.attempt]), [["architecture", "attempt-1"], ["implementing", "attempt-1"]]);
  assert.notEqual(emit("failed", "x".repeat(60_011)).status, 0);
  assert.notEqual(emit("failed", "<!-- factory-attempt:other -->").status, 0);
  assert.equal(emit("failed", "stop").status, 0);
  assert.notEqual(emit("failed", "again").status, 0);
  assert.equal(read("report-000003.json").summary, "stop");
  assert.equal(read("status.json").summary, "stop");
  assert.equal(existsSync(path("report-000004.json")), false);
  const parsed = reportEvents(work, ...context("build"));
  assert.deepEqual(parsed.map(e => [e.stage, e.progress]), [["architecture", true], ["implementing", true], ["failed", false]]);
});

test("a retried report cannot replace acceptance evidence or inject a second terminal", t => {
  const { work, path, read, env, context, head } = setup(t);
  const post = (body: string) => {
    writeFileSync(path("report.md"), body);
    writeFileSync(path("tmp"), JSON.stringify({ status: "review", phase: "accept", attempt: env.ATTEMPT,
      step: "", at: "2026-12-20T01:02:03Z", update: false, unresolved: false, needs: [], criteria: { passed: 3, total: 3 },
      summary: "Passed", question: "", prComment: true, pr: "https://github.com/acme/tool/pull/42" }));
    return spawnSync(process.execPath, [cli + "-event.mjs", path("tmp"), "review", path("report.md")],
      { env: { ...env, PHASE: "accept" }, encoding: "utf8" });
  };
  assert.notEqual(post("x".repeat(200_001)).status, 0);
  assert.notEqual(post(" ").status, 0);
  const result = post("Prüfung\nOK\n");
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(post("replacement").status, 0);
  assert.equal(read("report-000001.json").stage, "accepted");
  assert.equal(read("report-000001.json").body, "Prüfung\nOK\n");
  assert.equal(read("status.json").body, undefined);
  assert.equal(existsSync(path("report-000002.json")), false);
  const accepted = parseEvent(read("report-000001.json"), ...context("accept"));
  assert.equal(accepted.sha, head);
  assert.equal(accepted.prComment, true);
  assert.equal(accepted.body, "Prüfung\nOK\n");
  assert.deepEqual(accepted.criteria, { passed: 3, total: 3 });
  assert.deepEqual(reportEvents(work, ...context("accept")), [accepted]);
});

test("the writer refuses to overflow the host's per-attempt queue", t => {
  const { path, env } = setup(t);
  const pending = JSON.stringify({ stage: "checking" }).padEnd(200_000);
  for (let i = 1; i <= 10; i++) writeFileSync(path("report-" + String(i).padStart(6, "0") + ".json"), pending);
  writeFileSync(path("tmp"), JSON.stringify({ attempt: env.ATTEMPT, phase: "check", summary: "Done", question: "" }));
  const result = spawnSync(process.execPath, [cli + "-event.mjs", path("tmp"), "approved", ""], { env, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /queue too large/);
  assert.equal(existsSync(path("report-000011.json")), false);
});

// The host reads a report only after the run has ended. What it refused then used to be lost although the command had
// answered "Queued". So whatever the command accepts must also pass the host, for every stage, phase and spelling.
test("every report the command queues is one the host accepts", t => {
  const { path, read, env, context, head } = setup(t);
  const url = "https://github.com/acme/tool/pull/42";
  const statuses: Record<string, string> = { built: "accepting", accepted: "review", updated: "review", unresolved: "review", rework: "working" };
  const steps = ["architecture", "implementing", "verifying"];
  writeFileSync(path("report.md"), "Findings\n");
  const emit = (phase: Phase, stage: string, extra: object, body = "", vars = {}) => {
    rmSync(path("report-000001.json"), { force: true });
    const progress = stage === "checking" || steps.includes(stage);
    const status = progress && phase !== "check" ? phase === "build" && stage !== "checking" ? "working" : "accepting" : statuses[stage] ?? stage;
    writeFileSync(path("tmp"), JSON.stringify({ status, step: phase === "build" && steps.includes(stage) ? stage : "", phase, attempt: env.ATTEMPT,
      at: "2026-12-20T01:02:03Z", summary: "Summary", question: "", pr: "", needs: [], update: false, unresolved: stage === "unresolved", ...extra }));
    const run = spawnSync(process.execPath, [cli + "-event.mjs", path("tmp"), stage, body && path(body)], { env: { ...env, PHASE: phase, ...vars }, encoding: "utf8" });
    assert.equal(existsSync(path("report-000001.json")), run.status === 0, run.stderr);
    if (run.status !== 0) return run.stderr;
    const [c, ref] = context(phase);
    return parseEvent(read("report-000001.json"), c, { ...ref, reporting: { ...ref.reporting!, mode: vars.MODE ?? env.MODE } });
  };
  let queued = 0;
  for (const phase of ["check", "build", "accept"] as const) for (const stage of ["checking", ...steps, "approved", "waiting", "rejected",
    "question", "failed", "built", "updated", "accepted", "rework", "unresolved"]) for (const [extra, body] of [[{}, ""],
    [{ pr: "#42", question: "Which?", needs: [8] }, ""], [{ pr: url, question: "Which?", needs: [8] }, "report.md"]] as const)
      if (typeof emit(phase, stage, extra, body, { MODE: stage === "updated" ? "update" : "new" }) !== "string") queued++;
  assert.ok(queued >= 40, String(queued)); // the loop must not pass because everything was refused
  assert.match(String(emit("build", "updated", { pr: url })), /only allowed in an update run/);

  for (const pr of [url, "42", "#42", url + "/files", url + "#issuecomment-1", url.toUpperCase().replace("HTTPS", "https"), " " + url + " "]) {
    const built = emit("build", "built", { pr });
    assert.equal(typeof built !== "string" && built.pr, url, pr);
  }
  for (const pr of ["", "0", "main", "https://github.com/other/tool/pull/42", url + "x"]) assert.match(String(emit("build", "built", { pr })), /--pr must name/, pr);
  assert.match(String(emit("build", "failed", {}, "report.md")), /into the summary/);
  assert.match(String(emit("build", "question", { question: "Which?" }, "report.md")), /into the summary/);
  assert.match(String(emit("build", "approved", {})), /not a report of the phase build/);
  assert.match(String(emit("accept", "accepted", { pr: url }, "report.md", { ACCEPT_HEAD: "c".repeat(40) })), /git checkout c{40}/);
  assert.equal(typeof emit("accept", "accepted", { pr: url }, "report.md", { ACCEPT_HEAD: head }), "object");
});

const shell = process.platform !== "win32" && spawnSync("jq", ["--version"]).status === 0;
test("only an older runner uses direct publication, including for the same question", { skip: !shell }, t => {
  const { work, path, read, env, context } = setup(t);
  writeFileSync(path("gh"), '#!/bin/sh\necho "$1 $2" >> "$FACTORY_WORK/calls"\nif [ "$2" = comment ]; then cat > "$FACTORY_WORK/comment"; fi\n', { mode: 0o755 });
  const ask = (protocol: string) => spawnSync("bash", [cli, "question", "Which?", "--question", "Choose",
    "--option", "A", "--option", "B", "--recommend", "2"], { encoding: "utf8",
    env: { ...env, PHASE: "check", PATH: work + ":" + process.env.PATH, FACTORY_REPORT_PROTOCOL: protocol } });
  assert.notEqual(ask("2").status, 0);
  const queued = ask("1");
  assert.equal(queued.status, 0, queued.stderr);
  assert.equal(existsSync(path("calls")), false);
  assert.equal(existsSync(path("report-intent.json")), false);
  assert.deepEqual(read("report-000001.json").options, ["A", "B"]);
  assert.equal(read("report-000001.json").recommend, 2);
  assert.equal(reportEvents(work, ...context("check"))[0].stage, "question");
  const legacy = ask("");
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(readFileSync(path("calls"), "utf8"), /issue edit\nissue comment/);
  assert.match(readFileSync(path("comment"), "utf8"), /software-factory:question:check/);
  assert.equal(existsSync(path("report-000002.json")), false);
});

test("acceptance queues evidence and review fields without contacting GitHub", { skip: !shell }, t => {
  const { work, path, read, env, context } = setup(t);
  writeFileSync(path("gh"), '#!/bin/sh\ntouch "$FACTORY_WORK/calls"; exit 1\n', { mode: 0o755 });
  writeFileSync(path("report.md"), "Prüfung\nOK\n");
  const queued = spawnSync("bash", [cli, "review", "Passed", "--pr", "https://github.com/acme/tool/pull/42",
    "--body-file", path("report.md"), "--criteria", "3/3", "--assessment", "safe", "--assessment-reason", "OK",
    "--assumption", "No changes"], { encoding: "utf8", env: { ...env, PHASE: "accept", PATH: work + ":" + process.env.PATH } });
  assert.equal(queued.status, 0, queued.stderr);
  const event = read("report-000001.json");
  assert.equal(parseEvent(event, ...context("accept")).stage, "accepted");
  assert.equal(event.stage, "accepted");
  assert.equal(event.body, "Prüfung\nOK\n");
  assert.equal(event.prComment, true);
  assert.deepEqual(event.criteria, { passed: 3, total: 3 });
  assert.deepEqual(event.assumptions, ["No changes"]);
  assert.equal(read("status.json").body, undefined);
  assert.equal(existsSync(path("calls")), false);
});
