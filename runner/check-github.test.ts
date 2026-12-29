import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test, type TestContext } from "node:test";
import { readPipeline } from "./artefact-github.ts";
import { pipelineFixture } from "./artefact-github-fixture.ts";
import { withCheckGitHub } from "./check-github.ts";
import { readActionChecks, type CheckGet } from "./check-provider.ts";
import { actionFixture } from "./check-provider-fixture.ts";
import type { Config } from "./config.ts";
import { engineeringFixture } from "./engineering-fixture.ts";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
function fixture(t: TestContext) {
  const f = engineeringFixture(t), change = f.first.context.change;
  const { repo, repoId } = change.origin.issue, { expected, responses, base } = actionFixture(change);
  const app = { appId: 1, installationId: 2, slug: "factory", keyFile: "/unused" };
  const cfg: Config = { ...f.cfg, githubApps: { "off-demo": app } };
  const target = { node_id: repoId, full_name: repo };
  const state = { allowed: true, interruptMint: false, tokens: 0, revoked: 0, paths: [] as string[] };
  const fetcher = (async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    const u = new URL(url), path = u.pathname + u.search;
    assert.equal(u.origin, "https://api.github.com");
    if (path === base + "/installation") return Response.json({
      account: { login: "off-demo" }, id: 2, app_id: 1, app_slug: "factory",
    });
    if (path === "/app/installations/2/access_tokens") {
      assert.equal(init.method, "POST");
      const request = JSON.parse(String(init.body));
      assert.deepEqual(request, { repositories: ["shared"], permissions: {
        actions: "read", checks: "read", contents: "read", issues: "read", pull_requests: "read",
      } });
      state.tokens++;
      if (state.interruptMint) state.allowed = false;
      return Response.json({ permissions: request.permissions, token: "private-" + state.tokens,
        expires_at: new Date(Date.now() + 3600_000).toISOString() }, { status: 201 });
    }
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer private-" + state.tokens);
    if (path === "/installation/token" && init.method === "DELETE") {
      state.revoked++;
      return new Response(null, { status: 204 });
    }
    assert.equal(init.cache, "no-store");
    assert.equal(init.method ?? "GET", "GET");
    if (path === "/users/factory%5Bbot%5D") return Response.json({ id: 3, type: "Bot", login: "factory[bot]" });
    if (path === "/installation/repositories?per_page=2") return Response.json({ total_count: 1, repositories: [target] });
    state.paths.push(path);
    if (!responses.has(path)) throw Error("interrupted");
    const row = responses.get(path);
    return row instanceof Response ? row : Response.json(row);
  }) as typeof fetch;
  const collect = <T>(use: (get: CheckGet) => Promise<T>) =>
    withCheckGitHub(cfg, repo, () => state.allowed, use, repoId, fetcher, () => key);
  return { cfg, state, collect, target, base, responses, read: () => collect(get => readActionChecks(change, expected, get, 3600_000)) };
}

test("#281 the installed transport uses only scoped reads, never logs, response links or a legacy fallback", async t => {
  const { cfg, state, collect, read, target, base } = fixture(t);
  const result = await read();
  assert.equal(result.rows.length, 2);
  assert.ok(!JSON.stringify(result).includes("private-"));
  const seen = [...state.paths];
  const expired = await collect(async get => {
    for (const path of [base + "/actions/jobs/800/logs", base + "/../engine/issues/43", base + "/issues/43?token=1",
        base + "/git/ref/heads/../notes", base + "/git/ref/heads/main?token=1", base + "/compare/main...issue",
        base + "/pulls/44/reviews?per_page=100&page=1&other=1",
        "/repos/off-demo/engine/issues/43", "https://example.org"]) await assert.rejects(get(path));
    return get;
  });
  await assert.rejects(expired(base + "/issues/43"));
  target.node_id = "REPLACED";
  await assert.rejects(read());
  assert.deepEqual(state.paths, seen);
  assert.equal(state.tokens, 3);
  assert.equal(state.revoked, 3);
  cfg.agentExecution!.deployment = "test";
  await assert.rejects(read());
  cfg.agentExecution!.deployment = "production";
  delete cfg.githubApps;
  await assert.rejects(read());
  assert.equal(state.tokens, 3);
});

test("#281 stop reads on revoked grants, configuration changes, redirects and interrupted responses", async t => {
  const { cfg, state, collect, base, responses } = fixture(t);
  const path = base + "/issues/43";
  await assert.rejects(collect(async get => { state.allowed = false; return get(path); }));
  state.allowed = true;
  await assert.rejects(collect(async get => { cfg.agentExecution!.target = "other"; return get(path); }));
  assert.deepEqual(state.paths, []);
  responses.set(path, new Response(null, { status: 302 }));
  await assert.rejects(collect(get => get(path)));
  responses.delete(path);
  await assert.rejects(collect(get => get(path)));
  await assert.rejects(collect(async () => { state.allowed = false; }));
  assert.equal(state.revoked, 5);
  state.allowed = true;
  state.interruptMint = true;
  await assert.rejects(collect(get => get(path)));
  assert.equal(state.revoked, 6, "also release a token minted just before revocation");
});

test("#281 stop consuming oversized responses before decoding or parsing them", async t => {
  const { state, collect, base, responses } = fixture(t);
  const path = base + "/issues/43", chunk = new Uint8Array(1024 * 1024);
  let sent = 0, cancelled = false;
  responses.set(path, new Response(new ReadableStream({
    pull(controller) { if (++sent <= 20) controller.enqueue(chunk); else controller.close(); },
    cancel() { cancelled = true; },
  })));
  await assert.rejects(collect(get => get(path)));
  assert.ok(cancelled);
  assert.equal(state.revoked, 1);
});

test("#284 only the reviewed repository's pipeline and tag metadata are readable", async t => {
  const { collect,base,responses,state,target } = fixture(t);
  const subject = { repo:target.full_name,repoId:target.node_id,commit:"a".repeat(40),branch:"main",
    mergedAt:Date.now()-2000,workflowId:52,path:".github/workflows/build.yml",name:"roads.zip",tag:"v2",target:"roads" };
  const f = pipelineFixture(subject);
  for (const [key,data] of f.responses) responses.set(key,data);
  const result = await collect(get => readPipeline(get,subject));
  assert.deepEqual(result,{ build:f.build,release:f.publication });
  const before = [...state.paths];
  await collect(async get => {
    for (const path of ["/actions/artifacts/23/zip","/actions/runs/1/logs","/releases/assets/812",
        "/releases/tags/../notes","/git/ref/tags/v2?token=1","/releases/2/assets?per_page=100&page=999",
        "/actions/runs/1/artifacts?per_page=100&page=1&more=1"])
      await assert.rejects(get(base + path));
  });
  assert.deepEqual(state.paths,before);
  assert.equal(state.tokens,state.revoked);
});
