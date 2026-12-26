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

export function host(t: TestContext, repos = [ra, rb, shared]) {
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
  const sources: QueueSources = { read: async () => [], historical: async () => null };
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
  return { cfg, sources, draft, publish, revision, request, queue, serve };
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
  sources.destinations = { draft: { reachable: true, accepts: ["draft"] } };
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

test("bookmarks identify the object and chosen project across a rename, reordering and a different viewer", async t => {
  const { queue, request, sources } = host(t);
  const records = [
    fact(7, { sourceId: "issue-A", title: "Initial title", sourceRevision: earlier }),
    fact(12, { sourceId: "issue-B", since: later }),
    fact(19, { sourceId: undefined }),
  ];
  sources.read = async (_, repo) => repo === shared ? records : [fact(7, { sourceId: repo + "-07" })];
  const initial = await queue();
  const row = initial.items.find(i => i.repo === shared && i.number === 7)!;
  const [a, b] = row.contexts;
  assert.deepEqual([a.project, b.project], ["sample-a", "sample-b"]);
  assert.match(a.ref, /^[a-zA-Z0-9_-]{40,2048}$/);
  assert.notEqual(a.ref, b.ref);
  assert.equal(new Set(initial.items.filter(i => i.number === 7).flatMap(i => i.contexts.map(c => c.ref))).size, 4);
  assert.deepEqual(initial.items.find(i => i.number === 19)?.contexts, []);
  assert.doesNotMatch(JSON.stringify(initial), /issue-A|issue-B/);
  const get = (login: string, ref: string) => request(login, "/workspace/work?ref=" + ref);
  records[0].title = "Renamed";
  records[0].sourceRevision = later;
  records.reverse();
  const res = await get("mixed", a.ref);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const data = await res.json();
  assert.equal(data.login, "mixed");
  assert.equal(data.items, undefined);
  assert.equal(data.selection.source, "github");
  assert.equal(data.selection.project, "sample-a");
  assert.equal(data.selection.ref, a.ref);
  assert.equal(data.selection.item.title, "Renamed");
  assert.equal(data.selection.item.sourceRevision, later);
  assert.deepEqual(data.selection.item.actions, []);
  const next = (await (await get("both", b.ref)).json()).selection;
  assert.equal(next.item.key, row.key);
  assert.equal(next.project, "sample-b");
  assert.ok(next.item.actions.includes("answer"));
  for (const ref of [a.ref, b.ref, "A".repeat(43), "", "bad", a.ref + "&ref=" + b.ref]) {
    const denied = await get("alice", ref);
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { error: "not-found" });
  }
  records.pop();
  assert.equal((await get("both", a.ref)).status, 404);
  records.push(fact(7, { sourceId: "replacement", title: "Renamed" }));
  assert.equal((await get("both", a.ref)).status, 404);
});

test("history opens closed, completed and merged work read-only, with no history requests on lists or active items", async t => {
  const repo = "Example/Project-A";
  const { sources, queue, request } = host(t, [repo, rb, shared]);
  let rows = [fact(1, { sourceId: "issue-old" }), fact(2, { sourceId: "issue-done" }),
    pr(3, { sourceId: "pull-merged", requested: true }), fact(4, { sourceId: "issue-active" })];
  const calls: string[] = [];
  sources.read = async (_, name) => name === repo ? rows : [];
  const archive: WorkFact[] = [
    { ...rows[0], terminal: "closed", title: "Waiting for @private-actor" },
    { ...rows[1], terminal: "completed", stage: "done" },
    { ...rows[2], terminal: "merged", sourceRevision: "b".repeat(40) },
  ];
  sources.historical = async (_, name, type, number) => {
    calls.push(name + "/" + type + "/" + number);
    return { sourceRevision: later, ...archive[number - 1], since: later, assignment: ["private-actor"] };
  };
  const original = (await queue("alice")).items;
  const get = async (number: number) => {
    const context = original.find(i => i.number === number)!.contexts[0];
    const res = await request("alice", "/workspace/work?ref=" + context.ref);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const data = await res.json();
    assert.equal(data.items, undefined);
    assert.equal(data.selection.project, context.project);
    assert.equal(data.selection.ref, context.ref);
    assert.equal(data.selection.item.contexts[0].identity, context.identity);
    return data.selection;
  };
  rows = [{ ...rows[1], stage: "done" }, rows[3]];
  const active = (await queue("alice")).items;
  assert.deepEqual(active.map(i => i.number), [4]);
  assert.deepEqual((await get(4)).item.actions, ["answer", "github"]);
  assert.deepEqual(calls, []);
  for (const record of archive) {
    const selection = await get(record.number);
    const { item } = selection;
    assert.deepEqual(selection.related, []);
    assert.equal(item.group, "history");
    assert.equal(item.reason, record.terminal);
    assert.equal(item.actor, "none");
    assert.equal(item.assignment, "unknown");
    assert.equal(item.since, later);
    assert.equal(item.sourceRevision, record.sourceRevision ?? later);
    assert.deepEqual(item.actions, ["github"]);
    assert.equal(item.url, "https://github.com/" + repo + (record.type === "issue" ? "/issues/" : "/pull/") + record.number);
    assert.doesNotMatch(JSON.stringify(selection), /private-actor|issue-old|issue-done|pull-merged/);
  }
  assert.deepEqual(calls, [repo + "/issue/1", repo + "/issue/2", repo + "/pr/3"]);
});

test("missing, nonterminal and replaced history are indistinguishable, provider failures are retryable", async t => {
  const { sources, request, queue } = host(t);
  const issue = fact(7, { sourceId: "issue-7" });
  sources.read = async (_, repo) => repo === ra ? [issue] : [];
  const path = "/workspace/work?ref=" + (await queue("alice")).items[0].contexts[0].ref;
  sources.read = async () => [];
  const closed: WorkFact = { ...issue, terminal: "closed" };
  for (const record of [null, issue, { ...closed, sourceId: "replacement" },
    { ...closed, number: 8 }, { ...closed, type: "pr" as const }]) {
    sources.historical = async () => record;
    const res = await request("alice", path);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "not-found" });
  }
  sources.historical = async () => { throw new Error("private upstream failure"); };
  const failed = await request("alice", path);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "unavailable" });
  sources.historical = async () => closed;
  assert.equal((await request("alice", path)).status, 200);
});

test("shared history checks the whole scope before lookup and again before returning the result", async t => {
  const { queue, sources, request, draft, publish } = host(t);
  const issue = fact(7, { sourceId: "private", title: "Private history" });
  sources.read = async (_, repo) => repo === shared ? [issue] : [];
  const ref = (await queue()).items[0].contexts[0].ref;
  const path = "/workspace/work?ref=";
  let lookups = 0, reads = 0;
  sources.read = async () => { reads++; return []; };
  sources.historical = async () => {
    lookups++;
    draft.memberships = draft.memberships.filter(m => m.login !== "both" || m.project !== "sample-b");
    publish();
    return { ...issue, terminal: "closed" };
  };
  const altered = (ref[0] === "A" ? "B" : "A") + ref.slice(1);
  for (const [login, key] of [["alice", ref], ["both", altered]]) {
    const denied = await request(login, path + key);
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { error: "not-found" });
  }
  assert.equal(lookups, 0);
  assert.equal(reads, 0);
  const changed = await request("both", path + ref);
  assert.equal(changed.status, 409);
  assert.deepEqual(await changed.json(), { error: "scope-changed" });
  assert.equal((await request("both", path + ref)).status, 404);
  assert.equal(lookups, 1);
});

test("link resolution never substitutes another project and revalidates a pending read", async t => {
  const { queue, draft, request, sources, publish } = host(t);
  const read = async () => [fact(7, { sourceId: "shared" })];
  sources.read = read;
  const item = (await queue()).items.find(r => r.repo === shared)!;
  const [a, b] = item.contexts.map(c => "/workspace/work?ref=" + c.ref);
  let changed = false;
  sources.read = async () => {
    if (!changed) {
      changed = true;
      draft.projects[0].repositories = [ra];
      publish();
    }
    return read();
  };
  assert.equal((await request("both", a)).status, 409);
  assert.equal((await request("both", a)).status, 404);
  assert.equal((await request("both", b)).status, 200);
  sources.read = async (_, repo) => {
    if (repo === shared) throw new Error("restricted provider text");
    return read();
  };
  const retry = await request("both", b);
  assert.equal(retry.status, 503);
  assert.deepEqual(await retry.json(), { error: "unavailable" });
  sources.read = read;
  assert.equal((await request("both", b)).status, 200);
});

test("related references are bidirectional, restricted to scoped targets, and resolve independently", async t => {
  const { queue, request, sources } = host(t);
  sources.read = async (_, repo) => repo === ra ? [
    fact(1, { sourceId: "one", stage: "waiting", blockers: [{ repo: shared, number: 42 }, { repo: ra, number: 2 }] }),
    fact(2, { sourceId: "two" }),
    pr(3, { sourceId: "three", factoryIssue: 2, requested: true, assignment: ["both"] }),
  ] : repo === shared ? [fact(42, { title: "Restricted", sourceId: "restricted" })] : [];
  const get = async (login: string, ref: string) => {
    const res = await request(login, "/workspace/work?ref=" + ref);
    assert.equal(res.status, 200);
    return (await res.json()).selection;
  };
  const ref = (await queue()).items.find(i => i.number === 1)!.contexts[0].ref;
  const broad = await get("both", ref);
  assert.equal(broad.related.length, 2);
  const narrow = await get("alice", ref);
  assert.doesNotMatch(JSON.stringify(narrow), /Restricted|example\/shared|sample-b|private/);
  assert.deepEqual(narrow.related.map(r => r.relation), ["blockedBy"]);
  const next = await get("alice", narrow.related[0].contexts[0].ref);
  assert.equal(next.item.number, 2);
  assert.deepEqual(next.related.map(r => r.relation).sort(), ["blocks", "pr"]);
  const review = await get("alice", next.related.find(r => r.relation === "pr").contexts[0].ref);
  assert.equal(review.item.type, "pr");
  assert.equal(review.related[0].relation, "issue");
});

test("a factory PR replaces its issue in My Work without breaking the issue bookmark or either relationship", async t => {
  const { sources, queue, request } = host(t);
  const issue = fact(4, { sourceId: "fixed-issue" });
  const records = [issue];
  sources.read = async (_, repo) => repo === ra ? records : [];
  sources.historical = async () => assert.fail("both records are active");
  const open = async (ref: string) => {
    const result = await request("both", "/workspace/work?ref=" + ref);
    assert.equal(result.status, 200);
    return (await result.json()).selection;
  };
  const link = (await queue()).items[0].contexts[0].ref;
  records.push(pr(9, { sourceId: "fixed-pr", factoryIssue: 4 }));
  assert.deepEqual((await queue()).items.map(i => i.number), [4]);
  const related = (await open(link)).related[0];
  assert.equal(related.relation, "pr");
  const pull = related.contexts[0].ref;
  assert.equal((await open(pull)).item.group, "waiting");
  issue.stage = "review";
  assert.deepEqual((await queue()).items.map(i => i.number), [9]);
  const original = await open(link);
  assert.equal(original.item.number, 4);
  assert.equal(original.item.stage, "review");
  assert.equal(original.related[0].number, 9);
  assert.equal((await open(pull)).related[0].number, 4);
});

type Offer = ReturnType<typeof import("./workspace-actions.ts").describeActions>[number];

async function actionHost(t: TestContext) {
  const { historyScope } = await import("./workspace-links.ts");
  const h = host(t);
  const { request, sources, revision } = h;
  const issue = fact(7, { title: "Sensitive title", sourceId: "private-node", sourceRevision: earlier, assignment: ["someone-else"] });
  const question = { sourceId: "private-node", sourceRevision: earlier, text: "Current question?",
    comment: "https://github.com/" + shared + "/issues/7#issuecomment-123" };
  sources.read = async (_, repo) => repo === shared ? [issue] : [];
  sources.clarification = async () => question;
  const destination = { accepts: ["issue"] as const, reachable: true };
  sources.destinations = { assistant: destination, creation: destination, handover: destination, reply: destination };
  const [a, b] = (await h.queue()).items[0].contexts;
  const get = async (login: string, path: string, status = 200) => {
    const res = await request(login, path);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    if (status !== 200) {
      assert.deepEqual(Object.keys(body), ["error"]);
      assert.doesNotMatch(JSON.stringify(body), /Sensitive|private|Current question|shared|sample-|both|mixed|issuecomment/);
    }
    return body;
  };
  async function offers(login = "both", context = a) {
    const { actions } = await get(login, "/workspace/work?ref=" + context.ref);
    assert.deepEqual(actions.map((x: Offer) => x.kind).sort(), ["ask", "continue", "handover", "new"]);
    for (const x of actions as Offer[]) {
      assert.deepEqual([x.principal, x.project, x.ref, x.revision], [login, context.project, context.ref, revision]);
      assert.ok(x.stamp && x.reason);
    }
    return Object.fromEntries(actions.map((x: Offer) => [x.kind, x])) as Record<Offer["kind"], Offer>;
  }
  const path = ({ kind, ref, stamp, principal }: Offer) => "/workspace/action?" +
    new URLSearchParams({ revision, ref, kind, stamp, scope: historyScope(principal, revision) });
  const inspect = (x: Offer, status = 200) => get(x.principal, path(x), status);
  return { ...h, a, b, issue, question, get, offers, path, inspect };
}

test("contextual actions carry the chosen project and current source to controlled destinations without submitting work", async t => {
  const { cfg, b, question, offers, inspect } = await actionHost(t);
  const targets = { ask: "assistant", new: "creation", continue: "clarification", handover: "handover" };
  const before = readdirSync(cfg.dataDir, { recursive: true });
  for (const x of Object.values(await offers("both", b))) {
    assert.equal(x.sourceRevision, earlier);
    assert.ok(x.eligible);
    assert.equal(x.target, targets[x.kind]);
    const body = await inspect(x);
    assert.equal(body.login, "both");
    assert.equal(body.revision, x.revision);
    assert.equal(body.action.kind, x.kind);
    assert.equal(body.action.target, x.target);
    assert.equal(body.action.ref, b.ref);
    assert.doesNotMatch(JSON.stringify(body), /private-node|Sensitive title|someone-else/);
    if (x.kind === "continue") {
      assert.equal(body.question.text, question.text);
      assert.equal(body.question.comment, question.comment);
      assert.equal(body.question.reply, true);
    } else assert.equal(body.question, undefined);
  }
  assert.deepEqual(readdirSync(cfg.dataDir, { recursive: true }), before);
});

test("missing providers, incomplete revisions and missing questions explain unavailability without forwarding content", async t => {
  const { sources, issue, offers, inspect } = await actionHost(t);
  const registered = sources.destinations;
  sources.destinations = {};
  const actions = await offers();
  for (const x of [actions.ask, actions.new, actions.handover]) {
    assert.equal(x.eligible, false);
    assert.equal((await inspect(x)).action.eligible, false);
  }
  assert.equal((await inspect(actions.continue)).question.reply, false);
  sources.clarification = async () => null;
  const absent = await inspect(actions.continue);
  assert.equal(absent.action.eligible, false);
  assert.equal(absent.question, undefined);
  sources.destinations = registered;
  issue.sourceRevision = undefined;
  const unknown = await offers();
  assert.ok([unknown.ask, unknown.new, unknown.handover].every(x => !x.eligible && x.sourceRevision === null));
});

test("an item link is portable but action checks bind the current principal, all roles and runner trust", async t => {
  const { sources, cfg, get, path, request, offers, inspect } = await actionHost(t);
  const writable = await offers();
  let reads = 0;
  const read = sources.clarification!;
  sources.clarification = async (...args) => { ++reads; return read(...args); };
  await get("mixed", path(writable.continue), 404);
  await inspect({ ...writable.continue, principal: "alice" }, 404);
  await get("operator", path(writable.continue), 403);
  assert.equal((await request("mixed", path(writable.continue), "POST")).status, 403);
  assert.equal(reads, 0);
  const mixed = await offers("mixed");
  assert.ok([mixed.ask, mixed.new, mixed.handover].every(x => !x.eligible));
  assert.equal((await inspect(mixed.continue)).question.reply, false);
  sources.clarification = async (...args) => { cfg.allowedUsers = []; return read(...args); };
  await inspect(writable.continue, 412);
  await inspect(writable.handover, 412);
  const untrusted = await offers();
  assert.equal(untrusted.handover.eligible, false);
  assert.equal((await inspect(untrusted.continue)).question.reply, false);
});

test("a stale tab cannot substitute a different context, action, provider contract or source revision", async t => {
  const { a, b, get, path, issue, sources, offers, inspect } = await actionHost(t);
  const first = await offers(), second = await offers();
  for (const extra of ["&ref=" + a.ref, "&login=alice", "&target=release", "&project=sample-b"])
    await get("both", path(first.ask) + extra, 404);
  await get("both", path(first.ask).replace("kind=ask", "kind=deploy"), 404);
  await inspect({ ...first.ask, kind: "new" }, 412);
  await inspect({ ...first.ask, ref: b.ref }, 412);
  sources.destinations!.assistant = { accepts: ["pr"], reachable: true };
  await inspect(first.ask, 412);
  assert.equal((await offers()).ask.eligible, false);
  issue.hold = true;
  await inspect(first.handover, 412);
  assert.equal((await offers()).handover.eligible, false);
  issue.hold = false;
  issue.sourceRevision = later;
  await inspect(second.continue, 412);
  assert.equal((await offers()).continue.sourceRevision, later);
});

test("Continue checks a replacement question, provider interruptions and grant changes during a read", async t => {
  const { sources, draft, publish, question, offers, inspect } = await actionHost(t);
  const action = (await offers()).continue;
  sources.clarification = async () => ({ ...question, sourceId: "replacement" });
  await inspect(action, 412);
  sources.clarification = async () => ({ ...question, sourceRevision: later });
  await inspect(action, 412);
  sources.clarification = async () => { throw new Error("private failure"); };
  await inspect(action, 503);
  sources.clarification = async () => {
    draft.memberships = draft.memberships.filter(m => m.login !== "both" || m.project !== "sample-b");
    publish();
    return question;
  };
  await inspect(action, 409);
  await inspect(action, 409);
});

test("history stays read-only and draft continuation needs an independently reachable destination", async t => {
  const { issue, sources, offers, inspect, queue } = await actionHost(t);
  sources.read = async () => [];
  sources.historical = async () => ({ ...issue, terminal: "closed" });
  const history = await offers();
  assert.ok(history.ask.eligible && history.new.eligible);
  assert.equal(history.handover.eligible, false);
  assert.equal((await inspect(history.continue)).action.target, "detail");
  sources.drafts = async login => [{ login, id: "draft-one", repo: ra, title: "Private", editable: true, updatedAt: earlier }];
  const row = (await queue()).items[0];
  assert.deepEqual(row.actions, []);
  assert.ok(!row.url);
  const context = row.contexts[0];
  const draft = async () => (await offers("both", context)).continue;
  assert.equal((await draft()).eligible, false);
  sources.destinations!.draft = { accepts: ["draft"], reachable: true };
  const ready = await draft();
  assert.equal((await inspect(ready)).action.target, "draft");
  sources.destinations!.draft = { accepts: ["draft"], reachable: false };
  await inspect(ready, 412);
  assert.equal((await draft()).eligible, false);
});

test("inspection reads just the selected repository, refuses caller-supplied destinations and rechecks trust after a question read", async t => {
  const { sources, cfg, question, request, get, inspect, offers, path } = await actionHost(t);
  const { continue: action } = await offers();
  const reads: string[] = [];
  const read = sources.read!;
  sources.read = async (config, repo) => { reads.push(repo); return read(config, repo); };
  await get("operator", path(action), 403);
  await get("both", path(action) + "&target=assistant", 404);
  await get("both", path(action) + "&principal=alice", 404);
  assert.equal((await request("mixed", path(action), "POST")).status, 403);
  assert.deepEqual(reads, []);
  sources.clarification = async () => { cfg.allowedUsers = []; return question; };
  await inspect(action, 412);
  assert.deepEqual(reads, [shared]);
  const current = (await offers()).continue;
  assert.equal((await inspect(current)).question.reply, false);
});

test("a hold invalidates an offer even when the source revision has not changed", async t => {
  const { issue, offers, inspect } = await actionHost(t);
  const original = await offers();
  issue.hold = true;
  await inspect(original.handover, 412);
  await inspect(original.continue, 412);
  const held = await offers();
  assert.equal(held.handover.eligible, false);
  assert.equal(held.continue.target, "detail");
  assert.equal((await inspect(held.continue)).question, undefined);
});
