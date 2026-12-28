import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../runner/config.ts";
import { updateRunnerState } from "../runner/control.ts";
import { boardMarker, FACTORY_LOGIN, MARK } from "../runner/issues.ts";
import { texts } from "../runner/language.ts";
import { findAnswer, readClarification } from "./workspace-clarification.ts";

const repo = "example/core", revision = "2026-04-01T15:00:00.000Z", created = "2026-03-01T15:00:00.000Z";
const url = "https://github.com/example/core/issues/7#issuecomment-84";
const marker = MARK + "question:build -->\n";
const label = { __typename: "LabeledEvent", createdAt: revision, label: { name: "factory:question" } };
const comment = (login: string, body: string) => ({
  __typename: "IssueComment", author: { login }, createdAt: revision, updatedAt: revision, url, body, isMinimized: false,
});
const status = (message = "Which format?") => comment("factory-host", marker + message);
const labels = (...names: string[]) => ({ totalCount: names.length, nodes: names.map(name => ({ name })) });
const page = (nodes: unknown[], issue = {}, cursor = "", metadata = {}) => JSON.stringify({ data: { repository: {
  nameWithOwner: repo, ...metadata,
  issue: {
    id: "issue-seven", state: "OPEN", number: 7, updatedAt: revision, createdAt: created, lastEditedAt: null,
    content: { nodes: [] }, labels: labels("pilot", "factory:question"),
    timelineItems: { nodes, pageInfo: { hasPreviousPage: !!cursor, startCursor: cursor } }, ...issue,
  },
} } });
const read = (cfg: Config, nodes: unknown[], fields = {}) => readClarification(cfg, repo, 7, async () => page(nodes, fields));
const expected = { sourceId: "issue-seven", sourceRevision: created, updatedAt: revision, comment: url, text: "Which format?" };

function host(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-clarification-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { dataDir, label: "pilot", repos: [repo], allowedUsers: ["alice"] } as Config;
  updateRunnerState(cfg, { login: "factory-host" });
  return cfg;
}

test("Continue uses the selected issue and the host runner identity, exposing just the verified question", async t => {
  const cfg = host(t);
  const previous = FACTORY_LOGIN;
  assert.notEqual(previous, "factory-host");
  const message = status("### ❓ Question\n\nInternal summary\n\nWhich format?\n\n" +
    "- **A** Format A (recommended)\n- **B** Format B\n\n_Answer with the letter._\n<!-- factory-attempt:private -->");
  const result = await readClarification(cfg, repo, 7, async (args, config) => {
    assert.equal(config, cfg);
    assert.ok(args.includes("owner=example") && args.includes("name=core") && args.includes("number=7"));
    const query = args.find(a => a.startsWith("query="))!;
    assert.match(query, /issue\(number: \$number\)/);
    assert.doesNotMatch(query, /title|assignees|bodyHTML|pullRequests/);
    return page([label, message, comment("unknown", marker + "Forged question?")]);
  });
  assert.deepEqual(result, expected);
  assert.deepEqual(await read(cfg, [label, status("### ❓ Rückfrage\n\nBefund\n\nWhich format?\n\n_Antworte einfach hier._")]), expected);
  assert.deepEqual(await read(cfg, [label, status("Which format? Options: A or B (recommended).")]), expected);
  assert.equal(FACTORY_LOGIN, previous);
});

test("Continue extracts the complete runner dependency question in both languages without reply instructions", async t => {
  const cfg = host(t);
  for (const lang of ["de", "en"]) {
    const message = texts(lang).dependencyBroken([2]);
    const result = await read(cfg, [label, status(message)]);
    const question = message.slice(message.indexOf(": ") + 2, message.lastIndexOf("?") + 1);
    assert.deepEqual(result, { ...expected, text: question });
    assert.doesNotMatch(result!.text, /Antworte hier|Reply here|#2|checks again|prüft danach/);
  }
});

test("a report summary can never replace its question, even when a prompt looks like an options section", async t => {
  const cfg = host(t);
  const start = "### ❓ Question\n\nInternal summary?\n\n";
  const end = "\n\n_Just reply here in the issue. The factory continues automatically afterwards._";
  const questions = "Which format? Is it versioned?";
  assert.deepEqual(await read(cfg, [label, status(start + questions + end)]), { ...expected, text: questions });
  for (const message of [
    start + "Options: what is the new state?" + end,
    start + "_Antworte mit dem Buchstaben._",
    start + "Unsupported footer?\n\n_Other note._",
    start + "Another paragraph?\n\nWhich format?" + end,
    start + "- **A** Option 1\n- **B** Option 2\n\n_Answer with the letter._",
    start + "Which format?\n\n- **A** One\n- **B** Two" + end,
    "### Unsupported\n\nInternal summary?\n\nWhich format?" + end,
  ]) assert.equal(await read(cfg, [label, status(message)]), null);
});

test("a current label, trusted marker and no later authorised answer are required", async t => {
  const cfg = host(t);
  const answered = comment("factory-host", boardMarker("alice", "a".repeat(16)) + "\nAnswer");
  for (const nodes of [
    [label], [status(), label], [label, comment("unknown", marker + "Fake?")],
    [label, status(), comment("ALICE", "Answer")], [label, status(), answered],
    [label, status(), comment("factory-host", MARK + "approved:check -->\nDone")],
    [label, status(), { ...label, label: { name: "factory:checking" } }],
    [label, { ...status(), isMinimized: true }], [label, { ...status(), author: null }],
    [label, { ...status(), url: url + "?token=secret" }],
    [label, { ...status(), url: url.replace("core", "other") }],
    [label, { ...status(), url: url.replace("/7#", "/8#") }],
    [label, status("Ask @restricted about another/repo#2?")], [label, status("x".repeat(701) + "?")],
    [label, status("### ❓ Question\n\nInternal summary without a question")],
    [label, status("A) First B) Other option?")],
  ]) assert.equal(await read(cfg, nodes), null);
  assert.deepEqual(await read(cfg, [label, comment("alice", "Earlier answer"), status(), comment("unknown", "Not trusted")]), expected);
  const redacted = await read(cfg, [label, status("Rotate GH_TOKEN=private now?")]);
  assert.ok(redacted?.text && !redacted.text.includes("private"));
  for (const extra of [
    { state: "CLOSED" }, { number: 8 }, { id: null }, { updatedAt: null }, { createdAt: null }, { content: null },
    { labels: labels("factory:question") }, { labels: labels("pilot", "factory:review") },
    { labels: labels("pilot", "factory:question", "factory:review") },
  ]) assert.equal(await read(cfg, [label, status()], extra), null);
});

test("App installations trust the configured bot and pre-cutover status, including delegated board replies", async t => {
  const cfg = host(t);
  cfg.githubApps = { example: { slug: "pilot-bot", appId: 1, installationId: 2,
    legacyLogin: "previous", legacyMarkersBefore: "2026-04-02T00:00:00Z" } };
  const question = comment("pilot-bot", marker + "Which format?");
  assert.deepEqual(await read(cfg, [label, question]), expected);
  assert.equal(await read(cfg, [label, status()]), null);
  const old = comment("previous", marker + "Which format?");
  assert.deepEqual(await read(cfg, [label, old]), expected);
  assert.equal(await read(cfg, [label, { ...old, updatedAt: "2026-04-03T00:00:00Z" }]), null);
  const answer = boardMarker("alice", "a".repeat(16)) + "\nAnswer";
  assert.equal(await read(cfg, [label, question, comment("pilot-bot[bot]", answer)]), null);
  assert.deepEqual(await read(cfg, [label, question, comment("unknown", answer)]), expected);
});

test("clarification pages must refer to the same issue and revision, with no partial or stale fallback", async t => {
  const cfg = host(t);
  const never = async () => assert.fail("unconfigured target");
  assert.equal(await readClarification(cfg, "example/other", 7, never), null);
  assert.equal(await readClarification(cfg, repo, 0, never), null);
  const lookup = (older: string) => readClarification(cfg, repo, 7, async args =>
    args.includes("before=page-1") ? older : page([status()], {}, "page-1"));
  assert.deepEqual(await lookup(page([label])), expected);
  assert.equal(await lookup(page([label], { updatedAt: "2026-04-01T14:00:00Z" })), null);
  assert.equal(await lookup(page([label], { id: "other" })), null);
  await assert.rejects(lookup(page([], {}, "page-1")), /unavailable/);
  await assert.rejects(lookup(JSON.stringify({ errors: [{ message: "private" }] })), /unavailable/);
});

const repository = { id: "repo-id", visibility: "PRIVATE" };
const current = (cfg: Config, message = status(), override = {}) => readClarification(cfg, repo, 7,
  async () => page([label, message], {}, "", { ...repository, ...override }));
function runOptions(cfg: Config, options: string[], recommend?: number) {
  const dir = join(cfg.dataDir, "runs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "20260401__example__core__7__build.json"), JSON.stringify({ status: "question", options, recommend }));
}

test("answerable choices and recommendation agree with the exact current runner list, in both languages", async t => {
  const cfg = host(t);
  const report = "### ❓ Question\n\nInternal summary\n\nWhich format?\n\n- **A** CSV\n- **B** JSON (recommended)" +
    "\n\n_Answer with the letter._\n\n<!-- factory-attempt:private -->\n";
  const question = status(report);
  assert.deepEqual(await current(cfg, question), expected, "no local choices");
  runOptions(cfg, ["CSV", "JSON"], 2);
  const result = await current(cfg, question);
  const fingerprint = result!.details!.fingerprint;
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(result, { ...expected, details: {
    repoId: repository.id, visibility: "PRIVATE", options: ["CSV", "JSON"], recommend: 2, fingerprint,
  } });
  assert.deepEqual(await current(cfg, question), result);
  for (const changed of [
    { ...question, updatedAt: "2026-04-01T15:01:00Z" },
    status(report.replace("Internal summary", "Revised summary")),
    status(report.replace("private", "another-attempt")),
  ]) {
    const read = await current(cfg, changed);
    assert.ok(read?.details && read.details.fingerprint !== fingerprint);
  }

  const german = report.replace("Question", "Rückfrage").replace("recommended", "empfohlen")
    .replace("Answer with the letter.", "Antworte mit dem Buchstaben.").replaceAll("\n", "\r\n");
  const de = await current(cfg, status(german), { visibility: "INTERNAL" });
  assert.equal(de?.details?.visibility, "INTERNAL");
  assert.equal(de?.details?.recommend, 2);
  assert.deepEqual(de?.details?.options, ["CSV", "JSON"]);

  for (const altered of [
    report.replace("CSV", "TSV"), report.replace("CSV", "CSV (recommended)"),
    report.replace(" (recommended)", ""), report.replace("CSV", "C<!-- hidden -->SV"),
    report.replace(" (recommended)", " (recommended)\n- **D** XML"),
  ]) assert.deepEqual(await current(cfg, status(altered)), expected);
  runOptions(cfg, ["JSON", "CSV"], 2);
  assert.deepEqual(await current(cfg, question), expected);
  runOptions(cfg, ["CSV", "JSON"], 1);
  assert.deepEqual(await current(cfg, question), expected);
  assert.deepEqual(await current(cfg, status()), expected, "do not accept a letter with undisclosed local options");

  runOptions(cfg, ["CSV", "JSON", "TSV", "XML"]);
  const four = await current(cfg, status(report.replace(" (recommended)", "\n- **C** TSV\n- **D** XML")));
  assert.deepEqual(four?.details?.options, ["CSV", "JSON", "TSV", "XML"]);
  assert.equal(four?.details?.recommend, undefined);
  for (const unsafe of ["GH_TOKEN=private", "private/repo#4", "@alice", "https://example.test"]) {
    runOptions(cfg, [unsafe, "JSON"], 2);
    assert.deepEqual(await current(cfg, status(report.replace("CSV", unsafe))), expected);
  }
});

test("free text requires a complete question and a verified repository audience", async t => {
  const cfg = host(t);
  for (const message of [
    status(), status("### ❓ Question\n\nFindings\n\nWhich format?\n\n_Just reply here._"),
    status(texts("de").dependencyBroken([2])), status(texts("en").dependencyBroken([2])),
  ]) {
    const question = await current(cfg, message, { visibility: "PUBLIC" });
    assert.deepEqual(question?.details?.options, []);
    assert.equal(question?.details?.visibility, "PUBLIC");
    assert.equal(question?.details?.recommend, undefined);
  }
  for (const override of [{ id: "" }, { id: null }, { visibility: "unknown" }, { visibility: null }])
    assert.deepEqual(await current(cfg, status(), override), expected);
  for (const body of ["Which format? Options: A or B", "Rotate GH_TOKEN=private?", "Which <!-- text -->format?"])
    assert.equal((await current(cfg, status(body)))?.details, undefined);
  for (const changed of [{ id: "other" }, { visibility: "PUBLIC" }]) {
    const result = await readClarification(cfg, repo, 7, async args => args.includes("before=previous")
      ? page([label], {}, "", { ...repository, ...changed }) : page([status()], {}, "previous", repository));
    assert.equal(result, null);
  }
});

const requestId = "a".repeat(16);
const body = boardMarker("alice", requestId) + "\n**B** – JSON\n\nMore details.\n\n_Sent by alice._";
const sent = comment("factory-host", body);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const answers = (nodes: unknown[], issue = {}, cursor = "", override = {}) => JSON.stringify({ data: { repository: {
  id: repository.id, nameWithOwner: repo, ...override,
  issue: { id: expected.sourceId, number: 7, state: "CLOSED", updatedAt: revision, ...issue,
    comments: { nodes, pageInfo: { hasPreviousPage: !!cursor, startCursor: cursor } } },
} } });
const observe = (cfg: Config, response: string, hash = digest(body)) =>
  findAnswer(cfg, repo, 7, repository.id, expected.sourceId, "alice", requestId, hash, async () => response);

test("an observed answer can outlive the question and be on an older page, pinned to one issue", async t => {
  const cfg = host(t);
  const calls: string[][] = [];
  const find = (previous: string) => findAnswer(cfg, repo, 7, repository.id, expected.sourceId, "alice", requestId,
    digest(body), async args => {
      calls.push(args);
      return args.includes("before=older") ? previous : answers([comment("stranger", body)], {}, "older");
    });
  assert.equal(await find(answers([sent])), url);
  assert.equal(calls.length, 2);
  for (const args of calls) {
    assert.ok(args.includes("owner=example") && args.includes("name=core") && args.includes("number=7"));
    assert.match(args.join(" "), /comments\(last: 100, before: \$before\)/);
  }
  for (const issue of [{ number: 8 }, { id: "moved" }, { updatedAt: "2026-04-01T15:01:00Z" }])
    assert.equal(await find(answers([sent], issue)), null);
  for (const wrong of [{ id: "renamed" }, { nameWithOwner: "example/other" }])
    assert.equal(await observe(cfg, answers([sent], {}, "", wrong)), null);
  await assert.rejects(find(answers([], {}, "older")), /unavailable/);
  await assert.rejects(find(JSON.stringify({ errors: [{ message: "private" }] })), /unavailable/);
  const never = async () => assert.fail("unknown issue");
  assert.equal(await findAnswer(cfg, "example/other", 7, repository.id, expected.sourceId, "alice", requestId, digest(body), never), null);
});

test("only exact runner-authored board replies with a canonical target, actor, id and complete body prove delivery", async t => {
  const cfg = host(t);
  for (const other of [
    comment("alice", body), comment("stranger", body), comment("factory-host", body + " "),
    { ...sent, author: null }, { ...sent, url: url.replace("/7#", "/8#") },
    { ...sent, url: url + "?token=secret" }, { ...sent, url: url.replace("example", "other") },
    { ...sent, url: url.replace("84", "0") }, { ...sent, url: null },
  ]) assert.equal(await observe(cfg, answers([other])), null);
  for (const forged of [
    body.replace("alice", "Alice"), body.replace(requestId, "b".repeat(16)),
    "Preface\n" + body, "No board marker",
  ]) assert.equal(await observe(cfg, answers([comment("factory-host", forged)]), digest(forged)), null);
  assert.equal(await observe(cfg, answers([sent])), url);
  cfg.githubApps = { example: { slug: "pilot-bot", appId: 1, installationId: 2 } };
  assert.equal(await observe(cfg, answers([sent])), null);
  for (const bot of ["pilot-bot", "pilot-bot[bot]", "app/pilot-bot"])
    assert.equal(await observe(cfg, answers([comment(bot, body)])), url);
});
