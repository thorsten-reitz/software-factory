import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../runner/config.ts";
import { updateRunnerState } from "../runner/control.ts";
import { boardMarker, FACTORY_LOGIN, MARK } from "../runner/issues.ts";
import { texts } from "../runner/language.ts";
import { readClarification } from "./workspace-clarification.ts";

const repo = "example/core", revision = "2026-04-01T15:00:00.000Z";
const url = "https://github.com/example/core/issues/7#issuecomment-84";
const marker = MARK + "question:build -->\n";
const label = { __typename: "LabeledEvent", createdAt: revision, label: { name: "factory:question" } };
const comment = (login: string, body: string) => ({
  __typename: "IssueComment", author: { login }, createdAt: revision, updatedAt: revision, url, body, isMinimized: false,
});
const status = (message = "Which format?") => comment("factory-host", marker + message);
const labels = (...names: string[]) => ({ totalCount: names.length, nodes: names.map(name => ({ name })) });
const page = (nodes: unknown[], issue = {}, cursor = "") => JSON.stringify({ data: { repository: {
  nameWithOwner: repo,
  issue: {
    id: "issue-seven", state: "OPEN", number: 7, updatedAt: revision, labels: labels("pilot", "factory:question"),
    timelineItems: { nodes, pageInfo: { hasPreviousPage: !!cursor, startCursor: cursor } }, ...issue,
  },
} } });
const read = (cfg: Config, nodes: unknown[], fields = {}) => readClarification(cfg, repo, 7, async () => page(nodes, fields));
const expected = { sourceId: "issue-seven", sourceRevision: revision, comment: url, text: "Which format?" };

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
    { state: "CLOSED" }, { number: 8 }, { id: null }, { updatedAt: null },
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
