import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../runner/config.ts";
import { createHandler } from "./main.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace } from "./workspace-store.ts";
import { workspaceReader } from "./workspace-scope.ts";
import { PROJECTS_JS } from "./workspace-projects.ts";
import { workspaceFactsReader, type WorkspaceFacts } from "./workspace-facts.ts";

const a = "sample-a", b = "sample-b", ra = "example/ra", rb = "example/rb", shared = "example/shared";
const path = (project: string, repo: string, issue: number) =>
  `/workspace/item?project=${project}&repo=${repo}&issue=${issue}`;
const list = "/workspace/projects";
const target = { project: a, repo: shared, issue: 42 };
const request = (login: string, route: string, method = "GET") =>
  new Request("https://factory.example.org" + route, { method, headers: { "x-forwarded-user": login } });

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-scope-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos: [ra, rb, shared, "example/unlinked"],
    allowedUsers: ["alice", "bob", "both", "mixed", "operator"],
    admin: { domain: "factory.example.org", users: ["operator", "both"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const draft: WorkspaceMap = JSON.parse(readFileSync(new URL("../workspace-map.example.json", import.meta.url), "utf8"));
  draft.projects[0].name = "Alpha";
  draft.projects[1].name = "Bravo";
  draft.memberships = [
    { login: "alice", project: a, role: "contributor" },
    { login: "bob", project: b, role: "owner" },
    { login: "both", project: a, role: "contributor" },
    { login: "both", project: b, role: "owner" },
    { login: "mixed", project: a, role: "owner" },
    { login: "mixed", project: b, role: "auditor" },
    { login: "untrusted", project: a, role: "owner" },
    { login: "audit", project: "sample-c", role: "auditor" },
  ];
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "ACCESS-1", "reviewer").revision;
  const revision = publish();
  const calls: string[] = [];
  // A shared, warm data source with fields that must never reach the projection.
  const cache = new Map([
    [ra, [{ number: 7, clarification: true, title: "private alpha" }]],
    [rb, [{ number: 7, clarification: false, title: "private bravo" }]],
    [shared, [{ number: 42, clarification: true, title: "private shared" }, { number: 9, clarification: false, title: "private notes" }]],
  ]);
  const read: WorkspaceFacts = async (_, repo) => {
    calls.push(repo);
    return cache.get(repo)!;
  };
  const session = () => createHandler(() => cfg, undefined, read);
  const handler = session();
  const get = async (login: string, route: string, status = 200, serve = handler) => {
    const response = await serve(request(login, route));
    assert.equal(response.status, status, route);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  };
  return { cfg, draft, revision, publish, calls, read, handler, session, get };
}

test("alternating sessions, search and exact filters never fetch or count hidden repositories", async t => {
  const { cfg, calls, session, get, revision } = fixture(t);
  const second = session();
  const broad = await get("both", list);
  assert.deepEqual(calls.sort(), [ra, rb, shared]);
  assert.deepEqual(broad.projects.map(p => p.counts), [{ open: 3, clarifications: 2 }, { open: 3, clarifications: 1 }]);
  assert.doesNotMatch(JSON.stringify(broad), /private|unlinked|operator|history|secret|health/);
  for (const serve of [session(), second]) {
    calls.length = 0;
    const one = { open: 1, clarifications: 1 };
    const actions = ["read", "answer"];
    assert.deepEqual(await get("alice", list, 200, serve), {
      login: "alice", revision, projects: [{ id: a, name: "Alpha", counts: one, actions,
        assistance: { mode: "unavailable", reason: "off" },
        repositories: [{ repo: ra, counts: one, actions, reason: "allowed", engineering: { mode: "legacy", reason: "legacy" } }] }],
    });
    assert.deepEqual((await get("alice", list + "?q=shared")).projects, []);
    assert.deepEqual((await get("alice", list + "?q=BRAVO")).projects, []);
    assert.deepEqual((await get("alice", list + "?q=ALPHA")).projects[0].id, a);
    assert.deepEqual(await get("alice", list + "?project=" + b, 404), { error: "not-found" });
    assert.deepEqual(await get("alice", list + "?project=" + a + "&repo=" + shared, 404), { error: "not-found" });
    const other = await get("bob", list);
    assert.doesNotMatch(JSON.stringify(other), /Alpha|sample-a|shared|private/);
    assert.deepEqual(other.projects[0].counts, { open: 1, clarifications: 0 });
    assert.deepEqual(calls, [ra, ra, rb]);
    assert.deepEqual(await get("both", list), broad);
  }
  assert.deepEqual(readdirSync(cfg.dataDir), ["workspace-map"]);
});

test("one unreadable repository stays unavailable by itself, only for people who may see it", async t => {
  const { cfg, get, read } = fixture(t);
  const issue = (...names: string[]) => ({ number: 7, labels: { totalCount: names.length, nodes: names.map(name => ({ name })) } });
  const reply = (nameWithOwner: string, node: object) => JSON.stringify({ data: { repository: { nameWithOwner,
    issues: { nodes: [node], totalCount: 1, pageInfo: { hasNextPage: false } } } } });
  const label = cfg.label;
  const causes: Record<string, () => Promise<string>> = {
    "GitHub error": async () => { throw new Error("private outage details"); },
    "two status labels": async () => reply(shared, issue(label, "factory:working", "factory:question")),
    "renamed repository": async () => reply("example/renamed", issue(label)),
  };
  const before = await get("alice", list);
  for (const [cause, request] of Object.entries(causes)) {
    const broken = workspaceFactsReader(request);
    const serve = createHandler(() => cfg, undefined, (c, repo) => (repo === shared ? broken : read)(c, repo));
    const { projects } = await get("both", list, 200, serve);
    assert.deepEqual(projects.map(p => [p.id, p.counts, p.incomplete, p.actions]), [
      [a, { open: 1, clarifications: 1 }, true, ["read", "answer"]], [b, { open: 1, clarifications: 0 }, true, ["read"]],
    ], cause);
    for (const project of projects) {
      assert.equal(project.repositories.length, 2);
      assert.deepEqual(project.repositories.find(r => r.repo === shared), {
        repo: shared, actions: ["read"], reason: "unavailable", engineering: { mode: "legacy", reason: "legacy" },
      });
    }
    assert.doesNotMatch(JSON.stringify(projects), /private|outage|renamed/);
    // Alice has no access to the shared repository. Nothing tells her that something is missing.
    assert.deepEqual(await get("alice", list, 200, serve), before, cause);
    // A single item still fails closed.
    assert.deepEqual(await get("both", path(a, shared, 42), 503, serve), { error: "unavailable" });
  }
});

test("direct references bind project, repository and positive issue number together", async t => {
  const { get } = fixture(t);
  assert.equal((await get("both", path(a, ra, 7))).clarification, true);
  assert.equal((await get("both", path(b, rb, 7))).clarification, false);
  for (const route of [path(a, ra, 42), path(a, shared, 42) + "&login=both", path(a, rb, 7),
    path(b, rb, 7), path(a, "example/unlinked", 7), path(a, "example/public", 7), path(a, ra, 0),
    path(a, ra, 7) + "&issue=42", path(a, ra, 7) + "&action=deploy"]) {
    assert.deepEqual(await get("alice", route, 404), { error: "not-found" });
  }
  assert.deepEqual(await get("both", path(a, rb, 7), 404), { error: "not-found" });
  assert.deepEqual(await get("bob", path(b, shared, 42), 404), { error: "not-found" });
});

test("answer eligibility intersects every role and current runner trust, independent of display defaults", async t => {
  const { get, draft, revision, publish } = fixture(t);
  const answer = (project: string, repo = shared, issue = 42) => path(project, repo, issue) + "&action=answer";
  for (const project of [a, b]) {
    const scope = { project, repo: shared, issue: 42, organisation: "example", projects: [a, b], offerings: ["north", "south"] };
    assert.deepEqual(await get("mixed", answer(project) + "&offering=north&role=owner", 403), {
      action: "answer", allowed: false, reason: "read-only", revision, scope, clarification: true,
    });
    assert.equal((await get("mixed", path(project, shared, 42))).allowed, true);
    assert.equal((await get("both", answer(project))).allowed, true);
  }
  assert.equal((await get("mixed", answer(a, ra, 7))).allowed, true);
  assert.equal((await get("untrusted", answer(a, ra, 7), 403)).reason, "runner-trust");
  assert.equal((await get("bob", answer(b, rb, 7), 403)).reason, "no-clarification");
  draft.projects[0].primary = "south";
  publish();
  assert.deepEqual((await get("both", answer(a))).scope.offerings, ["north", "south"]);
});

test("new links invalidate old bookmarks and even a queued operator needs a fresh check before use", async t => {
  const { cfg, draft, publish, read, get } = fixture(t);
  draft.projects[1].repositories = [rb];
  const preview = previewWorkspace(cfg, { draft });
  assert.ok(preview.changes.repositories.some(r => r.repo === shared && r.gained.some(g => g.login === "alice")));
  const url = path(a, shared, 42);
  await get("alice", url, 404);
  const exclusive = publish();
  await get("alice", url);
  draft.projects[1].repositories.push(shared);
  publish();
  await get("alice", url + "&revision=" + exclusive, 409);
  await get("alice", url, 404);
  assert.doesNotMatch(JSON.stringify(await get("alice", list)), /shared/);

  const reader = workspaceReader(() => cfg, "both", read);
  const before = await reader.item(target, "answer");
  assert.ok(before.allowed);
  let writes = 0;
  const delayed = async () => {
    const result = await reader.item(target, "answer", before.revision);
    if (result.allowed) writes++;
  };
  const grants = draft.memberships;
  draft.memberships = grants.filter(g => g.login !== "both" || g.project !== b);
  publish();
  await assert.rejects(delayed(), /scope-changed/);
  await get("both", url, 404);
  draft.memberships = grants;
  publish();
  await assert.rejects(delayed(), /scope-changed/);
  assert.ok((await reader.item(target, "answer")).allowed);
  assert.equal(writes, 0);
});

test("in-flight reads are discarded on a map change and re-evaluate runner trust even at the same revision", async t => {
  const { cfg, draft, publish, read, get } = fixture(t);
  const changing = createHandler(() => cfg, undefined, async (cfg, repo) => {
    const result = await read(cfg, repo);
    draft.memberships = draft.memberships.filter(g => g.login !== "both" || g.project !== b);
    publish();
    return result;
  });
  await get("both", list + "?project=" + b + "&repo=" + shared, 409, changing);
  const reader = workspaceReader(() => cfg, "alice", async (config, repo) => {
    const result = await read(config, repo);
    cfg.allowedUsers = [];
    return result;
  });
  assert.equal((await reader.item({ project: a, repo: ra, issue: 7 }, "answer")).reason, "runner-trust");
});

test("project access, operator access and private session access remain separate", async t => {
  const { handler, get } = fixture(t);
  for (const login of ["alice", "bob", "mixed", "audit"]) {
    for (const route of ["/api/identity", "/api/status", "/api/sessions", "/api/repos/attachable", "/api/assurance"])
      assert.equal((await handler(request(login, route))).status, 403);
    for (const route of ["/api/repos", "/api/action/rollout", "/api/board", "/workspace/item"])
      assert.equal((await handler(request(login, route, "POST"))).status, 403);
  }
  for (const login of ["operator", "stranger", ""]) {
    await get(login, list, 403);
    await get(login, path(a, ra, 7), 403);
  }
  assert.equal((await get("operator", "/api/identity")).operator, true);
});

test("empty catalogues have sign-out, failed reads and invalid active grants have no fallback", async t => {
  const { cfg, handler, get } = fixture(t);
  const empty = (await get("audit", list)).projects[0];
  assert.deepEqual(empty.repositories, []);
  assert.deepEqual(empty.counts, { open: 0, clarifications: 0 });
  for (const lang of ["de", "en"]) {
    const html = await (await handler(request("audit", "/workspace?view=projects&lang=" + lang))).text();
    assert.match(html, /oauth2\/sign_out/);
    assert.match(html, /workspace\/projects.js/);
    assert.doesNotMatch(html, /Alpha|Bravo|example\/shared/);
  }
  const fail = () => { throw new Error("private details"); };
  // Without any readable repository no count is shown, but the member still sees their own projects.
  const { projects } = await get("both", list, 200, createHandler(() => cfg, undefined, fail));
  assert.deepEqual(projects.map(p => [p.counts, p.incomplete]), Array(2).fill([{ open: 0, clarifications: 0 }, true]));
  assert.ok(projects.every(p => p.repositories.every(r => r.reason === "unavailable" && !r.counts)));
  assert.doesNotMatch(JSON.stringify(projects), /private/);
  assert.deepEqual(await get("both", list, 503, createHandler(fail)), { error: "unavailable" });
  await get("both", list);
  const active = join(cfg.dataDir, "workspace-map", "active.json");
  const broken = JSON.parse(readFileSync(active, "utf8"));
  broken.map.memberships.push({ login: "alice", project: a, role: "auditor" });
  writeFileSync(active, JSON.stringify(broken));
  assert.deepEqual(await get("both", list, 503), { error: "unavailable" });
  assert.deepEqual(await get("both", path(a, ra, 7), 503), { error: "unavailable" });
});

test("runner login is trusted only for legacy repositories, explicit trust works with GitHub Apps", async t => {
  const { cfg, get } = fixture(t);
  const answer = path(a, ra, 7) + "&action=answer";
  writeFileSync(join(cfg.dataDir, "runner.json"), JSON.stringify({ login: "untrusted" }));
  await get("untrusted", answer);
  cfg.githubApps = { example: { appId: 1, installationId: 2, slug: "factory" } };
  assert.equal((await get("untrusted", answer, 403)).reason, "runner-trust");
  await get("alice", answer);
});

test("Projects names an unavailable repository, keeps the counts of the others and offers a retry", async () => {
  type Node = { textContent?: string; children: Node[]; append(...nodes: Node[]): void };
  const node = (): Node => ({ children: [], append(...nodes) { this.children.push(...nodes); } });
  const text = (n: Node): string => [n.textContent, ...n.children.map(text)].filter(Boolean).join(" ");
  const search = Object.assign(new EventTarget(), { disabled: true, value: "" });
  const retry = Object.assign(new EventTarget(), { hidden: true });
  const identity = { login: "both", revision: "current" };
  let rows: Node[] = [];
  const card = { dataset: { project: a }, hidden: false, querySelectorAll: () => [{ textContent: "Alpha" }],
    querySelector: () => ({ replaceChildren(...items: Node[]) { rows = items; } }) };
  const status = { textContent: "" };
  const counts = { open: 2, clarifications: 1 };
  const lost = { repo: shared, actions: ["read"], reason: "unavailable" };
  const readable = { repo: ra, counts, actions: ["read"], reason: "read-only" };
  let repositories: object[] = [readable, lost];
  const load = async (lang: string, assistance?: object) => {
    const document = { documentElement: { lang }, body: { dataset: identity }, createElement: node, querySelectorAll: () => [card],
      getElementById: (id: string) => id === "project-filter" ? search : id === "project-retry" ? retry : status };
    const total = repositories.includes(readable) ? counts : { open: 0, clarifications: 0 };
    new Function("document", "window", "fetch", "sessionGuard", PROJECTS_JS)(document, new EventTarget(), async () =>
      Response.json({ ...identity, projects: [{ id: a, counts: total, incomplete: true, repositories, assistance }] }), { restart: assert.fail });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!card.hidden && !search.disabled && !retry.hidden);
    return rows.map(text).join("\n");
  };
  assert.equal(await load("en"), "Repositories\nOpen factory issues 2 ·  Clarifications 1\n" +
    "Incomplete: unavailable repositories are not counted.\n" +
    "example/ra Open factory issues 2 ·  Clarifications 1 Read-only access. " +
    "example/shared Temporarily unavailable. Its open work could not be read from GitHub.");
  repositories = [lost];
  const german = await load("de");
  assert.match(german, /example\/shared Momentan nicht verfügbar/);
  assert.doesNotMatch(german, /Factory-Issues/, "no zero stands for an unread repository");
  // Availability comes from the host, independently of GitHub counts.
  repositories = [{ ...lost, engineering: { mode: "held", reason: "recording-only" } }];
  const recording = { mode: "recording", reason: "recording" };
  assert.match(await load("en", recording), /test recording only.*test plan.*example\/shared.*Engineering · held.*test host/s);
  assert.match(await load("de", recording), /nur Testaufzeichnung.*Testplan.*example\/shared.*Entwicklung · gesperrt.*Testserver/s);
  repositories = [];
  assert.match(await load("en", { mode: "unavailable", reason: "off" }), /Live assistance · unavailable.*No repositories/s);
});

// Exercise the script sent to the browser with delayed responses and a
// controlled session. A late response must never resurrect cleared rows.
test("Projects clears filters, drops in-flight responses and reloads only after session recovery", async () => {
  const win = new EventTarget();
  const search = Object.assign(new EventTarget(), { disabled: true, value: "" });
  const retry = Object.assign(new EventTarget(), { hidden: true });
  const status = { textContent: "" };
  let rows: unknown[] = [], restarts = 0;
  const card = {
    dataset: { project: a }, hidden: false,
    querySelectorAll: () => [{ textContent: "Alpha" }],
    querySelector: () => ({ replaceChildren(...items: unknown[]) { rows = items; } }),
  };
  const identity = { login: "alice", revision: "current" };
  const document = {
    documentElement: { lang: "en" }, body: { dataset: identity },
    getElementById: (id: string) => id === "project-filter" ? search : id === "project-retry" ? retry : status,
    querySelectorAll: () => [card], createElement: () => ({ append() {} }),
  };
  const requests: ((response: Response) => void)[] = [];
  const fetch = () => new Promise<Response>(resolve => requests.push(resolve));
  const respond = async (response: Response) => {
    requests.shift()!(response);
    await new Promise(resolve => setImmediate(resolve));
  };
  const data = () => Response.json({ ...identity, projects: [{ id: a, repositories: [] }] });
  const signal = (name: string) => win.dispatchEvent(new Event("session-" + name));
  new Function("document", "window", "fetch", "sessionGuard", PROJECTS_JS)(
    document, win, fetch, { restart: () => restarts++ },
  );
  assert.match(status.textContent, /Loading/);
  await respond(data());
  assert.ok(rows.length && !card.hidden && !search.disabled);
  signal("validated");
  assert.equal(requests.length, 0, "a normal focus check does not poll GitHub again");
  search.value = "Alpha";
  signal("unavailable");
  assert.ok(!rows.length && card.hidden && search.disabled && !search.value);
  signal("validated");
  await respond(new Response(null, { status: 503 }));
  assert.ok(!retry.hidden && !rows.length);
  retry.dispatchEvent(new Event("click"));
  signal("unavailable");
  await respond(data());
  assert.equal(rows.length, 0);
  signal("validated");
  await respond(data());
  assert.ok(rows.length && !card.hidden && retry.hidden);
  signal("unavailable");
  signal("validated");
  await respond(Response.json({ ...identity, login: "bob", projects: [] }));
  assert.equal(restarts, 1);
  assert.equal(rows.length, 0);
});

test("Projects keeps saying that GitHub is loading or unavailable while local filters run", async () => {
  const win = new EventTarget(), status = { textContent: "" };
  const search = Object.assign(new EventTarget(), { disabled: true, value: "" });
  const retry = Object.assign(new EventTarget(), { hidden: true });
  const card = { dataset: { project: a }, hidden: false, querySelectorAll: () => [{ textContent: "Alpha" }],
    querySelector: () => ({ replaceChildren() {} }) };
  const document = { documentElement: { lang: "en" }, body: { dataset: { login: "alice", revision: "current" } },
    getElementById: (id: string) => id === "project-filter" ? search : id === "project-retry" ? retry : status,
    querySelectorAll: () => [card], createElement: () => ({ append() {} }) };
  let respond!: (response: Response) => void;
  new Function("document", "window", "fetch", "sessionGuard", PROJECTS_JS)(document, win,
    () => new Promise<Response>(resolve => { respond = resolve; }), { restart: assert.fail });
  const filter = (value: string) => { search.value = value; search.dispatchEvent(new Event("input")); return status.textContent; };
  assert.match(filter(""), /Loading/);
  assert.match(filter("nothing"), /match/i);
  assert.match(filter(""), /Loading/);
  respond(new Response(null, { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  const unavailable = status.textContent;
  assert.match(unavailable, /unavailable/);
  assert.equal(filter("Alpha"), unavailable);
});
