import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../runner/config.ts";
import { adminSecret, createHandler } from "./main.ts";
import type { ContributionSource } from "./workspace-contribution-sources.ts";
import { historyScope, workLinks } from "./workspace-links.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace } from "./workspace-store.ts";

const origin = "https://factory.example.org", at = "2026-10-11T13:00:00.000Z";
const r = "off/R", s = "off/S", text = "# Private draft\n\n**Roads**";
const edit = (base = 0, content = text) => ({ base, text: content, requestId: randomUUID(), repin: false, sourceRevision: at });

function fixture(t: TestContext) {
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
    });
  }
  function link(source = shared, bound = false, project = "roads") {
    return workLinks(() => adminSecret(cfg)).linksFor([project], source.repo, source.type, source.number,
      source.sourceId, bound ? { generation, repoId: source.repoId } : undefined)[0].ref;
  }
  const item = link();
  async function call(login: string, status = 200, options: {
    ref?: string; params?: string; body?: unknown; token?: string; host?: string; method?: string; rev?: string; path?: string;
  } = {}) {
    const rev = options.rev ?? revision;
    const params = new URLSearchParams({ revision: rev, scope: historyScope(login, rev), ref: options.ref ?? item });
    const path = options.path ?? "document?" + params + (options.params ?? "");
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
  return { cfg, draft, publish, generation, single, shared, pr, calls, state, link, item, call };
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
