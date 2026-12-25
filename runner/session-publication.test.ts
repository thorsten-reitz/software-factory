// #112 through the real admin handler, session store, renderer and GitHub checks. No external calls.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { adminSecret, csrfToken, createHandler } from "../admin/main.ts";
import { sourceRepository, withDestination } from "../admin/export-access.ts";
import { confirm, receipt, record } from "../admin/export-history.ts";
import type { exportGitHub } from "../admin/session-export.ts";
import { type Config } from "./config.ts";
import { SessionStore } from "./sessions.ts";

const src = "software/evaluator", other = "software/gateway", docs = "engineering/context";
const domain = "https://admin.test", tip = "a".repeat(40), tree = "b".repeat(40), commit = "c".repeat(40);
const bot = { login: "docs[bot]", email: "1+docs[bot]@users.noreply.github.com" };

function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-publish-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = {
    dataDir, repos: [src, other], admin: { users: ["alice", "bob", "viewer"], domain: "admin.test", oauthClientId: "c" },
    allowedUsers: ["alice", "bob"], githubApps: { software: { installationId: 1 }, engineering: { installationId: 2 } },
    sessionExports: {
      [src]: { enabled: true, destinations: ["shared", "here"], evidence: true, prompts: true },
      [other]: { enabled: true, destinations: ["shared"] },
    },
    sessionExportDestinations: {
      shared: { repo: docs, path: "guides/sessions/{repo}", prompts: true }, here: { repo: src },
    },
  } as Config;
  const store = new SessionStore(dataDir);
  const state = { denied: false, offline: false, changed: false, strictError: false, publicSource: false, publicTarget: false,
    duringRead: () => {}, logins: new Set(["alice"]) };
  const refs = new Map<string, string>();
  const writes: { repo: string; path: string; body: any }[] = [];
  const deps = {
    issue: async (_: unknown, repo: string) => ({ ...bot, expires: Date.now() + 600000, token: "PRIVATE_" + repo }),
    fetcher: (async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname === "/installation/token") return new Response(null, { status: 204 });
      const [, repo, path] = /^\/repos\/([^/]+\/[^/]+)(.*)$/.exec(pathname)!;
      assert.equal(new Headers(init.headers).get("Authorization"), "Bearer PRIVATE_" + repo);
      if (!path) {
        const pub = repo === docs ? state.publicTarget : state.publicSource;
        return Response.json({ id: [src, other, docs].indexOf(repo) + 1, full_name: repo, default_branch: state.changed ? "dev" : "main",
          visibility: pub ? "public" : "private", private: !pub, disabled: false, archived: false });
      }
      if (path.startsWith("/collaborators/")) {
        if (state.offline) return Response.json({ message: "PRIVATE_ERROR" }, { status: 503 });
        const login = path.split("/")[2];
        return Response.json({ user: { login, type: "User", id: login === "alice" ? 17 : 18 },
          permission: !state.denied && state.logins.has(login) ? "write" : "read" });
      }
      if (init.method === "POST") {
        const body = JSON.parse(String(init.body));
        writes.push({ repo, path, body });
        if (path === "/git/trees") return Response.json({ sha: "f".repeat(40) });
        if (path === "/git/commits") return Response.json({ sha: commit });
        if (path === "/git/refs") { refs.set(repo + "/" + body.ref, body.sha); return Response.json({}); }
        assert.equal(path, "/pulls");
        const r = { full_name: repo };
        return Response.json({ user: { login: bot.login, type: "Bot" }, head: { repo: r, ref: body.head, sha: commit },
          base: { repo: r, ref: body.base }, number: writes.length });
      }
      if (path === "/pulls") return Response.json([]);
      if (path.startsWith("/git/ref/")) {
        const ref = path.replace("/git/ref/", "refs/");
        const sha = ref === "refs/heads/main" ? tip : refs.get(repo + "/" + ref);
        return sha ? Response.json({ ref, object: { sha, type: "commit" } }) : new Response(null, { status: 404 });
      }
      if (path === "/git/commits/" + tip) return Response.json({ sha: tip, tree: { sha: tree } });
      assert.equal(path, "/git/trees/" + tree);
      state.duringRead();
      return Response.json({ sha: tree, tree: [], truncated: false });
    }) as typeof fetch,
  };
  const github: typeof exportGitHub = {
    sourceRepository: (c, r) => sourceRepository(c, r, deps),
    withDestination: (c, r, l, w, use) => withDestination(c, r, l, w, use, deps),
  };
  const handler = () => createHandler(strict => {
    if (strict && state.strictError) throw Error("PRIVATE_CONFIG");
    return cfg;
  }, github);
  function session(repo = src, task = "# New report\n\nBuild the report.") {
    const { sessionId } = store.create({ repo, issue: 7, role: "builder", phase: "build", originalMode: "new",
      driver: "claude-code", model: "opus", effort: "high" }, task);
    const at = new Date().toISOString();
    store.recordAttempt(sessionId, { schemaVersion: 1, sessionId, attempt: "one", outcome: "running",
      startedAt: at, cliVersion: "1", imageDigest: "sha256:" + tip + "a".repeat(24) }, "Approved build instructions");
    store.finishAttempt(sessionId, "one", "completed", at);
    store.update(sessionId, { status: "completed", pendingBackup: true, preserve: true });
    const get = async (login = "alice") => (await (await handler()(new Request(domain + "/api/sessions?repo=" + repo + "&issue=7",
      { headers: { "x-forwarded-user": login } }))).json()).sessions;
    async function post(action: string, changes = {}, login = "alice", csrf = true) {
      const selection = { destination: "shared", prompts: false, evidence: false, description: "Describe this report" };
      const body = { sessionId, repo, issue: 7, action, ...(action === "options" ? {} : selection), ...changes };
      const res = await handler()(new Request(domain + "/api/session-export", { method: "POST", headers: {
        "x-forwarded-user": login, origin: domain, "x-csrf-token": csrf ? csrfToken(adminSecret(cfg), login) : "invalid",
      }, body: JSON.stringify(body) }));
      assert.equal(res.headers.get("cache-control"), "no-store");
      const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : {};
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE_|TOKEN_/);
      return { status: res.status, ...data };
    }
    return { post, get, sessionId };
  }
  return { writes, cfg, state, store, session };
}

test("#112 publish the reviewed bytes via PR in the same repo and a shared cross-owner destination", async t => {
  const { session, store, writes, cfg } = fixture(t);
  const a = session(), b = session(other);
  const original = store.load(a.sessionId);
  assert.deepEqual((await a.post("options")).destinations.map((d: any) => [d.name, d.prompts, d.evidence]),
    [["shared", true, false], ["here", false, false]]);
  assert.equal((await b.post("options")).destinations[0].prompts, false);
  const publish = async (f: typeof a, destination: string, repo: string, prefix: string) => {
    const count = writes.length, choices = { destination, prompts: f === a && destination === "shared" };
    const result = await f.post("preview", choices);
    assert.equal(result.status, 200);
    assert.ok(result.preview.path.startsWith(prefix));
    assert.equal(result.preview.overview, result.files.find((x: any) => x.path.endsWith("/README.md")).content);
    assert.equal(writes.length, count);
    const input = { ...choices, token: result.token };
    const done = await f.post("publish", input);
    assert.equal(done.url, "https://github.com/" + repo + "/pull/" + (count + 4));
    assert.deepEqual(writes.slice(count).map(w => w.path), ["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
    assert.ok(writes.slice(count).every(w => w.repo === repo));
    assert.deepEqual(writes[count].body.tree.map(({ path, content }: any) => ({ path, content })), result.files);
    assert.equal(writes[count + 2].body.ref, "refs/heads/factory/export-" + f.sessionId);
    assert.equal(writes[count + 3].body.base, "main");
    assert.match(writes[count + 3].body.body, /Describe this report/);
    assert.equal((await f.post("publish", input)).url, done.url); // Fresh handler and persisted receipt.
    assert.equal(writes.length, count + 4);
  };
  await publish(a, "shared", docs, "guides/sessions/evaluator/");
  await publish(b, "shared", docs, "guides/sessions/gateway/");
  await publish(a, "here", src, "sessions/evaluator/");
  assert.deepEqual(store.load(a.sessionId), original);
  assert.equal((await a.get())[0].exports.length, 2);
  assert.equal((await a.get("bob"))[0].exports.length, 0);
  const receipts = join(cfg.dataDir, "admin", "session-exports");
  const log = readdirSync(receipts).map(n => JSON.parse(readFileSync(join(receipts, n), "utf8")));
  assert.equal(log.length, 3);
  assert.ok(log.every(r => r.operator === "alice" && r.digest.startsWith("sha256:") && r.url.includes("/pull/") && r.at));
});

test("#112 the server checks both source trust and personal destination permission on every request", async t => {
  const { state, session, writes } = fixture(t);
  const { post } = session();
  assert.equal((await post("options", {}, "viewer")).status, 403);
  assert.equal((await post("options", {}, "")).status, 403);
  assert.equal((await post("options", {}, "alice", false)).status, 403);
  assert.deepEqual((await post("options", {}, "bob")).destinations, []);
  assert.equal((await post("preview", {}, "bob")).status, 409);
  const { token } = await post("preview");
  assert.ok(token);
  assert.equal((await post("publish", { token }, "bob")).status, 409);
  state.logins.add("bob");
  assert.equal((await post("publish", { token }, "bob")).status, 409);
  state.offline = true;
  assert.deepEqual((await post("options")).destinations, []);
  assert.equal((await post("publish", { token })).status, 409);
  state.offline = false;
  state.denied = true;
  assert.equal((await post("publish", { token })).status, 409);
  state.denied = false;
  state.duringRead = () => { state.denied = true; };
  assert.equal((await post("publish", { token })).status, 409);
  assert.deepEqual(writes, []);
});

test("#112 forged destinations, unsafe content, branch overrides and disclosure beyond policy never write", async t => {
  const { cfg, state, session, writes } = fixture(t);
  const { post } = session();
  const { token } = await post("preview");
  assert.ok(token);
  for (const change of [{ destination: "unknown" }, { destination: "here" }, { destination: "__proto__" }, { branch: "main" },
    { path: "README.md" }, { login: "alice" }, { token: "" }, { token: token + "1" }, { files: [] }, { description: "Edited" },
    { prompts: true }, { evidence: true }, { repo: other }, { issue: 6 }, { prompts: "true" }]) {
    assert.equal((await post("publish", { token, ...change })).status, 409);
  }
  const sensitive = session(src, "# A report\n\nPRIVATE_CHECK");
  assert.equal((await sensitive.post("preview")).status, 409);
  assert.equal((await post("preview", { description: "password=PRIVATE_VALUE" })).status, 409);
  assert.equal((await post("preview", { evidence: true })).status, 409);
  const d = cfg.sessionExportDestinations!.shared;
  for (const change of [{ path: "../{repo}" }, { path: ".github/workflows/{repo}" }, { branch: "main" },
    { direct: true }, { repo: "https://other.invalid" }]) {
    cfg.sessionExportDestinations!.shared = { ...d, ...change };
    assert.equal((await post("preview")).status, 409);
  }
  cfg.sessionExportDestinations!.shared = d;
  state.publicTarget = true;
  assert.equal((await post("preview")).status, 409);
  assert.deepEqual((await post("options")).destinations.map((d: any) => d.name), ["here"]);
  assert.equal((await post("publish", { token })).status, 409);
  state.publicSource = true;
  assert.equal((await post("preview")).target.visibility, "public");
  assert.equal((await post("publish", { token })).status, 409);
  assert.deepEqual(writes, []);
});

test("#112 changing a reviewed input, permissions or configuration invalidates confirmation", async t => {
  const { cfg, state, session, store, writes } = fixture(t);
  const { post, sessionId } = session();
  const { token } = await post("preview");
  const refuse = async () => assert.equal((await post("publish", { token })).status, 409);
  state.changed = true;
  await refuse();
  state.changed = false;
  state.strictError = true;
  assert.equal((await post("publish", { token })).status, 503);
  state.strictError = false;
  const target = cfg.sessionExportDestinations!.shared;
  target.path = "other/{repo}";
  await refuse();
  target.path = "guides/sessions/{repo}";
  cfg.sessionExports![src].enabled = false;
  await refuse();
  cfg.sessionExports![src].enabled = true;
  target.prompts = false;
  await refuse();
  target.prompts = true;
  state.duringRead = () => { cfg.allowedUsers = []; };
  await refuse();
  cfg.allowedUsers = ["alice"];
  state.duringRead = () => { cfg.sessionExports![src].destinations = []; };
  await refuse();
  cfg.sessionExports![src].destinations = ["shared"];
  state.duringRead = () => { writeFileSync(join(store.path(sessionId), "decisions.md"), "# Decisions\nUse another API."); };
  await refuse();
  await refuse();
  assert.deepEqual(writes, []);
});

test("#112 a lost PR response keeps the original requester when a second operator reconciles it", async t => {
  const { session, cfg, state } = fixture(t);
  const { sessionId, get } = session();
  adminSecret(cfg);
  const pending = { sessionId, source: src, repo: docs, repositoryId: 3, path: "sessions/evaluator/7-test/build-" + sessionId,
    digest: "sha256:" + "1".repeat(64), operator: "alice", at: "2026-12-01T13:00:00.000Z" };
  record(cfg, pending);
  assert.deepEqual((await get())[0].exports, []);
  state.logins.add("bob");
  const url = "https://github.com/" + docs + "/pull/85";
  confirm(cfg, { ...pending, operator: "bob" }, url, true);
  assert.equal(receipt(cfg, src, sessionId, docs)?.reconciledBy, "bob");
  assert.deepEqual((await get("bob"))[0].exports, [{ operator: "alice", at: pending.at, url, repo: docs }]);
});
