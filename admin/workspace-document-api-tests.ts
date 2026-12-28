import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../runner/config.ts";
import { adminSecret, createHandler } from "./main.ts";
import { completeResponse, conversationFull, recordingResponse } from "./workspace-assistant.ts";
import { contextStore } from "./workspace-context-store.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import { sessionFixture } from "./workspace-session-fixture.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace } from "./workspace-store.ts";

const origin = "https://factory.example.org", at = "2026-10-11T13:00:00.000Z";
const r = "off/R", s = "off/S", text = "# Private draft\n\n**Roads**";
const edit = (base = 0, content = text) => ({ base, text: content, requestId: randomUUID(), repin: false, sourceRevision: at });

function fixture(t: TestContext, extra: QueueSources = {}) {
  const root = mkdtempSync(join(tmpdir(), "sf-workbench-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos: [r, s],
    admin: { domain: "factory.example.org", users: ["operator"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const draft: WorkspaceMap = {
    organisation: { id: "off", name: "OFF", defaults: { language: "en", theme: "light" } },
    offerings: [],
    projects: [
      { id: "roads", name: "Roads", offerings: [], repositories: [r, s] },
      { id: "shared", name: "Shared", offerings: [], repositories: [s] },
    ],
    memberships: [
      ...["roads", "shared"].flatMap(project => [
        { login: "editor", project, role: "contributor" as const },
        { login: "owner", project, role: "owner" as const },
        { login: "audit", project, role: "auditor" as const },
      ]),
      { login: "mixed", project: "roads", role: "contributor" },
      { login: "mixed", project: "shared", role: "auditor" },
      { login: "narrow", project: "roads", role: "contributor" },
    ],
  };
  const activate = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "OFF-204", "host").revision;
  const generation = activate();
  let revision = generation;
  const publish = () => revision = activate();
  const single: ContributionSource = { repo: r, repoId: "repo-R", type: "issue", number: 7, sourceId: "issue-R7",
    sourceRevision: at, title: "Roads" };
  const shared: ContributionSource = { ...single, repo: s, repoId: "repo-S", sourceId: "issue-S7" };
  const pr: ContributionSource = { ...single, type: "pr", number: 8, sourceId: "pull-R8", sourceRevision: "a".repeat(40) };
  const rows = [single, shared, pr], calls: [string, number[] | undefined][] = [];
  const state = { after: () => {}, unavailable: false, offQueue: false, refresh: () => {} };
  function service() {
    return createHandler(() => {
      state.refresh();
      return cfg;
    }, undefined, async () => assert.fail("unexpected project scan"), {
      contributions: async (_, repo, numbers) => {
        calls.push([repo, numbers]);
        if (state.unavailable) throw new Error("private provider diagnostics");
        const sources = rows.filter(row => row.repo === repo && numbers?.includes(row.number));
        state.after();
        return { sources, incomplete: false };
      },
      read: async (_, repo) => rows.filter(row => !state.offQueue && row.repo === repo && !row.terminal)
        .map(row => ({ ...row, stage: "review", assignment: [], since: at })),
      ...extra,
    });
  }
  function link(source = shared, bound = false, project = "roads") {
    return workLinks(() => adminSecret(cfg)).linksFor([project], source.repo, source.type, source.number,
      source.sourceId, bound ? { generation, repoId: source.repoId } : undefined)[0].ref;
  }
  const item = link();
  async function call(login: string, status = 200, options: {
    ref?: string; params?: string; body?: unknown; token?: string; host?: string; method?: string; rev?: string; path?: string;
    context?: boolean; assistant?: boolean; experiment?: boolean;
  } = {}) {
    const rev = options.rev ?? revision;
    const params = new URLSearchParams({ revision: rev, scope: historyScope(login, rev), ref: options.ref ?? item });
    const path = options.path ?? (options.experiment ? "experiment?" :
      options.assistant ? "assistant?" : options.context ? "context?" : "document?") + params + (options.params ?? "");
    const response = await service()(new Request(origin + "/workspace/" + path, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: { origin: options.host ?? origin, "x-csrf-token": options.token ?? "", "x-forwarded-user": login,
        "content-type": "application/json" },
      body: JSON.stringify(options.body),
    }));
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result).slice(0, 200));
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (status >= 400 && status !== 412) assert.deepEqual(Object.keys(result), ["error"]);
    return result;
  }
  return { cfg, file, draft, publish, generation, single, shared, pr, calls, state, link, item, call };
}

test("#204 My Work, bookmarked and delivery links reopen the same project document and its history", async t => {
  const { cfg, call, calls, shared, single, link, item } = fixture(t);
  const overview = () => call("editor", 200, { path: "work" });
  const row = (await overview()).items.find((i: any) => i.repo === s && i.number === 7);
  const ref = row.contexts.find((c: any) => c.project === "roads").ref;
  const empty = await call("editor", 200, { ref });
  assert.deepEqual(empty.document, { version: 0, text: "", sourceRevision: at });
  assert.deepEqual(empty.history, []);
  assert.equal(empty.editable, true);
  assert.equal(existsSync(join(cfg.dataDir, "workspace-documents")), false);
  const first = await call("editor", 200, { ref, token: empty.token, body: edit() });
  assert.equal(first.document.version, 1);
  assert.equal(first.document.author, "editor");
  assert.equal(first.document.text, text);
  assert.ok(Date.parse(first.document.at));
  const secondBrowser = await call("owner", 200, { ref: link(shared, true) });
  assert.deepEqual(secondBrowser.document, first.document);
  const next = await call("owner", 200, { ref: item, token: secondBrowser.token, body: edit(1, "Published internally") });
  assert.deepEqual(next.history.map((v: any) => [v.version, v.author]), [[1, "editor"], [2, "owner"]]);
  assert.ok(!JSON.stringify(next).includes(text.slice(0, 14)));
  assert.deepEqual((await call("audit", 200, { params: "&version=1" })).document, first.document);
  await call("editor", 404, { params: "&version=3" });
  assert.ok(calls.every(([repo, numbers]) => repo === s && numbers?.join() === "7"));
  for (const separate of [link(single), link(shared, true, "shared")]) {
    assert.equal((await call("editor", 200, { ref: separate })).document.version, 0);
    await call("editor", 403, { ref: separate, token: empty.token, body: edit() });
  }
  assert.doesNotMatch(JSON.stringify(await overview()), /Private draft|Published internally/);
});

test("#204 Workbench links bind the project lifetime and reopen after the item leaves the queue", async t => {
  const { call, item, generation, shared, state } = fixture(t);
  const open = (ref: string, status = 200) => call("editor", status, {
    path: "work?workbench=1&revision=" + generation + "&ref=" + ref,
  });
  const first = await open(item);
  const ref = first.selection.ref;
  assert.equal(first.requestedRef, item);
  assert.notEqual(ref, item);
  assert.equal(first.selection.item.contexts.find((c: any) => c.project === "roads").ref, ref);
  const { token } = await call("editor", 200, { ref });
  const missing = await call("editor", 412, { ref, token, body: edit(2) });
  assert.equal(missing.conflict, "version");
  assert.equal(missing.document.version, 0);
  await call("editor", 200, { ref, token, body: edit() });
  state.offQueue = true;
  const later = await open(ref);
  assert.equal(later.requestedRef, undefined);
  assert.equal(later.selection.ref, ref);
  assert.equal(later.selection.item.reason, "open");
  assert.equal((await call("editor", 200, { ref })).document.text, text);
  shared.terminal = "completed";
  assert.equal((await open(ref)).selection.item.reason, "completed");
  assert.equal((await call("editor", 200, { ref })).editable, false);
  shared.repoId = "new";
  await open(ref, 404);
  await call("editor", 404, { ref });
});

test("#204 retry receipts reconcile uncertain results and never overwrite a later editor", async t => {
  const { call } = fixture(t);
  const { token } = await call("editor"), body = edit();
  const one = await call("editor", 200, { token, body });
  const replay = await call("editor", 200, { token, body });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.document, one.document);
  await call("editor", 422, { token, body: { ...body, text: "different" } });
  const owner = await call("owner");
  const newer = await call("owner", 200, { token: owner.token, body: edit(1, "second") });
  const late = await call("editor", 200, { token, body });
  assert.equal(late.replayed, true);
  assert.deepEqual(late.document, newer.document);
  const conflict = await call("editor", 412, { token, body: edit(1, "unsaved") });
  assert.equal(conflict.conflict, "version");
  assert.deepEqual(conflict.document, newer.document);
  const recovered = await call("editor", 200, { token, body: edit(2, "reconciled") });
  assert.equal(recovered.document.version, 3);
  assert.equal(recovered.document.text, "reconciled");
});

test("#204 refuse mismatched actors, origins, methods, supplied authority and malformed or oversized edits", async t => {
  const { call, calls, item, cfg } = fixture(t);
  await call("operator", 403);
  await call("narrow", 404);
  await call("editor", 404, { ref: item + "1" });
  await call("editor", 403, { method: "DELETE" });
  for (const params of ["&version=0", "&version=-1", "&version=01", "&ref=" + item, "&text=private", "&scope=other"])
    await call("editor", 400, { params });
  assert.deepEqual(calls, []);
  const { token } = await call("editor"), body = edit();
  for (const login of ["mixed", "audit"]) {
    const result = await call(login);
    assert.equal(result.editable, false);
    assert.equal(result.token, undefined);
    await call(login, 403, { token, body });
  }
  await call("owner", 403, { token, body });
  await call("editor", 403, { token, body, host: "https://elsewhere.example.org" });
  await call("editor", 403, { body });
  await call("editor", 400, { token, body, params: "&version=1" });
  for (const patch of [{ author: "owner" }, { base: -1 }, { text: "x".repeat(262145) }, { text: "\0" },
    { text: "\ud800" }, { requestId: "x" }, { sourceRevision: "invalid" }, { repin: 1 }]) {
    await call("editor", 400, { token, body: { ...body, ...patch } });
  }
  assert.equal(existsSync(join(cfg.dataDir, "workspace-documents")), false);
});

test("#204 upstream change, explicit review, closure and identity replacement stay distinct on a PR", async t => {
  const { call, link, pr, state } = fixture(t);
  const ref = link(pr), bound = link(pr, true);
  const { token } = await call("editor", 200, { ref });
  const write = (body: unknown, status = 200) => call("editor", status, { token, body, ref });
  const first = await write({ ...edit(), sourceRevision: pr.sourceRevision });
  const pending = { ...edit(1, "local"), sourceRevision: pr.sourceRevision };
  pr.sourceRevision = "b".repeat(40);
  const changed = await write(pending, 412);
  assert.equal(changed.conflict, "source");
  assert.deepEqual(changed.document, first.document);
  assert.equal(changed.sourceRevision, pr.sourceRevision);
  const current = { ...pending, sourceRevision: pr.sourceRevision };
  assert.equal((await write(current, 412)).conflict, "source");
  const reviewed = await write({ ...current, repin: true });
  assert.equal(reviewed.document.sourceRevision, pr.sourceRevision);
  assert.equal(reviewed.history[0].sourceRevision, first.sourceRevision);
  pr.terminal = "merged";
  const closed = await write({ ...current, base: 2, requestId: randomUUID() }, 412);
  assert.equal(closed.editable, false);
  assert.equal(closed.token, undefined);
  assert.deepEqual(closed.document, reviewed.document);
  state.unavailable = true;
  assert.deepEqual(await call("editor", 503, { ref }), { error: "unavailable" });
  state.unavailable = false;
  delete pr.terminal;
  pr.repoId = "different-repository";
  await call("editor", 404, { ref: bound });
  assert.equal((await call("editor", 200, { ref })).document.version, 0);
  await write({ ...current, base: 0 }, 403);
  pr.sourceId = "number-reused";
  await call("editor", 404, { ref });
  await write(current, 404);
});

test("#204 recheck in-flight reads and writes and retain original shared restrictions after unbinding", async t => {
  const { call, draft, publish, state, shared, generation, link } = fixture(t);
  const { token } = await call("editor");
  await call("editor", 200, { body: edit(), token });
  const original = structuredClone(draft);
  state.after = () => {
    state.after = () => {};
    draft.memberships = draft.memberships.filter(m => !(m.login === "editor" && m.project === "shared"));
    publish();
  };
  await call("editor", 409, { token, body: edit(1, "revoked") });
  await call("editor", 404);
  assert.equal((await call("owner")).document.version, 1);
  state.after = () => {
    state.after = () => {};
    draft.projects[1].repositories = [];
    publish();
  };
  await call("owner", 409, { params: "&version=1" });
  await call("narrow", 404);
  await call("editor", 404, { params: "&version=1" });
  assert.equal((await call("mixed")).editable, false);
  const owner = await call("owner");
  assert.equal(owner.document.text, text);
  await call("owner", 409, { rev: generation });
  const old = link(shared, true);
  draft.projects.splice(0, 1);
  draft.memberships = draft.memberships.filter(m => m.project !== "roads");
  publish();
  Object.assign(draft, original);
  publish();
  await call("owner", 404, { ref: old });
  assert.equal((await call("owner")).document.version, 0);
});

test("#204 disabling workspace during a locked write prevents publication", async t => {
  const { call, cfg, state } = fixture(t);
  const { token } = await call("editor");
  state.refresh = () => {
    if (existsSync(join(cfg.dataDir, ".workspace-activating"))) cfg.admin!.workspace!.enabled = false;
  };
  await call("editor", 403, { token, body: edit() });
  assert.equal(existsSync(join(cfg.dataDir, "workspace-documents")), false);
});

function workbench(t: TestContext, extra?: QueueSources) {
  const host = fixture(t, extra);
  const { call, link, single, shared } = host;
  shared.title = "PRIVATE topology";
  const ref = link(single, true);
  const read = (params = "", login = "editor", status = 200, item = ref) =>
    call(login, status, { context: true, ref: item, params });
  const post = (token: string, body: unknown, status = 200, login = "editor", item = ref) =>
    call(login, status, { context: true, ref: item, token, body });
  const find = "&repo=" + encodeURIComponent(s) + "&number=7";
  return { ...host, ref, read, post, find };
}
const action = (data: any, verb = "pin", row = data.candidate ?? data.sources[0]) => ({
  base: data.version, requestId: randomUUID(), action: verb, source: row.ref, sourceRevision: row.sourceRevision,
});
const notes = (data: any) => ({
  base: data.version, requestId: randomUUID(), action: "notes", decisions: "Check geometry", question: "Which profile?",
});

test("#205 restore private notes, follow a source and explicitly accept changed revisions", async t => {
  const { read, post, find, shared, call, ref, link, single, pr } = workbench(t);
  const found = await read(find);
  assert.deepEqual(found.sources, []);
  assert.equal(found.candidate.repo, shared.repo);
  const add = action(found);
  const pinned = await post(found.token, add);
  assert.equal(pinned.sources[0].pinned, at);
  assert.equal((await post(found.token, add)).replayed, true);
  await post(found.token, { ...add, action: "remove" }, 422);
  await post(found.token, notes(found), 412);
  const newTime = "2026-12-15T10:00:00.000Z";
  shared.sourceRevision = newTime;
  const stale = await read();
  assert.equal(stale.sources[0].pinned, at);
  assert.equal(stale.sources[0].sourceRevision, newTime);
  await post(found.token, action(pinned, "repin"), 412);
  const fresh = await post(found.token, action(stale, "repin"));
  assert.equal(fresh.sources[0].pinned, newTime);
  const draft = notes(fresh);
  const saved = await post(found.token, draft);
  assert.equal(saved.decisions, draft.decisions);
  const reopened = await read("", "owner", 200, link(single, true));
  assert.equal(reopened.question, draft.question);
  assert.equal(reopened.version, saved.version);
  assert.equal((await read("", "owner", 200, reopened.sources[0].ref)).question, "");
  assert.equal((await read("", "owner", 200, link(pr, true))).decisions, "");
  assert.equal((await call("editor", 200, { ref })).document.version, 0);
  assert.doesNotMatch(JSON.stringify(await call("editor", 200, { path: "work" })), /Which profile|Check geometry/);
  const pull = await read("&repo=off%2FR&number=8");
  assert.equal(pull.candidate.type, "pr");
  assert.equal((await post(pull.token, action(pull))).sources[1].pinned, pr.sourceRevision);
  assert.equal((await post(found.token, draft)).sources.length, 2);
});

test("#205 validate scope, method, actor, input and item-specific capabilities including direct POSTs", async t => {
  const { read, post, find, call, shared, single, link, ref, calls } = workbench(t);
  await read("", "operator", 403);
  await read("", "editor", 404, link(single));
  await read("", "narrow", 404, link(shared, true));
  for (const params of ["&number=7", "&repo=x", find + "&number=7", "&connection=bad", "&text=bad"])
    await read(params, "editor", 400);
  assert.deepEqual(calls, []);
  const pick = await read(find), pin = action(pick);
  assert.equal((await read("", "audit")).editable, false);
  await post(pick.token, pin, 403, "audit");
  await post(pick.token, pin, 403, "owner");
  await post(pick.token, pin, 403, "editor", link(shared, true));
  await post((await call("editor", 200, { ref })).token, pin, 403);
  await post(pick.token, { ...pin, author: "editor" }, 400);
  await post(pick.token, { ...pin, source: link(shared) }, 404);
  await post(pick.token, { ...pin, source: link(shared, true, "shared") }, 404);
  await post(pick.token, { ...pin, source: ref }, 404);
  await post(pick.token, { ...notes(pick), question: "x".repeat(4001) }, 400);
  await post(pick.token, { ...notes(pick), decisions: "\ud800" }, 400);
  await call("editor", 403, { ref, context: true, body: pin, token: pick.token, host: "https://other.example.org" });
  const mixed = await read(find, "mixed");
  assert.equal(mixed.candidate.editable, false);
  await post(mixed.token, action(mixed), 403, "mixed");
  await read(find, "narrow", 404);
  await post((await read("", "narrow")).token, pin, 404, "narrow");
  assert.deepEqual((await read()).sources, []);
});

test("#205 detached inputs retain private provenance and restrict derived documents and notes", async t => {
  const { cfg, read, post, ref, call, find, draft, publish, calls } = workbench(t);
  const found = await read(find);
  const one = await post(found.token, action(found));
  const two = await post(one.token, notes(one));
  const detached = await post(two.token, action(two, "remove"));
  assert.deepEqual(detached.sources, []);
  assert.equal((await read("", "mixed")).notesEditable, false);
  const initial = await call("editor", 200, { ref });
  const saved = await call("editor", 200, { ref, token: initial.token, body: edit() });
  assert.notEqual(saved.anchor, initial.anchor);
  assert.equal((await call("editor", 200, { ref })).anchor, saved.anchor);
  assert.equal((await call("mixed", 200, { ref })).editable, false);
  assert.doesNotMatch(JSON.stringify(saved), /topology|issue-S7|off\/S|recordDigest|projects/);
  const file = (dir: string, name: string) => {
    const root = join(cfg.dataDir, dir);
    return readFileSync(join(root, readdirSync(root)[0], name), "utf8");
  };
  const context = file("workspace-context", "context.json"), doc = file("workspace-documents", "index.json");
  assert.doesNotMatch(context, /PRIVATE topology|Private draft/);
  const { pins, notes: stored } = JSON.parse(context).index;
  assert.equal(pins[0].pinned, null);
  assert.equal(pins[0].versions[0].format, "factory-source/v1");
  const { index } = JSON.parse(doc);
  const lineage = index.entries[0].lineage;
  const inputs = index.inputs[lineage.inputs];
  assert.equal(inputs.length, 1);
  assert.deepEqual(inputs, stored.lineage.inputs);
  assert.deepEqual(lineage.handling.destinations, []);
  assert.deepEqual(lineage.handling.categories, []);
  assert.doesNotMatch(doc, /Check geometry|PRIVATE topology|Private draft/);
  draft.projects[1].repositories = [];
  publish();
  calls.length = 0;
  const limited = await read("", "narrow");
  assert.equal(limited.notesAvailable, false);
  assert.doesNotMatch(JSON.stringify(limited), /topology|Which profile|Check geometry|issue-S7/);
  assert.ok(calls.every(([name]) => name === r));
  await post(limited.token, notes(limited), 404, "narrow");
  await call("narrow", 404, { ref });
  await call("narrow", 404, { ref, params: "&version=1" });
  assert.equal((await call("owner", 200, { ref })).document.text, text);
});

test("#205 never substitute a reused source or disclose hidden edges on revocation or in-flight changes", async t => {
  const { read, post, find, draft, shared, publish, state, calls, cfg } = workbench(t);
  const found = await read(find);
  const confirmed = await post(found.token, action(found));
  const original = shared.sourceId;
  shared.sourceId = "replacement";
  assert.deepEqual((await read()).sources, []);
  await post(found.token, action(confirmed, "remove"), 404);
  shared.sourceId = original;
  shared.repoId = "new-repository";
  assert.deepEqual((await read()).sources, []);
  shared.repoId = "repo-S";
  calls.length = 0;
  state.after = () => {
    if (calls.at(-1)?.[0] !== s) return;
    state.after = () => {};
    draft.memberships = draft.memberships.filter(g => g.login !== "editor" || g.project !== "shared");
    publish();
  };
  await read("", "editor", 409);
  calls.length = 0;
  const withheld = await read();
  assert.deepEqual(withheld.sources, []);
  assert.doesNotMatch(JSON.stringify(withheld), /off\/S|topology|issue-S7|revisionCount/);
  assert.ok(calls.every(([name]) => name === r));
  await post(withheld.token, action(confirmed, "remove"), 404);
  const owner = await read("", "owner");
  state.refresh = () => {
    if (existsSync(join(cfg.dataDir, ".workspace-activating"))) cfg.admin!.workspace!.enabled = false;
  };
  await post(owner.token, action(owner, "remove"), 403, "owner");
  cfg.admin!.workspace!.enabled = true;
  state.refresh = () => {};
  assert.equal((await read("", "owner")).sources.length, 1);
});

test("#205 inspect item-bound sessions and results without disclosing private artifacts or stale experiments", async t => {
  let permit = true, attempts = 0;
  const { read, single, link, shared, cfg } = workbench(t, {
    observeSessionRead: kind => { if (kind === "attempt") attempts++; },
    experiments: target => permit && target.login === "editor" && target.sourceId === "issue-R7" ?
      [{ id: "hidden-experiment-id", label: "Review roads", summary: "Summary only" }] : [],
  });
  single.issueSince = at;
  const { road } = sessionFixture(cfg.dataDir, r, s);
  const list = await read();
  assert.equal(attempts, 0);
  assert.deepEqual(list.connections.map((c: any) => c.kind), ["session", "result", "experiment"]);
  assert.doesNotMatch(JSON.stringify(list), /hidden-experiment|Summary only|OFF_PRIVATE|sessionId/);
  const [session, result, experiment] = list.connections.map((c: any) => "&connection=" + c.id);
  const inspect = await read(session);
  assert.equal(inspect.detail.attempts.length, 2);
  assert.equal(attempts, 2);
  assert.doesNotMatch(JSON.stringify(inspect), /OFF_PRIVATE|nativeId|sessionId/);
  assert.ok(!JSON.stringify(inspect).includes(road.sessionId));
  assert.equal((await read(result)).detail.attempts[0].outcome, "completed");
  await read(session, "owner", 404);
  await read(session, "editor", 404, link(shared, true));
  assert.equal((await read(experiment)).detail.summary, "Summary only");
  permit = false;
  await read(experiment, "editor", 404);
  assert.doesNotMatch(JSON.stringify(await read()), /experiment|Summary only/);
  single.issueSince = "2099-10-10T10:00:00.000Z";
  await read(session, "editor", 404);
  assert.deepEqual((await read()).connections, []);
});

test("#205 a missing or damaged context index cannot silently reset the saved context", async t => {
  const { cfg, read, post } = workbench(t);
  const empty = await read();
  await post(empty.token, notes(empty));
  const dir = join(cfg.dataDir, "workspace-context");
  const path = join(dir, readdirSync(dir)[0], "context.json");
  const raw = readFileSync(path, "utf8");
  writeFileSync(path, raw.replace("Check geometry", "Forged"));
  await read("", "editor", 503);
  rmSync(path);
  await post(empty.token, notes(empty), 503);
});

test("#205 a reused repository cannot expose a protected derivative or inherit authority after unbinding", async t => {
  const { read, post, find, shared, ref, call, draft, publish } = workbench(t);
  const found = await read(find);
  const added = await post(found.token, action(found));
  await post(found.token, notes(added));
  const { token } = await call("owner", 200, { ref });
  await call("owner", 200, { ref, token, body: edit() });
  const original = shared.repoId;
  shared.repoId = "new-node";
  assert.doesNotMatch(JSON.stringify(await read()), /topology|Check geometry|Which profile/);
  await call("owner", 404, { ref });
  await call("owner", 404, { ref, token, body: edit(1, "changed") });
  shared.repoId = original;
  draft.projects[1].repositories = [];
  publish();
  const mixed = await read("", "mixed");
  assert.equal(mixed.sources[0].editable, false);
  assert.equal(mixed.notesEditable, false);
  await post(mixed.token, action(mixed, "remove"), 403, "mixed");
  assert.equal((await read()).sources.length, 1);
});

test("#205 the original shared scope holds before the first document, even without an experiment provider", async t => {
  const { read, post, link, call, shared, draft, publish } = workbench(t, {
    experiments() { throw new Error("PRIVATE provider failure"); },
  });
  const ref = link(shared, true);
  const initial = await read("", "owner", 200, ref);
  const saved = await post(initial.token, notes(initial), 200, "owner", ref);
  assert.deepEqual(saved.connections, []);
  assert.equal(saved.decisions, "Check geometry");
  draft.projects[1].repositories = [];
  publish();
  await call("narrow", 404, { ref });
  await read("", "narrow", 404, ref);
  assert.equal((await call("owner", 200, { ref })).document.version, 0);
});

const selected = "Check the roads", paragraph = "🛣️ Zürich\n" + selected + " · " + selected;
async function assistant(t: TestContext, initial = paragraph, extra?: QueueSources) {
  const host = workbench(t, extra);
  const { call, ref } = host;
  const document = (login = "editor") => call(login, 200, { ref });
  const { token } = await document();
  const manual = (version: number, content: string) => call("editor", 200, { ref, token, body: edit(version, content) });
  await manual(0, initial);
  const get = (login = "editor", status = 200, item = ref) => call(login, status, { ref: item, assistant: true });
  const send = (data: any, body: unknown, status = 200, login = "editor") =>
    call(login, status, { ref, assistant: true, body, token: data.token });
  const change = (data: any, action = "edit", hunk = 0) => {
    const start = initial.lastIndexOf(selected);
    const base = { action, base: data.base, version: data.version, requestId: randomUUID() };
    return action === "edit" || action === "ask" ?
      { ...base, lang: "en", prompt: "Review this paragraph", selection: selected, start, end: start + selected.length } :
      { ...base, turn: data.turns.at(-1).id, ...(action !== "cancel" && { hunk }) };
  };
  return { ...host, document, manual, get, send, change };
}

test("#226 a live capability never repurposes a local question, an old token or a direct request", async t => {
  const provider = "private-canary";
  let available = true;
  const f = await assistant(t, paragraph, { assistance: () => available ? {
    version: 1, deployment: "staging", target: "pilot", provider, model: provider, revision: "r1",
    routes: { model: { audience: provider, destination: provider } },
  } : undefined });
  const opts = { enabled: true, deployment: "staging", target: "pilot", provider,
    projects: [{ id: "roads", generation: f.generation, members: ["editor"] }] };
  const original = readFileSync(f.file, "utf8");
  const configure = (workbenchAssistant: unknown) =>
    writeFileSync(f.file, JSON.stringify({ ...JSON.parse(original), workbenchAssistant }));
  const before = await f.get();
  assert.deepEqual(before.routes, { local: true, assistance: { mode: "unavailable", reason: "off" },
    engineering: { mode: "legacy", reason: "legacy" } });
  configure(opts);
  const ready = await f.get();
  assert.deepEqual(ready.routes.assistance, { mode: "live", reason: "live" });
  assert.equal(ready.routes.engineering.mode, "legacy");
  assert.doesNotMatch(JSON.stringify(ready), /private-canary|pilot/);
  assert.equal((await f.get("owner")).routes.assistance.reason, "access");
  assert.equal((await f.get("audit")).routes.local, false);
  await f.get("narrow", 404, f.link(f.shared, true));
  const ask = f.change(before, "ask");
  for (const field of ["actor", "service", "project", "provider", "destination", "audience", "route", "operation", "authority"])
    await f.send(ready, { ...ask, [field]: provider }, 400);
  await f.send(ready, { ...ask, action: "live" }, 400);
  assert.deepEqual((await f.get()).turns, []);
  const local = await f.send(before, ask);
  assert.ok(local.turns[0].answer.includes(selected));
  available = false;
  assert.equal((await f.get()).routes.assistance.reason, "provider");
  configure({ ...opts, destination: provider });
  assert.equal((await f.get()).routes.assistance.reason, "invalid");
  configure(undefined);
  const restored = await f.get();
  assert.deepEqual(restored.routes, before.routes);
  assert.deepEqual(restored.turns, local.turns);
  assert.equal((await f.send(before, ask)).replayed, true);
  assert.equal((await f.manual(1, "Still editable")).document.version, 2);
  for (const path of ["state", "execution-runs", "execution-effects", "actions"])
    assert.equal(existsSync(join(f.cfg.dataDir, path)), false);
});

test("#206 ask and edit are distinct, only an approved hunk creates a version and undo preserves the full history", async t => {
  const { get, send, change, document, call, ref, read, post, find } = await assistant(t);
  const candidate = await read(find), pin = await post(candidate.token, action(candidate));
  const saved = await post(pin.token, notes(pin));
  const start = await get();
  assert.deepEqual(start.turns, []);
  assert.ok(start.editable && start.token);
  const asked = await send(start, change(start, "ask"));
  assert.deepEqual(asked.turns[0].hunks, []);
  assert.ok(asked.turns[0].answer.includes(selected));
  assert.deepEqual(asked.turns[0].citations, [{ repo: "off/s", number: 7, sourceRevision: at }]);
  await send(asked, change(asked, "accept"), 412);
  const proposed = await send(asked, change(asked));
  assert.equal((await document()).history.length, 1);
  const accept = change(proposed, "accept");
  const accepted = await send(proposed, accept);
  const result = await document();
  assert.equal(result.document.text, "🛣️ Zürich\nCheck the roads · **Check** the roads");
  assert.equal(result.document.version, 2);
  assert.deepEqual(accepted.turns[1].hunks.map((h: any) => h.state), ["accepted", "pending"]);
  const owner = await get("owner");
  const rejected = await send(owner, change(owner, "reject", 1), 200, "owner");
  const resumed = await get();
  assert.equal(rejected.version, 2);
  assert.equal(resumed.turns[1].hunks[1].state, "rejected");
  assert.equal(resumed.turns[1].hunks[1].author, "owner");
  assert.equal(resumed.turns[1].hunks[0].author, "editor");
  assert.ok(Date.parse(resumed.turns[1].hunks[0].at));
  assert.equal(resumed.turns[1].version, 1);
  const undone = await send(resumed, change(resumed, "undo"));
  assert.equal(undone.turns[1].hunks[0].state, "undone");
  assert.equal((await document()).document.text, paragraph);
  const old = await call("owner", 200, { ref, params: "&version=2" });
  assert.equal(old.document.text, result.document.text);
  assert.deepEqual(old.history.map((row: any) => [row.version, row.author, row.sourceRevision]),
    [1, 2, 3].map(v => [v, "editor", at]));
  assert.equal((await read()).question, saved.question);
  assert.equal((await read()).decisions, saved.decisions);
  assert.doesNotMatch(JSON.stringify(await document()), /Review this|hunks|prompt|turns|requestId/);
  assert.doesNotMatch(JSON.stringify(undone), /fingerprint|recordDigest|provenance|mapRevision|private provider|issue-S7/);
});

test("#206 concurrent requests, repeated acceptance and cancellation keep the latest confirmed state", async t => {
  const { change, get, send, document, manual } = await assistant(t);
  const first = await get();
  const edit = change(first);
  const draft = await send(first, edit);
  assert.equal((await send(first, edit)).turns.length, 1);
  const accept = change(draft, "accept", 1);
  const r = await send(draft, accept);
  assert.equal((await document()).document.text, "🛣️ Zürich\nCheck the roads · Check the **roads**");
  await send(draft, { ...accept, hunk: 0 }, 422);
  await send(draft, change(draft, "reject", 1), 412);
  await send(r, change(r, "accept", 1), 412);
  const cancel = await send(r, change(r, "cancel"));
  const retry = await send(draft, accept);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.turns, cancel.turns);
  assert.deepEqual(retry.turns[0].hunks.map((h: any) => h.state), ["cancelled", "accepted"]);
  await send(retry, change(retry, "accept", 0), 412);
  const undone = await send(retry, change(retry, "undo", 1));
  assert.equal((await document()).document.text, paragraph);
  assert.equal(undone.version, 3);
  const newer = await send(undone, change(undone));
  const acceptNew = change(newer, "accept");
  await manual(3, "Other author");
  const conflict = await send(newer, acceptNew, 412);
  assert.equal(conflict.version, 4);
  assert.equal(conflict.turns[1].stale, true);
  assert.equal(conflict.turns[1].hunks[0].before, undefined);
  assert.doesNotMatch(JSON.stringify(conflict), /\*\*Check\*\*/);
  await send(conflict, change(conflict, "accept"), 412);
  assert.equal((await send(draft, accept)).version, 4);
  assert.equal((await document()).document.text, "Other author");
});

test("#206 multiple accepted hunks remain aligned as earlier edits are undone", async t => {
  const { change, send, get, document } = await assistant(t);
  let current = await get();
  for (const [kind, i, end] of [
    ["edit", 0, selected], ["accept", 0, "**Check** the roads"], ["accept", 1, "**Check** the **roads**"],
    ["undo", 0, "Check the **roads**"], ["undo", 1, selected],
  ] as const) {
    current = await send(current, change(current, kind, i));
    assert.equal((await document()).document.text, "🛣️ Zürich\nCheck the roads · " + end);
  }
  assert.equal(current.version, 5);
});

test("#206 reject forged edits, unbound items, wrong project, actor, request token and origin", async t => {
  const { get, send, change, document, call, link, shared, single, ref } = await assistant(t);
  const data = await get(), body = change(data);
  await get("operator", 403);
  await get("narrow", 404, link(shared, true, "shared"));
  await get("editor", 404, link(single));
  await get("editor", 404, link(shared, true));
  assert.equal((await get("audit")).token, undefined);
  await send(data, body, 403, "audit");
  await send(data, body, 403, "owner");
  await send(await document(), body, 403);
  await call("editor", 403, { ref, assistant: true, method: "PUT" });
  await call("editor", 400, { ref, assistant: true, params: "&model=test" });
  await call("editor", 403, { ref: link(shared, true, "shared"), assistant: true, token: data.token, body });
  await call("editor", 403, { ref, assistant: true, token: data.token, body, host: "https://elsewhere.invalid" });
  for (const patch of [{ model: "external" }, { text: "replace" }, { action: "send" }, { prompt: " " },
    { prompt: "x".repeat(4001) }, { lang: "en-US" }, { start: -1 }, { start: 1, end: 2, selection: "\udee3" },
    { author: "owner" }, { hunks: [] }, { action: "accept" }, { version: 0 }])
    await send(data, { ...body, ...patch }, 400);
  await send(data, { ...body, start: 0, end: 2, selection: "xx" }, 412);
  assert.deepEqual((await get()).turns, []);
  const posted = await send(data, body);
  await send(posted, { ...change(posted, "accept"), after: "unreviewed" }, 400);
  await send(posted, change(posted, "accept", 12), 412);
  assert.equal((await document()).document.version, 1);
});

test("#206 missing, changed and detached sources cannot authorise an old diff or expose a conversation", async t => {
  const { cfg, get, send, change, read, post, find, shared, single, call, ref, document } = await assistant(t);
  const start = await get();
  await send(start, change(start, "ask"));
  const found = await read(find);
  await post(found.token, action(found));
  const withPin = await get();
  const draft = await send(withPin, change(withPin));
  const root = join(cfg.dataDir, "workspace-documents");
  const dir = join(root, readdirSync(root)[0]), raw = readFileSync(join(dir, "index.json"), "utf8");
  assert.doesNotMatch(raw, /Review this|Check the roads|issue-S7/);
  const events = JSON.parse(raw).index.conversation.map((id: string) =>
    JSON.parse(readFileSync(join(dir, id + ".json"), "utf8")));
  const [first, second] = events.map((e: any) => e.message.provenance);
  assert.notEqual(first.parent.id, second.parent.id);
  assert.equal(second.parent.inputs.length, 1);
  assert.equal(second.excerpt.selection.start, Buffer.byteLength(paragraph.slice(0, paragraph.lastIndexOf(selected))));
  assert.equal(second.excerpt.selection.end, Buffer.byteLength(paragraph));
  assert.deepEqual(second.reply.handling.destinations, []);
  assert.equal(events[1].policy.length, 64);
  await get("narrow", 404);
  assert.equal((await get("mixed")).editable, false);
  await send(draft, change(draft, "accept"), 403, "mixed");
  const approve = change(draft, "accept");
  shared.sourceId = "replacement";
  await get("editor", 404);
  await send(draft, approve, 404);
  shared.sourceId = "issue-S7";
  shared.sourceRevision = "2026-10-12T13:00:00.000Z";
  const stale = await send(draft, approve, 412);
  assert.equal(stale.stale, true);
  assert.equal(stale.turns[1].hunks[0].after, undefined);
  const current = await read();
  const revised = await post(current.token, action(current, "repin"));
  assert.equal((await get()).turns[1].stale, true);
  await post(revised.token, action(revised, "remove"));
  await get("narrow", 404);
  assert.equal((await call("narrow", 200, { ref })).document.text, paragraph);
  await send(draft, approve, 412);
  const clean = await get();
  const next = await send(clean, change(clean));
  await send(next, change(next, "accept"));
  await call("narrow", 404, { ref });
  single.sourceRevision = "2026-10-12T13:00:00.000Z";
  assert.equal((await get()).stale, true);
  assert.equal((await document()).document.version, 2);
});

test("#206 withdrawals during inspection or publication withhold the proposal and leave the document unchanged", async t => {
  const { state, cfg, draft, publish, get, send, change, document } = await assistant(t);
  const data = await get(), proposed = await send(data, change(data));
  state.after = () => {
    state.after = () => {};
    draft.memberships = draft.memberships.filter(m => !(m.project === "roads" && m.login === "editor"));
    publish();
  };
  await send(proposed, change(proposed, "accept"), 409);
  await get("editor", 404);
  const owner = await get("owner");
  assert.equal(owner.turns[0].stale, true);
  const fresh = await send(owner, change(owner), 200, "owner");
  state.refresh = () => {
    if (existsSync(join(cfg.dataDir, ".workspace-activating"))) cfg.admin!.workspace!.enabled = false;
  };
  await send(fresh, change(fresh, "accept"), 403, "owner");
  state.refresh = () => {};
  cfg.admin!.workspace!.enabled = true;
  assert.equal((await document("owner")).document.text, paragraph);
  assert.equal((await get("owner")).turns[1].hunks[0].state, "pending");
});

test("#206 incomplete and invalid responses cannot become a proposal or a question edit", () => {
  const message = { action: "edit" as const, prompt: "Please review", selection: selected, start: 7, end: 22, lang: "de" as const };
  const valid = recordingResponse(message), [one, two] = valid.hunks;
  assert.equal(completeResponse(message, valid)[0].start, 7);
  assert.throws(() => completeResponse({ ...message, action: "ask" }, valid), /unavailable/);
  assert.throws(() => completeResponse(message, { ...valid, complete: false }), /unavailable/);
  for (const hunks of [[], [two, one], [one, one], [{ ...one, before: "Wrong" }], [{ ...one, end: 100 }], [{ ...one, after: "Two\r\nlines" }]])
    assert.throws(() => completeResponse(message, { ...valid, hunks }), /unavailable/);
});

test("#206 an unavailable mandatory profile blocks assistance and cannot be bypassed by an old token", async t => {
  const { cfg, get, send, change, document, state } = await assistant(t);
  const start = await get(), posted = await send(start, change(start));
  const accept = change(posted, "accept");
  const original = cfg.securityProfiles;
  const required = { mode: "off" as const, requiredSources: { off: "mandatory" } };
  cfg.securityProfiles = required;
  const disabled = await get();
  assert.equal(disabled.editable, false);
  assert.equal(disabled.token, undefined);
  assert.equal(disabled.turns[0].hunks[0].after, undefined);
  await send(posted, accept, 403);
  cfg.securityProfiles = original;
  state.refresh = () => {
    if (existsSync(join(cfg.dataDir, ".workspace-activating"))) cfg.securityProfiles = required;
  };
  await send(posted, accept, 403);
  assert.equal((await document()).document.version, 1);
});

test("#206 a damaged conversation cannot grant an edit or prevent an independent manual save", async t => {
  const { cfg, get, send, change, manual, document } = await assistant(t);
  const start = await get(), posted = await send(start, change(start));
  const root = join(cfg.dataDir, "workspace-documents");
  const dir = join(root, readdirSync(root)[0]);
  const path = join(dir, JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).index.conversation[0] + ".json");
  const saved = readFileSync(path);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(saved.toString()), author: "other" }));
  await get("editor", 503);
  await send(posted, change(posted, "accept"), 503);
  await manual(1, "Manual edit");
  writeFileSync(path, saved);
  const result = await get();
  assert.equal(result.turns[0].author, "editor");
  assert.equal(result.turns[0].stale, true);
  assert.equal((await document()).document.text, "Manual edit");
});

test("#206 leave capacity for existing reviews and reject oversized changes without a decision", async t => {
  assert.ok(!conversationFull(99, 6 * 1024 * 1024));
  assert.ok(conversationFull(100, 0));
  assert.ok(conversationFull(2, 6 * 1024 * 1024 + 1));
  const initial = selected.padStart(256 * 1024, ".");
  const { get, send, change, document } = await assistant(t, initial);
  const start = await get(), posted = await send(start, change(start));
  await send(posted, change(posted, "accept"), 422);
  assert.equal((await get()).turns[0].hunks[0].state, "pending");
  assert.equal((await document()).document.text, initial);
});

async function experiments(t: TestContext) {
  const f = await assistant(t);
  const { call, ref } = f;
  const list = (login = "editor", status = 200) => call(login, status, { ref, experiment: true });
  const inspect = (id: string, login = "editor", status = 200) =>
    call(login, status, { ref, experiment: true, params: "&id=" + id });
  const submit = (page: any, body: unknown, status = 200, login = "editor") =>
    call(login, status, { ref, experiment: true, token: page.token, body });
  const fork = (page: any, label = "Private roads") =>
    ({ action: "fork", requestId: randomUUID(), base: page.base, label });
  const branch = (page: any) => ({ id: page.selected.id, version: page.selected.version });
  const update = (page: any, text = "Alternative text") =>
    ({ ...branch(page), action: "edit", requestId: randomUUID(), text });
  const review = (page: any) => ({ ...branch(page), action: "review", base: page.base, resolve: page.selected.diverged });
  const promote = (page: any) => ({ ...review(page), action: "promote", requestId: randomUUID(), review: page.review });
  const discard = (page: any) => ({ ...branch(page), action: "discard", requestId: randomUUID() });
  return { ...f, list, inspect, submit, fork, update, review, promote, discard };
}

test("#209 two private alternatives from one revision, independent edits and discard never change another author's view", async t => {
  const f = await experiments(t);
  const { list, fork, submit, update, discard, inspect, read, document, get } = f;
  const other = await document("owner"), conversation = await get("owner");
  const empty = await list();
  assert.deepEqual(empty.items, []);
  const first = fork(empty);
  const a = await submit(empty, first);
  const b = await submit(empty, fork(empty, "Another alternative"));
  assert.equal(b.items.length, 2);
  assert.notEqual(a.selected.id, b.selected.id);
  assert.equal(a.selected.base, 1);
  assert.equal(b.selected.original, paragraph);
  assert.equal((await submit(empty, first)).selected.id, a.selected.id);
  await submit(empty, { ...first, label: "different" }, 422);
  const request = update(a);
  const saved = await submit(a, request);
  assert.equal((await submit(a, request)).replayed, true);
  assert.equal(saved.selected.text, request.text);
  assert.equal(saved.selected.current, paragraph);
  assert.equal((await inspect(b.selected.id)).selected.text, paragraph);
  assert.equal((await inspect(a.selected.id)).selected.text, request.text);
  assert.deepEqual(await document("owner"), other);
  assert.deepEqual(await get("owner"), conversation);
  const ownLinks = (await read()).connections.filter((c: any) => c.kind === "experiment");
  assert.equal(ownLinks.length, 2);
  const link = await read("&connection=" + ownLinks[0].id);
  assert.equal(link.detail.locator, a.selected.locator);
  assert.doesNotMatch(JSON.stringify(link.detail), /Alternative text/);
  assert.deepEqual((await list("owner")).items, []);
  await inspect(a.selected.id, "owner", 404);
  await submit(await list("owner"), request, 404, "owner");
  await read("&connection=" + ownLinks[0].id, "owner", 404);
  assert.deepEqual((await read("", "owner")).connections, []);
  const drop = discard(b), dropped = await submit(b, drop);
  assert.equal(dropped.selected.status, "discarded");
  assert.equal(dropped.selected.text, undefined);
  assert.equal((await submit(b, drop)).replayed, true);
  assert.equal((await submit(b, update(b), 412)).selected.status, "discarded");
  assert.equal((await read()).connections.length, 1);
  assert.equal((await inspect(a.selected.id)).selected.text, request.text);
  assert.deepEqual(await document("owner"), other);
  assert.deepEqual(await get("owner"), conversation);
});

test("#209 replace only the explicitly reviewed comparison, including when the working revision changes twice", async t => {
  const f = await experiments(t);
  const { list, submit, fork, update, review, promote, document, call, ref } = f;
  const initial = await list();
  const a = await submit(initial, fork(initial));
  const edited = await submit(a, update(a));
  const ready = await submit(edited, review(edited));
  const owner = await document("owner");
  assert.equal(owner.document.version, 1);
  await submit(ready, { ...promote(ready), review: "0".repeat(64) }, 403);
  await call("owner", 200, { ref, token: owner.token, body: edit(1, "Other changes") });
  const conflict = await submit(ready, promote(ready), 412);
  assert.equal(conflict.selected.current, "Other changes");
  assert.equal(conflict.selected.original, paragraph);
  assert.equal(conflict.selected.diverged, true);
  assert.equal(conflict.review, undefined);
  await submit(conflict, { ...review(conflict), resolve: false }, 412);
  const resolved = await submit(conflict, review(conflict));
  await call("owner", 200, { ref, token: owner.token, body: edit(2, "Newer changes") });
  const newer = await submit(resolved, promote(resolved), 412);
  assert.equal(newer.selected.current, "Newer changes");
  const merged = await submit(newer, update(newer, "Newer changes\nAlternative text"));
  const final = await submit(merged, review(merged));
  const decision = promote(final);
  const done = await submit(final, decision);
  assert.equal(done.selected.status, "promoted");
  assert.equal(done.selected.promotedVersion, 4);
  assert.equal(done.selected.history.at(-1).previousVersion, 3);
  assert.equal(done.selected.history.at(-1).resolve, true);
  assert.equal(done.selected.history.at(-1).actor, "editor");
  assert.deepEqual(done.selected.history.map((e: any) => e.action), ["fork", "edit", "edit", "promote"]);
  const original = await document("owner");
  assert.equal(original.document.text, "Newer changes\nAlternative text");
  assert.equal(original.document.author, "editor");
  assert.equal(original.history.length, 4);
  assert.doesNotMatch(JSON.stringify(original), /Private roads|promotion|experimentId/);
  await call("owner", 200, { ref, token: owner.token, body: edit(4, "Later work") });
  const replay = await submit(final, decision);
  assert.equal(replay.replayed, true);
  assert.equal(replay.version, 5);
  assert.equal(replay.selected.promotedVersion, 4);
  await submit(final, promote(final), 412);
  await submit(final, f.discard(final), 412);
  assert.equal((await document()).document.text, "Later work");
});

test("#209 stale alternative versions, a different branch and a discarded review cannot reuse promotion authority", async t => {
  const { list, submit, fork, update, review, promote, discard, document } = await experiments(t);
  const empty = await list();
  const a = await submit(empty, fork(empty));
  const b = await submit(empty, fork(empty));
  const saved = await submit(a, update(a));
  const second = await submit(b, update(b));
  const reviewed = await submit(saved, review(saved));
  await submit(second, { ...promote(reviewed), id: b.selected.id }, 403);
  const conflict = await submit(a, update(a, "Stale tab"), 412);
  assert.equal(conflict.selected.text, "Alternative text");
  const changed = await submit(saved, update(saved, "Replacement"));
  await submit(reviewed, promote(reviewed), 412);
  const cancelled = await submit(changed, review(changed));
  await submit(cancelled, discard(cancelled));
  await submit(cancelled, promote(cancelled), 412);
  assert.equal((await document()).document.version, 1);
});

test("#209 scope, credentials, method and command shape cannot be replaced by a direct request", async t => {
  const { list, fork, submit, update, call, ref, link, single, document, get } = await experiments(t);
  const page = await list(), create = fork(page);
  await list("audit", 403);
  await list("operator", 403);
  await call("editor", 403, { ref, experiment: true, method: "PUT" });
  await call("editor", 404, { ref: link(single), experiment: true });
  await call("editor", 404, { ref: link(single, true, "shared"), experiment: true });
  await call("editor", 400, { ref, experiment: true, params: "&project=shared" });
  await call("editor", 403, { ref, experiment: true, body: create, token: page.token, host: "https://elsewhere.example.org" });
  await submit(await document(), create, 403);
  await submit(await get(), create, 403);
  await submit(page, create, 403, "owner");
  for (const label of ["", "  ", "line\nbreak", "a".repeat(81)]) await submit(page, fork(page, label), 400);
  for (const extra of [{ pins: [] }, { action: "handover" }, { action: "publish" }, { action: "resume" },
    { actor: "owner" }, { policy: "off" }, { text: "not the shared revision" }])
    await submit(page, { ...create, ...extra }, 400);
  assert.deepEqual((await list()).items, []);
  const branch = await submit(page, create);
  await submit(branch, update(branch, "a".repeat(256 * 1024 + 1)), 400);
  await submit(branch, { ...update(branch), pins: [] }, 400);
  await submit(branch, { ...update(branch), action: "handover" }, 400);
  assert.equal((await document()).document.version, 1);
});

test("#209 captured pins cannot be removed, repinned or silently promoted with different handling", async t => {
  const f = await experiments(t);
  const { list, submit, fork, update, review, promote, document, read, inspect, post, find, shared } = f;
  const candidate = await read(find);
  const pinned = await post(candidate.token, action(candidate));
  const initial = await list();
  const made = await submit(initial, fork(initial));
  const edited = await submit(made, update(made));
  const ready = await submit(edited, review(edited));
  const id = made.selected.id;
  assert.equal(ready.selected.pins[0].revision, at);
  shared.sourceRevision = "2026-12-15T10:00:00.000Z";
  const stale = await submit(ready, promote(ready), 412);
  assert.equal(stale.selected.stale, true);
  assert.equal(stale.selected.canPromote, false);
  const current = await read();
  const repinned = await post(pinned.token, action(current, "repin"));
  const detached = await post(repinned.token, action(repinned, "remove"));
  const old = await inspect(id);
  assert.equal(old.selected.pins[0].revision, at);
  assert.equal(old.selected.editable, false);
  await submit(old, update(old), 412);
  await submit(old, review(old), 412);
  shared.sourceId = "reused-number";
  await inspect(id, "editor", 404);
  await submit(ready, promote(ready), 404);
  assert.equal((await read()).connections.length, 0);
  assert.equal((await document()).document.version, 1);
  shared.sourceId = "issue-S7";
  const discard = await submit(old, f.discard(old));
  assert.equal(discard.selected.status, "discarded");
  assert.equal(detached.sources.length, 0);
});

test("#209 a promotion inherits all contributing restrictions and invalidates older pending suggestions", async t => {
  const f = await experiments(t);
  const first = await f.get();
  await f.send(first, f.change(first));
  const candidate = await f.read(f.find);
  await f.post(candidate.token, action(candidate));
  const list = await f.list(), fork = await f.submit(list, f.fork(list));
  const changed = await f.submit(fork, f.update(fork));
  const ready = await f.submit(changed, f.review(changed));
  const result = await f.submit(ready, f.promote(ready));
  assert.equal(result.selected.promotedVersion, 2);
  assert.equal((await f.get()).turns[0].stale, true);
  const pin = await f.read();
  await f.post(pin.token, action(pin, "remove"));
  await f.call("narrow", 404, { ref: f.ref });
  assert.equal((await f.document("owner")).document.text, "Alternative text");
});

test("#209 source revision or policy changes between review and promotion cannot overwrite the document", async t => {
  const { list, submit, fork, update, review, promote, inspect, cfg, state, single, document, read } = await experiments(t);
  const page = await list(), initial = await submit(page, fork(page));
  const edited = await submit(initial, update(initial)), ready = await submit(edited, review(edited));
  const command = promote(ready);
  single.sourceRevision = "2026-11-12T13:00:00.000Z";
  assert.equal((await submit(ready, command, 412)).selected.canPromote, false);
  single.sourceRevision = at;
  single.terminal = true;
  // Closed or withheld is no lost access: a 403 would end the browser session and discard unsaved private text.
  const closed = await submit(ready, command, 412);
  assert.deepEqual([closed.conflict, closed.selected.editable, closed.selected.text, closed.token], [true, false, ready.selected.text, undefined]);
  single.terminal = false;
  const original = cfg.securityProfiles;
  const required = { mode: "off" as const, requiredSources: { off: "mandatory" } };
  cfg.securityProfiles = required;
  await inspect(edited.selected.id, "editor", 503);
  await submit(ready, command, 503);
  assert.equal((await read()).connections.length, 0);
  cfg.securityProfiles = original;
  state.refresh = () => {
    if (existsSync(join(cfg.dataDir, ".workspace-activating"))) cfg.securityProfiles = required;
  };
  await submit(ready, command, 503);
  state.refresh = () => {};
  cfg.securityProfiles = original;
  assert.equal((await document()).document.version, 1);
  assert.equal((await inspect(edited.selected.id)).selected.status, "active");
});

test("#254 pins saved with GitHub's update time survive the upgrade until the content really changes", async t => {
  const f = await experiments(t);
  const { read, post, find, document, manual, get, send, change, list, submit, fork, update, inspect, call, ref, single, shared } = f;
  const candidate = await read(find);
  await post(candidate.token, action(candidate));
  const page = await list(), copy = await submit(page, fork(page));
  // Everything above was saved with the update time. The content is older than that.
  const content = "2026-09-01T08:00:00.000Z", later = "2026-11-12T13:00:00.000Z";
  single.sourceRevision = shared.sourceRevision = content;
  const opened = await document();
  assert.equal(opened.sourceRevision, content);
  assert.equal(opened.document.sourceRevision, content);
  assert.equal(opened.history[0].sourceRevision, at);
  const [pin] = (await read()).sources;
  assert.deepEqual([pin.pinned, pin.sourceRevision], [content, content]);
  const edited = await submit(copy, update(copy));
  assert.deepEqual([edited.stale, edited.selected.editable, edited.selected.canPromote], [false, true, true]);
  const panel = await get();
  assert.deepEqual([panel.stale, panel.editable, panel.sourceRevision], [false, true, content]);
  const asked = await send(panel, change(panel, "ask"));
  assert.equal(asked.turns[0].stale, false);
  const body = { ...edit(1, "Saved after the upgrade"), sourceRevision: content };
  const saved = await call("editor", 200, { ref, token: opened.token, body });
  assert.deepEqual([saved.document.version, saved.document.sourceRevision, saved.conflict], [2, content, undefined]);
  assert.equal((await call("editor", 200, { ref, token: opened.token, body })).replayed, true);

  single.sourceRevision = later;
  const conflict = await call("editor", 412, { ref, token: opened.token, body: { ...edit(2, "Too late"), sourceRevision: content } });
  assert.equal(conflict.conflict, "source");
  assert.equal(conflict.document.sourceRevision, at);
  assert.equal((await get()).stale, true);
  assert.equal((await inspect(copy.selected.id)).selected.editable, false);
  const accepted = await call("editor", 200, { ref, token: opened.token,
    body: { ...edit(2, "Reviewed"), sourceRevision: later, repin: true } });
  assert.equal(accepted.document.sourceRevision, later);
  assert.equal((await inspect(copy.selected.id)).selected.editable, false); // still bound to the former pin
  shared.sourceRevision = later;
  assert.equal((await read()).sources[0].pinned, at);
});

test("#209 changed map during inspection and loss of a shared grant hide the experiment and its connections", async t => {
  const f = await experiments(t);
  const candidate = await f.read(f.find);
  await f.post(candidate.token, action(candidate));
  const initial = await f.list(), branch = await f.submit(initial, f.fork(initial));
  const saved = await f.submit(branch, f.update(branch));
  const ready = await f.submit(saved, f.review(saved));
  const [link] = (await f.read()).connections;
  f.state.after = () => {
    f.state.after = () => {};
    f.draft.memberships = f.draft.memberships.filter(m => m.project !== "shared" || m.login !== "editor");
    f.publish();
  };
  await f.submit(ready, f.promote(ready), 409);
  await f.inspect(saved.selected.id, "editor", 404);
  await f.read("&connection=" + link.id, "editor", 404);
  assert.equal((await f.read()).connections.length, 0);
  assert.equal((await f.document("owner")).document.version, 1);
});

test("#209 a historical grant becoming read-only hides only its copies, including in write responses", async t => {
  const f = await experiments(t);
  const shared = f.draft.projects.find(p => p.id === "shared")!;
  shared.repositories.push(r);
  f.publish();
  const both = await f.list(), restricted = await f.submit(both, f.fork(both, "Earlier copy"));
  shared.repositories = [s];
  f.draft.memberships.find(m => m.project === "shared" && m.login === "editor")!.role = "auditor";
  f.publish();
  const page = await f.list();
  assert.deepEqual(page.items, []);
  await f.inspect(restricted.selected.id, "editor", 404);
  const command = f.fork(page);
  const fresh = await f.submit(page, command);
  assert.deepEqual(fresh.items.map((item: any) => item.label), ["Private roads"]);
  assert.equal((await f.submit(page, command)).replayed, true);
  const saved = await f.submit(fresh, f.update(fresh));
  const review = await f.submit(saved, f.review(saved));
  assert.equal((await f.submit(review, f.promote(review))).selected.promotedVersion, 2);
  assert.equal((await f.document("narrow")).document.text, "Alternative text");
});

test("#209 read-only inherited context hides private links as well as the experiment endpoint", async t => {
  const f = await experiments(t);
  const initial = await f.list();
  await f.submit(initial, f.fork(initial));
  assert.equal((await f.read()).connections.length, 1);
  const shared = f.draft.projects.find(p => p.id === "shared")!;
  shared.repositories.push(r);
  f.publish();
  const context = await f.read();
  await f.post(context.token, notes(context));
  shared.repositories = [s];
  f.draft.memberships.find(m => m.project === "shared" && m.login === "editor")!.role = "auditor";
  f.publish();
  await f.list("editor", 403);
  assert.deepEqual((await f.read()).connections, []);
  assert.equal((await f.document()).experiments, undefined);
});

test("a colleague's context change during an experiment request asks for a retry instead of ending the session", async t => {
  const f = await experiments(t);
  const candidate = await f.read(f.find);
  await f.post(candidate.token, action(candidate));
  const page = await f.list(), branch = await f.submit(page, f.fork(page)), before = await f.read();
  const store = contextStore(f.cfg.dataDir, { project: "roads", generation: f.generation, repo: r.toLowerCase(), repoId: "repo-R",
    type: "issue", number: 7, sourceId: "issue-R7" });
  assert.equal(store.version(store.read()), before.version);
  const { decisions, question } = notes(before);
  const change = f.update(branch);
  f.state.after = () => {
    if (f.calls.at(-1)![0] !== s) return; // the experiment has read the context by the time it looks up the pin
    f.state.after = () => {};
    store.save("owner", before.revision, [], { base: before.version, requestId: randomUUID(), action: "notes", decisions, question },
      undefined, index => index.pins);
  };
  assert.deepEqual(await f.submit(branch, change, 503), { error: "unavailable" });
  assert.equal((await f.submit(branch, change)).selected.text, "Alternative text");
});

test("a source GitHub cannot answer for right now asks for a retry instead of locking the document", async t => {
  const f = await experiments(t);
  const candidate = await f.read(f.find);
  await f.post(candidate.token, action(candidate));
  assert.equal((await f.document()).editable, true);
  f.state.after = () => { if (f.calls.at(-1)![0] === s) throw new Error("GitHub is unavailable"); };
  await f.call("editor", 503, { ref: f.ref });
  f.state.after = () => {};
  assert.equal((await f.document()).editable, true);
});

test("a prompt sent just after the item was closed returns the current state, not a lost session", async t => {
  const { get, send, change, single } = await assistant(t);
  const start = await get(), body = change(start);
  single.terminal = true;
  const closed = await send(start, body, 412);
  assert.deepEqual([closed.conflict, closed.editable, closed.token, closed.turns.length], [true, false, undefined, 0]);
});
