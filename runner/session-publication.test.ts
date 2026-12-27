// #112 through the real admin handler, session store, renderer and GitHub checks. No external calls.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { adminSecret, csrfToken, createHandler } from "../admin/main.ts";
import { sourceRepository, withDestination } from "../admin/export-access.ts";
import { confirm, receipt, record } from "../admin/export-history.ts";
import type { exportGitHub } from "../admin/session-export.ts";
import { archiveSession } from "./archive-capture.ts";
import { blobOf } from "./archive-files.ts";
import { restoreSession } from "./archive-restore.ts";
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
    duringRead: () => {}, onBase: () => {}, afterWrite: () => {},
    logins: new Set(["alice"]), refuseWrite: "", base: tip, targetId: 3 };
  const refs = new Map<string, string>();
  const writes: { repo: string; path: string; body: any }[] = [];
  const pulls: any[] = [], folders = new Map([["f".repeat(40), ""]]);
  const posted = (repo: string, path: string) => writes.findLast(w => w.repo === repo && w.path === path)?.body;
  // Read back the files of the last proposed tree, one folder at a time or all below it.
  function listing(repo: string, prefix: string, recursive: boolean) {
    const found = new Map<string, object>();
    for (const file of posted(repo, "/git/trees").tree) {
      if (!file.path.startsWith(prefix)) continue;
      const parts = file.path.slice(prefix.length).split("/");
      for (let n = 1; n <= (recursive ? parts.length : 1); n++) {
        const path = parts.slice(0, n).join("/"), sha = createHash("sha1").update(prefix + path).digest("hex");
        if (n < parts.length) folders.set(sha, prefix + path + "/");
        found.set(path, n < parts.length ? { path, mode: "040000", sha } : { path, mode: "100644", sha: blobOf(Buffer.from(file.content)) });
      }
    }
    return [...found.values()];
  }
  const deps = {
    issue: async (_: unknown, repo: string) => ({ ...bot, expires: Date.now() + 600000, token: "PRIVATE_" + repo }),
    fetcher: (async (url: string, init: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/installation/token") return new Response(null, { status: 204 });
      const [, repo, path] = /^\/repos\/([^/]+\/[^/]+)(.*)$/.exec(pathname)!;
      assert.equal(new Headers(init.headers).get("Authorization"), "Bearer PRIVATE_" + repo);
      if (!path) {
        const pub = repo === docs ? state.publicTarget : state.publicSource;
        return Response.json({ id: repo === docs ? state.targetId : [src, other].indexOf(repo) + 1, full_name: repo,
          default_branch: state.changed ? "dev" : "main",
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
        if (path === state.refuseWrite) return Response.json({ message: "PRIVATE_ERROR" }, { status: 422 });
        writes.push({ repo, path, body });
        state.afterWrite();
        if (path === "/git/trees") return Response.json({ sha: "f".repeat(40) });
        if (path === "/git/commits") return Response.json({ sha: commit });
        if (path === "/git/refs") { refs.set(repo + "/" + body.ref, body.sha); return Response.json({}); }
        assert.equal(path, "/pulls");
        const r = { full_name: repo };
        pulls.push({ user: { login: bot.login, type: "Bot" }, head: { repo: r, ref: body.head, sha: commit },
          base: { repo: r, ref: body.base }, number: writes.length });
        return Response.json(pulls.at(-1));
      }
      if (path === "/pulls") return Response.json(pulls.filter(p => p.base.repo.full_name === repo &&
        repo.split("/")[0] + ":" + p.head.ref === searchParams.get("head")));
      if (path.startsWith("/git/ref/")) {
        const ref = path.replace("/git/ref/", "refs/");
        if (ref === "refs/heads/main") state.onBase();
        const sha = ref === "refs/heads/main" ? state.base : refs.get(repo + "/" + ref);
        return sha ? Response.json({ ref, object: { sha, type: "commit" } }) : new Response(null, { status: 404 });
      }
      if (path === "/git/commits/" + tip) return Response.json({ sha: tip, tree: { sha: tree } });
      if (path === "/git/commits/" + commit) {
        const c = posted(repo, "/git/commits");
        return Response.json({ ...c, sha: commit, tree: { sha: c.tree }, parents: [{ sha: tip }] });
      }
      const folder = folders.get(path.split("/").at(-1)!);
      if (folder !== undefined) return Response.json({ sha: path.split("/").at(-1), truncated: false,
        tree: listing(repo, folder, searchParams.has("recursive")) });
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
        "x-forwarded-user": login, origin: "https://" + cfg.admin!.domain, "x-csrf-token": csrf ? csrfToken(adminSecret(cfg), login) : "invalid",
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

test("#112 the host logs every publication and the real reason for a refusal. The browser and the log stay free of secrets", async t => {
  const { cfg, state, session, store, writes } = fixture(t);
  const { post, sessionId } = session();
  const printed = t.mock.method(console, "log", () => {});
  const entries = () => {
    const lines = printed.mock.calls.map(c => JSON.parse(String(c.arguments[0])));
    printed.mock.resetCalls();
    assert.doesNotMatch(JSON.stringify(lines), /PRIVATE_|TOKEN_/);
    for (const l of lines) assert.deepEqual([l.event, l.login, l.action, l.repo, l.issue, l.session],
      ["admin:action", "alice", "session-export", src, 7, sessionId]);
    return lines.map(l => [l.step, l.destination, l.result, l.reason ?? l.pr]);
  };
  const general = "Cannot verify export access. Check GitHub permissions and configuration.";

  state.denied = true;
  assert.deepEqual((await post("options")).destinations, []);
  const denied = "Unable to verify GitHub export access: alice has no write access to the destination";
  assert.deepEqual(entries(), [["options", "shared", "hidden", denied], ["options", "here", "hidden", denied]]);
  state.denied = false;
  state.publicTarget = true;
  await post("options");
  assert.deepEqual(entries(), [["options", "shared", "hidden", general + " · a private source must not go to a public repository"]]);
  state.publicTarget = false;

  const { engineering } = cfg.githubApps!;
  delete cfg.githubApps!.engineering;
  assert.equal((await post("preview")).error, general);
  assert.deepEqual(entries(), [["preview", "shared", "failed", general + " · no GitHub App for the owner of " + docs]]);
  cfg.githubApps!.engineering = engineering;

  const facts = join(store.path(sessionId), "attempts/one/facts.json");
  writeFileSync(facts, "{PRIVATE_BROKEN");
  await post("preview");
  assert.match(entries()[0][3], /^Session unavailable.* · unreadable JSON$/);
  rmSync(facts);

  const { token } = await post("preview");
  assert.deepEqual(entries(), []);
  state.refuseWrite = "/git/refs";
  assert.doesNotMatch((await post("publish", { token })).error, /422|refs/);
  assert.deepEqual(entries(), [["publish", "shared", "failed", "GitHub export: HTTP 422 at POST " + docs + "/git/refs"]]);
  state.refuseWrite = "";
  const { url } = await post("publish", { token });
  assert.ok(url);
  assert.deepEqual(entries(), [["publish", "shared", "published", url]]);

  await post("publish", { token, description: "Edited" });
  assert.match(entries()[0][3], /expired or changed.* · content, selection, access or configuration changed since the preview$/);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60_000 });
  const count = writes.length;
  await post("publish", { token });
  assert.match(entries()[0][3], /preview older than 15 minutes$/);
  assert.equal(writes.length, count);
});

test("#112 a quarantined session offers no export", async t => {
  const { session, store } = fixture(t);
  const { get, post, sessionId } = session();
  assert.equal((await get())[0].canExport, true);
  store.markQuarantined(sessionId, "Suspicious content");
  assert.equal((await get())[0].canExport, undefined);
  assert.equal((await post("options")).status, 409);
  store.releaseQuarantine(sessionId);
  assert.equal((await get())[0].canExport, true);
});

test("#112 after a move the restored session finds its pull request without receipts and writes nothing", async t => {
  const { session, store, cfg, state, writes } = fixture(t);
  const { sessionId, post, get } = session(), root = store.path(sessionId);
  writeFileSync(join(root, "attempts/one/report.json"), JSON.stringify({ attempt: "one", phase: "build", status: "review", summary: "Built the report." }));
  writeFileSync(join(root, "attempts/one/facts.json"), JSON.stringify({ pr: "https://github.com/" + src + "/pull/8" }));
  writeFileSync(join(root, "decisions.md"), "# Decisions\nKeep the API.");
  const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 }), ed = generateKeyPairSync("ed25519");
  const pem = (key: any, type: "spki" | "pkcs8") => Buffer.from(key.export({ format: "pem", type }));
  cfg.archives = { [src]: { mode: "history" } } as Config["archives"];
  const archive = archiveSession(cfg, sessionId, { recipient: pem(rsa.publicKey, "spki"), signing: pem(ed.privateKey, "pkcs8") });
  const dataDir = mkdtempSync(join(tmpdir(), "sf-moved-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  mkdirSync(join(dataDir, "sessions"));
  restoreSession(archive, { identity: pem(rsa.privateKey, "pkcs8"), verifier: pem(ed.publicKey, "spki") }, { sessionId, repo: src },
    cfg.dataDir, { staging: join(dataDir, "sessions", sessionId), historyOnly: true });
  const selection = { prompts: true }, before = await post("preview", selection);
  assert.match(before.preview.overview, /Built the report/);
  const { url } = await post("publish", { ...selection, token: before.token });
  assert.match(url, /\/pull\/4$/);

  Object.assign(cfg, { dataDir, admin: { ...cfg.admin, domain: "admin.moved.test" } });
  state.logins.add("bob");
  assert.deepEqual((await get("bob"))[0].exports, []);
  assert.equal((await post("publish", { ...selection, token: before.token }, "bob")).status, 409); // The old host's confirmation
  const after = await post("preview", selection, "bob");
  assert.deepEqual([after.preview, after.files], [before.preview, before.files]);
  assert.equal((await post("publish", { ...selection, token: after.token }, "bob")).url, url);
  assert.equal(writes.length, 4);
  assert.deepEqual((await get("bob"))[0].exports.map((e: any) => [e.url, e.operator]), [[url, "bob"]]);
  const other = await post("preview", {}, "bob");
  assert.match((await post("publish", { token: other.token }, "bob")).error, /different export already exists/);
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

test("#180 the reviewed revision, full target audience and both policy scopes bind a legacy PR export", async t => {
  const { cfg, state, session, writes } = fixture(t);
  const { get, post } = session();
  cfg.securityProfiles = { mode: "off" };
  const { target, token } = await post("preview");
  assert.equal(target.revision, tip);
  state.base = "d".repeat(40);
  assert.equal((await post("publish", { token })).status, 409);
  state.base = tip;
  cfg.securityProfiles.requiredSources = { engineering: "mandatory" };
  assert.deepEqual((await post("options")).destinations.map((d: any) => d.name), ["here"]);
  assert.equal((await post("publish", { token })).status, 409);
  cfg.securityProfiles.requiredSources = { software: "mandatory" };
  assert.equal((await get())[0].canExport, undefined);
  assert.equal((await post("publish", { token })).status, 409);
  cfg.securityProfiles = { mode: "off" };
  state.duringRead = () => { state.publicTarget = true; };
  assert.equal((await post("publish", { token })).status, 409);
  state.publicTarget = false;
  state.onBase = () => { cfg.allowedUsers = []; };
  const preview = await post("preview");
  assert.equal(preview.status, 409);
  assert.equal(preview.files, undefined);
  assert.deepEqual(writes, []); // no proposed tree, commit, branch or PR
});

test("#180 every later export step rechecks access, target, session, files and confirmation lifetime", async t => {
  t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const count of [1, 2, 3]) {
    for (const change of ["source", "origin", "installation", "permission", "identity", "visibility", "path", "files", "policy", "expiry"]) {
      const { cfg, state, session, store, writes } = fixture(t);
      cfg.language = "en";
      const { sessionId, post } = session();
      const { token } = await post("preview");
      assert.ok(token);
      state.afterWrite = () => {
        if (writes.length !== count) return;
        if (change === "source") cfg.allowedUsers = [];
        if (change === "origin") state.publicSource = true;
        if (change === "installation") cfg.githubApps!.software.installationId++;
        if (change === "permission") state.denied = true;
        if (change === "identity") state.targetId++;
        if (change === "visibility") state.publicTarget = true;
        if (change === "path") cfg.sessionExportDestinations!.shared.path = "changed/{repo}";
        if (change === "files") writeFileSync(join(store.path(sessionId), "decisions.md"), "# Decisions\nUpdated.");
        if (change === "policy") cfg.securityProfiles = { mode: "managed" };
        if (change === "expiry") t.mock.timers.tick(15 * 60_000);
      };
      const result = await post("publish", { token });
      assert.equal(result.status, 409, change);
      assert.match(result.error, /Files may already be visible/);
      assert.equal(writes.length, count, change);
      assert.equal(receipt(cfg, src, sessionId, docs)?.url, undefined);
    }
  }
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
