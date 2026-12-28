import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { blobOf } from "./archive-files.ts";
import type { Config } from "./config.ts";
import type { ContextSource } from "./context-watch.ts";
import { githubWatchReader } from "./context-watch-github.ts";

const repo = "sample/notebook", repoId = 412, branch = "approved/main", root = "guides/roads";
const target = { branch, root }, commit = "c".repeat(40), tree = "a".repeat(40);
const file = "Straße.md", text = "# Road network\nTwo loops.\n";
const prefix = "/repos/" + repo, ref = "/git/ref/heads/" + branch;
const blob = (bytes: Uint8Array) => ({ type: "blob", mode: "100644", path: file,
  size: bytes.byteLength, sha: blobOf(Buffer.from(bytes)) });
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });

function fixture(t: TestContext) {
  const saved = process.env.CREDENTIALS_DIRECTORY, dir = mkdtempSync(join(tmpdir(), "context-reader-"));
  t.after(() => {
    if (saved === undefined) delete process.env.CREDENTIALS_DIRECTORY;
    else process.env.CREDENTIALS_DIRECTORY = saved;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.CREDENTIALS_DIRECTORY = dir;
  const token = randomUUID();
  writeFileSync(join(dir, "infisical-github.json"), JSON.stringify({ clientId: "watch", clientSecret: randomUUID() }));
  const app = { appId: 11, installationId: 22, slug: "context-reader", keyRef: "watch" };
  const source: ContextSource = { organisation: "org", offering: "off", repo, repoId, app, branches: [branch], root: "guides",
    maintainers: ["sam"], readers: ["sam", "pat"], proposers: ["sam"] };
  const cfg = { repos: [], contextSources: { off: source },
    infisical: { url: "https://example.test", projectId: "example", environment: "test",
      references: { github: { watch: { name: "APP_KEY", path: "/watch" } } } },
  } as unknown as Config;
  const state = {
    permissions: { metadata: "read", contents: "read" },
    repos: [{ id: repoId, full_name: repo }],
    grant: { permission: "read", user: { type: "User", login: "Pat", id: 99 } },
    ref: { ref: "refs/heads/" + branch, object: { type: "commit", sha: commit } },
    tree: { sha: tree, truncated: false, tree: [
      { type: "tree", mode: "040000", path: "guides", sha: "1".repeat(40) },
      { type: "tree", mode: "040000", path: "roads", sha: "2".repeat(40) }, blob(Buffer.from(text)),
    ] },
    bytes: Buffer.from(text),
  };
  const calls: string[] = [], routes = new Map<string, () => Response>();
  const fetcher = (async (url: string, init: RequestInit) => {
    const { origin, pathname, search } = new URL(url);
    const verb = init.method ?? "GET";
    calls.push(verb + " " + pathname + search);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal);
    if (origin === "https://example.test") {
      if (pathname.endsWith("/login")) return Response.json({ accessToken: randomUUID() });
      assert.equal(pathname, "/api/v4/secrets/APP_KEY");
      assert.equal(new URLSearchParams(search).get("secretPath"), "/watch");
      return Response.json({ secret: { secretKey: "APP_KEY", secretValue: key } });
    }
    assert.equal(origin, "https://api.github.com");
    const permissions = state.permissions, repository_selection = "selected";
    if (pathname === prefix + "/installation") return Response.json({
      id: 22, app_id: 11, app_slug: app.slug, account: { login: "sample" }, permissions, repository_selection,
    });
    if (pathname === "/app/installations/22/access_tokens") {
      assert.deepEqual(JSON.parse(String(init.body)), { repositories: ["notebook"], permissions: { contents: "read" } });
      return Response.json({ token, expires_at: new Date(Date.now() + 3600000), permissions, repository_selection });
    }
    const headers = new Headers(init.headers);
    assert.equal(headers.get("Authorization"), "Bearer " + token);
    if (pathname === "/installation/token" && verb === "DELETE") return new Response(null, { status: 204 });
    assert.equal(verb, "GET");
    if (pathname === "/users/context-reader%5Bbot%5D") return Response.json({ id: 13, type: "Bot", login: "context-reader[bot]" });
    if (pathname === "/installation/repositories") return Response.json({ total_count: state.repos.length, repositories: state.repos });
    const path = pathname.slice(prefix.length) + search;
    if (routes.has(path)) return routes.get(path)!();
    if (path === "/collaborators/pat/permission") return Response.json(state.grant);
    if (path === ref) return Response.json(state.ref);
    if (path === "/git/commits/" + commit) return Response.json({ sha: commit, tree: { sha: tree } });
    const [top, folder, ...files] = state.tree.tree;
    if (path === "/git/trees/" + tree) return Response.json({ ...state.tree, tree: [top] });
    if (path === "/git/trees/" + top.sha) return Response.json({ sha: top.sha, truncated: false, tree: [folder] });
    if (path === "/git/trees/" + folder.sha) return Response.json({ sha: folder.sha, truncated: false, tree: files });
    if (path.startsWith("/git/blobs/")) {
      assert.equal(headers.get("Accept"), "application/vnd.github.raw+json");
      return new Response(state.bytes);
    }
    throw Error("Unexpected call");
  }) as typeof fetch;
  const reader = githubWatchReader(cfg, fetcher);
  return { cfg, source, state, calls, routes, reader,
    permission: () => reader.permission(source, "pat"),
    observe: (where = target) => reader.observe(source, where),
    document: (path = file, at = commit) => reader.document(source, target, at, path) };
}

test("#173 context-only App checks the person's repository access independently and never publishes", async t => {
  const { cfg, state, permission, observe, document, calls } = fixture(t);
  assert.equal(await permission(), "read");
  state.grant.permission = "admin";
  assert.equal(await permission(), "write");
  state.grant.user.login = "another";
  assert.equal(await permission(), "denied");
  state.grant.user.login = "pat";
  state.grant.permission = "none";
  assert.equal(await permission(), "denied");
  assert.deepEqual(await observe(), { status: "ok", commit });
  cfg.repos.push(repo);
  assert.deepEqual(await observe(), { status: "ok", commit });
  state.ref.object.sha = "b".repeat(40);
  assert.equal(await document(), text);
  assert.equal(calls.filter(c => c.endsWith(ref)).length, 4);
  assert.ok(calls.includes("GET " + prefix + "/git/blobs/" + blobOf(Buffer.from(text))));
  assert.equal(calls.filter(c => c === "DELETE /installation/token").length, 7);
  assert.ok(calls.every(c => c.startsWith("GET ") || c === "DELETE /installation/token" ||
    c === "POST /app/installations/22/access_tokens" || c === "POST /api/v1/auth/universal-auth/login"));
  assert.deepEqual(cfg.repos, [repo]);
});

test("#173 refuse unrelated credentials, broadened service grants and reused repository names", async t => {
  const { cfg, source, state, permission, observe, calls, reader } = fixture(t);
  assert.equal(await reader.permission(source, "operator"), "denied");
  assert.deepEqual(await reader.observe({ ...source, repoId: 777 }, target), { status: "failed" });
  cfg.githubApps = { sample: source.app };
  assert.deepEqual(await observe(), { status: "failed" });
  delete cfg.githubApps;
  cfg.policySources = { dedicated: { repo, repoId, app: source.app } } as Config["policySources"];
  assert.deepEqual(await observe(), { status: "failed" });
  assert.equal(calls.length, 0);
  delete cfg.policySources;
  state.permissions.contents = "write";
  assert.deepEqual(await observe(), { status: "failed" });
  assert.ok(!calls.some(c => c.endsWith("/access_tokens")));
  state.permissions.contents = "read";
  state.repos[0].id++;
  assert.equal(await permission(), "denied");
  state.repos = [{ id: repoId, full_name: "other/notebook" }];
  assert.deepEqual(await observe(), { status: "revoked" });
  state.repos.push({ id: repoId, full_name: repo });
  assert.deepEqual(await observe(), { status: "revoked" });
  assert.ok(!calls.some(c => c.endsWith(ref)));
});

test("#173 distinguish interrupted reads, removed roots and revoked source grants", async t => {
  const { state, observe, routes } = fixture(t);
  state.ref.ref = "refs/pull/2/head";
  assert.deepEqual(await observe(), { status: "failed" });
  state.ref.ref = "refs/heads/" + branch;
  let count = 0;
  routes.set(ref, () => Response.json({ ...state.ref, object: {
    type: "commit", sha: count++ ? "b".repeat(40) : commit,
  } }));
  assert.deepEqual(await observe(), { status: "failed" });
  routes.delete(ref);
  state.tree.truncated = true;
  assert.deepEqual(await observe(), { status: "failed" });
  state.tree.truncated = false;
  state.tree.tree.splice(1, 1);
  assert.deepEqual(await observe(), { status: "missing" });
  routes.set(ref, () => new Response(null, { status: 403 }));
  assert.deepEqual(await observe(), { status: "revoked" });
  routes.set(ref, () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
  assert.deepEqual(await observe(), { status: "failed" });
  routes.set(ref, () => new Response(null, { status: 503 }));
  assert.deepEqual(await observe(), { status: "failed" });
  routes.set(ref, () => Response.redirect("https://example.invalid/"));
  assert.deepEqual(await observe(), { status: "failed" });
  routes.set(ref, () => new Response(JSON.stringify(state.ref).padEnd(512 * 1024 + 1)));
  assert.deepEqual(await observe(), { status: "failed" });
  routes.set(ref, () => { throw Error("private response"); });
  assert.deepEqual(await observe(), { status: "failed" });
});

test("#173 read only an in-root regular Markdown blob at the exact observed commit", async t => {
  const { observe, calls, document, state } = fixture(t);
  assert.deepEqual(await observe({ ...target, root: "guides-sibling" }), { status: "failed" });
  assert.deepEqual(await observe({ ...target, branch: "unmerged" }), { status: "failed" });
  for (const path of ["", "README.txt", "../outside.md", "path/../../README.md", "x\\etc.md", "/absolute.md", ".git/HEAD.md"])
    assert.equal(await document(path), undefined);
  assert.equal(await document(file, "HEAD"), undefined);
  assert.equal(calls.length, 0);
  const [ancestor, folder, item] = state.tree.tree;
  ancestor.mode = "120000";
  assert.equal(await document(), undefined);
  ancestor.mode = "040000";
  folder.type = "commit";
  assert.equal(await document(), undefined);
  folder.type = "tree";
  item.mode = "120000";
  assert.equal(await document(), undefined);
  item.mode = "100644";
  state.tree.tree.push(item);
  assert.equal(await document(), undefined);
  assert.ok(!calls.some(c => c.includes("/git/blobs/")));
  state.tree.tree.pop();
  state.bytes = Buffer.alloc(Buffer.byteLength(text), 97);
  assert.equal(await document(), undefined);
  for (const invalid of [Buffer.from([255]), Buffer.from("a\0b"), Buffer.alloc(256 * 1024 + 1, 97)]) {
    state.bytes = invalid;
    state.tree.tree[2] = blob(invalid);
    assert.equal(await document(), undefined);
  }
});

test("#135 batch discovery stays below the pinned directory and uses a single read grant", async t => {
  const { source, reader, calls, routes, state } = fixture(t);
  const rootId = state.tree.tree[1].sha;
  const nested = "decisions/" + file;
  const item = blob(Buffer.from(text));
  const subtree = {
    sha: rootId, truncated: false, tree: [
      { path: "decisions", mode: "040000", type: "tree", sha: "4".repeat(40) },
      { ...item, path: nested },
      { ...item, path: "link.md", mode: "120000" },
      { ...item, path: "../outside.md" },
      { ...item, path: "keys.pem.md" },
      { ...item, path: "README.txt" },
    ],
  };
  routes.set("/git/trees/" + rootId + "?recursive=1", () => Response.json(subtree));
  const changed = "2026-02-02T12:00:00.000Z";
  routes.set("/commits?sha=" + commit + "&path=" + encodeURIComponent(root + "/" + nested) + "&per_page=1",
    () => Response.json([{ commit: { committer: { date: changed } } }]));
  const batch = await reader.list!(source, target, commit);
  assert.deepEqual(batch.paths, [nested]);
  assert.equal(batch.contents?.get(nested), text);
  assert.equal(batch.changes?.get(nested), changed);
  assert.equal(batch.partial, true);
  assert.equal(calls.filter(c => c.includes("/git/blobs/")).length, 1);
  assert.equal(calls.filter(c => c === "DELETE /installation/token").length, 1);
  assert.ok(calls.every(c => !c.includes("ref/heads") && !c.includes("outside.md")));
  subtree.tree.push({ ...item, path: "README.md" });
  assert.deepEqual((await reader.list!(source, target, commit, 1)).paths, ["README.md"]);
  subtree.truncated = true;
  await assert.rejects(reader.list!(source, target, commit));
  subtree.truncated = false;
  subtree.tree[0].mode = "120000";
  await assert.rejects(reader.list!(source, target, commit));
  await assert.rejects(reader.list!(source, { ...target, root: "" }, commit));
  await assert.rejects(reader.list!(source, target, "HEAD"));
});

test("#135 file discovery at a repository root rejects replaced blob contents", async t => {
  const { source, reader, routes, state } = fixture(t);
  routes.set("/git/trees/" + tree + "?recursive=1", () =>
    Response.json({ sha: tree, truncated: false, tree: [blob(Buffer.from(text))] }));
  state.bytes = Buffer.alloc(Buffer.byteLength(text), 65);
  delete source.root;
  const batch = await reader.list!(source, { branch, root: "" }, commit);
  assert.equal(batch.contents?.size, 0);
  assert.equal(batch.partial, true);
});
