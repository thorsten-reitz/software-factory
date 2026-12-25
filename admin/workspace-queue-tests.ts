import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../runner/config.ts";
import { createHandler } from "./main.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import type { QueueSources, projectWork } from "./workspace-queue.ts";
import { workFactsReader, type WorkFact } from "./workspace-work-facts.ts";
import { activateWorkspace, previewWorkspace } from "./workspace-store.ts";

const ra = "example/ra", rb = "example/rb", shared = "example/shared";
const earlier = "2026-10-01T11:00:00Z", later = "2026-10-07T11:00:00Z";
const fact = (number: number, extra: Partial<WorkFact> = {}): WorkFact => ({
  type: "issue", number, title: "Question " + number, assignment: [], since: earlier, stage: "question", ...extra,
});
const pr = (number: number, extra: Partial<WorkFact> = {}): WorkFact =>
  fact(number, { type: "pr", title: "Review " + number, stage: undefined, ...extra });

function host(t: TestContext, repos = [ra, rb, shared]) {
  const root = mkdtempSync(join(tmpdir(), "sf-queue-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos, allowedUsers: ["alice", "both", "mixed", "operator"],
    admin: { domain: "factory.example.org", users: ["operator", "both"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const draft: WorkspaceMap = JSON.parse(readFileSync(new URL("../workspace-map.example.json", import.meta.url), "utf8"));
  draft.projects[0].repositories = repos.filter(r => r !== rb);
  draft.memberships = [
    { login: "both", project: "sample-a", role: "owner" },
    { login: "both", project: "sample-b", role: "contributor" },
    { login: "alice", project: "sample-a", role: "contributor" },
    { login: "mixed", project: "sample-a", role: "contributor" },
    { login: "mixed", project: "sample-b", role: "auditor" },
    { login: "untrusted", project: "sample-a", role: "owner" },
    { login: "empty", project: "sample-c", role: "auditor" },
  ];
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "QUEUE-1", "maintainer").revision;
  const revision = publish();
  const sources: QueueSources = { read: async () => [] };
  const serve = createHandler(() => cfg, undefined, undefined, sources);
  async function request(login: string, path = "/workspace/work", method = "GET") {
    return serve(new Request("https://factory.example.org" + path, { method, headers: { "x-forwarded-user": login } }));
  }
  async function queue(login = "both") {
    const res = await request(login);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return await res.json() as ReturnType<typeof projectWork>;
  }
  return { cfg, sources, draft, publish, revision, request, queue };
}

test("My Work is the workspace default and the scoped queue is a read-only member route", async t => {
  const { cfg, request, queue, sources } = host(t);
  let reads = 0;
  sources.read = async () => { reads++; return []; };
  for (const login of ["operator", "stranger", "both, alice"]) {
    for (const url of ["/workspace/work?login=both", "/workspace/work.js"])
      assert.equal((await request(login, url)).status, 403);
  }
  assert.equal((await request("alice", "/workspace/work", "POST")).status, 403);
  assert.equal((await request("alice", "/")).status, 303);
  for (const lang of ["en", "de"]) {
    const page = await (await request("alice", "/workspace?lang=" + lang)).text();
    assert.match(page, /src="\/workspace\/work.js"/);
    assert.doesNotMatch(page, /sample-b|example\/shared|\/api\/|csrf/);
  }
  const script = await (await request("alice", "/workspace/work.js")).text();
  assert.doesNotThrow(() => new Function(script));
  assert.doesNotMatch(script, /localStorage|sessionStorage|innerHTML|\/api\//);
  assert.deepEqual((await queue("empty")).items, []);
  assert.equal(reads, 0);
  assert.deepEqual(readdirSync(cfg.dataDir), ["workspace-map"]);
});

test("shared work appears once, respects alternating principals and never leaks blockers or actors", async t => {
  const { sources, queue } = host(t);
  const calls: string[] = [];
  const warm = new Map([
    [ra, [fact(7), fact(8, { stage: "waiting", blockers: [{ repo: shared, number: 42 }],
      title: "Waiting for example/shared#42", since: earlier, waitingSince: later })]],
    [rb, [fact(7, { title: "Bravo" })]],
    [shared, [fact(42, { title: "Restricted", assignment: ["private-actor"] })]],
  ]);
  sources.read = async (_, repo) => { calls.push(repo); return warm.get(repo)!; };
  for (let round = 0; round < 2; round++) {
    const broad = await queue();
    assert.equal(broad.items.length, 4);
    assert.deepEqual(broad.items.find(r => r.repo === shared)?.projects, ["sample-a", "sample-b"]);
    assert.equal(new Set(broad.items.map(r => r.key)).size, 4);
    assert.deepEqual(broad.items.find(r => r.number === 8)?.blocker, { repo: shared, number: 42 });
    assert.doesNotMatch(JSON.stringify(broad), /private-actor/);
    calls.length = 0;
    const narrow = await queue("alice");
    assert.deepEqual(calls, [ra]);
    assert.equal(narrow.items.length, 2);
    assert.doesNotMatch(JSON.stringify(narrow), /Bravo|Restricted|shared|sample-b|private-actor|blocker/);
    assert.equal(narrow.items[1].since, later);
  }
});

test("decisions are prioritised, assignments are explicit and a factory review appears once", async t => {
  const { sources, queue } = host(t);
  sources.read = async (_, repo) => repo !== ra ? [] : [
    pr(10, { dependency: true }), pr(11, { requested: true, team: true }),
    fact(4, { assignment: ["other"], since: later }), fact(3, { assignment: ["other", "BOTH"] }),
    fact(5, { assignment: null, since: null }), fact(6, { stage: "failed" }),
    fact(7, { stage: "failed", critical: true, since: later }), fact(8, { incident: true, stage: undefined }),
    fact(9, { stage: "review" }), pr(12, { factoryIssue: 9, requested: true, assignment: ["both"], since: later }),
    fact(13, { stage: "paused" }), fact(14, { stage: "rejected" }), pr(15),
    fact(16, { stage: "done" }), fact(17, { since: "invalid" }),
  ];
  const { items } = await queue();
  assert.deepEqual(items.map(i => i.reason), ["incident", "critical", "question", "question", "question", "question",
    "paused", "rejected", "failed", "review", "review", "update"]);
  assert.ok(items.every(i => i.group === "decisions"));
  const get = (n: number) => items.find(i => i.number === n)!;
  assert.ok(items.indexOf(get(3)) < items.indexOf(get(4)) && items.indexOf(get(4)) < items.indexOf(get(5)));
  assert.equal(get(3).assignment, "mine");
  assert.equal(get(3).assignmentSource, "assignees");
  assert.equal(get(4).assignment, "others");
  assert.equal(get(5).assignment, "unknown");
  assert.equal(get(5).since, null);
  assert.equal(get(17).assignment, "unassigned");
  assert.equal(get(17).since, null);
  assert.notEqual(get(17).actor, "you");
  assert.equal(get(11).assignment, "team");
  assert.equal(get(12).assignmentSource, "reviewRequests");
  assert.equal(get(12).assignment, "mine");
  assert.equal(get(12).url, "https://github.com/example/ra/pull/12");
});

test("a mixed role or missing runner trust cannot be overcome by an explicit assignment", async t => {
  const { cfg, sources, queue } = host(t);
  sources.read = async (_, repo) => repo === rb ? [] : [
    fact(1, { assignment: ["mixed", "untrusted"] }), pr(2, { requested: true, assignment: ["mixed"] }),
  ];
  const mixed = await queue("mixed");
  assert.ok(mixed.items.filter(i => i.repo === shared).every(i => i.group === "waiting" && !i.actions.length));
  assert.deepEqual(mixed.items.find(i => i.repo === ra && i.number === 1)?.actions, ["answer", "github"]);
  const other = await queue("untrusted");
  assert.equal(other.items.find(i => i.number === 1)?.group, "waiting");
  assert.equal(other.items.find(i => i.number === 2)?.group, "decisions");
  cfg.allowedUsers = [];
  assert.equal((await queue("mixed")).items.some(i => i.actions.includes("answer")), false);
});

test("only observed running jobs are delegated, decision and wait signals win, attribution is independent", async t => {
  const { sources, queue } = host(t);
  const run = { startedAt: later, by: "both" };
  sources.read = async (_, repo) => repo === ra ? [
    fact(1, { run, assignment: ["another"], stage: "working" }),
    fact(2, { run: { startedAt: null }, stage: "checking", assignment: ["both"] }),
    fact(3, { stage: "working", ci: true, waitingSince: later, run }),
    fact(4, { stage: "waiting", run, blockers: [] }),
    fact(5, { run, blockers: [{ repo, number: 4 }] }),
    fact(6, { stage: "approved" }), fact(7, { stage: "paused", automatic: true }),
    fact(8, { hold: true }), fact(9, { incident: true, handed: true, stage: "accepting", run }),
    pr(10, { ci: true, dependency: true }), pr(11, { dependency: true, run }),
  ] : [];
  const { items } = await queue();
  const get = (n: number) => items.find(i => i.number === n)!;
  assert.deepEqual(items.filter(i => i.group === "delegated").map(i => i.number).sort((a,b) => a! - b!), [1, 2, 9, 11]);
  assert.equal(get(1).delegatedByMe, true);
  assert.equal(get(1).assignment, "others");
  assert.equal(get(1).since, later);
  assert.equal(get(2).delegatedByMe, false);
  assert.equal(get(2).since, null);
  assert.equal(get(3).actor, "ci");
  assert.equal(get(3).since, later);
  assert.equal(get(4).reason, "dependency");
  assert.equal(get(4).since, null);
  assert.equal(get(5).reason, "question");
  assert.equal(get(6).reason, "queued");
  assert.equal(get(7).actor, "factory");
  assert.equal(get(8).actor, "operator");
  assert.equal(get(10).group, "waiting");
  assert.equal(get(10).since, null);
  assert.deepEqual(items.filter(i => i.group === "decisions").map(i => i.number), [5]);
});

test("draft provider offers only the current user's editable records and never duplicates active work", async t => {
  const { sources, queue } = host(t);
  assert.equal((await queue()).draftsAvailable, false);
  sources.read = async (_, repo) => repo === ra ? [fact(1), fact(2, { stage: "checking", run: { startedAt: later } })] : [];
  const sample = { id: "plan", title: "Private idea", login: "alice", repo: ra, editable: true, updatedAt: earlier };
  sources.drafts = async () => [
    sample, { ...sample, id: "gone", editable: false }, { ...sample, id: "inaccessible", repo: rb },
    { ...sample, id: "person", login: "stranger" }, { ...sample, id: "../invalid" },
    { ...sample, id: "duplicate", issue: 1 }, { ...sample, id: "running", issue: 2 },
  ];
  const result = await queue("alice");
  assert.equal(result.draftsAvailable, true);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[2].url, "/workspace/drafts/plan");
  assert.deepEqual(result.items[2].actions, ["continue"]);
  assert.doesNotMatch(JSON.stringify(await queue()), /Private idea/);
});

test("an incomplete overview is explicit, a total outage is unavailable, and recovery reads fresh facts", async t => {
  const { sources, queue, request } = host(t);
  const fail = () => { throw new Error("private source error"); };
  sources.read = async (_, repo) => repo === ra ? [fact(1)] : fail();
  const partial = await queue();
  assert.equal(partial.incomplete, true);
  assert.equal(partial.items.length, 1);
  sources.read = fail;
  const offline = await request("both");
  assert.equal(offline.status, 503);
  assert.deepEqual(await offline.json(), { error: "unavailable" });
  sources.read = Object.assign(async () => [], { incomplete: true });
  assert.equal((await queue()).incomplete, true);
  sources.read = async () => [];
  assert.equal((await queue()).incomplete, false);
  assert.equal((await queue()).items.length, 0);
});

test("recheck the current grant and runner trust after the overview, even on a warm source", async t => {
  const { cfg, sources, draft, publish, revision, request, queue } = host(t);
  const warm = [fact(7, { assignment: ["both"] })];
  let changed = false;
  sources.read = async (_, repo) => {
    if (!changed && repo === shared) {
      changed = true;
      draft.memberships = draft.memberships.filter(m => m.login !== "both" || m.project !== "sample-b");
      publish();
    }
    return warm;
  };
  const stale = await request("both");
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: "scope-changed" });
  assert.equal((await request("both", "/workspace/work?revision=" + revision)).status, 409);
  assert.deepEqual((await queue()).items.map(i => i.repo), [ra]);
  sources.read = async () => { cfg.allowedUsers = []; return warm; };
  assert.equal((await queue()).items[0].group, "waiting");
});

test("a warm overview of ten repositories and 1,000 issues needs no per-item detail reads", async t => {
  const repos = [ra, rb, shared, ...Array.from({ length: 7 }, (_, i) => "example/more-" + i)];
  const { sources, queue } = host(t, repos);
  const page = (nodes: unknown[]) => ({ totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes });
  const cached = page(Array.from({ length: 100 }, (_, i) => ({
    number: i + 1, title: "Question " + i, labels: page([{ name: "factory" }, { name: "factory:question" }]),
    assignees: page([]), timelineItems: { nodes: [] }, issueDependenciesSummary: { blockedBy: 0 },
  })));
  const trace: string[] = [];
  let inventories = 0;
  const reader = () => workFactsReader(async args => {
    const variable = (name: string) => args.find(a => a.startsWith(name + "="))?.split("=")[1];
    const repo = variable("owner") + "/" + variable("name");
    trace.push(repo);
    return JSON.stringify({ data: { repository: {
      nameWithOwner: repo, factory: cached, prs: page([]), incident: page([]), deploy: page([]),
    } } });
  }, async () => { inventories++; return []; });
  sources.read = reader();
  const first = await queue();
  assert.equal(first.items.length, 1000);
  assert.equal(new Set(first.items.map(item => item.key)).size, 1000);
  assert.deepEqual(trace.sort(), [...repos].sort());
  assert.equal(inventories, 1);
  trace.length = 0;
  sources.read = reader();
  const narrow = await queue("alice");
  assert.equal(narrow.items.length, 800);
  assert.ok(trace.length === 8 && !trace.includes(shared) && !trace.includes(rb));
});

test("maintenance reviews and resolved requests use current evidence without leaking actor references", async t => {
  const { sources, queue } = host(t);
  const rows = [
    pr(1, { factoryMaintenance: true }), pr(2, { requested: true, assignment: ["both"] }),
    fact(3, { title: "Waiting for @private-user", stage: "waiting", blockers: [] }),
    fact(4, { title: "Compare other/restricted#17", stage: "failed" }),
  ];
  sources.read = async (_, repo) => repo === ra ? rows : [];
  const first = await queue();
  assert.equal(first.items.find(i => i.number === 1)?.reason, "review");
  assert.equal(first.items.find(i => i.number === 2)?.assignment, "mine");
  assert.doesNotMatch(JSON.stringify(first), /private-user|restricted/);
  rows[1].assignment = ["another"];
  assert.equal((await queue()).items.find(i => i.number === 2)?.assignment, "others");
  rows[1].requested = false;
  assert.ok(!(await queue()).items.some(i => i.number === 2));
});

test("the review stage can hold an active rebase, an operator hold or a review with its own age", async t => {
  const { sources, queue } = host(t);
  sources.read = async (_, repo) => repo === ra ? [
    fact(1, { stage: "review", run: { startedAt: later } }), pr(2, { factoryIssue: 1 }),
    fact(3, { stage: "review", hold: true }), pr(4, { factoryIssue: 3 }),
    fact(5, { stage: "review", since: later }), pr(6, { factoryIssue: 5, since: earlier }),
  ] : [];
  assert.deepEqual((await queue()).items.map(i => [i.number, i.reason, i.since]), [
    [6, "review", later], [3, "hold", null], [1, "running", later],
  ]);
});

test("a positive direct request survives a partial reviewer list without inferring anyone else's assignment", async t => {
  const { sources, queue } = host(t);
  sources.read = workFactsReader(async args => {
    const page = (nodes: unknown[]) => ({ totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false } });
    const nameWithOwner = "example/" + args.find(a => a.startsWith("name="))!.slice(5);
    const reviews = [{ requestedReviewer: { __typename: "User", id: "one", login: "alice" } }, { requestedReviewer: null }];
    return JSON.stringify({ data: { repository: {
      nameWithOwner, factory: page([]), incident: page([]), deploy: page([]),
      prs: page(nameWithOwner === ra ? [{ number: 7, title: "Review", reviewRequests: page(reviews) }] : []),
    } } });
  }, async () => []);
  const mine = await queue("alice");
  assert.equal(mine.incomplete, true);
  assert.equal(mine.items[0].assignment, "mine");
  assert.equal((await queue("both")).items[0].assignment, "unknown");
});
