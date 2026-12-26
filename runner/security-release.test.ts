import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Config } from "./config.ts";
import { githubReleases, type ReleaseSource } from "./security-release.ts";

const repo = "sample/distribution", tag = "v1.2.0", commit = "1".repeat(40), annotated = "2".repeat(40);
const app = { appId: 11, installationId: 22, slug: "policy-reader", keyRef: "reader" };
const source: ReleaseSource = { repo, repoId: 33, app };
const permissions = { metadata: "read", contents: "read" };
const identity = { id: source.repoId, name: "distribution", full_name: repo, private: true };
const secret = "private-" + randomUUID();
const signingKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const first = signingKey(), second = signingKey();

function fixture(t: TestContext) {
  const previous = process.env.CREDENTIALS_DIRECTORY;
  const dir = mkdtempSync(join(tmpdir(), "policy-credential-"));
  t.after(() => {
    if (previous === undefined) delete process.env.CREDENTIALS_DIRECTORY;
    else process.env.CREDENTIALS_DIRECTORY = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.CREDENTIALS_DIRECTORY = dir;
  writeFileSync(join(dir, "infisical-github.json"), JSON.stringify({ clientId: "reader", clientSecret: secret }));
  const cfg = {
    repos: ["sample/work"],
    githubApps: { sample: { ...app, appId: 101, installationId: 201, slug: "worker", keyRef: "worker" } },
    infisical: { url: "https://infisical.example", projectId: "demo", environment: "test",
      references: { github: { reader: { name: "APP_KEY", path: "/policy" } } } },
  } as Config;
  const state = {
    key: first, revoked: false, installed: { repository_selection: "selected", permissions: { ...permissions } },
    token: { repository_selection: "selected", permissions: { ...permissions } },
    repos: [{ ...identity }], release: { tag_name: tag, target_commitish: "main", draft: false, prerelease: false,
      published_at: "2027-01-01T00:00:00Z", body: "signed record" },
    ref: { type: "commit", sha: commit }, tagName: tag, payload: () => new Response("synthetic"),
  };
  const calls: string[] = [];
  let mints = 0;
  const fetcher = (async (url: string, init: RequestInit) => {
    const u = new URL(url), p = u.pathname;
    const verb = init.method ?? "GET";
    calls.push(verb + " " + p + u.search);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    if (u.origin === "https://infisical.example") {
      if (p.endsWith("/login")) {
        assert.ok(JSON.parse(String(init.body)).clientSecret === secret);
        return Response.json({ accessToken: secret });
      }
      assert.equal(u.searchParams.get("secretPath"), "/policy");
      assert.equal(p, "/api/v4/secrets/APP_KEY");
      return Response.json({ secret: { secretKey: "APP_KEY", secretValue: state.key.privateKey.export({
        format: "pem", type: "pkcs8",
      }) } });
    }
    assert.equal(u.origin, "https://api.github.com");
    const auth = new Headers(init.headers).get("Authorization")!.slice(7);
    if (p.endsWith("/installation") || p.endsWith("/access_tokens")) {
      const [head, body, signature] = auth.split(".");
      assert.ok(verify("RSA-SHA256", Buffer.from(head + "." + body), state.key.publicKey, Buffer.from(signature, "base64url")));
      if (p === "/repos/" + repo + "/installation") return Response.json({
        id: 22, app_id: 11, app_slug: app.slug, account: { login: "sample" }, ...state.installed,
      });
      assert.equal(p, "/app/installations/22/access_tokens");
      assert.deepEqual(JSON.parse(String(init.body)), { repositories: ["distribution"], permissions: { contents: "read" } });
      return Response.json({ token: secret + ++mints, expires_at: new Date(Date.now() + 3600_000).toISOString(), ...state.token });
    }
    assert.ok(auth === secret + mints);
    if (p === "/installation/token" && verb === "DELETE") return new Response(null, { status: 204 });
    assert.equal(verb, "GET");
    if (state.revoked) return Response.json({ message: secret }, { status: 403 });
    if (p === "/users/policy-reader%5Bbot%5D") return Response.json({ id: 44, type: "Bot", login: "policy-reader[bot]" });
    if (p === "/installation/repositories") return Response.json({ repositories: state.repos, total_count: state.repos.length });
    const rest = p.slice(("/repos/" + repo).length);
    if (rest === "/releases/latest" || rest.startsWith("/releases/tags/")) return Response.json(state.release);
    if (rest === "/git/ref/tags/" + tag) return Response.json({ ref: "refs/tags/" + tag, object: state.ref });
    if (rest === "/git/tags/" + annotated) return Response.json({ sha: annotated, tag: state.tagName, object: { type: "commit", sha: commit } });
    if (rest === "/contents/policy.json") {
      assert.equal(u.searchParams.get("ref"), commit);
      assert.equal(new Headers(init.headers).get("Accept"), "application/vnd.github.raw+json");
      return state.payload();
    }
    throw new Error(secret);
  }) as typeof fetch;
  return { calls, cfg, state, read: () => githubReleases(cfg, source, fetcher) };
}

const denied = (promise: Promise<unknown>) => assert.rejects(promise, { message: "Policy release unavailable" });

test("#165 pinned release discovery peels tags, reads only the commit and rotates the dedicated App key", async t => {
  const { calls, read, state } = fixture(t);
  const expected = { tag, commit, body: "signed record" };
  const first = await read();
  assert.deepEqual(await first.release(), expected);
  assert.equal(Buffer.from(await first.payload(commit)).toString(), "synthetic");
  state.ref = { type: "tag", sha: annotated };
  state.key = second;
  assert.deepEqual(await (await read()).release(tag), expected);
  assert.equal(calls.filter(c => c.endsWith("/access_tokens")).length, 2);
  assert(calls.includes("GET /repos/" + repo + "/releases/tags/" + tag));
  assert(calls.includes("GET /repos/" + repo + "/contents/policy.json?ref=" + commit));
  assert(calls.every(c => c.startsWith("GET ") || c === "POST /app/installations/22/access_tokens" ||
    c === "POST /api/v1/auth/universal-auth/login"));
});

test("#165 reject enrolled repositories, shared credentials, broad installations, tokens and wrong private projects", async t => {
  const { calls, cfg, read, state } = fixture(t);
  cfg.repos.push(repo.toUpperCase());
  await denied(read());
  cfg.repos.pop();
  const worker = cfg.githubApps!.sample;
  cfg.githubApps!.sample = app;
  await denied(read());
  cfg.githubApps!.sample = worker;
  assert.equal(calls.length, 0);
  state.installed.repository_selection = "all";
  await denied(read());
  state.installed.repository_selection = "selected";
  state.installed.permissions.contents = "write";
  await denied(read());
  assert(!calls.some(c => c.endsWith("/access_tokens")));
  state.installed.permissions.contents = "read";
  state.token.permissions.contents = "write";
  await denied(read());
  assert(calls.includes("DELETE /installation/token"));
  state.token.permissions.contents = "read";
  for (const repos of [[identity, identity], [{ ...identity, private: false }], [{ ...identity, id: 45 }],
    [{ ...identity, full_name: "other/distribution" }]]) {
    state.repos = repos;
    await denied(read());
  }
  assert(!calls.some(c => c.includes("/releases/")));
  state.revoked = true;
  await denied(read());
});

test("#165 reject drafts, branch selectors, moved or malformed tags and unsafe payload responses", async t => {
  const { calls, read, state } = fixture(t);
  const reader = await read();
  const count = calls.length;
  await denied(reader.release("main"));
  await denied(reader.payload(tag));
  assert.equal(calls.length, count);
  await denied(reader.release("v1.1.0"));
  state.release.draft = true;
  await denied(reader.release());
  state.release.draft = false;
  state.release.prerelease = true;
  await denied(reader.release());
  state.release.prerelease = false;
  state.ref = { type: "tag", sha: annotated };
  state.tagName = "v2.0.0";
  await denied(reader.release());
  state.ref = { type: "commit", sha: "not-a-commit" };
  await denied(reader.release());
  state.payload = () => new Response(new Uint8Array(4 * 1024 * 1024 + 1));
  await denied(reader.payload(commit));
  state.payload = () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" + secret } });
  await denied(reader.payload(commit));
  state.payload = () => { throw new Error(secret); };
  await denied(reader.payload(commit));
  state.revoked = true;
  await denied(reader.payload(commit));
});
