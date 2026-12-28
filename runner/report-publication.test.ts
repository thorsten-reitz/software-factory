import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureBoard, resetBoardForTests } from "./board.ts";
import { gateRed } from "./ci.ts";
import type { Comment, Config, Container, Phase } from "./config.ts";
import { waitingFor } from "./dependencies.ts";
import { getState, lastFactoryMarker, setState, type Reservation } from "./issues.ts";
import { readClarification } from "./clarification.ts";
import { setContainerUid } from "./jobfiles.ts";
import { finish, reconcile, runningStage } from "./jobs.ts";
import { parseEvent, reportEvents, reportIdentity, reportProtocol } from "./report-events.ts";
import { currentReport, deliverReport, MAX_REPEATS, reportRemote } from "./report-publication.ts";
import { questionOptions } from "./report.ts";
import { mounts, revisionOf, sessions } from "./session-work.ts";
import { BOARD } from "./strings.ts";

const repo = "one/tool", pr = "https://github.com/one/tool/pull/12", head = "a".repeat(40), base = "b".repeat(40);
const app = { slug: "one-factory", appId: 1, installationId: 2, keyFile: "unused" };
const author = { login: "one-factory" };
const when = new Date().toISOString();
setContainerUid(process.getuid?.() ?? 1001);

// Exercise the actual session, state machine, GitHub queries and board writer with recording
// doubles for the CLI. No server credentials or live GitHub or Docker operations.
async function fixture(t: TestContext, phase: Phase, mode: "new" | "update" = "new") {
  const dataDir = mkdtempSync(join(tmpdir(), "reports-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir, maxReworks: 1, repos: [repo], language: "en", label: "factory", githubApps: { one: app },
    project: { number: 1, owner: "one" } } as Config;
  const task = { number: 7, state: "OPEN", updatedAt: when, createdAt: when, lastEditedAt: null, content: { nodes: [] }, title: "Task", body: "Work", url: "https://github.com/one/tool/issues/7",
    labels: [{ name: "factory" }, { name: "factory:" + runningStage(phase) }], comments: [] as Comment[] };
  const evidence: Comment[] = [], labels: string[] = [], board: string[] = [];
  // The issue's timeline as GitHub keeps it, written only by the publication code itself.
  const timeline: object[] = [{ __typename: "LabeledEvent", id: "label-0", createdAt: when, label: task.labels[1] }];
  const change = { outage: false, drop: "", behind: 0, sha: head, diff: "", own: true, forks: 0, uploaded: "", diffs: 0, rotate: false, merges: "", state: "OPEN" };
  const old = (globalThis as any).Bun;
  t.after(() => { (globalThis as any).Bun = old; resetBoardForTests(); });
  const conn = <T>(nodes: T[]) => ({ nodes, totalCount: nodes.length });
  const output = (cmd: string[]) => {
    const call = cmd.slice(0, 3).join(" ");
    if (cmd[0] === "docker") return "";
    if (call === "gh api graphql") {
      if (change.outage) throw Error("GitHub unavailable");
      // Like GitHub: every pull request whose branch has this name, forks included, oldest first, and only the last ones asked for
      const pull = { number: 12, url: pr, headRefOid: change.sha, state: change.state, author, baseRefName: "main", isCrossRepository: false, comments: conn(evidence) };
      const pulls = [...(change.own ? [pull] : []), ...Array.from({ length: change.forks }, (_, i) => ({ ...pull, number: 20 + i,
        url: pr.replace("12", String(20 + i)), headRefOid: "f".repeat(40), author: { login: "stranger" }, isCrossRepository: true, comments: conn([]) }))];
      const windows = [...cmd.join(" ").matchAll(/pullRequests\(headRefName:\$branch,last:(\d+)/g)].map(m => Number(m[1]));
      return JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main", target: { oid: base } },
        ref: { target: { oid: change.sha } }, latest: { ...conn(pulls), nodes: pulls.slice(-windows[0]) },
        issue: { ...task, labels: conn(task.labels), comments: conn(task.comments) },
        pullRequests: { ...conn(pulls), nodes: pulls.slice(-windows[1]) } } } });
    }
    if (call === "gh issue view") return JSON.stringify(task);
    if (call === "gh issue edit") {
      const label = cmd[cmd.indexOf("--add-label")+1];
      labels.push(label);
      if (!task.labels.some(l => l.name === label))
        timeline.push({ __typename: "LabeledEvent", id: "label-" + timeline.length, createdAt: when, label: { name: label } });
      task.labels[1] = { name: label };
      return "";
    }
    if (call === "gh project view" || call === "gh project item-add") return '{"id":"some-id"}';
    if (call === "gh project field-list") return JSON.stringify({ fields: [
      { id: "status", name: "Status", options: Object.entries(BOARD.en.status).map(([id, x]) => ({ id, name: x.name })) },
      { id: "step", name: BOARD.en.stepField, options: Object.entries(BOARD.en.steps).map(([id, name]) => ({ id, name })) }] });
    if (call === "gh project item-edit") {
      if (cmd.includes("status")) board.push(cmd.at(-1)!);
      return "";
    }
    if (call === "gh pr diff") { change.diffs++; return change.diff; }
    if (call.endsWith("/branches/factory-assets")) return "{}";
    if (cmd.includes("PUT")) throw Error("Upload response lost");
    if (call.includes("/contents/screenshots/")) return change.uploaded;
    if (cmd.includes(".behind_by")) return String(change.behind);
    if (cmd[2]?.includes("/compare/")) return cmd.some(x => x.includes("select(.parents")) ? change.merges : "";
    if (cmd[2]?.includes("/git/ref/")) return head;
    if (cmd[2]?.endsWith("setup.json")) return JSON.stringify({ content: Buffer.from('{"language":"en"}').toString("base64") });
    if (call === "gh api repos/one/tool") return "main";
    throw Error("Unexpected command " + cmd.join(" "));
  };
  (globalThis as any).Bun = { spawn(cmd: string[], opts: { stdin: Blob }) {
    const target = cmd[2] === "comment" ? "issue" : cmd.includes("POST") ? "pr" : cmd[2] === "edit" ? "label" : "";
    const response = target === "issue" || target === "pr" ? "" : output(cmd);
    const exited = (async () => {
      if (target === "issue" || target === "pr") {
        const input = await opts.stdin.text();
        if (target === "pr") assert.ok(cmd.includes("repos/one/tool/issues/12/comments"));
        else assert.equal(cmd[3], "7");
        const written = { author, body: target === "issue" ? input : JSON.parse(input).body, createdAt: when };
        (target === "issue" ? task.comments : evidence).push(written);
        if (target === "issue") timeline.push({ __typename: "IssueComment", ...written, updatedAt: when, isMinimized: false,
          url: task.url + "#issuecomment-" + (timeline.length + 1) });
        if (change.rotate) cfg.githubApps = { one: { ...app, installationId: 3 } };
      }
      if (target && change.drop === target) { change.drop = ""; return 1; }
      return 0;
    })();
    return { exited, stdout: new Blob([response]).stream(), stderr: new Blob(["lost response"]).stream(), kill() {} };
  } };
  resetBoardForTests();
  await ensureBoard(cfg);
  const store = sessions(cfg);
  const { sessionId } = store.create({ repo, issue: 7, phase, originalMode: mode, role: phase, driver: "claude-code",
    model: "opus", effort: "default" }, "Task");
  const attempt = "one__tool-7-" + phase + "-first";
  const s = store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt, startedAt: when, outcome: "running",
    imageDigest: "sha256:" + head.padEnd(64, "a"), cliVersion: "1" }, "prompt");
  const revision = await revisionOf(cfg, repo, task), { work } = mounts(cfg, s, revision);
  const ref: Reservation = { sessionId, attempt, revision, head,
    reporting: { version: 1, identity: reportIdentity(cfg, repo)!, mode, base: "main", checkout: head, pr: phase === "accept" ? pr : undefined } };
  setState(cfg, repo, 7, { active: ref });
  const c: Container = { name: "sf-one-tool-7", repo, issue: 7, sessionId, phase, mode, head, attempt, running: false,
    exitCode: 0, startedAt: when, finishedAt: when };
  const raw = (stage: string, status = stage, extra = {}) => ({ version: 1, repo, issue: 7, phase, mode, attempt, stage, status,
    step: "", sha: head, at: when, summary: "result", body: "", question: "", needs: [], pr: "", unresolved: false, update: false, ...extra });
  const write = (data: object, file = "report-000001.json") =>
    writeFileSync(join(work, file), JSON.stringify(file.startsWith("report-") ? { sequence: Number(file.slice(7, 13)), ...data } : data));
  const run = async () => finish(cfg, c);
  const state = () => getState(cfg, repo, 7);
  // What the workspace shows for this issue, read from that timeline
  const clarification = (events = timeline) => readClarification(cfg, repo, 7, async () => JSON.stringify({ data: { repository: {
    id: "repo-id", nameWithOwner: repo, visibility: "PRIVATE", issue: { ...task, id: "issue-seven", labels: conn(task.labels),
      timelineItems: { nodes: [...events], pageInfo: { hasPreviousPage: false } } } } } }));
  return { cfg, c, task, ref, write, work, raw, run, state, board, labels, evidence, change, timeline, clarification };
}

test("login mode skips inspection, an App requires v1 on the pinned image before minting", async () => {
  const cfg = { githubApps: { one: app, two: { ...app, slug: "two", installationId: 4 } } } as Config;
  const inspect = async (cmd: string[]) => { assert.equal(cmd[2], "sha256:pinned"); return "1\n"; };
  assert.equal(await reportProtocol(cfg, "legacy/tool", "old", inspect), undefined);
  await assert.rejects(reportProtocol(cfg, repo, "old", async () => "<no value>"), /Rebuild/);
  assert.equal(await reportProtocol(cfg, repo, "sha256:pinned", inspect), "1/2/one-factory");
  assert.equal(await reportProtocol(cfg, "two/tool", "sha256:pinned", inspect), "1/4/two");
});

for (const stage of ["question", "waiting", "approved", "rejected"]) test(stage + " uses the host label, comment and board", async t => {
  const f = await fixture(t, "check");
  f.write(f.raw("checking"));
  const data = stage === "question" ? { question: "Which?", options: ["A", "B"], recommend: 2 } :
    stage === "waiting" ? { needs: [8, 11] } : stage === "rejected" ? { question: "Fix?" } : {};
  f.write(f.raw(stage, stage, data), "report-000002.json");
  f.write({ status: "review" }, "status.json");
  await f.run();
  assert.deepEqual(f.labels, ["factory:" + stage]);
  assert.deepEqual(f.board, [stage]);
  assert.equal(f.task.comments.length, 1);
  assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: stage, phase: "check" });
  assert.equal(f.state().delivery, undefined);
  if (stage === "question") assert.deepEqual(questionOptions(f.cfg, repo, 7), { options: ["A", "B"], recommend: 2 });
  if (stage === "waiting") assert.deepEqual(waitingFor(f.task, f.cfg, repo), [8, 11]);
  if (["approved", "waiting"].includes(stage)) assert.equal(f.state().scenarios?.revision, f.ref.revision);
});

for (const phase of ["check", "build", "accept"] as const) for (const drop of ["", "issue", "label"])
  test(`the workspace offers an answer to a question published by the App (${phase}${drop && ", lost " + drop + " response"})`, async t => {
    const f = await fixture(t, phase);
    f.write(f.raw("question", "question", { question: "Which format?", options: ["CSV", "JSON"], recommend: 2 }));
    f.change.drop = drop;
    if (drop) {
      await assert.rejects(f.run(), /lost response/);
      assert.ok(await reconcile(f.cfg, repo, f.task, []));
    } else await f.run();
    const question = await f.clarification();
    assert.equal(question?.text, "Which format?");
    assert.deepEqual(question.details?.options, ["CSV", "JSON"]);
    assert.equal(question.details.recommend, 2);
    assert.match(question.comment, /\/issues\/7#issuecomment-\d+$/);
  });

test("only the App's own question directly before its label is offered in the workspace", async t => {
  const f = await fixture(t, "check");
  f.cfg.allowedUsers = ["alice"];
  f.write(f.raw("question", "question", { question: "Which format?" }));
  await f.run();
  const [start, comment, label] = f.timeline as [object, Comment, object];
  assert.deepEqual((await f.clarification())?.details?.options, []);
  const by = (login: string) => ({ ...comment, author: { login }, body: "CSV, please." });
  // GitHub orders events of the same second as it likes.
  assert.ok((await f.clarification([start, label, comment]))?.details);
  assert.ok((await f.clarification([start, comment, by("stranger"), label, by("stranger")]))?.details);
  for (const [why, events] of Object.entries({
    "answered before the label": [start, comment, by("alice"), label],
    "answered after the label": [start, comment, label, by("alice")],
    "another status since": [start, comment, start, label],
    "labelled again": [start, comment, label, label],
    "no stamp": [start, { ...comment, body: comment.body.replace(/<!-- factory-publication:.*-->\n/, "") }, label],
    "another author": [start, { ...comment, author: { login: "stranger" } }, label],
    "missing comment": [start, label],
  })) assert.equal(await f.clarification(events), null, why);
});

for (const stage of ["accepted", "unresolved", "rework", "update"]) test(stage + " preserves evidence and the CI handoff", async t => {
  const f = await fixture(t, "accept");
  if (stage === "unresolved") f.cfg.maxReworks = 0;
  if (stage === "update") f.change.behind = 3;
  const rework = stage === "rework";
  f.write(f.raw(stage === "update" ? "accepted" : stage, rework ? "working" : "review",
    { body: "Evidence on this commit", unresolved: stage === "unresolved", pr: rework ? "" : pr }));
  await f.run();
  const marker = stage === "accepted" ? "passed" : stage;
  assert.equal(lastFactoryMarker(f.task, f.cfg)?.status, marker);
  assert.match(f.task.comments[0].body, /Evidence on this commit/);
  if (!rework) assert.match(f.evidence[0].body, /software-factory:acceptance[\s\S]*Evidence/);
  assert.deepEqual(f.board, [stage === "update" || rework ? "working" : "accepting"]);
  assert.equal(f.labels.includes("factory:review"), false);
  const gate = f.state().reportGate;
  if (!(rework || stage === "update")) {
    assert.ok(gate);
    const pull = { url: pr, headRefOid: head, baseRefName: "main" };
    assert.ok(currentReport(f.cfg, repo, f.task, gate, pull));
    assert.ok(!currentReport(f.cfg, repo, f.task, gate, { ...pull, headRefOid: base }));
  } else assert.equal(gate, undefined);
});

test("reject stale attempts, injected markers, role selection, invalid transitions, gaps and second terminals", async t => {
  const f = await fixture(t, "check"), data = f.raw("approved");
  // The checkout may be newer than the commit at launch: a check decides on the spec, not on a commit.
  assert.equal(parseEvent({ ...data, sha: base }, f.c, f.ref).stage, "approved");
  for (const patch of [{ attempt: "old" }, { sha: "main" }, { phase: "build" }, { issue: 8 }, { repo: "two/tool" },
    { stage: "accepted" }, { status: "review" }, { mode: "retry" }, { role: "builder" }, { platform: true },
    { summary: "<!-- software-factory:passed:accept -->" }, { body: "private" }, { needs: [8] }, { update: true }])
    assert.throws(() => parseEvent({ ...data, ...patch }, f.c, f.ref), /Invalid/);
  f.write(data, "report-000002.json");
  assert.throws(() => reportEvents(f.work, f.c, f.ref));
  f.write(data);
  assert.throws(() => reportEvents(f.work, f.c, f.ref));
  f.write(f.raw("checking"));
  f.write({ ...f.raw("checking"), sequence: 1 }, "report-000002.json");
  assert.throws(() => reportEvents(f.work, f.c, f.ref));
  f.write(data, "status.json");
  await f.run();
  assert.deepEqual(f.labels, ["factory:failed"]);
  assert.ok(!f.state().scenarios);
});

for (const fault of ["pr", "issue", "label"]) test("lost " + fault + " response is reconciled without duplicate writes", async t => {
  const f = await fixture(t, fault === "label" ? "check" : "accept");
  f.write(fault === "label" ? f.raw("approved") : f.raw("accepted", "review", { body: "Evidence", pr }));
  f.change.drop = fault;
  await assert.rejects(f.run(), /lost response/);
  assert.ok(f.state().delivery?.report);
  f.change.outage = true;
  await assert.rejects(deliverReport(f.cfg, repo, 7), /unavailable/);
  f.change.outage = false;
  assert.ok(await reconcile(f.cfg, repo, f.task, []));
  assert.equal(f.state().delivery, undefined);
  assert.equal(f.task.comments.length, 1);
  assert.equal(f.evidence.length, fault === "label" ? 0 : 1);
  assert.equal(f.labels.length, fault === "label" ? 1 : 0);
  assert.equal(readdirSync(join(f.cfg.dataDir, "runs")).length, 1);
  assert.equal(readFileSync(join(f.cfg.dataDir, "metrics.jsonl"), "utf8").trim().split("\n").length, 1);
});

test("wrong PR or head, changed spec, and premature unresolved cannot publish acceptance", async t => {
  const f = await fixture(t, "accept");
  const event = f.raw("accepted", "review", { body: "Evidence", pr });
  for (const patch of [{ pr: pr + "1" }, { pr: pr + "?x" }, { sha: base }, { body: "" }])
    assert.throws(() => parseEvent({ ...event, ...patch }, f.c, f.ref));
  f.write({ ...event, stage: "unresolved", unresolved: true });
  await f.run();
  assert.deepEqual(f.labels, ["factory:failed"]);
  assert.equal(f.evidence.length, 0);
});

for (const forks of [1, 60]) test(`${forks} pull request(s) from forks with the same branch name change nothing for the factory's own`, async t => {
  const f = await fixture(t, "accept");
  f.change.forks = forks;
  const remote = await reportRemote(repo, 7);
  assert.deepEqual([remote.pull?.url, remote.latest?.number, remote.ambiguous, remote.truncated], [pr, 12, false, false]);
  f.write(f.raw("accepted", "review", { body: "Evidence", pr }));
  await f.run();
  assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: "passed", phase: "accept" });
  assert.equal(f.evidence.length, 1);
  assert.equal(f.state().reportGate?.pr, pr);
});

test("a pull request from a fork alone is no report target: nothing is published to it", async t => {
  const f = await fixture(t, "accept");
  Object.assign(f.change, { own: false, forks: 1 });
  const remote = await reportRemote(repo, 7);
  assert.deepEqual([remote.pull, remote.latest, remote.ambiguous, remote.truncated], [undefined, undefined, false, false]);
  f.write(f.raw("accepted", "review", { body: "Evidence", pr }));
  await f.run();
  assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: "failed", phase: "accept" });
  assert.match(f.task.comments.at(-1)!.body, /no longer open/);
  assert.deepEqual([f.evidence.length, f.state().reportGate], [0, undefined]);
  // A first build must open its own: a fork's pull request does not count as the result
  const b = await fixture(t, "build");
  Object.assign(b.change, { own: false, forks: 1 });
  b.write(b.raw("built", "accepting", { pr: pr.replace("12", "20") }));
  b.write({ sha: head, ok: true, results: [{ name: "secret-scan", exit: 0 }] }, "verify.json");
  await b.run();
  assert.deepEqual(lastFactoryMarker(b.task, b.cfg), { status: "failed", phase: "build" });
});

test("more pull requests than GitHub returns at once: the target is unclear, so nothing is published", async t => {
  const f = await fixture(t, "accept");
  f.change.forks = 101;
  await assert.rejects(reportRemote(repo, 7), /Ambiguous/);
});

for (const fault of ["sha", "spec"]) test("a changed " + fault + " invalidates a queued decision", async t => {
  const f = await fixture(t, "accept");
  f.write(f.raw("accepted", "review", { body: "Evidence", pr }));
  f.change.drop = "pr";
  await assert.rejects(f.run());
  if (fault === "sha") f.change.sha = base;
  else f.task.body = "other task";
  await assert.rejects(deliverReport(f.cfg, repo, 7), /changed/);
  assert.equal(f.task.comments.length, 0);
  assert.equal(f.evidence.length, 1);
});

const accepted = { body: "Evidence", pr };
const last = (f: Awaited<ReturnType<typeof fixture>>) => f.task.comments.at(-1)!.body;

// Before, each of these ended as "did not report a result" or was tried again on every pass without an end.
for (const stage of ["accepted", "rework"]) for (const queued of [false, true])
  test(`commits during acceptance (${stage}, ${queued ? "report queued" : "run just ended"}) start it again for the new commit`, async t => {
    const f = await fixture(t, "accept");
    f.write(f.raw(stage, stage === "rework" ? "working" : "review", stage === "rework" ? { body: "Findings" } : accepted));
    if (queued) {
      f.change.drop = stage === "rework" ? "issue" : "pr";
      await assert.rejects(f.run(), /lost response/);
      f.task.comments.length = 0;
    }
    f.change.sha = base;
    if (queued) assert.ok(await reconcile(f.cfg, repo, f.task, [])); else await f.run();
    assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: "moved", phase: "accept" });
    assert.deepEqual(f.task.labels.map(l => l.name), ["factory", "factory:accepting"]);
    assert.match(last(f), new RegExp(base.slice(0, 7)));
    assert.equal(f.evidence.length, queued && stage === "accepted" ? 1 : 0);
    assert.deepEqual([f.state().active, f.state().delivery, f.state().reportGate], [undefined, undefined, undefined]);
    assert.equal(readFileSync(join(f.cfg.dataDir, "metrics.jsonl"), "utf8").trim().split("\n").length, 1);
  });

test("the acceptance is not repeated for merge commits, broken rules or an endless stream of pushes", async t => {
  for (const [change, marker, text] of [
    [{ merges: "ccccccc\tSomeone\tMerge main" }, "reverify:build", /Merge main/],
    [{ diff: "features/PROJ-1-name/spec.md" }, "failed:build", /spec\.md/],
  ] as const) {
    const f = await fixture(t, "accept");
    f.write(f.raw("accepted", "review", accepted));
    Object.assign(f.change, change, { sha: base });
    await f.run();
    assert.ok(last(f).startsWith("<!-- software-factory:" + marker), last(f));
    assert.match(last(f), text);
  }
  const f = await fixture(t, "accept");
  for (let i = 0; i < MAX_REPEATS; i++) f.task.comments.push({ author, body: "<!-- software-factory:moved:accept -->\n", createdAt: when });
  f.write(f.raw("accepted", "review", accepted));
  f.change.sha = base;
  await f.run();
  assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: "failed", phase: "accept" });
  assert.match(last(f), /changed 3 times/);
});

for (const queued of [false, true]) test("a human's status wins over the run's result, " + (queued ? "report queued" : "run just ended"), async t => {
  const f = await fixture(t, "check");
  f.write(f.raw("approved"));
  if (queued) {
    f.change.drop = "issue";
    await assert.rejects(f.run(), /lost response/);
    f.task.comments.length = 0;
  }
  f.task.labels[1] = { name: "factory:rejected" };
  if (queued) assert.ok(await reconcile(f.cfg, repo, f.task, [])); else await f.run();
  assert.equal(f.task.labels[1].name, "factory:rejected");
  assert.deepEqual([f.state().active, f.state().delivery], [undefined, undefined]);
  // The note names the result, but is no factory marker: it neither changes the state nor hides an answer.
  assert.match(last(f), /factory:rejected[\s\S]*`approved`[\s\S]*result/);
  assert.equal(lastFactoryMarker(f.task, f.cfg), null);
});

test("a human's status also wins when they changed the task, the pull request or the branch as well", async t => {
  const changes: ((f: Awaited<ReturnType<typeof fixture>>) => void)[] =
    [f => { f.task.body = "Other work"; }, f => { f.change.state = "CLOSED"; }, f => { f.change.sha = "d".repeat(40); }];
  for (const [phase, stage, status, extra] of [["accept", "accepted", "review", accepted], ["build", "built", "accepting", { pr }]] as const)
    for (const queued of [false, true]) for (const also of changes) {
      const f = await fixture(t, phase);
      f.write(f.raw(stage, status, extra));
      if (phase === "build") f.write({ ok: true, sha: head, results: [{ name: "secret-scan", exit: 0 }] }, "verify.json");
      if (queued) {
        f.change.drop = "issue";
        await assert.rejects(f.run(), /lost response/);
        f.task.comments.length = 0;
      }
      f.labels.length = 0;
      f.task.labels[1] = { name: "factory:question" };
      also(f);
      if (queued) assert.ok(await reconcile(f.cfg, repo, f.task, [])); else await f.run();
      assert.deepEqual(f.labels, [], phase + queued);
      assert.deepEqual([f.state().active, f.state().delivery, f.state().reportGate], [undefined, undefined, undefined]);
      assert.equal(f.task.comments.length, 1);
      assert.match(last(f), new RegExp("factory:question[^]*`" + stage + "`[^]*result"));
    }
});

test("a second status label or a half-finished label change does not block the report", async t => {
  const f = await fixture(t, "check");
  f.write(f.raw("approved"));
  f.task.labels.push({ name: "factory:failed" });
  await f.run();
  assert.equal(lastFactoryMarker(f.task, f.cfg)?.status, "approved");
  assert.equal(f.state().delivery, undefined);
});

test("the issue names the real reason when a result cannot be used", async t => {
  for (const [prepare, reason] of [
    [f => { f.write(f.raw("accepted", "review", accepted)); f.task.body = "Other work"; }, /changed during the run/],
    [f => { f.write(f.raw("accepted", "review", accepted)); f.change.state = "CLOSED"; }, /no longer open/],
    [f => f.write(f.raw("accepted", "review", { ...accepted, pr: "#12" })), /cannot accept \(`pr`\)/],
    [f => f.write(f.raw("unresolved", "review", { ...accepted, unresolved: true })), /cannot accept \(`unresolved`\)/],
    [() => {}, /did not report a result/],
  ] as [(f: Awaited<ReturnType<typeof fixture>>) => void, RegExp][]) {
    const f = await fixture(t, "accept");
    prepare(f);
    await f.run();
    assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: "failed", phase: "accept" });
    assert.match(last(f), reason);
    assert.equal(f.evidence.length, 0);
    assert.equal(f.state().active, undefined);
  }
});

test("a question reaches the human although the pull request has moved", async t => {
  const f = await fixture(t, "accept");
  f.write(f.raw("question", "question", { question: "Which?" }));
  f.change.sha = base;
  await f.run();
  assert.deepEqual(lastFactoryMarker(f.task, f.cfg), { status: "question", phase: "accept" });
});

test("commits right after the build check are checked on the next pass, not failed", async t => {
  const f = await fixture(t, "build");
  f.write(f.raw("built", "accepting", { pr }));
  f.write({ sha: head, ok: true, results: [{ name: "secret-scan", exit: 0 }] }, "verify.json");
  f.change.sha = base;
  await assert.rejects(f.run(), /changed/);
  assert.ok(f.state().active);
  assert.equal(f.task.comments.length, 0);
});

test("missing screenshot evidence holds acceptance until GitHub confirms the exact bytes", async t => {
  const f = await fixture(t, "accept");
  const upload = join(f.work, "screenshots", "upload");
  mkdirSync(upload, { recursive: true });
  const data = Buffer.from("89504e470d0a1a0a12345678", "hex");
  writeFileSync(join(upload, "1234567890-dialog.png"), data);
  f.write(f.raw("accepted", "review", { body: "Screenshot attached", pr }));
  await assert.rejects(f.run(), /Upload response/);
  assert.ok(existsSync(upload));
  assert.ok(f.state().active);
  assert.equal(f.evidence.length, 0);
  f.change.uploaded = createHash("sha1").update("blob " + data.length + "\0").update(data).digest("hex");
  await f.run();
  assert.equal(f.evidence.length, 1);
  assert.equal(existsSync(upload), false);
});

for (const outcome of ["built", "updated", "unverified", "protected", "wrong-pr"]) test("build checks before publication: " + outcome, async t => {
  const f = await fixture(t, "build", outcome === "updated" ? "update" : "new");
  f.write(f.raw("implementing", "working", { step: "implementing" }));
  f.write(f.raw(outcome === "updated" ? "updated" : "built", outcome === "updated" ? "review" : "accepting",
    { pr: outcome === "wrong-pr" ? pr + "3" : pr }), "report-000002.json");
  if (outcome !== "unverified") f.write({ sha: head, ok: true, results: [{ name: "secret-scan", exit: 0 }] }, "verify.json");
  if (outcome === "protected") f.change.diff = "features/PROJ-1-name/spec.md";
  await f.run();
  const ok = outcome === "built" || outcome === "updated";
  if (outcome === "wrong-pr") assert.equal(f.change.diffs, 0);
  assert.equal(f.state().reportGate?.sha, ok ? head : undefined);
  assert.equal(f.state().ci?.sha, ok ? head : undefined);
  assert.equal(lastFactoryMarker(f.task, f.cfg)?.status, ok ? outcome === "built" ? "accepting" : "updated" : "failed");
  if (outcome === "updated") {
    await gateRed(f.cfg, repo, f.task, { sha: head, since: when, result: "red", failing: [] });
    assert.equal(f.state().reportGate, undefined);
    assert.equal(lastFactoryMarker(f.task, f.cfg)?.status, "cifailed");
  }
});

test("#180 mandatory policy holds both new reporting and deferred steps after a partial publication", async t => {
  const f = await fixture(t, "accept");
  f.write(f.raw("accepted", "review", { body: "Evidence", pr }));
  f.cfg.securityProfiles = { mode: "managed" };
  await assert.rejects(f.run(), /held/);
  assert.deepEqual([f.evidence.length, f.task.comments.length, f.board.length], [0, 0, 0]);
  f.cfg.securityProfiles = { mode: "foss" };
  f.change.drop = "pr";
  await assert.rejects(f.run(), /lost response/);
  const before = f.state().delivery;
  f.cfg.securityProfiles = { mode: "off", requiredSources: { one: "private" } };
  await assert.rejects(deliverReport(f.cfg, repo, 7), /held/);
  assert.deepEqual([f.evidence.length, f.task.comments.length, f.board.length], [1, 0, 0]);
  assert.deepEqual(f.state().delivery, before);
});

test("#182 changing the controller identity after PR evidence holds the next write and retains the delivery", async t => {
  const f = await fixture(t, "accept");
  f.write(f.raw("accepted", "review", { body: "Evidence", pr }));
  f.change.rotate = true;
  await assert.rejects(f.run(), /matching controller/);
  assert.deepEqual([f.evidence.length, f.task.comments.length, f.board.length], [1, 0, 0]);
  assert.equal(f.state().delivery?.report?.identity, "1/2/one-factory");
});
