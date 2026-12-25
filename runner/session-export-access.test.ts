import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import type { Config } from "./config.ts";
import { appTokenIssuer } from "./github-app.ts";
import { sourceRepository, withDestination } from "../admin/export-access.ts";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const app = { appId: 101, installationId: 201, slug: "factory-docs", keyFile: "/etc/software-factory/docs.pem" };
const cfg = { githubApps: { docs: app } } as Config;
const repo = "docs/context";
const writer = { permission: "write", role_name: "maintain", user: { id: 73, login: "Alice", type: "User" } };
const target = { id: 83, full_name: "Docs/Context", visibility: "private", private: true, default_branch: "trunk/main",
  archived: false, disabled: false, permissions: { admin: true, push: true } };

function fixture() {
  const grants: object[] = [], deleted: string[] = [], writes: string[] = [];
  const state = { target: { ...target } as any, access: writer as any, status: 200, revocation: 204 };
  const fetcher = (async (url: string, init: RequestInit) => {
    const u = new URL(url), path = u.pathname, auth = new Headers(init.headers).get("Authorization")!;
    assert.equal(u.origin, "https://api.github.com");
    assert.equal(init.redirect, "error");
    if (path === "/repos/docs/context/installation") return Response.json({
      id: app.installationId, app_id: app.appId, app_slug: app.slug, account: { login: "Docs" },
    });
    if (path === "/app/installations/201/access_tokens") {
      const request = JSON.parse(String(init.body));
      assert.deepEqual(request.repositories, ["context"]);
      grants.push(request.permissions);
      return Response.json({ permissions: { metadata: "read", ...request.permissions },
        token: "TOKEN-" + grants.length, expires_at: new Date(Date.now() + 3600000).toISOString() });
    }
    assert.equal(auth, "Bearer TOKEN-" + grants.length);
    if (path === "/users/factory-docs%5Bbot%5D") return Response.json({ login: "factory-docs[bot]", type: "Bot", id: 123 });
    if (path === "/installation/token" && init.method === "DELETE") {
      deleted.push(auth);
      return new Response(null, { status: state.revocation });
    }
    assert.equal(init.cache, "no-store");
    if (path === "/repos/docs/context") return Response.json(state.target);
    if (path === "/repos/docs/context/collaborators/alice/permission") return Response.json(state.access, { status: state.status });
    if (path === "/repos/docs/context/collaborators/bob/permission") return Response.json({
      permission: "read", role_name: "triage", user: { login: "bob", type: "User", id: 74 },
    });
    if (init.method === "POST") writes.push(path);
    return Response.json({ message: "PRIVATE_RESPONSE" }, { status: 404 });
  }) as typeof fetch;
  return { state, grants, deleted, writes, deps: { fetcher, issue: appTokenIssuer(fetcher, Date.now, () => key) } };
}

test("#112 scoped installation credentials stay on the host and are revoked after reads, refusals and write errors", async () => {
  const { grants, deleted, writes, deps } = fixture();
  const source = await sourceRepository(cfg, repo, deps);
  assert.deepEqual(source, { id: 83, repo: "Docs/Context", visibility: "private", branch: "trunk/main" });
  await withDestination(cfg, repo, "alice", false, async ctx => {
    assert.equal(ctx.userId, 73);
    assert.deepEqual(ctx.target, source);
    assert.ok(!JSON.stringify(ctx).includes("TOKEN-"));
    assert.equal(await ctx.api("/git/ref/heads/factory/absent"), undefined);
    await assert.rejects(ctx.api("/git/refs", {}));
  }, deps);
  await assert.rejects(withDestination(cfg, repo, "bob", true, async () => assert.fail(), deps), /verify/);
  await assert.rejects(withDestination(cfg, repo, "alice", true, async ctx => {
    await ctx.recheck();
    await assert.rejects(ctx.api("/../unrelated"));
    await assert.rejects(ctx.api("/contents/task.md", {}));
    await assert.rejects(ctx.api("/pulls/1/merge", {}));
    await ctx.api("/git/trees", { tree: [] });
  }, deps), { message: "GitHub export: HTTP 404 at POST docs/context/git/trees" });
  const read = { contents: "read" }, write = { contents: "write", pull_requests: "write" };
  assert.deepEqual(grants, [read, read, write, write]);
  assert.deepEqual(deleted, [1, 2, 3, 4].map(n => "Bearer TOKEN-" + n));
  assert.deepEqual(writes, ["/repos/docs/context/git/trees"]);
});

test("#112 a failed revocation changes neither a finished publication nor the reason for a refusal", async t => {
  const { state, deleted, deps } = fixture();
  const log = t.mock.method(console, "log", () => {});
  state.revocation = 503;
  assert.equal(await withDestination(cfg, repo, "alice", true, async () => "published", deps), "published");
  await assert.rejects(withDestination(cfg, repo, "alice", true, async () => { throw Error("conflict"); }, deps), { message: "conflict" });
  assert.equal(deleted.length, 2);
  const lines = log.mock.calls.map(c => String(c.arguments[0]));
  assert.equal(lines.length, 2);
  assert.ok(lines.every(l => l.includes("docs/context") && l.includes("503") && !l.includes("TOKEN-")));
});

test("#112 only verified human collaborators with effective write permission qualify, including on recheck", async () => {
  const { state, grants, deleted, deps } = fixture();
  const check = () => withDestination(cfg, repo, "alice", false, async ctx => ctx.userId, deps);
  const { user } = writer;
  for (const access of [{ permission: "read", role_name: "write", user }, { permission: "none", user },
    { ...writer, user: null }, ...[{ type: "Bot" }, { id: null }, { login: "somebody" }, { permissions: { push: false } }]
      .map(change => ({ ...writer, user: { ...user, ...change } }))]) {
    state.access = access;
    await assert.rejects(check(), /verify/);
  }
  state.access = { ...writer, permission: "admin" };
  assert.equal(await check(), user.id);
  for (const change of [{ permission: "read" }, { user: { ...user, id: 99 } }]) {
    state.access = writer;
    await assert.rejects(withDestination(cfg, repo, "alice", true, async ctx => {
      state.access = { ...writer, ...change };
      await ctx.recheck();
    }, deps), /verify/);
  }
  state.access = { message: "PRIVATE_RESPONSE" };
  for (const status of [403, 404, 503]) {
    state.status = status;
    await assert.rejects(check(), (e: Error) => !/PRIVATE|TOKEN/.test(e.message));
  }
  assert.equal(grants.length, deleted.length);
});

test("#112 unknown identities and repos, disabled PRs and changed visibility or repository identity fail closed", async () => {
  const { state, grants, deleted, deps } = fixture();
  for (const login of ["", "alice/bob", "bad[bot]"])
    await assert.rejects(withDestination(cfg, repo, login, false, async () => assert.fail(), deps), /verify/);
  for (const source of ["docs/../context", "other/context", "docs"]) await assert.rejects(sourceRepository(cfg, source, deps), /verify/);
  assert.equal(grants.length, 0);
  for (const change of [{ archived: true }, { disabled: true }, { has_pull_requests: false }, { pull_request_creation_policy: "unknown" },
    { visibility: "unknown" }, { private: false }, { id: 99 }, { full_name: "docs/another" }, { default_branch: "trunk/../main" },
    { default_branch: "main" }, { visibility: "public", private: false }]) {
    state.target = target;
    await assert.rejects(withDestination(cfg, repo, "alice", true, async ctx => {
      state.target = { ...target, ...change };
      await ctx.recheck();
    }, deps), /verify/);
  }
  assert.equal(grants.length, deleted.length);
});
