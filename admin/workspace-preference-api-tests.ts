import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../runner/config.ts";
import { adminSecret, createHandler, csrfToken } from "./main.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, activeWorkspace, previewWorkspace } from "./workspace-store.ts";
import { readPreferences, type ResolvedPreferences } from "./workspace-preferences.ts";

const owner = "example-owner", contributor = "example-contributor";
const origin = "https://factory.example.org";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-preference-api-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos: ["example/ra", "example/rb", "example/shared"],
    admin: { domain: "factory.example.org", users: ["operator-only", owner], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const draft: WorkspaceMap = JSON.parse(readFileSync(new URL("../workspace-map.example.json", import.meta.url), "utf8"));
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "PREF-1", "maintainer").revision;
  const revision = publish();
  const path = "/workspace/preferences?revision=" + revision;
  const serve = createHandler(() => cfg, undefined, undefined, {
    read: async (_, repo) => repo === "example/shared" ? [{
      number: 7, type: "issue", sourceId: "stable", title: "Example", stage: "question",
      assignment: [], since: "2026-12-01T12:00:00Z",
    }] : [],
  });
  const get = (user = owner, url = path) => serve(new Request(origin + url, {headers: {"x-forwarded-user":user}}));
  const open = async (user = owner, url = path) => {
    const res = await get(user, url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return await res.json() as { login: string; token: string; preferences: ResolvedPreferences; preferencesUnavailable?: boolean };
  };
  const post = (token: string, body: unknown, user = owner, url = path, site = origin) => serve(new Request(origin + url, {
    method:"POST", body: JSON.stringify(body),
    headers: {"content-type":"application/json", origin:site, "x-forwarded-user":user, "x-csrf-token":token},
  }));
  return { cfg, get, open, post, draft, publish, path, revision };
}

test("workspace preferences admit only current members and reject cross-account, cross-scope and policy changes", async t => {
  const { cfg, get, open, post, draft, path, revision, publish } = fixture(t);
  const { token } = await open(contributor);
  const operatorToken = csrfToken(adminSecret(cfg), owner);
  const dualToken = (await open()).token;
  const change = { field: "language", value: "de", version: "0" };
  assert.notEqual(dualToken, operatorToken);
  for (const login of ["operator-only", "unknown", "example-owner,example-contributor"]) {
    assert.equal((await get(login)).status, 403);
    assert.equal((await post(token, change, login)).status, 403);
  }
  for (const target of ["sample-b", "missing"]) {
    const url = path + "&project=" + target;
    const res = await get(contributor, url);
    assert.equal(res.status, 404);
    assert.doesNotMatch(await res.text(), /sample-|South|preferences|token/);
    assert.equal((await post(token, change, contributor, url)).status, 404);
  }
  assert.equal((await post(token, change)).status, 403);
  assert.equal((await post(operatorToken, change)).status, 403);
  assert.equal((await post(dualToken, change, owner, path, "https://other.example.org")).status, 403);
  assert.equal((await post(dualToken, change, owner, path + "&login=other")).status, 400);
  assert.equal((await post(dualToken, change, owner, path + "&project=sample-a&project=sample-b")).status, 400);
  for (const field of ["role", "approval", "provider", "grants", "session", "login", "__proto__", "constructor"]) {
    assert.equal((await post(dualToken, { ...change, field })).status, 400);
    assert.equal((await post(dualToken, { ...change, [field]:"forged" })).status, 400);
  }
  for (const body of [null, [], { ...change, value: "x".repeat(2048) }, { ...change, value: {} }, { ...change, value: "navy" }])
    assert.equal((await post(dualToken, body)).status, 400);
  assert.deepEqual(readPreferences(cfg.dataDir, owner), {});
  assert.equal(activeWorkspace(cfg).revision, revision);
  draft.memberships = draft.memberships.filter(m => m.login !== contributor);
  publish();
  assert.equal((await post(token, change, contributor)).status, 403);
  assert.equal((await post(dualToken, change)).status, 409);
  assert.deepEqual(readdirSync(cfg.dataDir).sort(), ["admin", "workspace-map"]);
});

test("cross-device saves merge independent fields, preserve the winning update, allow reapply and reset to live inheritance", async t => {
  const { get, open, post, draft, publish } = fixture(t);
  const [a,b] = await Promise.all([open(),open()]);
  const results = await Promise.all([
    post(a.token, {field:"theme", value:"navy", version:a.preferences.theme.version}),
    post(b.token, {field:"language", value:"de", version:b.preferences.language.version}),
    post(b.token, {field:"order", value:"project", version:b.preferences.order.version}),
    post(a.token, {field:"view", value:"context", version:a.preferences.view.version}),
  ]);
  assert.deepEqual(results.map(res => res.status), [200,200,200,200]);
  const page = (path: string, login = owner) => get(login, "/workspace" + path).then(r => r.text());
  assert.match(await page("", owner.toUpperCase()), /lang="de" data-theme="navy"[\s\S]*<h1>Gemeinsamer Kontext<\/h1>/);
  assert.match(await page("", contributor), /lang="en" data-theme="light"[\s\S]*<h1>My Work<\/h1>/);
  assert.match(await page("?view=projects"), /<h1>Projekte<\/h1>/);
  assert.match(await page("?item=bookmark"), /<h1>Meine Arbeit<\/h1>[\s\S]*value="project" selected/);
  const conflict = await post(b.token, {field:"theme", value:"light", version:b.preferences.theme.version});
  assert.equal(conflict.status, 412);
  const current = await conflict.json() as typeof b;
  assert.equal(current.preferences.theme.value, "navy");
  const retry = await post(b.token, {field:"theme", value:"light", version:current.preferences.theme.version});
  assert.equal(retry.status, 200);
  const after = await open();
  assert.equal(after.preferences.order.value, "project");
  assert.equal(after.preferences.language.value, "de");
  assert.equal((await post(a.token, {field:"theme", value:null, version:after.preferences.theme.version})).status, 200);
  draft.organisation.defaults.theme = "navy";
  const changed = await open(owner, "/workspace/preferences?revision=" + publish());
  assert.equal(changed.preferences.theme.saved, false);
  assert.equal(changed.preferences.theme.value, "navy");
  assert.equal(changed.preferences.theme.sources.at(-1)?.level, "organisation");
});

test("both shared contexts inherit independently while restricted viewers still cannot open either bookmark", async t => {
  const { get, open, path } = fixture(t);
  const queue = await (await get(owner, "/workspace/work")).json() as {items: {contexts: {project:string; ref:string}[]}[]};
  const contexts = queue.items[0].contexts;
  assert.deepEqual(contexts.map(c => c.project), ["sample-a","sample-b"]);
  for (const { project, ref } of contexts) {
    const before = await open(owner, path + "&project=" + project);
    const url = "/workspace/work?ref=" + ref;
    const item = await (await get(owner, url)).json() as {preferences:ResolvedPreferences};
    assert.deepEqual(item.preferences, before.preferences);
    assert.equal(item.preferences.language.value, project === "sample-a" ? "de" : "en");
    assert.equal(item.preferences.theme.value, project === "sample-a" ? "light" : "navy");
    const denied = await get(contributor, url);
    assert.equal(denied.status, 404);
    assert.doesNotMatch(await denied.text(), /preferences|sample-|Example/);
  }
});

test("policy changes restrict links and saves, and a damaged account file leaves inherited workspace access intact", async t => {
  const { cfg, get, open, post, draft, publish } = fixture(t);
  const { token } = await open();
  const change = {field:"theme", value:"navy", version:"0"};
  assert.equal((await post(token, change)).status, 200);
  draft.organisation.choices = {theme:["light"], order:["priority","oldest"]};
  const url = "/workspace/preferences?revision=" + publish();
  const policy = await open(owner, url);
  assert.equal(policy.preferences.theme.value, "light");
  assert.equal(policy.preferences.theme.ignored, true);
  assert.equal((await post(token, { ...change, version:policy.preferences.theme.version }, owner, url)).status, 400);
  const body = await (await get(owner, "/workspace?theme=navy")).text();
  assert.match(body, /data-theme="light"[\s\S]*no longer permitted/);
  assert.doesNotMatch(body, /value="newest"|data-work-preference="theme"/);
  const record = join(cfg.dataDir, "workspace-preferences", "user-" + owner + ".json");
  const saved = readFileSync(record, "utf8");
  writeFileSync(record, "{");
  assert.equal((await open(owner, url)).preferencesUnavailable, true);
  assert.match(await (await get(owner, "/workspace")).text(), /Account preferences unavailable[\s\S]*<h1>My Work/);
  assert.equal((await post(token, {...change, value:"light"}, owner, url)).status, 503);
  assert.equal(readFileSync(record, "utf8"), "{");
  writeFileSync(record, saved);
  assert.equal((await open(owner, url)).preferencesUnavailable, undefined);
});
