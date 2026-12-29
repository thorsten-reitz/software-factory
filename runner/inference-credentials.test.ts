import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { createHandler } from "../admin/main.ts";
import { credentialHandler } from "./inference-credentials.ts";
import type { InferenceVault } from "./inference-vault.ts";
import { adoptionFixture } from "./security-adoption-fixture.ts";

const origin = "https://factory.example.org";
const marker = "sk-ant-api03-" + "PRIVATE_KEY_MARKER";
const add = { action: "add", requestId: randomUUID(), expected: "new", key: marker };
const version = "a".repeat(64);

function fixture(t: TestContext) {
  const { cfg, revision, draft, publish } = adoptionFixture(t);
  cfg.admin!.inferenceCredentials = true;
  const actors: string[] = [];
  const vault: Pick<InferenceVault, "status" | "manage"> = {
    async status(actor) {
      actors.push(actor);
      return { status: "active", version, secretValue: marker };
    },
    async manage(actor) {
      actors.push(actor);
      return { status: "active", version, result: { requestId: add.requestId, status: "added", key: marker } };
    },
  };
  const service = credentialHandler(() => cfg, vault);
  const admin = createHandler(() => cfg);
  const get = (actor = "contributor", query = "") => service(new Request(origin + "/credentials/" + query,
    { headers: { "x-forwarded-user": actor } }));
  const open = async () => {
    const html = await (await get()).text();
    return html.match(/<meta name="csrf-token" content="([a-f0-9]{64})">/)![1];
  };
  const post = (token: string, body: unknown, path = "manage", actor = "contributor", site = origin) =>
    service(new Request(origin + "/credentials/" + path, {
      method: "POST", body: JSON.stringify(body), headers: {
        "content-type": "application/json", "x-forwarded-user": actor, origin: site, "x-csrf-token": token,
      },
    }));
  const preferences = async (actor: string) => (await admin(new Request(origin + "/workspace/preferences?revision=" + revision,
    { headers: { "x-forwarded-user": actor } }))).json() as Promise<{ token: string; inferenceCredentials?: boolean }>;
  return { cfg, vault, actors, draft, publish, get, open, post, preferences };
}

test("#300 credential service gates both key state and writes independently of Admin", async t => {
  const { cfg, actors, open, get, post, preferences } = fixture(t);
  const token = await open();
  const settings = await preferences("contributor");
  assert.equal(settings.inferenceCredentials, true);
  assert.equal((await preferences("auditor")).inferenceCredentials, undefined);
  assert.match(settings.token, /^[a-f0-9]{64}$/);
  for (const actor of ["", "unknown", "auditor", "operator", "owner,contributor", "a<script>"]) {
    assert.equal((await get(actor)).status, 403);
  }
  for (const path of ["status", "manage"]) {
    const body = path === "status" ? {} : add;
    for (const actor of ["owner", "partial", "auditor", "operator"])
      assert.equal((await post(token, body, path, actor)).status, 403);
    for (const wrong of ["", settings.token]) assert.equal((await post(wrong, body, path)).status, 403);
    assert.equal((await post(token, body, path, "contributor", "https://other.example.org")).status, 403);
    assert.equal((await post(token, body, path + "?path=/shared")).status, 404);
  }
  for (const body of [{ ...add, path: "/shared" }, { ...add, actor: "owner" }, { ...add, project: "other" },
    { ...add, action: "resolve" }, { ...add, key: "sk-ant-oat01-" + "x".repeat(32) }, { ...add, key: "x".repeat(2048) }])
    assert.equal((await post(token, body)).status, 400);
  assert.equal((await post(token, add, "status")).status, 400);
  assert.equal((await post(token, {}, "dispatch")).status, 404);
  cfg.admin!.inferenceCredentials = false;
  assert.equal((await preferences("contributor")).inferenceCredentials, undefined);
  assert.equal((await get()).status, 403);
  assert.equal((await post(token, add)).status, 403);
  assert.deepEqual(actors, []);
});

test("#300 the page is isolated and only safe metadata can leave a personal scope", async t => {
  const { get, open, post, actors, vault } = fixture(t);
  const page = await get("CONTRIBUTOR", "?lang=de&theme=navy");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /lang="de" data-theme="navy"/);
  assert.match(html, /@contributor/);
  assert.match(html, /type="password" autocomplete="off"/);
  assert.doesNotMatch(html, /<form|sessionStorage|localStorage|indexedDB|PRIVATE_KEY_MARKER/);
  const [, nonce, script] = html.match(/<script nonce="([^"]+)">([\s\S]+)<\/script>/)!;
  const csp = page.headers.get("content-security-policy")!;
  assert.ok(csp.includes("script-src 'nonce-" + nonce + "'"));
  assert.match(csp, /form-action 'none'; frame-ancestors 'none'/);
  assert.doesNotThrow(() => new Function(script));
  for (const query of ["?login=partial", "?lang=de&lang=en", "?theme=navy%22%3E"]) {
    assert.equal((await get("owner", query)).status, 400);
  }
  const token = await open();
  const written = await post(token, add, "manage", "CONTRIBUTOR");
  assert.equal(written.headers.get("cache-control"), "no-store");
  assert.deepEqual(await written.json(), { status: "active", version, outcome: "added" });
  assert.deepEqual(await (await post(token, {}, "status")).json(), { status: "active", version });
  assert.deepEqual(actors, ["contributor", "contributor"]);
  for (const fail of [async () => { throw Error(marker); }, async () => ({ status: "active" as const, version: marker })]) {
    vault.manage = fail;
    const response = await post(token, add);
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "");
  }
});

test("#300 a delayed upload and a delayed result cannot outlive membership", async t => {
  const { open, post, actors, draft, publish, vault } = fixture(t);
  const pending = post(await open(), add);
  draft.projects[0].name += " changed";
  publish();
  assert.equal((await pending).status, 403);
  assert.deepEqual(actors, []);
  vault.status = async () => {
    draft.memberships = draft.memberships.filter(m => m.login !== "contributor");
    publish();
    return { status: "active", version };
  };
  const revoked = await post(await open(), {}, "status");
  assert.equal(revoked.status, 403);
  assert.equal(await revoked.text(), "");
});

test("#300 a failed reconciliation never automatically replays the key or reuses a terminal request", async t => {
  const { get } = fixture(t);
  const html = await (await get()).text();
  const token = html.match(/<meta name="csrf-token" content="([a-f0-9]{64})">/)![1];
  const script = html.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)![1];
  const elements = Object.fromEntries([...html.matchAll(/ id="(\w+)"/g)].map(([, id]) => [id, {
    value: "", dataset: { state: "" }, hidden: false, focus() {}, onclick: async () => {},
  }]));
  const sent: string[] = [];
  let offline = false;
  await runInNewContext(script, {
    crypto: { randomUUID }, AbortSignal, window: { addEventListener() {} },
    document: { getElementById: (id: string) => elements[id], querySelector: () => ({ content: token }) },
    async fetch(path: string, init: RequestInit) {
      const body = JSON.parse(String(init.body));
      assert.equal(new Headers(init.headers).get("x-csrf-token"), token);
      if (path === "/credentials/status") {
        assert.deepEqual(body, sent.length ? { requestId: sent.at(-1) } : {});
        if (offline) throw Error();
        return Response.json({ status: "empty" });
      }
      assert.equal(path, "/credentials/manage");
      assert.equal(body.key, marker);
      sent.push(body.requestId);
      if (sent.length === 1) { offline = true; throw Error(); }
      if (sent.length === 2) return Response.json({ status: "empty", outcome: "unavailable" });
      return Response.json({ status: "active", version, outcome: "added" });
    },
  });
  assert.equal(elements.message.dataset.state, "empty");
  const submit = async () => {
    elements.key.value = marker;
    await elements.submit.onclick();
    assert.equal(elements.key.value, "");
    return elements.message.dataset.state;
  };
  assert.equal(await submit(), "uncertain");
  assert.equal(elements.entry.hidden, true);
  offline = false;
  await elements.refresh.onclick();
  assert.equal(elements.entry.hidden, false);
  assert.equal(sent.length, 1);
  assert.equal(await submit(), "unavailable");
  assert.equal(sent[0], sent[1]);
  assert.equal(await submit(), "added");
  assert.notEqual(sent[1], sent[2]);
});

test("#300 the web socket is private and a disabled route never falls through to Admin", {
  skip: process.platform === "win32",
}, () => {
  const script = readFileSync(new URL("../ops/admin/admin.sh", import.meta.url), "utf8");
  const route = script.slice(script.indexOf("credentials_route()"), script.indexOf("# Caddy-Site für sites.d"));
  const render = (enabled: boolean) => {
    const result = spawnSync("bash", ["-c", [
      "set -euo pipefail", "PROXY_PORT=4180", "credentials_enabled() { " + enabled + "; }", route, "credentials_route",
    ].join("\n")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.equal(render(false).trim(), "respond /credentials/* 404");
  assert.match(render(true), /request_header -X-Forwarded-User[\s\S]+forward_auth 127\.0\.0\.1:4180[\s\S]+X-Auth-Request-User>X-Forwarded-User[\s\S]+reverse_proxy unix\/\/etc\/caddy\/sites.d\/credentials\/web.sock/);
  assert.match(script, /install -d -m 700 -o root -g root "\$CONF_DIR\/sites.d\/credentials"/);
});
