// Workspace admission and isolation from the existing operator console (#145).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../runner/config.ts";
import { adminSecret, createHandler, csrfToken } from "./main.ts";
import { proxyUsers } from "./workspace-access.ts";
import { activateWorkspace, activeWorkspace, previewWorkspace } from "./workspace-store.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { PAGE_JS } from "./page.ts";
import { SESSION_JS } from "./session-guard.ts";

const domain = "factory.example.org";
function fixture(t: TestContext) {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const dataDir = mkdtempSync(join(tmpdir(), "sf-workspace-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg: Config = {
    dataDir, repos: ["org/secret-repo"], label: "factory", language: "en", maxParallel: 2, model: "opus",
    workflow: "starter-kit", pollSeconds: 60, jobTimeoutMinutes: 90, ciWaitMinutes: 60, image: "job:latest", containerMemory: "3g",
    maxReworks: 2, admin: { domain, oauthClientId: "example", users: ["operator-only", "dual-user"],
      workspace: { enabled: true } },
  };
  publish(cfg, {
    organisation: { id: "org", name: "Organisation", defaults: { language: "en", theme: "light" } },
    offerings: [
      { id: "north", name: "Northern", defaults: { language: "de" } },
      { id: "south", name: "Southern", defaults: { theme: "navy" } },
    ],
    projects: [
      { id: "sample-a", name: "A <demo>", offerings: ["north", "south"], primary: "north", repositories: cfg.repos },
      { id: "sample-b", name: "Other scope", offerings: ["south"], repositories: cfg.repos },
    ],
    memberships: [
      { login: "alice", project: "sample-a", role: "contributor" },
      { login: "dual-user", project: "sample-a", role: "owner" },
      { login: "auditor-only", project: "sample-b", role: "auditor" },
    ],
  });
  return cfg;
}

function publish(cfg: Config, draft: WorkspaceMap) {
  const { approval } = previewWorkspace(cfg, { draft });
  return activateWorkspace(cfg, { draft }, approval, "REVIEW-1", "maintainer");
}

function request(path: string, user?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (user) headers.set("x-forwarded-user", user);
  return new Request("http://127.0.0.1:4190" + path, { ...init, headers });
}

test("workspace entry uses explicit project roles, exposes only the current principal and no admin token", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg);
  const entry = await handle(request("/", "alice"));
  assert.ok([302, 303, 307].includes(entry.status));
  assert.equal(new URL(entry.headers.get("location")!, "https://" + domain).pathname, "/workspace");
  for (const user of ["Alice", "auditor-only", "dual-user"]) {
    const res = await handle(request("/workspace?lang=en", user));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    const html = await res.text();
    for (const term of [user.toLowerCase(), "my work", "common context", "projects", "/oauth2/sign_out"]) {
      assert.ok(html.toLowerCase().includes(term), term);
    }
    assert.doesNotMatch(html, /name="csrf"|\/api\/|secret-repo|operator-only|sample-[ab]/);
    if (user !== "dual-user") assert.doesNotMatch(html, /dual-user/);
  }
  const german = await handle(request("/workspace?lang=de", "alice"));
  assert.match(await german.text(), /lang="de"/);
  assert.deepEqual(readdirSync(cfg.dataDir), ["workspace-map"]);
});

test("workspace revalidation is per request, never cached, and reveals no other memberships", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg);
  for (const user of ["dual-user", "alice", "operator-only", "unlisted", "auditor-only"]) {
    const res = await handle(request("/workspace/session", user));
    assert.equal(res.headers.get("cache-control"), "no-store");
    if (user === "operator-only" || user === "unlisted") {
      assert.equal(res.status, 403);
      assert.doesNotMatch(await res.text(), /alice|dual-user|sample-[ab]|secret-repo/);
    } else {
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { login: user, operator: user === "dual-user", revision: activeWorkspace(cfg).revision });
    }
  }
  publish(cfg, { ...activeWorkspace(cfg).map, memberships: [] });
  assert.equal((await handle(request("/workspace/session", "alice"))).status, 403);
});

test("the operator entitlement is independent and only dual-role users can switch surfaces", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg);
  for (const user of ["operator-only", "dual-user"]) {
    const home = await handle(request("/", user));
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.ok(html.includes(csrfToken(adminSecret(cfg), user)));
    assert.equal(html.includes('href="/workspace'), user === "dual-user");
    assert.equal((await handle(request("/workspace", user))).status, user === "dual-user" ? 200 : 403);
  }
});

test("an unlisted or ambiguous identity cannot select another principal via client fields", async t => {
  const cfg = fixture(t);
  cfg.allowedUsers = ["unlisted"];
  const handle = createHandler(() => cfg);
  for (const user of [undefined, "unlisted", "alice, dual-user", "bad/login"]) {
    const res = await handle(request("/workspace?user=alice&role=owner", user, {
      headers: { "x-forwarded-email": "alice@example.org", "x-forwarded-preferred-username": "alice", "x-role": "owner" },
    }));
    assert.equal(res.status, 403);
    const body = await res.text();
    assert.doesNotMatch(body, /alice|sample-[ab]|operator-only|dual-user|secret-repo/i);
    if (user === "unlisted") assert.match(body, /\/oauth2\/sign_out/);
  }
});

test("workspace membership cannot access operator APIs, including streams and validly formed POSTs", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg);
  const user = "alice";
  const headers = { origin: "https://" + domain, "x-csrf-token": csrfToken(adminSecret(cfg), user) };
  const before = readdirSync(cfg.dataDir, { recursive: true });
  for (const path of ["/app.js", "/app.css", "/api/identity", "/workspace/../api/status", "/workspace%2F..%2Fapi%2Fstatus"]) {
    assert.equal((await handle(request(path, user))).status, 403, path);
  }
  const reads = ["status", "log", "action/log", "timeline", "stats", "sessions", "repos/attachable"];
  const writes = ["board", "recovery", "session-export", "repos", "triage", "stop", "action/rollout",
    "action/restart", "action/back", "action/improve"];
  for (const route of [...reads, ...writes]) {
    const init = writes.includes(route) ? { method: "POST", headers, body: "{}" } : {};
    const res = await handle(request("/api/" + route, user, init));
    assert.equal(res.status, 403, route);
    assert.doesNotMatch(await res.text(), /secret-repo|operator-only|dual-user|sample-[ab]/, route);
  }
  assert.deepEqual(readdirSync(cfg.dataDir, { recursive: true }), before);
});

test("revoking, disabling or losing workspace grants never reuses a previously valid workspace session", async t => {
  const cfg = fixture(t);
  let unreadable = false;
  const handle = createHandler(strict => {
    if (strict && unreadable) throw new Error("unreadable");
    return cfg;
  });
  const open = (user = "alice") => handle(request("/workspace", user));
  const grants = activeWorkspace(cfg).map;
  assert.equal((await open()).status, 200);
  unreadable = true;
  assert.ok([403, 503].includes((await open()).status));
  const fallback = await handle(request("/", "dual-user"));
  assert.equal(fallback.status, 200);
  assert.doesNotMatch(await fallback.text(), /href="\/workspace/);
  assert.equal((await handle(request("/", "alice"))).status, 403);
  assert.equal((await handle(request("/workspace/session", "alice"))).status, 503);
  unreadable = false;
  grants.memberships = grants.memberships.filter(g => g.login !== "alice");
  publish(cfg, grants);
  assert.equal((await open()).status, 403);
  assert.equal((await open("dual-user")).status, 200);
  cfg.admin!.workspace!.enabled = false;
  assert.equal((await open("dual-user")).status, 403);
  const consolePage = await handle(request("/", "dual-user"));
  assert.equal(consolePage.status, 200);
  assert.doesNotMatch(await consolePage.text(), /href="\/workspace/);
  assert.equal((await handle(request("/", "auditor-only"))).status, 403);
});

test("no fallback to inline grants or cached access when the active map is lost or damaged", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg);
  const active = join(cfg.dataDir, "workspace-map", "active.json");
  const original = readFileSync(active, "utf8");
  Object.assign(cfg.admin!.workspace!, { memberships: [{ login: "unlisted", project: "sample-a", role: "owner" }] });
  assert.equal((await handle(request("/workspace", "unlisted"))).status, 403);
  assert.equal((await handle(request("/workspace", "alice"))).status, 200);
  for (const corrupted of [null, "{", original.replace("contributor", "owner")]) {
    if (corrupted === null) rmSync(active);
    else writeFileSync(active, corrupted);
    const denied = await handle(request("/workspace?view=projects", "alice"));
    assert.equal(denied.status, 503);
    assert.doesNotMatch(await denied.text(), /sample-a|alice|workspace-map|active.json|Organisation/);
    assert.equal((await handle(request("/workspace/session", "alice"))).status, 503);
    assert.equal((await handle(request("/", "operator-only"))).status, 200);
    assert.doesNotMatch(await (await handle(request("/", "dual-user"))).text(), /href="\/workspace/);
    assert.equal(proxyUsers(cfg), "operator-only,dual-user");
  }
  writeFileSync(active, original);
  assert.equal((await handle(request("/workspace", "alice"))).status, 200);
});

test("proxy admission uses only activated grants and preserves operator and runner lists", t => {
  const cfg = fixture(t);
  const admin = cfg.admin!;
  const operators = "operator-only,dual-user";
  cfg.allowedUsers = ["runner-only"];
  const { map } = activeWorkspace(cfg);
  map.memberships.push({ login: "alice", project: "sample-b", role: "owner" });
  publish(cfg, map);
  assert.equal(proxyUsers(cfg), operators + ",alice,auditor-only");
  assert.equal(admin.users.join(","), operators);
  assert.deepEqual(cfg.allowedUsers, ["runner-only"]);
  map.memberships[0].login = "alice\nOAUTH2_PROXY_SKIP_AUTH_ROUTES=.*";
  assert.throws(() => publish(cfg, map), /login/);
  assert.equal(proxyUsers(cfg), operators + ",alice,auditor-only");
  admin.workspace!.enabled = false;
  assert.equal(proxyUsers(cfg), operators);
  delete admin.workspace;
  assert.equal(proxyUsers(cfg), operators);
  for (const users of [[], ["*"], ["operator,alice"]]) assert.throws(() => proxyUsers({ ...cfg, admin: { ...admin, users } }));
});

test("both languages and themes have four navigable destinations and only dual users see console links", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg);
  for (const [lang, titles] of [["en", ["My Work", "Common Context", "Projects", "My usage"]],
    ["de", ["Meine Arbeit", "Gemeinsamer Kontext", "Projekte", "Meine Nutzung"]]] as const) {
    for (const theme of ["light", "navy"]) {
      for (const [i, view] of ["work", "context", "projects", "usage"].entries()) {
        const url = "/workspace?lang=" + lang + "&theme=" + theme + "&view=" + view;
        const html = await (await handle(request(url, "alice"))).text();
        assert.ok(html.includes('data-theme="' + theme + '"'));
        assert.ok(html.includes('<h1>' + titles[i] + '</h1>'));
        if (view === "projects") {
          assert.match(html, /A &lt;demo&gt;/);
          assert.ok(html.includes(lang === "de" ? "Mitwirkende" : "Contributor"));
          assert.ok(html.includes(activeWorkspace(cfg).revision));
          assert.doesNotMatch(html, /Other scope|sample-b|secret-repo|dual-user|workspace-map|maintainer|REVIEW-1/);
        } else if (view === "usage") {
          assert.ok(html.includes('src="/workspace/usage.js"'));
          assert.match(html, /id="usage-status" role="status"/);
        } else assert.match(html, /<h2>[^<]+<\/h2><p>[^<]+<\/p>/);
        assert.equal(html.match(/aria-current="page"/g)?.length, 1);
        assert.doesNotMatch(html, /href="\/\?lang/);
      }
    }
  }
  assert.match(await (await handle(request("/workspace", "dual-user"))).text(), /href="\/\?lang=en"/);
  const audit = await (await handle(request("/workspace?view=usage", "auditor-only"))).text();
  assert.doesNotMatch(audit, /view=usage|usage\.js|usage-status/);
  const off = await (await handle(request("/workspace?view=local", "alice"))).text();
  assert.doesNotMatch(off, /view=local|local\.js|local-status/);
  for (const path of ["/workspace/session.js", "/workspace/usage.js", "/workspace/style.css"]) {
    assert.equal((await handle(request(path, "operator-only"))).status, 403);
    assert.equal((await handle(request(path, "alice"))).status, 200);
  }
  const home = await handle(request("/?user=dual-user&lang=de&view=projects", "alice"));
  assert.equal(home.headers.get("location"), "/workspace?lang=de");
  assert.equal(home.headers.get("cache-control"), "no-store");
});

test("#306 local handover is an optional workspace destination for contributors and owners", async t => {
  const cfg = fixture(t);
  const handle = createHandler(() => cfg, undefined, undefined, { local: () => undefined });
  for (const [user, lang] of [["alice","en"], ["dual-user","de"]]) {
    const html = await (await handle(request("/workspace?view=local&lang=" + lang, user))).text();
    assert.ok(html.includes(lang === "de" ? "<h1>Lokale Übergabe</h1>" : "<h1>Local handover</h1>"));
    assert.match(html, /src="\/workspace\/local\.js"/);
    assert.match(html, /id="local-status" role="status"/);
    assert.equal((await handle(request("/workspace/local.js",user))).status,200);
  }
  const audit = await (await handle(request("/workspace?view=local", "auditor-only"))).text();
  assert.doesNotMatch(audit, /view=local|local\.js|local-status/);
});

test("workspace navigation keeps one authorised project across views, language and theme", async t => {
  const cfg = fixture(t);
  const { map } = activeWorkspace(cfg);
  map.memberships.push({ login: "alice", project: "sample-b", role: "auditor" });
  publish(cfg, map);
  const handle = createHandler(() => cfg);
  const open = async (view: string, query: string, login = "alice") =>
    (await handle(request("/workspace?view=" + view + "&" + query, login))).text();
  const scope = (html: string) => html.match(/data-history="([a-zA-Z0-9_-]{43})"/)?.[1];
  const work = await open("work", "project=sample-b");
  assert.ok(scope(work));
  assert.notEqual(scope(work), scope(await open("work", "project=sample-b", "auditor-only")));
  for (const lang of ["en", "de"]) {
    const selected = lang === "en" ? "Selected project" : "Ausgewähltes Projekt";
    for (const view of ["projects", "context"]) {
      const html = await open(view, "project=sample-b&lang=" + lang + "&theme=navy&item=private-item&q=private-query");
      assert.equal(scope(html), scope(work));
      assert.ok(html.includes(selected));
      assert.match(html, /Other scope <code>sample-b<\/code>/);
      assert.doesNotMatch(html, /private-item|private-query/);
      // Offering links are scoped to their own card. Global navigation
      // and language/theme switches preserve the selected project.
      const urls = [...html.matchAll(/href="(\/workspace\?[^"#]+)"/g)].map(match =>
        new URL(match[1].replaceAll("&amp;", "&"), "https://factory.example.org"));
      assert.equal(urls.length, 6);
      assert.equal((html.match(/data-work-preference/g) ?? []).length, 2);
      for (const url of urls) assert.deepEqual(url.searchParams.getAll("project"), ["sample-b"]);
      if (view === "projects") {
        assert.match(html, /<article [^>]*data-project="sample-b" aria-current="true"/);
        assert.ok(html.indexOf('data-project="sample-b"') < html.indexOf('data-project="sample-a"'));
      } else {
        assert.ok(html.includes(lang === "en" ? "No shared context" : "noch keinen gemeinsamen Kontext"));
        assert.doesNotMatch(html, /sample-a/);
      }
    }
  }
  const before = scope(work);
  map.memberships = map.memberships.filter(m => m.login !== "alice" || m.project !== "sample-b");
  publish(cfg, map);
  for (const query of ["project=sample-b", "project=sample-a&project=sample-a", "project=bad%22key"]) {
    for (const view of ["projects", "context", "work"]) {
      const html = await open(view, query);
      assert.notEqual(scope(html), before);
      assert.doesNotMatch(html, /sample-b|Other scope|bad&quot;key|Selected project/);
      for (const match of html.matchAll(/href="([^"]*amp;project=[^"]*)"/g)) {
        assert.equal(view, "projects");
        assert.match(match[1], /^\/workspace\?view=context&amp;project=sample-a#offering-[\w.-]+$/);
      }
    }
  }
});

// Exercise the actual script sent to both surfaces, with a controlled browser clock.
function tab(revision?: string) {
  const win = new EventTarget(), link = new EventTarget(), channel = new EventTarget();
  const sent: string[] = [], navigations: string[] = [];
  const app = { hidden: false };
  const root = { hidden: false, lang: "en" };
  const body = {
    dataset: { login: "alice", operator: "false", revision, session: "/workspace/session" },
    text: "private data",
    replaceChildren() { this.text = ""; },
    append(el: { textContent: string; hidden: boolean }) { if (!el.hidden) this.text += el.textContent; },
  };
  const doc = Object.assign(new EventTarget(), {
    body, documentElement: root, hidden: false,
    querySelector: (selector: string) => selector.startsWith("a[") ? link : null,
    getElementById: () => app,
    createElement: () => ({ setAttribute() {} }),
  });
  let tick!: () => Promise<void>, soon: (() => Promise<void>) | undefined;
  let result = Response.json({ login: "alice", operator: false });
  const browser = {
    document: doc, window: win, location: { reload() { navigations.push("reload"); }, replace(url: string) { navigations.push(url); } },
    BroadcastChannel: function () { return Object.assign(channel, { close() {}, postMessage(data: string) { sent.push(data); } }); },
    setInterval(fn: typeof tick) { tick = fn; }, clearInterval() {},
    setTimeout(fn: typeof tick) { soon = fn; }, clearTimeout() { soon = undefined; },
    fetch: async (path: string, options: RequestInit) => {
      assert.equal(path, "/workspace/session");
      assert.equal(options.redirect, "manual");
      assert.equal(options.cache, "no-store");
      return result;
    },
  };
  new Function(...Object.keys(browser), SESSION_JS)(...Object.values(browser));
  return { root, body, app, doc, win, channel, link, sent, navigations, async check(response: Response) {
    result = response;
    await tick();
  }, async retry(response: Response) {
    result = response;
    await soon!();
  }, get waiting() { return !!soon; } };
}

test("a changed principal, lost entitlement or expired session removes private state before re-entry", async () => {
  for (const response of [Response.json({ login: "bob", operator: false }), Response.json({ login: "alice", operator: true }),
    new Response(null, { status: 401 }), new Response(null, { status: 403 }), new Response("Sign in"),
    new Response("Not found", { status: 404 }), // rolled back to a version without this check
    { type: "opaqueredirect" } as Response]) {
    const current = tab();
    await current.check(response);
    assert.equal(current.body.text, "");
    assert.equal(current.root.hidden, true);
    assert.deepEqual(current.navigations, ["/"]);
  }
  const current = tab();
  await current.check(new Response(null, { status: 502 }));
  assert.ok(current.app.hidden);
  await current.check(Response.json({ login: "alice", operator: false }));
  assert.ok(!current.app.hidden);
  assert.equal(current.body.text, "private data");
  // During a restart the page comes back within seconds, not with the next regular check.
  await current.check(new Response(null, { status: 502 }));
  await current.retry(new Response(null, { status: 502 }));
  assert.ok(current.app.hidden && current.waiting);
  await current.retry(Response.json({ login: "alice", operator: false }));
  assert.ok(!current.app.hidden);
  await current.check(new Response(null, { status: 502 }));
  current.link.dispatchEvent(new Event("click"));
  assert.equal(current.waiting, false);
});

test("sign-out clears sibling tabs, shuts down both console streams and prevents stale history restores", () => {
  const here = tab(), other = tab(), history = tab();
  let closed = 0;
  const stream = { close() { ++closed; } };
  const listener = PAGE_JS.slice(PAGE_JS.lastIndexOf('window.addEventListener("session-ended"'));
  new Function("window", "statusTimer", "logSource", "actionSource", listener)(other.win, undefined, stream, stream);
  here.link.dispatchEvent(new Event("click"));
  assert.deepEqual(here.sent, ["sign-out"]);
  assert.equal(here.body.text, "");
  other.channel.dispatchEvent(new MessageEvent("message", { data: here.sent[0] }));
  assert.equal(closed, 2);
  other.doc.hidden = true;
  other.doc.dispatchEvent(new Event("visibilitychange"));
  other.doc.hidden = false;
  other.doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(other.root.hidden, false);
  assert.equal(other.body.text, "Sign in again");
  assert.deepEqual(other.navigations, []);
  history.win.dispatchEvent(new Event("pagehide"));
  assert.equal(history.body.text, "");
  history.win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  assert.deepEqual(history.navigations, ["/"]);
});

test("a change to the active revision clears old scopes even if the login stays the same", async () => {
  const current = tab("before");
  await current.check(Response.json({ login: "alice", operator: false, revision: "before" }));
  assert.equal(current.body.text, "private data");
  await current.check(Response.json({ login: "alice", operator: false, revision: "after" }));
  assert.equal(current.body.text, "");
  assert.deepEqual(current.navigations, ["reload"]);
});

test("workspace history revalidates the current URL and failed history cleanup cannot prevent logout", () => {
  const restored = tab("v1");
  const departures:string[] = [];
  restored.win.addEventListener("session-leaving",() => departures.push(restored.body.text));
  restored.win.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(departures,["private data"]);
  assert.equal(restored.body.text, "");
  restored.win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  assert.deepEqual(restored.navigations, ["reload"]);
  const current = tab("v1");
  current.win.addEventListener("session-leaving",() => departures.push("signed out"));
  Object.assign(current.win, { history: {
    state: { scope: "test" }, replaceState() { throw new Error("history blocked"); },
  } });
  current.link.dispatchEvent(new Event("click"));
  current.win.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(departures,["private data"]);
  assert.ok(current.root.hidden);
  assert.equal(current.body.text, "");
});
