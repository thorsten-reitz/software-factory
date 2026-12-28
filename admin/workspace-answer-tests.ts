// Exercise the real workspace routes, durable requests and runner. Only the
// queue facts and GitHub are simulated. No live issue receives a test reply.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { actionRequestDir, actionRequestFile, readActionRequests, requestId } from "../runner/actions.ts";
import { entryAt, pendingDir, pendingFile, recordFile, sign } from "../runner/answer-request.ts";
import { findAnswer, type Clarification } from "../runner/clarification.ts";
import { updateRunnerState } from "../runner/control.ts";
import { boardMarker } from "../runner/issues.ts";
import { github, workspaceAnswers } from "../runner/workspace-answers.ts";
import { adminSecret, csrfToken } from "./main.ts";
import { workspaceCommand } from "./workspace-cli.ts";
import { historyScope } from "./workspace-links.ts";
import { host } from "./workspace-queue-tests.ts";

const origin = "https://factory.example.org";
const shared = "example/shared";
const revisionAt = "2026-10-01T11:00:00.000Z";
type Receipt = { id: string; slot: string };
type Runner = NonNullable<Parameters<typeof workspaceAnswers>[2]>;

function setup(t: TestContext, repo = "example/ra") {
  const h = host(t);
  const { cfg, sources, revision, serve, request, queue } = h;
  cfg.language = "en";
  updateRunnerState(cfg, { login: "factory-host" });
  const issue = { type: "issue" as const, number: 7, stage: "question", title: "Private issue",
    assignment: ["someone-else"], since: revisionAt, sourceId: "issue-id", sourceRevision: revisionAt };
  const url = `https://github.com/${repo}/issues/7#issuecomment-`;
  const question = {
    sourceId: issue.sourceId, sourceRevision: revisionAt, updatedAt: revisionAt, comment: url + "10", text: "Which format?",
    details: { visibility: "PRIVATE", repoId: "repository-id", fingerprint: "a".repeat(64),
      options: ["CSV", "JSON"], recommend: 2 } as NonNullable<Clarification["details"]>,
  };
  sources.read = async (_, name) => name === repo ? [issue] : [];
  sources.clarification = async () => question;
  const key = adminSecret(cfg);
  const writes: { repo: string; issue: number; body: string }[] = [];
  const comments: { author: { login: string }; body: string; createdAt: string; updatedAt: string; url: string }[] = [];
  const seen = (body: string, login = "factory-host") => comments.push({
    author: { login }, body, createdAt: revisionAt, updatedAt: revisionAt, url: url + "11",
  });
  const api: Runner = {
    question: async () => question,
    post: async (_, name, n, body) => {
      writes.push({ repo: name, issue: n, body });
      return url + "99"; // A write response alone is never confirmation.
    },
    observe: (c, name, n, repoId, sourceId, login, id, hash) =>
      findAnswer(c, name, n, repoId, sourceId, login, id, hash, async () => JSON.stringify({ data: { repository: {
        id: "repository-id", nameWithOwner: repo, issue: { number: 7, id: issue.sourceId, updatedAt: revisionAt,
          comments: { nodes: comments, pageInfo: { hasPreviousPage: false } } },
      } } })),
  };
  const start = Date.now(), minutes = 60_000;
  /** One runner pass, `at` minutes after the start */
  const tick = (at = 0) => workspaceAnswers(cfg, () => cfg, api, start + at * minutes);
  const cli = (...args: string[]) => workspaceCommand(cfg, args, "maintainer") as any;
  const pending = () => existsSync(pendingDir(cfg)) ? readdirSync(pendingDir(cfg)) : [];
  const record = (id: string) => entryAt(recordFile(cfg, id), key);

  async function get(login: string, path: string, status = 200) {
    const res = await request(login, path);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return res.json();
  }
  async function form(login = "alice", index = 0) {
    const row = (await queue(login)).items[0];
    const ref = row.contexts[index].ref;
    const detail = await get(login, "/workspace/work?ref=" + ref);
    const { stamp } = detail.actions.find((a: { kind: string }) => a.kind === "continue");
    const fields = { revision, scope: historyScope(login, revision), ref, stamp };
    const result = await get(login, "/workspace/action?" + new URLSearchParams({ ...fields, kind: "continue" }));
    return { login, row, ...result, fields };
  }
  async function submit(login: string, token: string, step: string, payload: object, headers = {}) {
    const res = await serve(new Request(origin + "/workspace/answer/" + step, {
      method: "POST", headers: { origin, "x-forwarded-user": login, "x-csrf-token": token,
        "content-type": "application/json", ...headers }, body: JSON.stringify(payload),
    }));
    assert.equal(res.headers.get("cache-control"), "no-store");
    return { status: res.status, data: await res.json() };
  }
  async function preview(login = "alice", option = "B", text = "Private note", index = 0) {
    const { fields, answer } = await form(login, index);
    const input = { ...fields, option, text, ticket: answer.ticket };
    const { status, data } = await submit(login, answer.token, "preview", input);
    assert.equal(status, 200);
    const { id, proof, body, slot } = data;
    const confirmation = { ...input, id, proof };
    const confirm = (change = {}, headers = {}) => submit(login, answer.token, "confirm", { ...confirmation, ...change }, headers);
    return { id, slot, login, body, confirmation, confirm, token: answer.token };
  }
  const status = (r: Receipt, login = "alice", expected = 200) => get(login, "/workspace/answer/status?" +
    new URLSearchParams({ revision, scope: historyScope(login, revision), id: r.id, slot: r.slot }), expected);

  return { ...h, repo, url, api, tick, cli, writes, seen, question, key, pending, record, form, submit, preview, status };
}

test("workspace reply shows the verified audience and exact sanitized body before reserving the attributed answer", async t => {
  const h = setup(t);
  const { row, question, answer } = await h.form();
  assert.equal(row.assignment, "others");
  assert.equal(row.repo, h.repo);
  assert.equal(row.number, 7);
  assert.deepEqual(question, { text: h.question.text, comment: h.question.comment, reply: true });
  assert.deepEqual(answer.options, ["CSV", "JSON"]);
  assert.equal(answer.recommend, 2);
  assert.equal(answer.visibility, "PRIVATE");
  const p = await h.preview("alice", "B", " Private note\r\n<!--ok--> GH_TOKEN=private-value ");
  assert.equal(p.body, boardMarker("alice", p.id) + "\n**B** – JSON\n\nPrivate note\nok GH_TOKEN=[entfernt]" +
    "\n\n_Sent from the workspace by `alice`._");
  assert.deepEqual(h.pending(), []);
  assert.equal(h.record(p.id), null);
  assert.deepEqual(h.writes, []);
  const accepted = await p.confirm();
  assert.equal(accepted.status, 202);
  const { receipt } = accepted.data;
  assert.equal(receipt.status, "requested");
  assert.equal(receipt.id, p.id);
  assert.equal(receipt.url, undefined);
  assert.deepEqual((await h.form()).answer, { receipt });
  assert.deepEqual((await h.status(p)).receipt, receipt);
  const file = pendingFile(h.cfg, p.slot);
  const initial = entryAt(file, h.key)!;
  assert.equal(initial.decisions[0].reason, "confirmed");
  assert.doesNotMatch(readFileSync(file, "utf8"), /private-value|Private issue/);
  assert.deepEqual(h.writes, []);
  const post = h.api.post;
  h.api.post = async (...args) => { h.seen(args[3]); return post(...args); };
  await h.tick();
  assert.deepEqual(h.writes, [{ repo: h.repo, issue: 7, body: p.body }]);
  const result = await h.status(p);
  assert.equal(result.receipt.status, "posted");
  assert.equal(result.receipt.url, h.url + "11");
  const audit = h.record(p.id)!;
  assert.deepEqual([audit.surface, audit.action, audit.id, audit.login, audit.revision, audit.project, audit.repo,
    audit.issue, audit.comment], ["workspace", "answer", p.id, "alice", h.revision, "sample-a", h.repo, 7, h.question.comment]);
  assert.deepEqual(audit.decisions.map(d => d.status), ["requested", "unknown", "posted"]);
  assert.ok(audit.decisions.every(d => d.reason && Date.parse(d.at)));
  assert.doesNotMatch(JSON.stringify([result, audit]), /Private note|Private issue|GH_TOKEN|private-value|Which format|JSON/);
  assert.deepEqual(h.pending(), []);
  assert.deepEqual(await h.status(p, "both", 404), { error: "not-found" });
});

test("workspace reply validates empty, 2,000 and 2,001 character notes and binds edits to a new preview", async t => {
  const h = setup(t);
  const { answer, fields } = await h.form();
  const input = { ...fields, ticket: answer.ticket };
  for (const [option, text, error] of [
    ["", "", "blank"], ["", "  \r\n", "blank"], ["", "<!---->", "blank"], ["C", "ok", "option"],
    ["Z", "", "option"], ["A", "x".repeat(2001), "length"], ["", "x".repeat(2001), "length"],
  ]) assert.deepEqual(await h.submit("alice", answer.token, "preview", { ...input, option, text }), { status: 400, data: { error } });
  const blank = await h.preview("alice", "A", "");
  assert.ok(blank.body.includes("**A** – CSV"));
  const full = await h.preview("alice", "", "x".repeat(2000));
  assert.ok(full.body.includes("x".repeat(2000)));
  assert.notEqual(full.id, blank.id);
  for (const edited of [{ text: "A new note" }, { text: " " }, { option: "B" }, { proof: "invalid" }, { ticket: "" },
    { id: full.id }, { scope: "another" }]) assert.equal((await blank.confirm(edited)).status, 412);
  assert.deepEqual(h.pending(), []);
  assert.equal((await full.confirm()).status, 202);
  await h.tick();
  assert.equal(h.writes[0].body, full.body);
  assert.equal((await h.status(full)).receipt.status, "unknown", "do not trust the URL returned by the write");

  const freeText = setup(t);
  freeText.question.details.options = [];
  delete freeText.question.details.recommend;
  const free = await freeText.preview("alice", "", "Please use XML.");
  assert.ok(free.body.includes("Please use XML."));
  assert.equal((await free.confirm()).status, 202);
});

test("workspace reply requires all project grants, runner trust and its own origin and actor protection", async t => {
  for (const [repo, login, allowed] of [[shared, "mixed", "both"], ["example/ra", "untrusted", "alice"]]) {
    const h = setup(t, repo);
    const p = await h.preview(allowed);
    const restricted = await h.form(login);
    assert.equal(restricted.question.reply, false);
    assert.equal(restricted.answer, undefined);
    // Even a valid CSRF token for this member cannot turn a read-only inspection into a request.
    const token = csrfToken(sign(h.key, "csrf", "workspace"), login);
    const input = { ...restricted.fields, ticket: p.confirmation.ticket, option: "A", text: "" };
    assert.equal((await h.submit(login, token, "preview", input)).status, 403);
    assert.equal((await h.submit(login, token, "confirm", { ...p.confirmation, ...restricted.fields })).status, 403);
    for (const who of ["operator", "stranger", "both,alice", login]) {
      const response = await h.submit(who, p.token, "confirm", p.confirmation);
      assert.deepEqual(response, { status: 403, data: { error: "denied" } });
    }
    for (const headers of [{ origin: "" }, { origin: "https://untrusted.test" }, { "x-csrf-token": "" }, { "x-csrf-token": token }])
      assert.equal((await p.confirm({}, headers)).status, 403);
    assert.equal((await p.confirm({}, { "content-type": "text/plain" })).status, 400);
    assert.equal((await h.request(allowed, "/workspace/answer/confirm")).status, allowed === "both" ? 404 : 403);
    const board = await h.serve(new Request(origin + "/api/board", { method: "POST",
      headers: { origin, "x-forwarded-user": allowed, "x-csrf-token": p.token }, body: JSON.stringify(p.confirmation) }));
    assert.equal(board.status, 403);
    await h.tick();
    assert.deepEqual(h.pending(), []);
    assert.deepEqual(h.writes, []);
  }
});

test("workspace reply keeps simultaneous actors and duplicate clicks distinct after a lost response", async t => {
  const h = setup(t);
  const [a, b] = await Promise.all([h.preview("alice"), h.preview("both")]);
  assert.notEqual(a.slot, b.slot);
  assert.notEqual(a.id, b.id);
  const [first, second, again, retry] = await Promise.all([a.confirm(), b.confirm(), a.confirm(), b.confirm()]);
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  assert.deepEqual(again, first);
  assert.deepEqual(retry, second);
  assert.equal(h.pending().length, 2);
  for (const [p, other] of [[a, b], [b, a]]) {
    const { receipt } = (await h.form(p.login)).answer;
    assert.equal(receipt.id, p.id);
    assert.equal(receipt.status, "requested");
    assert.deepEqual(await h.status(p, other.login, 404), { error: "not-found" });
  }

  const logs = t.mock.method(console, "log", () => {});
  const post = h.api.post;
  h.api.post = async (...args) => {
    await post(...args);
    throw Error("Provider timeout: GH_TOKEN=private-value " + args[3]);
  };
  // A write may have reached GitHub. The next runner can only observe.
  await h.tick();
  assert.equal(h.writes.length, 1);
  const [winner, other] = h.writes[0].body === a.body ? [a, b] : [b, a];
  const unknown = (await h.status(winner, winner.login)).receipt;
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.url, undefined);
  assert.deepEqual((await winner.confirm()).data.receipt, unknown);
  assert.equal((await other.confirm()).data.receipt.status, "requested");
  assert.doesNotMatch(readFileSync(pendingFile(h.cfg, winner.slot), "utf8"), /Private note/);
  h.seen(winner.body, "stranger");
  h.seen(winner.body.replace(winner.login, other.login));
  h.seen(winner.body + " edited");
  await h.tick();
  assert.deepEqual((await h.status(winner, winner.login)).receipt, unknown);
  assert.equal((await h.status(other, other.login)).receipt.status, "requested");
  h.seen(winner.body);
  await h.tick();
  await h.tick();
  const posted = (await h.status(winner, winner.login)).receipt;
  assert.equal(posted.status, "posted");
  assert.equal(posted.url, h.url + "11");
  assert.deepEqual(h.writes, [{ repo: h.repo, issue: 7, body: winner.body }]);
  assert.equal(h.record(winner.id)?.login, winner.login);
  assert.equal(h.record(other.id)?.login, other.login);
  const refused = (await h.status(other, other.login)).receipt;
  assert.equal(refused.status, "refused");
  assert.equal(refused.reason, "answered");
  assert.equal(refused.url, undefined);
  assert.deepEqual(await h.status(winner, other.login, 404), { error: "not-found" });
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map(c => c.arguments)), /GH_TOKEN|private-value|Private note/);
});

// gh as the runner sees it: `result` is what the process prints and returns. Nothing leaves this machine.
function fakeGh(t: TestContext, result: { exit: number; stderr?: string; stdout?: string } | Error) {
  const old = (globalThis as any).Bun, calls: { cmd: string[]; input: any }[] = [];
  t.after(() => { (globalThis as any).Bun = old; });
  (globalThis as any).Bun = { spawn(cmd: string[], opts: { stdin: Blob }) {
    if (result instanceof Error) throw result;
    const { exit, stderr = "", stdout = "" } = result;
    const exited = opts.stdin.text().then(input => { calls.push({ cmd, input }); return exit; });
    return { exited, stdout: new Blob([stdout]).stream(), stderr: new Blob([stderr]).stream(), kill() {} };
  } };
  return calls;
}

// The missing token stops the runner at whichever call to GitHub comes first.
for (const step of ["observe", "question", "post"] as const) test("an unsent reply is retried and blocks nobody, no token to " + step, async t => {
  const logs = t.mock.method(console, "log", () => {});
  const h = setup(t);
  const works = { ...h.api };
  // The App of this owner has no readable key: the runner gets no token, so gh never starts.
  h.cfg.githubApps = { example: { appId: 1, installationId: 2, slug: "factory-host", keyFile: "/etc/software-factory/missing.pem" } };
  const calls = fakeGh(t, { exit: 0 });
  Object.assign(h.api, { [step]: github[step] });
  const a = await h.preview("alice");
  assert.equal((await a.confirm()).status, 202);
  await h.tick();
  const { receipt } = await h.status(a);
  assert.deepEqual([receipt.status, receipt.reason], ["requested", "unsent"]);
  assert.equal((await a.confirm()).data.receipt.reason, "unsent", "the request stays the same");
  // Before the wait is over nothing is tried again. Another person's answer does not have to wait for it.
  Object.assign(h.api, works, { post: async (...args: Parameters<typeof works.post>) => { h.seen(args[3]); return works.post(...args); } });
  await h.tick(1);
  assert.deepEqual(h.writes, []);
  const b = await h.preview("both");
  assert.equal((await b.confirm()).status, 202);
  await h.tick(1);
  assert.equal((await h.status(b, "both")).receipt.status, "posted");
  await h.tick(4);
  assert.deepEqual(h.writes.map(w => w.body), [b.body]);
  assert.equal((await h.status(a)).receipt.reason, "answered");
  assert.deepEqual(h.pending(), []);
  assert.deepEqual(calls, []);
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map(c => c.arguments)), /Private note|missing\.pem/);
});

test("an unsent reply is posted once GitHub accepts it, or refused with a reason after a few tries", async t => {
  t.mock.method(console, "log", () => {});
  const h = setup(t);
  const post = h.api.post;
  const a = await h.preview("alice");
  assert.equal((await a.confirm()).status, 202);
  const calls = fakeGh(t, { exit: 1, stderr: "gh: Resource not accessible by integration (HTTP 403)\n" });
  h.api.post = github.post;
  await h.tick();
  assert.deepEqual(calls.map(c => [c.cmd.slice(0, 5), JSON.parse(c.input)]),
    [[["gh", "api", "-X", "POST", `repos/${h.repo}/issues/7/comments`], { body: a.body }]]);
  // Every check runs again before the next try. A changed question still refuses the answer.
  h.api.post = async (...args) => { h.seen(args[3]); return post(...args); };
  await h.tick(4);
  assert.equal((await h.status(a)).receipt.status, "posted");
  assert.deepEqual(h.record(a.id)!.decisions.map(d => d.reason),
    ["confirmed", "awaiting-observation", "unsent", "awaiting-observation", "observed"]);

  const other = setup(t);
  const b = await other.preview("alice");
  assert.equal((await b.confirm()).status, 202);
  calls.length = 0;
  other.api.post = github.post;
  for (let minute = 0; minute < 600; minute++) await other.tick(minute);
  assert.equal(calls.length, 8);
  const { receipt } = await other.status(b);
  assert.deepEqual([receipt.status, receipt.reason], ["refused", "unsent"]);
  assert.deepEqual(other.pending(), []);
  assert.doesNotMatch(JSON.stringify(other.record(b.id)), /Private note/);
  // The same person can answer again right away.
  other.api.post = async (...args) => { other.seen(args[3]); return post(...args); };
  const again = await other.preview("alice");
  assert.equal((await again.confirm()).status, 202);
  await other.tick(601);
  assert.equal((await other.status(again)).receipt.status, "posted");
});

test("only errors that rule out a comment count as unsent", async t => {
  t.mock.method(console, "log", () => {});
  const dial = 'Post "https://api.github.com/repos/example/ra/issues/7/comments": dial tcp 192.0.2.1:443: connect: connection refused';
  for (const [result, status] of [
    [new Error("Executable not found in $PATH: gh"), "requested"],
    [{ exit: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login\n" }, "requested"],
    [{ exit: 1, stderr: "gh: Bad credentials (HTTP 401)\n" }, "requested"],
    [{ exit: 1, stderr: "gh: Not Found (HTTP 404)\n" }, "requested"],
    [{ exit: 1, stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n" }, "requested"],
    [{ exit: 1, stderr: dial }, "requested"],
    [{ exit: 1, stderr: "gh: Server Error (HTTP 502)\n" }, "unknown"],
    [{ exit: 1, stderr: "gh: Request Timeout (HTTP 408)\n" }, "unknown"],
    [{ exit: 1, stderr: 'Post "https://api.github.com/x": read tcp 192.0.2.1:443: connection reset by peer' }, "unknown"],
    [{ exit: 1, stderr: "unexpected EOF" }, "unknown"],
    [{ exit: 0, stdout: '{"id":99}' }, "unknown"],
  ] as const) {
    const h = setup(t);
    const p = await h.preview();
    assert.equal((await p.confirm()).status, 202);
    fakeGh(t, result);
    h.api.post = github.post;
    await h.tick();
    assert.equal((await h.status(p)).receipt.status, status, JSON.stringify(result));
  }
});

test("lookups for an uncertain reply end, and an operator can then release it for a new answer", async t => {
  const logs = t.mock.method(console, "log", () => {});
  const h = setup(t);
  const post = h.api.post, observe = h.api.observe;
  let lookups = 0;
  h.api.observe = async (...args) => {
    if (h.writes.length && lookups++ % 2) throw new Error("GitHub unavailable");
    return observe(...args);
  };
  h.api.post = async (...args) => { await post(...args); throw new Error("Provider timeout"); };
  const a = await h.preview("alice"), b = await h.preview("both");
  assert.equal((await a.confirm()).status, 202);
  await h.tick();
  assert.equal((await b.confirm()).status, 202);
  assert.deepEqual(h.cli("answers").map((x: any) => [x.id, x.login, x.status, x.reason]).sort(),
    [[a.id, "alice", "unknown", "awaiting-observation"], [b.id, "both", "requested", "confirmed"]].sort());
  const passes: number[] = [];
  for (let minute = 1; minute < 3000; minute++) {
    const before = lookups;
    await h.tick(minute);
    if (lookups > before) passes.push(minute);
  }
  assert.equal(lookups, 10, "failed lookups count too");
  assert.deepEqual(passes.slice(0, 5), [1, 2, 5, 11, 23]);
  const stuck = (await h.status(a)).receipt;
  assert.deepEqual([stuck.status, stuck.reason], ["unknown", "unconfirmed"]);
  assert.deepEqual((await h.form("alice")).answer.receipt, stuck);
  assert.equal(h.writes.length, 1);
  assert.equal((await h.status(b, "both")).receipt.status, "requested");
  assert.equal(logs.mock.calls.filter(c => String(c.arguments[0]).includes("workspace:answer-stuck")).length, 1);

  const listed = h.cli("answers").find((x: any) => x.id === a.id);
  assert.deepEqual([listed.repo, listed.issue, listed.question, listed.marker], [h.repo, 7, h.question.comment, boardMarker("alice", a.id)]);
  assert.doesNotMatch(JSON.stringify(h.cli("answers")), /Private note|JSON/);
  for (const [args, error] of [[["release-answer"], /Usage/], [["release-answer", b.id], /unknown/], [["release-answer", "../x"], /unknown/],
    [["release-answer", a.id, "--force"], /Usage/], [["answers", a.id], /Usage/]] as const)
    assert.throws(() => h.cli(...args), error);
  assert.equal(h.cli("release-answer", a.id).release, "requested");
  assert.equal((await h.status(a)).receipt.reason, "unconfirmed", "only the runner settles an answer");
  h.api.post = async (...args) => { h.seen(args[3]); return post(...args); };
  h.api.observe = observe;
  await h.tick(3000);
  await h.tick(3001);
  const released = (await h.status(a)).receipt;
  assert.deepEqual(Object.keys(released).sort(), ["at", "id", "reason", "slot", "status"], "not who released it");
  assert.deepEqual([released.status, released.reason], ["refused", "released"]);
  assert.equal(h.record(a.id)!.decisions.at(-1)!.by, "maintainer");
  assert.equal((await h.status(b, "both")).receipt.status, "posted");
  assert.deepEqual(h.writes.map(w => w.body), [a.body, b.body]);
  assert.deepEqual(h.cli("answers"), []);
  assert.throws(() => h.cli("release-answer", a.id), /unknown/);
});

test("a release never overrules a reply that is on GitHub, and works for a detached repository", async t => {
  t.mock.method(console, "log", () => {});
  for (const situation of ["found", "disabled", "detached"]) {
    const h = setup(t);
    const p = await h.preview();
    assert.equal((await p.confirm()).status, 202);
    await h.tick();
    h.cli("release-answer", p.id);
    if (situation === "disabled") h.cfg.admin!.workspace!.enabled = false;
    else if (situation === "detached") h.cfg.repos = h.cfg.repos.filter(r => r !== h.repo);
    else h.seen(p.body);
    await h.tick(1);
    const { status, reason } = h.record(p.id)!.decisions.at(-1)!;
    assert.deepEqual([status, reason], situation === "found" ? ["posted", "observed"] : ["refused", "released"], situation);
    assert.deepEqual(h.pending(), []);
    assert.deepEqual(readdirSync(join(h.cfg.dataDir, "workspace-answers", "releases")), []);
  }
});

test("a crash while an unsent reply returns to the queue neither loses nor duplicates it", async t => {
  t.mock.method(console, "log", () => {});
  for (const lost of ["none", "record"]) {
    const h = setup(t);
    const post = h.api.post;
    const p = await h.preview();
    assert.equal((await p.confirm()).status, 202);
    // Keep what was on disk while the write was running.
    const claims = join(h.cfg.dataDir, "workspace-answers", "claims");
    let claim: [string, Buffer] | undefined, record: Buffer | undefined;
    fakeGh(t, { exit: 1, stderr: "gh: Not Found (HTTP 404)" });
    h.api.post = (...args) => {
      const [name] = readdirSync(claims);
      claim = [join(claims, name), readFileSync(join(claims, name))];
      record = readFileSync(recordFile(h.cfg, p.id));
      return github.post(...args);
    };
    await h.tick();
    assert.deepEqual(readdirSync(claims), []);
    writeFileSync(claim![0], claim![1]);
    if (lost === "none") writeFileSync(recordFile(h.cfg, p.id), record!);
    h.api.post = async (...args) => { h.seen(args[3]); return post(...args); };
    await h.tick(4);
    assert.equal((await h.status(p)).receipt.status, "posted");
    assert.deepEqual(h.writes.map(w => w.body), [p.body]);
  }
});

test("workspace reply allows another current answer when the first actor loses runner trust", async t => {
  const h = setup(t);
  const a = await h.preview("alice", "A");
  assert.equal((await a.confirm()).status, 202);
  const b = await h.preview("both", "B");
  assert.equal((await b.confirm()).status, 202);
  h.cfg.allowedUsers = ["both"];
  const post = h.api.post;
  h.api.post = async (...args) => { h.seen(args[3]); return post(...args); };
  await h.tick();
  await h.tick();
  assert.deepEqual(h.writes, [{ repo: h.repo, issue: 7, body: b.body }]);
  const refused = (await h.status(a)).receipt;
  assert.equal(refused.status, "refused");
  assert.equal(refused.reason, "authority");
  assert.equal((await h.status(b, "both")).receipt.status, "posted");
  assert.deepEqual(h.pending(), []);
});

test("workspace reply across linked projects recognizes prior delivery without another post", async t => {
  const h = setup(t, shared);
  const [a, b] = await Promise.all([h.preview("both", "A", "", 0), h.preview("both", "B", "", 1)]);
  assert.equal(a.slot, b.slot);
  assert.equal((await b.confirm()).status, 202);
  assert.equal((await a.confirm()).status, 409);
  const file = pendingFile(h.cfg, b.slot);
  const pending = readFileSync(file);
  h.seen(b.body);
  h.api.question = async () => null; // Already closed after a successful write.
  await h.tick();
  assert.deepEqual(h.writes, []);
  const observed = (await h.status(b, "both")).receipt;
  assert.equal(observed.status, "posted");
  assert.equal(observed.url, h.url + "11");
  assert.equal(h.record(b.id)?.project, "sample-b");

  // Recreate a crash after the claim was saved but before the terminal
  // record was written. The restarted runner must recover the exact receipt.
  writeFileSync(file, pending);
  unlinkSync(recordFile(h.cfg, b.id));
  await h.tick();
  assert.equal(h.record(b.id)?.decisions.at(-1)?.status, "posted");
  assert.equal(h.record(b.id)?.url, observed.url);
  assert.deepEqual(h.writes, []);
});

test("workspace reply rechecks the ticket on confirmation and each target field at publication", async t => {
  const changes: Record<string, (h: ReturnType<typeof setup>) => void> = {
    question: h => { h.question.text = "Another question?"; },
    edited: h => { h.question.details.fingerprint = "b".repeat(64); },
    option: h => { h.question.details.options[1] = "XML"; },
    recommendation: h => { h.question.details.recommend = 1; },
    repository: h => { h.question.details.repoId = "new-repository"; },
    visibility: h => { h.question.details.visibility = "PUBLIC"; },
    comment: h => { h.question.comment = h.url + "12"; },
    issue: h => { h.question.sourceId = "replacement"; },
    revision: h => { h.question.updatedAt = "2026-10-02T11:00:00Z"; },
    publisher: h => { updateRunnerState(h.cfg, { login: "another" }); },
    closed: h => { h.api.question = async () => null; h.sources.clarification = async () => null; },
  };
  for (const [reason, change] of Object.entries(changes)) {
    const h = setup(t);
    const p = await h.preview();
    assert.equal((await p.confirm()).status, 202);
    change(h);
    assert.ok([403, 412].includes((await p.confirm()).status), reason);
    await h.tick();
    assert.deepEqual(h.writes, [], reason);
    const decision = (await h.status(p)).receipt;
    assert.equal(decision.status, "refused", reason);
    assert.equal(decision.reason, "changed");
    assert.equal(decision.url, undefined);
    assert.doesNotMatch(JSON.stringify(h.record(p.id)), /Private note|Private issue/);
    assert.deepEqual(h.pending(), []);
  }
});

test("workspace reply refuses a changed grant, trust or workspace even during the final question read", async t => {
  for (const reason of ["auditor", "shared", "untrusted", "disabled", "revoked-during-read"]) {
    const h = setup(t);
    const p = await h.preview();
    assert.equal((await p.confirm()).status, 202);
    if (reason === "auditor") {
      h.draft.memberships.find(m => m.login === "alice")!.role = "auditor";
      h.publish();
    } else if (reason === "shared") {
      h.draft.projects[1].repositories.push(h.repo);
      h.publish();
    } else if (reason === "disabled") h.cfg.admin!.workspace!.enabled = false;
    else if (reason === "untrusted") h.cfg.allowedUsers = [];
    else h.api.question = async () => { h.cfg.allowedUsers = []; return h.question; };
    await h.tick();
    assert.deepEqual(h.writes, [], reason);
    assert.deepEqual(h.pending(), []);
    const refusal = h.record(p.id)!;
    assert.equal(refusal.login, "alice");
    assert.equal(refusal.revision, h.revision);
    assert.equal(refusal.decisions.at(-1)?.status, "refused");
    assert.equal(refusal.decisions.at(-1)?.reason, "authority");
    assert.equal(refusal.url, undefined);
    assert.doesNotMatch(JSON.stringify(refusal), /Private note|Private issue/);
  }
});

test("workspace reply tampering cannot dispatch operator actions or consume an independent board request", async t => {
  const h = setup(t);
  const p = await h.preview();
  const op = { action: "retry" as const, repo: h.repo, issue: 8, status: "failed", comment: h.url.replace("/7#", "/8#") + "12" };
  const existing = { ...op, id: requestId(op), login: "operator", at: revisionAt };
  mkdirSync(actionRequestDir(h.cfg), { recursive: true });
  writeFileSync(actionRequestFile(h.cfg, existing.id), JSON.stringify(existing));
  const actions = ["retry", "change", "release", "confirm", "incident", "handover", "deploy"];
  for (const action of actions)
    assert.deepEqual(await p.confirm({ action }), { status: 400, data: { error: "invalid" } });
  for (const extra of [{ login: "operator" }, { surface: "board" }, { repo: shared }, { issue: 8 }])
    assert.equal((await p.confirm(extra)).status, 400);
  assert.deepEqual(h.pending(), []);
  assert.equal((await p.confirm()).status, 202);
  const file = pendingFile(h.cfg, p.slot);
  const original = JSON.parse(readFileSync(file, "utf8"));
  const logs = t.mock.method(console, "log", () => {});
  for (const change of [...actions.map(action => ({ action })), { text: "Changed answer" }, { login: "operator" }]) {
    writeFileSync(file, JSON.stringify({ ...original, entry: { ...original.entry, ...change } }));
    await h.tick();
    assert.deepEqual(h.writes, []);
    assert.equal(h.record(p.id), null);
  }
  assert.ok(logs.mock.calls.length > 0);
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map(c => c.arguments)), /Private note|Changed answer|GH_TOKEN/);
  writeFileSync(file, JSON.stringify(original));
  h.cfg.admin!.workspace!.enabled = false;
  await h.tick();
  assert.deepEqual(h.writes, []);
  assert.deepEqual(readActionRequests(h.cfg).map(x => x.request), [existing]);
});
