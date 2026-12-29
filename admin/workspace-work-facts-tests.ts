import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Config } from "../runner/config.ts";
import { actionResultFile, actionStateDir } from "../runner/actions.ts";
import { stateFile } from "../runner/issues.ts";
import { bumpBranch } from "../runner/pipelines.ts";
import { triageStateDir, triageStateFile } from "../runner/triage.ts";
import { historicalFact, workFactsReader } from "./workspace-work-facts.ts";

const repo = "example/repo";
const intake = "2026-01-01T08:00:00.000Z", at = "2026-01-01T09:00:00.000Z", start = "2026-01-01T10:00:00.000Z";
function host(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-work-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  mkdirSync(join(dataDir, "state"));
  return { dataDir, repos: [repo, "example/other"], label: "pilot" } as Config;
}
const list = (nodes: unknown[]) => ({ nodes, totalCount: nodes.length });
const page = (nodes: unknown[], totalCount = nodes.length, endCursor: string | null = null) => ({
  nodes, totalCount, pageInfo: { hasNextPage: !!endCursor, endCursor },
});
const response = (fields = {}, nameWithOwner = repo) => JSON.stringify({ data: { repository: {
  nameWithOwner, factory: page([]), incident: page([]), deploy: page([]), prs: page([]), ...fields,
} } });
const label = (name: string, createdAt = at, actor?: unknown) => ({ label: { name }, createdAt, actor });
const issue = (number: number, stage: string, labels: string[] = []) => ({
  number, title: "Example " + number, assignees: list([]), labels: list(["pilot", "factory:" + stage, ...labels].map(name => ({ name }))),
  createdAt: intake, lastEditedAt: null, content: { nodes: [] },
  timelineItems: { nodes: [label("factory:" + stage)] }, issueDependenciesSummary: { blockedBy: 0 }, blockedBy: { nodes: [] },
});
const user = { __typename: "User", id: "u", login: "alice" };
const team = { __typename: "Team", id: "t" };
const pull = (number: number, ...reviewers: unknown[]) => ({
  number, title: "Review " + number, createdAt: intake, headRefName: "feature", headRefOid: "abc", isCrossRepository: false,
  isDraft: false, author: { login: "author" }, reviewRequests: list(reviewers.map(requestedReviewer => ({ requestedReviewer }))),
  timelineItems: { nodes: [{ requestedReviewer: user, createdAt: at }] },
});

test("History reads one typed terminal target with its original identity and no queue assignments", async t => {
  const cfg = host(t), head = "b".repeat(40);
  const closed = { ...issue(1, "done"), id: "I_1", __typename: "Issue", state: "CLOSED",
    closedAt: at, updatedAt: at, content: { nodes: [{ createdAt: start }] }, issueDependenciesSummary: { totalBlockedBy: 0 } };
  const result = await historicalFact(cfg, repo, "issue", 1, async (args, config) => {
    assert.equal(config, cfg);
    assert.ok(args.includes("owner=example") && args.includes("name=repo") && args.includes("number=1"));
    const query = args.find(s => s.startsWith("query="))!;
    assert.match(query, /issueOrPullRequest\(number: \$number\)/);
    assert.match(query, /on Issue \{ id number title state closedAt/);
    assert.doesNotMatch(query, /comments|body|actor|assignees|reviewRequests|blockedBy\(/);
    return response({ issueOrPullRequest: closed });
  });
  assert.deepEqual(result, { type: "issue", number: 1, title: "Example 1", sourceId: "I_1", sourceRevision: start,
    terminal: "closed", since: at, assignment: null });
  const pr = { ...pull(3, user), id: "PR_3", __typename: "PullRequest", state: "MERGED", headRefOid: head,
    baseRefOid: "b".repeat(40), closedAt: at, mergedAt: start };
  const read = (state: string) => historicalFact(cfg, repo, "pr", 3, async args => {
    assert.match(args.find(s => s.startsWith("query="))!, /on PullRequest \{ id number title state closedAt headRefOid baseRefOid mergedAt/);
    return response({ issueOrPullRequest: { ...pr, state } });
  });
  assert.deepEqual(await read("MERGED"), { type: "pr", number: 3, title: "Review 3", sourceId: "PR_3",
    sourceRevision: head, baseRevision:pr.baseRefOid, terminal: "merged", since: start, assignment: null });
  assert.deepEqual(await read("CLOSED"), { ...await read("MERGED"), terminal: "closed", since: at });
  assert.equal(await read("OPEN"), null);
});

test("History requires unambiguous factory completion for open issues and suppresses potentially restricted titles", async t => {
  const cfg = host(t), done = { ...issue(1, "done"), id: "I_1", __typename: "Issue", state: "OPEN",
    updatedAt: at, lastEditedAt: start, issueDependenciesSummary: { totalBlockedBy: 0 } };
  const read = (changes = {}) => historicalFact(cfg, repo, "issue", 1, async () =>
    response({ issueOrPullRequest: { ...done, ...changes } }));
  assert.deepEqual(await read(), { type: "issue", number: 1, title: "Example 1", sourceId: "I_1", sourceRevision: start,
    terminal: "completed", stage: "done", since: at, assignment: null });
  assert.equal((await read({ timelineItems: { nodes: [] } }))?.since, at);
  assert.equal((await read({ issueDependenciesSummary: { totalBlockedBy: 2 } }))?.title, "");
  assert.equal((await read({ state: "CLOSED", issueDependenciesSummary: null }))?.title, "");
  for (const changes of [issue(1, "review"), issue(1, "done", ["factory:waiting"]),
    { labels: list([{ name: "factory:done" }]) }, { labels: { ...done.labels, totalCount: 101 } },
    { number: 2 }, { __typename: "PullRequest" }, { id: 1 }]) assert.equal(await read(changes), null);
  assert.equal(await historicalFact(cfg, repo, "issue", 1, async () =>
    response({ issueOrPullRequest: done }, "example/other")), null);
});

test("History distinguishes unavailable targets from retryable failures", async t => {
  const cfg = host(t);
  const read = (body: string) => historicalFact(cfg, repo, "issue", 1, async () => body);
  const noCall = async (): Promise<string> => assert.fail("unexpected GitHub request");
  assert.equal(await historicalFact(cfg, "example/foreign", "issue", 1, noCall), null);
  assert.equal(await historicalFact(cfg, repo, "issue", 0, noCall), null);
  assert.equal(await historicalFact(cfg, repo, "issue", 2 ** 31, noCall), null);
  assert.equal(await read(response({ issueOrPullRequest: null })), null);
  assert.equal(await read(JSON.stringify({ errors: [{ type: "NOT_FOUND" }] })), null);
  assert.equal(await historicalFact(cfg, repo, "issue", 1, async () => {
    throw new Error("gh: Could not resolve to an Issue or PullRequest with the number of 1.");
  }), null);
  await assert.rejects(read(JSON.stringify({ errors: [{ type: "NOT_FOUND" }, { type: "RATE_LIMITED" }] })));
  await assert.rejects(read("{}"));
  await assert.rejects(historicalFact(cfg, repo, "issue", 1, async () => { throw new Error("offline"); }), /offline/);
});

test("My Work pages each overview connection independently and inventories live jobs once", async t => {
  const cfg = host(t), handed = issue(1, "question", ["incident"]);
  const calls: string[][] = [];
  let runs = 0, triages = 0;
  const replies = [
    response({ factory: page([handed], 2, "next"), incident: page([handed]), prs: page([pull(3, user)], 2, "more") }),
    response({ factory: page([issue(2, "approved")], 2), prs: page([pull(4)], 2) }),
    response({ deploy: page([{ ...issue(5, ""), labels: list([{ name: "deploy-failed" }]) }]) }, "example/other"),
  ];
  const read = workFactsReader(async (args, current) => {
    calls.push(args);
    assert.equal(current, cfg);
    return replies.shift()!;
  }, async () => { runs++; return []; }, async () => { triages++; return []; });
  const facts = await read(cfg, repo);
  assert.deepEqual(facts.map(f => f.number), [1, 2, 3]);
  assert.ok(facts[0].incident && facts[0].handed);
  assert.equal(facts[0].stage, "question");
  const [deploy] = await read(cfg, "example/other");
  assert.ok(deploy.incident && !deploy.handed);
  assert.equal(runs, 1);
  assert.equal(triages, 1);
  assert.equal(calls.length, 3);
  assert.ok(calls[0].includes("label=pilot") && calls[0].includes("owner=example") && calls[0].includes("name=repo"));
  assert.ok(calls[1].includes("factory=next") && calls[1].includes("prs=more"));
  const query = calls[0].find(s => s.startsWith("query="))!;
  assert.match(query, /id number title createdAt lastEditedAt/);
  assert.doesNotMatch(query, /updatedAt/);
  assert.match(query, /id number title createdAt .*headRefOid/);
  assert.match(query, /assignees\(/);
  assert.match(query, /reviewRequests\(/);
  assert.doesNotMatch(query, /comments|body|deployments|object\(|issue\(number|pullRequest\(number/);
  await assert.rejects(read(cfg, "foreign/repo"));
  assert.equal(calls.length, 3);
});

test("GitHub identities survive renames, reordered results and new revisions, never reuse a retired identity", async t => {
  const cfg = host(t);
  const task = { ...issue(1, "review"), id: "I_original", lastEditedAt: at };
  const review = { ...pull(3, user), id: "PR_original", headRefName: "factory/1", headRefOid: "a".repeat(40) };
  const replies = [
    response({ factory: page([task]), prs: page([review]) }),
    response({ factory: page([{ ...issue(2, "checking"), content: undefined }, { ...task, title: "Renamed", lastEditedAt: null, content: { nodes: [{ createdAt: start }] } }]),
      prs: page([{ ...review, headRefOid: "b".repeat(40) }]) }),
    response({ factory: page([{ ...task, id: "I_replacement" }]) }),
  ];
  const read = workFactsReader(async () => replies.shift()!, async () => []);
  const [first, pr] = await read(cfg, repo);
  const [missing, renamed, changed] = await read(cfg, repo);
  const [replacement] = await read(cfg, repo);
  assert.equal(first.sourceId, "I_original");
  assert.equal(renamed.sourceId, first.sourceId);
  assert.equal(first.sourceRevision, at);
  assert.equal(renamed.sourceRevision, start);
  assert.equal(renamed.since, at);
  assert.equal(pr.sourceId, "PR_original");
  assert.equal(changed.sourceId, pr.sourceId);
  assert.equal(changed.factoryIssue, renamed.number);
  assert.equal(pr.sourceRevision, review.headRefOid);
  assert.equal(changed.sourceRevision, "b".repeat(40));
  assert.equal(missing.sourceId, undefined);
  assert.equal(missing.sourceRevision, undefined);
  assert.equal(replacement.number, first.number);
  assert.notEqual(replacement.sourceId, first.sourceId);
});

test("assignments require complete explicit facts, review time is independent of PR creation", async t => {
  const cfg = host(t);
  const factory = page([
    { ...issue(1, "failed", ["critical"]), assignees: list([user, { login: "bob" }]) },
    { ...issue(2, "question"), assignees: null },
    { ...issue(3, "paused"), assignees: { nodes: [], totalCount: 2 } },
  ]);
  const prs = page([pull(4, user, team), pull(5, team), pull(6, user), pull(7, null),
    { ...pull(8), headRefName: "factory/1" }, { ...pull(9), isCrossRepository: true, headRefName: "factory/1" },
    { ...pull(10), author: { login: "app/dependabot" }, commits: list([{ commit: { statusCheckRollup: { state: "PENDING" } } }]) },
  ]);
  const facts = await workFactsReader(async () => response({ factory, prs }), async () => [])(cfg, repo);
  const maintenance = page([{ ...pull(12), headRefName: "factory/index-status" }, { ...pull(13), headRefName: bumpBranch("next") }]);
  const extra = await workFactsReader(async () => response({ prs: maintenance }), async () => [])(cfg, repo);
  assert.deepEqual(extra.map(p => p.factoryMaintenance), [true, true]);
  assert.deepEqual(facts.map(f => f.number), [1, 2, 3, 4, 5, 6, 7, 8, 10]);
  assert.deepEqual(facts.map(f => f.assignment), [["alice", "bob"], null, null, ["alice"], [], ["alice"], null, [], []]);
  assert.ok(facts[0].critical && facts[1].incomplete && facts[2].incomplete);
  assert.ok(facts[3].team && facts[3].requested && facts[4].team);
  assert.equal(facts[4].since, null);
  assert.equal(facts[5].since, at);
  assert.equal(facts[7].factoryIssue, 1);
  assert.ok(facts[8].dependency && facts[8].ci);
  assert.equal(facts[8].waitingSince, null);
  assert.doesNotMatch(JSON.stringify(facts), /author/);
});

test("current dependency, CI, hold and automatic retry evidence excludes old waits and private state", async t => {
  const cfg = host(t);
  const event = (issue: number, needs: number[], t: string) => JSON.stringify({ repo, issue, to: "waiting", t, needs });
  writeFileSync(join(cfg.dataDir, "events.jsonl"), [event(1, [8], at), event(2, [9], intake)].join("\n"));
  const state = (number: number, data: unknown) => writeFileSync(stateFile(cfg, repo, number), JSON.stringify(data));
  state(3, { ci: { sha: "abc", since: start, pending: ["private"] } });
  state(4, { resume: { at: start } });
  state(5, { restoreHold: "private", resume: { at: start, restored: "manual" } });
  state(8, { resume: { at: start, cause: "uncertain_write" } });
  const factory = page([issue(1, "waiting"), issue(2, "waiting"), issue(3, "working"), issue(4, "paused"), issue(5, "paused"),
    { ...issue(6, "approved"), issueDependenciesSummary: { blockedBy: 1 },
      blockedBy: list([{ number: 18, state: "OPEN", repository: { nameWithOwner: "example/other" } }]) },
    { ...issue(7, "approved"), title: "private blocker", issueDependenciesSummary: { blockedBy: 1 }, blockedBy: list([null]) }, issue(8, "paused"),
  ]);
  const facts = await workFactsReader(async () => response({ factory }), async () => [])(cfg, repo);
  assert.deepEqual(facts[0].blockers, [{ repo, number: 8 }]);
  assert.equal(facts[0].waitingSince, at);
  assert.deepEqual(facts[1].blockers, []);
  assert.ok(facts[2].ci && facts[2].waitingSince === start);
  assert.ok(facts[3].automatic && facts[3].waitingSince === at);
  assert.ok(facts[4].hold && !facts[4].automatic);
  assert.deepEqual(facts[5].blockers, [{ repo: "example/other", number: 18 }]);
  assert.equal(facts[5].waitingSince, null);
  assert.deepEqual(facts[6].blockers, []);
  assert.ok(!facts[7].automatic);
  assert.doesNotMatch(JSON.stringify(facts), /private/);
});

test("only live jobs and positive matching delegation evidence are attributed, including head-bound triage", async t => {
  const cfg = host(t);
  mkdirSync(actionStateDir(cfg), { recursive: true });
  const hand = (number: number, status: string, endedAt: string) => {
    const key = "issue-" + number;
    writeFileSync(actionResultFile(cfg, repo, key), JSON.stringify({
      repo, key, status, login: "operator", action: "incident", url: "https://github.com/" + repo + "/issues/" + number, endedAt,
    }));
  };
  hand(1, "done", at);
  hand(2, "refused", at);
  hand(3, "done", intake);
  hand(4, "done", "2026-01-02T10:00:00.000Z");
  const factory = page([issue(1, "working"), issue(2, "working"),
    { ...issue(3, "working"), timelineItems: list([label("pilot", at, user)]) }, issue(4, "checking")]);
  mkdirSync(triageStateDir(cfg), { recursive: true });
  const prs = page([7, 8].map(pr => {
    writeFileSync(triageStateFile(cfg, repo, pr), JSON.stringify({ repo, pr, login: "alice", status: "running", sha: "abc" }));
    return { ...pull(pr), headRefOid: pr === 7 ? "abc" : "new", author: { login: "renovate[bot]" } };
  }));
  const jobs = [1, 2, 3, 4, 5, 6].map(issue => ({ repo, issue, running: issue !== 6, startedAt: start }));
  const read = workFactsReader(async () => response({ factory, prs }), async () => [...jobs, { ...jobs[0], repo: "other/repo", issue: 9 }],
    async () => [{ repo, prs: [7, 8], running: true, startedAt: start }]);
  const facts = await read(cfg, repo);
  assert.deepEqual(facts.map(r => r.number), [1, 2, 3, 4, 5, 7, 8]);
  assert.deepEqual(facts.map(r => r.run?.by), ["operator", undefined, "alice", undefined, undefined, "alice", undefined]);
  assert.ok(facts[4].run && !facts[4].title);
  assert.equal(facts[4].sourceId, undefined);
  assert.equal(facts[4].sourceRevision, undefined);
  assert.ok(!facts[6].run);
});

test("incomplete inventory and failed or inconsistent GitHub pages never produce a confirmed empty result", async t => {
  const cfg = host(t);
  const inventory = workFactsReader(async () => response(), async () => { throw new Error("offline"); });
  assert.deepEqual(await inventory(cfg, repo), []);
  assert.ok(inventory.incomplete);
  const start = response({ factory: page([issue(1, "question")], 3, "same") });
  for (const replies of [
    [response({}, "other/repo")], [response({ prs: null })], [JSON.stringify({ errors: [{}] })],
    [start, response({ factory: page([issue(2, "working")], 3, "same") })],
    [start, response({ factory: page([issue(1, "working")], 3) })],
    [response({ factory: page([issue(1, "failed", ["factory:question"])]) })],
    [response({ factory: page([{ ...issue(1, "working", ["incident"]), id: "I_old" }]),
      incident: page([{ ...issue(1, "working", ["incident"]), id: "I_new" }]) })],
  ]) {
    const read = workFactsReader(async () => replies.shift()!, async () => []);
    await assert.rejects(read(cfg, repo), /unavailable/);
  }
});
