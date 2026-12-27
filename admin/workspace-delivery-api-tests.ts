import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../runner/config.ts";
import { adminSecret, createHandler, csrfToken } from "./main.ts";
import { completeFixture } from "./workspace-delivery-fixture.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace, projectGenerations, type WorkspaceSource } from "./workspace-store.ts";

const origin = "https://factory.example.org", roads = "roads", solo = "independent";
const endpoint = origin + "/workspace/deliveries?revision=";
const plan = () => ({
  requestId: randomUUID(), base: 0, kind: "release", name: "Road network", owner: "Owner",
  target: "2.1", reopen: false, criteria: [
    { id: randomUUID(), text: "Publish the release record", human: false },
    { id: randomUUID(), text: "Check network connectivity", human: true },
  ],
});

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({
    dataDir: join(root, "data"), repos: ["off/validation"],
    admin: { domain: "factory.example.org", users: ["operator", "Owner"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(config);
  const draft: WorkspaceMap = {
    organisation: { id: "off", name: "OFF", defaults: { language: "en", theme: "light" } },
    offerings: [{ id: "validate", name: "Validation" }, { id: "publish", name: "Publishing" }],
    projects: [
      { id: roads, name: "Road network", primary: "validate", offerings: ["validate", "publish"], repositories: cfg.repos },
      { id: solo, name: "Independent", offerings: [], repositories: [] },
    ],
    memberships: [
      { login: "editor", project: roads, role: "contributor" },
      { login: "Owner", project: roads, role: "owner" },
      { login: "audit", project: roads, role: "auditor" },
      { login: "Owner", project: solo, role: "owner" },
      { login: "other", project: solo, role: "contributor" },
    ],
  };
  const publish = (source: WorkspaceSource = { draft }) =>
    activateWorkspace(cfg, source, previewWorkspace(cfg, source).approval, "OFF-1", "host").revision;
  const revision = publish();
  let calls = 0;
  const provider = async () => { calls++; return []; };
  const service = (load = () => cfg) => createHandler(load, undefined, provider, { read: provider });
  const handle = service();
  async function call(login: string, suffix = "", status = 200, options: RequestInit = {}, rev = revision, serve = handle) {
    const headers = new Headers(options.headers);
    headers.set("x-forwarded-user", login);
    const res = await serve(new Request(endpoint + rev + suffix, { ...options, headers }));
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body));
    return body;
  }
  const send = (login: string, token: string, input: unknown, status = 200, project = roads, rev = revision, serve = handle) =>
    call(login, "&project=" + project, status, {
      method: "POST", headers: { origin, "x-csrf-token": token, "content-type": "application/json" },
      body: JSON.stringify(input),
    }, rev, serve);
  return { cfg, draft, publish, revision, call, send, service, calls: () => calls };
}

test("#193 one list per project, no inferred work or evidence and no provider calls as plans grow", async t => {
  const { cfg, call, send, calls, revision } = fixture(t);
  const { projects } = await call("Owner");
  assert.deepEqual(projects.map(p => [p.project, p.deliveries]), [[roads, []], [solo, []]]);
  assert.ok(!existsSync(join(cfg.dataDir, "workspace-deliveries")));
  const [a, b] = projects;
  assert.deepEqual(a.owners, ["Owner", "editor"]);
  assert.deepEqual(b.owners, ["Owner", "other"]);
  const outcome = { ...plan(), kind: "outcome", name: "Independent result", target: "A reviewer can check the road network." };
  const { delivery } = await send("Owner", b.token, outcome, 200, solo);
  assert.equal(delivery.kind, "outcome");
  assert.equal(delivery.state, "planned");
  assert.equal(delivery.assessedAt, undefined);
  for (let i = 0; i < 12; i++) await send("Owner", a.token, { ...plan(), name: "Release " + i });
  const list = await call("editor");
  assert.equal(list.projects.length, 1);
  assert.equal(list.projects[0].deliveries.length, 12);
  assert.doesNotMatch(JSON.stringify(list), /Independent|other|history|actor|criteria|target|assessedAt|evidence|requestId/);
  const audit = await call("audit");
  assert.deepEqual(audit.projects, [{ project: roads, actions: ["read"], deliveries: list.projects[0].deliveries }]);
  const id = audit.projects[0].deliveries[0].id;
  assert.equal((await call("audit", "&project=roads&id=" + id)).delivery.target, "2.1");
  assert.equal(calls(), 0);
  assert.equal(projectGenerations(cfg, revision).get(roads), revision);
  assert.deepEqual(readdirSync(cfg.dataDir).sort(), ["admin", "workspace-deliveries", "workspace-map"]);
});

test("#193 writes are bound to actor, project, current scope and origin, with no operator or acceptance shortcut", async t => {
  const { cfg, call, send, publish } = fixture(t);
  const [a] = (await call("editor")).projects;
  const [owner, b] = (await call("Owner")).projects;
  const input = plan();
  for (const login of ["operator", "", "stranger"]) {
    assert.deepEqual(await call(login, "", 403), { error: "denied" });
    await send(login, a.token, input, 403);
  }
  for (const token of [a.token, b.token, csrfToken(adminSecret(cfg), "Owner"), ""])
    await send("Owner", token, input, 403);
  await send("audit", a.token, input, 403);
  await send("editor", a.token, input, 404, solo);
  const headers = { origin, "x-csrf-token": a.token, "content-type": "application/json" };
  const post = { method: "POST", headers, body: JSON.stringify(input) };
  for (const extra of [{ origin: "https://wrong.example.org" }, { origin: "" }])
    await call("editor", "&project=roads", 403, { ...post, headers: { ...headers, ...extra } });
  for (const invalid of [{ ...post, headers: { ...headers, "content-type": "text/plain" } },
    { ...post, body: "{" }, { ...post, body: post.body + " ".repeat(200000) }])
    await call("editor", "&project=roads", 400, invalid);
  for (const suffix of ["&project=roads&project=roads", "&project=roads&login=Owner", "&id=fake", "&revision=x"])
    await call("editor", suffix, 400);
  for (const extra of [{ owner: "audit" }, { owner: "other" }, { owner: "operator" }, { state: "completed" },
    { actor: "Owner" }, { acceptance: true }, { project: solo }, { criteria: [] }])
    await send("editor", a.token, { ...input, ...extra }, 400);
  assert.deepEqual((await call("editor")).projects[0].deliveries, []);
  const { delivery } = await send("Owner", owner.token, input);
  for (const login of ["editor", "Owner", "other"]) {
    const denied = await call(login, "&project=independent&id=" + delivery.id, 404);
    assert.deepEqual(denied, { error: "not-found" });
  }
  await call("other", "&project=roads&id=" + delivery.id, 404);
  await send("Owner", b.token, { ...input, requestId: randomUUID(), base: 1, id: delivery.id }, 404, solo);
  await send("editor", a.token, input, 403, roads, publish());
});

test("#193 lost response, two editors, stale comparison and conflicting replay preserve the latest plan", async t => {
  const { call, send, revision, service } = fixture(t);
  const [{ token }] = (await call("editor")).projects;
  const [second] = (await call("Owner")).projects;
  const create = plan();
  await send("editor", token, create);
  const recovered = await send("EDITOR", token, create, 200, roads, revision, service());
  assert.equal(recovered.replayed, true);
  const { id, criteria } = recovered.delivery;
  const edit = { ...create, id, base: 1, requestId: randomUUID(), name: "Renamed" };
  const { delivery } = await send("Owner", second.token, edit);
  assert.equal(delivery.assessment, 1);
  const { history, ...first } = recovered.delivery;
  assert.deepEqual(history, []);
  assert.deepEqual(delivery.history, [first]);
  const another = { ...edit, requestId: randomUUID(), target: "2.2" };
  assert.deepEqual((await send("editor", token, another, 412)).delivery, delivery);
  await send("Owner", second.token, { ...edit, base: 2, name: "Overwrite" }, 422);
  const updated = (await send("editor", token, { ...another, base: 2 })).delivery;
  assert.equal(updated.assessment, 2);
  assert.deepEqual(updated.criteria, criteria);
  assert.equal(updated.history.length, 2);
  assert.deepEqual((await send("editor", token, create)).delivery, updated);
  assert.deepEqual((await send("Owner", second.token, edit)).delivery, updated);
  assert.equal((await call("editor")).projects[0].deliveries.length, 1);
  assert.deepEqual((await call("audit", "&project=roads&id=" + id)).delivery, updated);
});

test("#193 completed history follows renamed projects across offerings, never a retired and reused ID", async t => {
  const { cfg, call, send, draft, publish, revision, service } = fixture(t);
  const [{ token }] = (await call("editor")).projects;
  const input = plan();
  const { id } = (await send("editor", token, input)).delivery;
  completeFixture(cfg.dataDir, roads, revision, id);
  const link = "&project=roads&id=" + id;
  draft.projects[0].primary = "publish";
  draft.projects[0].name = "Réseau routier";
  const active = publish();
  const { delivery } = await call("audit", link, 200, {}, active, service());
  const [project] = (await call("editor", "", 200, {}, active)).projects;
  assert.equal(delivery.state, "completed");
  assert.ok(delivery.assessedAt);
  assert.equal(project.deliveries[0].assessedAt, delivery.assessedAt);
  const change = { ...input, id, base: 1, name: "New title", requestId: randomUUID() };
  const renamed = (await send("editor", project.token, change, 200, roads, active)).delivery;
  assert.equal(renamed.state, "completed");
  assert.equal(renamed.assessment, 1);
  const reopen = { ...change, base: 2, reopen: true, requestId: randomUUID() };
  const opened = (await send("editor", project.token, reopen, 200, roads, active)).delivery;
  assert.equal(opened.state, "planned");
  assert.equal(opened.assessment, 2);
  assert.deepEqual(opened.history.map(r => [r.state, r.actor, r.assessedAt]), [
    ["completed", "editor", delivery.assessedAt], ["completed", "editor", delivery.assessedAt],
  ]);
  draft.projects.shift();
  draft.memberships = draft.memberships.filter(g => g.project !== roads);
  publish();
  const restored = publish({ rollback: active });
  assert.deepEqual((await call("editor", "", 200, {}, restored)).projects[0].deliveries, []);
  await call("editor", link, 404, {}, restored);
  draft.organisation.id = "another";
  const moved = publish();
  assert.equal(projectGenerations(cfg, moved).get(solo), moved);
});

test("#193 rechecks after upload, under the commit lock and before returning a scoped response", async t => {
  const { cfg, draft, publish, call, send, service, revision } = fixture(t);
  const [{ token }] = (await call("editor")).projects;
  const locked = service(() => existsSync(join(cfg.dataDir, ".workspace-activating"))
    ? { ...cfg, admin: { ...cfg.admin!, workspace: { enabled: false } } } : cfg);
  await send("editor", token, plan(), 403, roads, revision, locked);
  assert.deepEqual((await call("editor")).projects[0].deliveries, []);
  const { id } = (await send("editor", token, plan())).delivery;
  let reads = 0;
  const narrowed = service(() => {
    if (++reads === 2) {
      draft.memberships = draft.memberships.filter(g => g.login !== "editor");
      publish();
    }
    return cfg;
  });
  const late = await call("editor", "&project=roads&id=" + id, 403, {}, revision, narrowed);
  assert.deepEqual(late, { error: "denied" });
  const active = publish();
  const owner = (await call("Owner", "", 200, {}, active)).projects[0];
  let release!: () => void;
  const body = new ReadableStream({ start(controller) {
    release = () => { controller.enqueue(Buffer.from(JSON.stringify(plan()))); controller.close(); };
  } });
  const pending = call("Owner", "&project=roads", 409, {
    method: "POST", body, duplex: "half",
    headers: { origin, "x-csrf-token": owner.token, "content-type": "application/json" },
  } as RequestInit, active);
  draft.memberships = draft.memberships.filter(g => g.project !== roads || g.login !== "Owner");
  const changed = publish();
  release();
  assert.deepEqual(await pending, { error: "scope-changed" });
  const visible = await call("audit", "", 200, {}, changed);
  assert.equal(visible.projects[0].deliveries.length, 1);
  assert.equal(visible.projects[0].deliveries[0].id, id);
});
