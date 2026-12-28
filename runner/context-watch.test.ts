import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { adminSecret } from "../admin/main.ts";
import { proxyUsers, workspacePrincipal } from "../admin/workspace-access.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { watchFixture } from "../admin/workspace-watch-fixture.ts";
import { checkContextSources } from "./context-watch.ts";
import { currentWatchFile, watchedPassage } from "./context-watch-passage.ts";
import { watchStore } from "./context-watch-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { SourcePin } from "./workbench-source-policy.ts";

const origin = "https://factory.example.org";
const branch = "main", path = "README.md", id = "handbook";
const first = "a".repeat(40), next = "b".repeat(40);
const source = (p: any, key = id) => p.scopes.flatMap((s: any) => s.sources).find((s: any) => s.id === key);

function setup(t: TestContext) {
  const f = watchFixture(t);
  const client = async (actor = "keeper") => {
    async function call(body?: object, token = "", status = 200, from = origin) {
      const res = await f.handler(new Request(origin + "/workspace/watches", {
        method: body ? "POST" : "GET", body: JSON.stringify(body), headers: {
          origin: from, "x-forwarded-user": actor, "content-type": "application/json", "x-csrf-token": token,
        },
      }));
      const data = await res.json();
      assert.equal(res.status, status, actor + " " + JSON.stringify(data).slice(0, 150));
      assert.equal(res.headers.get("cache-control"), "no-store");
      return data;
    }
    const page = await call();
    const { revision, token } = page;
    const post = (body: object, expected = 200) => call({ revision, ...body }, token, expected);
    const preview = async (action: string, key = id, fields = {}) => {
      const version = source(await call(), key).version;
      const body = { action, id: key, version, ...fields };
      const { confirmation, ...view } = await post(body);
      assert.ok(confirmation);
      return { view, submit: (status = 202) => post({ ...body, confirmation }, status), body, confirmation };
    };
    async function apply(action: string, key = id, fields = {}) {
      const { submit } = await preview(action, key, fields);
      await submit();
      await f.tick();
      return source(await call(), key);
    }
    return { post, preview, apply, call, page };
  };
  return { ...f, client, store: watchStore(f.cfg, id) };
}

test("#173 a context-only maintainer can start before the project exists and never acquires job rights", async t => {
  const f = setup(t);
  const { cfg, draft, store } = f;
  const projects = draft.projects, members = draft.memberships;
  draft.projects = [];
  draft.memberships = [];
  f.publish();
  const before = structuredClone(cfg);
  const original = activeWorkspace(cfg);
  assert.ok(proxyUsers(cfg).split(",").includes("keeper"));
  assert.equal(workspacePrincipal(cfg, "keeper"), null);
  for (const [route, user, status] of [
    ["/workspace", "keeper", 200], ["/workspace/work", "keeper", 403], ["/workspace/watches", "operator", 403],
    ["/workspace/watches", "unknown", 403], ["/api/session-export", "keeper", 403],
  ] as const) {
    const res = await f.handler(new Request(origin + route, { headers: { "x-forwarded-user": user } }));
    assert.equal(res.status, status, route);
  }
  const keeper = await f.client();
  assert.deepEqual(keeper.page.scopes.map((s: any) => s.id), ["off"]);
  const p = await keeper.preview("add", id, { branch, root: "guides" });
  assert.deepEqual(p.view.audience, ["keeper", "reader"]);
  assert.equal(p.view.commit, first);
  assert.equal(store.read(), undefined);
  assert.equal((await p.submit()).status, "queued");
  assert.equal(store.read(), undefined);
  assert.equal((await p.submit(200)).status, "duplicate");
  await f.tick();
  assert.equal((await p.submit(200)).status, "duplicate");
  assert.equal(store.read()?.version, 1);
  assert.deepEqual(activeWorkspace(cfg), original);
  assert.deepEqual(cfg, before);
  const reader = await f.client("reader");
  const { binding, commit, admin, propose } = source(reader.page);
  assert.equal(admin, false);
  assert.equal(propose, true);
  await reader.post(p.body, 404);
  const ask = { action: "read", id, binding, commit, path };
  const { text, reference } = await reader.post(ask);
  assert.match(text, /Match endpoints/);
  await (await f.client("manager")).post(ask, 404);
  // The #136 activation boundary. No registration or job grant changes.
  draft.projects = projects;
  draft.memberships = [...members, { login: "reader", project: "off-engine", role: "contributor" }];
  const revision = f.publish(), project = "off-engine";
  const target = { revision, project, generation: projectGenerations(cfg, revision).get(project)! };
  const reuse = (who: string, ref = reference) => watchedPassage(cfg, f.reader, adminSecret(cfg), who, ref, target);
  assert.equal((await reuse("reader"))?.text, text);
  assert.equal(await reuse("keeper"), undefined);
  assert.equal(await reuse("reader", { ...reference, path: "another.md" }), undefined);
  assert.equal(await reuse("reader", { ...reference, commit: next }), undefined);
  assert.equal(store.read()?.binding, binding);
  await reader.post(ask, 403);
});

test("#173 a reviewed scope, target, actor, approval and current canonical head are all required", async t => {
  const f = setup(t), k = await f.client();
  const { revision, token } = k.page;
  const p = await k.preview("add", id, { branch, root: "guides" });
  const valid = { revision, ...p.body, confirmation: p.confirmation };
  await k.call(valid, "bogus", 403);
  await k.call(valid, token, 403, "https://other.example.org");
  await k.post({ ...valid, repo: "other/repo" }, 400);
  await k.post({ ...valid, readers: ["keeper"] }, 400);
  await k.post({ ...valid, id: "mission" }, 404);
  await k.post({ ...valid, branch: "feature" }, 400);
  await k.post({ ...valid, root: "../outside" }, 400);
  await k.post({ ...valid, root: "other" }, 412);
  await k.post({ ...valid, confirmation: "garbage" }, 412);
  await k.post({ ...valid, version: "stale" }, 412);
  await (await f.client("manager")).post(valid, 412);
  assert.equal(f.store.pending(), undefined);
  f.advance();
  await p.submit(412);
  assert.equal(f.store.pending(), undefined);
  f.observation.head = first;
  await p.submit();
  f.advance();
  await f.tick();
  assert.equal(f.store.read(), undefined);
  assert.equal(f.store.last()?.status, "rejected");
  await p.submit(412);
  const second = await k.preview("add", id, { branch });
  await second.submit();
  f.blocked.add("keeper");
  await f.tick();
  assert.equal(f.store.read(), undefined);
  assert.doesNotMatch(JSON.stringify(await k.call()), /off-demo|handbook|guides|README|[ab]{40}/);
  f.blocked.clear();
  const third = await k.preview("add", id, { branch });
  f.cfg.contextSources.handbook.readers.push("new-reader");
  await third.submit(412);
  assert.equal(f.store.pending(), undefined);
  assert.equal((await k.apply("add", id, { branch })).commit, next);
});

test("#173 revoke access during another source lookup, replace the catalogue and reuse a scope ID", async t => {
  const f = setup(t), k = await f.client();
  const { cfg, draft } = f;
  const watch = await k.apply("add", id, { branch, root: "guides" });
  const { reference } = await k.post({ id, action: "read", path, commit: first, binding: watch.binding });
  cfg.contextSources.mission.readers.push("reader");
  const reader = await f.client("reader");
  const permission = f.reader.permission;
  f.reader.permission = async (s, user) => {
    if (!s.offering) f.blocked.add("reader");
    return permission(s, user);
  };
  assert.deepEqual(await reader.call(undefined, "", 412), { error: "stale" });
  assert.deepEqual((await reader.call()).scopes, []);
  f.reader.permission = permission;
  f.blocked.clear();
  cfg.contextSources.handbook.repo = "off-demo/replacement";
  cfg.contextSources.handbook.repoId = 7010;
  const detached = source(await k.call());
  assert.equal(detached.health, "revoked");
  assert.doesNotMatch(JSON.stringify(detached), /guides|[a]{40}/);
  const removal = await k.preview("remove");
  assert.deepEqual(removal.view.impacted, []);
  assert.doesNotMatch(Buffer.from(removal.confirmation, "base64url").toString(), /guides|[a]{40}/);
  assert.equal(await watchedPassage(cfg, f.reader, adminSecret(cfg), "keeper", reference), undefined);
  const fresh = await k.apply("change", id, { branch });
  assert.notEqual(fresh.binding, watch.binding);
  const original = structuredClone(draft);
  draft.projects = [];
  draft.memberships = [];
  draft.offerings = draft.offerings.filter(o => o.id !== "off");
  f.publish();
  Object.assign(draft, original);
  f.publish();
  assert.equal(source((await f.client()).page).health, "revoked");
});

test("#173 pins survive a new head, fail closed on interrupted reads and cannot revive after removal", async t => {
  const f = setup(t), k = await f.client();
  const watch = await k.apply("add", id, { branch, root: "guides" });
  const ask = { action: "read", id, binding: watch.binding, commit: watch.commit, path };
  for (const bad of ["../outside.md", "dir/../README.md", "README.txt", "/README.md", ".git/token.md"])
    await k.post({ ...ask, path: bad }, 404);
  await k.post({ ...ask, commit: next }, 404);
  assert.ok(f.calls.every(c => !c.includes("@")));
  const read = (ref: any) => watchedPassage(f.cfg, f.reader, adminSecret(f.cfg), "keeper", ref);
  const { reference, source: originPin } = (await read({ ...ask, start: 2, end: 19 }))!;
  assert.equal((await read(reference))!.text, "Road connectivity");
  const pin = { ...originPin, kind: "file" } as SourcePin;
  assert.equal(currentWatchFile(f.cfg, "keeper", pin), true);
  const prior = await k.preview("pause");
  f.advance();
  await f.tick(Date.now() + 310000);
  const updated = source(await k.call());
  assert.equal(updated.health, "updated");
  assert.equal(updated.previous, first);
  assert.equal(updated.commit, next);
  assert.equal(currentWatchFile(f.cfg, "keeper", pin), false);
  await prior.submit(412);
  assert.match((await k.post(ask)).text, /Match endpoints/);
  assert.match((await k.post({ ...ask, commit: next })).text, /Count components/);
  for (const failure of ["failed", "missing", "revoked"] as const) {
    f.observation.failure = failure;
    await k.post({ action: "refresh", id, version: source(await k.call()).version }, 202);
    await f.tick();
    const result = f.store.read()!;
    assert.equal(result.checkedAt, updated.checkedAt);
    assert.equal(result.health, failure);
    await k.post(ask, 404);
  }
  delete f.observation.failure;
  await f.tick(Date.now() + 620000);
  await k.apply("pause");
  const paused = f.store.read()!;
  f.observation.head = "c".repeat(40);
  await f.tick(Date.now() + 930000);
  assert.deepEqual(f.store.read(), paused);
  assert.equal((await read(reference))?.commit, first);
  assert.equal((await k.apply("resume")).commit, f.observation.head);
  const removal = await k.preview("remove");
  assert.ok(removal.view.impacted.some((link: string) => link.includes(first)));
  await removal.submit();
  await f.tick();
  assert.equal(await read(reference), undefined);
  const replaced = await k.apply("add", id, { branch, root: "guides" });
  assert.notEqual(replaced.binding, watch.binding);
  await k.post(ask, 404);
  assert.equal(await read(reference), undefined);
  const document = f.reader.document;
  f.reader.document = async (...args) => {
    const bytes = await document(...args);
    f.blocked.add("keeper");
    return bytes;
  };
  await k.post({ ...ask, binding: replaced.binding, commit: replaced.commit }, 404);
});

test("#173 organisation, empty offering, shared repository, changed grants and policy isolation", async t => {
  const f = setup(t), o = await f.client("owner");
  const { cfg, draft } = f;
  const before = fingerprint([activeWorkspace(cfg), cfg]);
  assert.equal(o.page.scopes.find((s: any) => s.id === "off").sources.length, 0);
  assert.equal((await o.apply("add", "mission", { branch })).commit, first);
  const outside = { action: "add", id: "manuals", version: source(o.page, "manuals").version, branch, root: "elsewhere" };
  await o.post(outside, 400);
  const s = await o.apply("add", "manuals", { branch, root: "guides" });
  const read = { id: s.id, binding: s.binding, action: "read", path, commit: s.commit };
  assert.match((await o.post(read)).text, /Road connectivity/);
  const partial = await f.client("partial");
  assert.doesNotMatch(JSON.stringify(partial.page.scopes), /manuals|off-demo|guides|[a-f0-9]{40}/);
  await partial.post(read, 404);
  await o.apply("remove", "manuals");
  assert.equal(fingerprint([activeWorkspace(cfg), cfg]), before);
  await o.apply("add", "manuals", { branch, root: "guides" });
  draft.memberships = draft.memberships.filter(g => g.login !== "owner" || g.project !== "off-portal");
  f.publish();
  assert.equal(source((await f.client("owner")).page, "manuals"), undefined);
  const policy = Object.values(cfg.policySources!)[0];
  for (const override of [{ repo: policy.repo }, { repoId: policy.repoId }, { app: policy.app },
      { root: "../other" }, { branches: ["main~1"] }, { branches: ["../main"] }, { readers: ["*"] }]) {
    const source = { ...cfg.contextSources.handbook, ...override };
    assert.throws(() => checkContextSources({ ...cfg, contextSources: { source } }));
  }
});
