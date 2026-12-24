import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE_JS } from "../admin/page.ts";
import { ADMIN_TEXT } from "../admin/strings.ts";

// Minimal DOM for the actual page helpers. Keep text nodes separate from element nodes.
class Element {
  tag: string;
  attrs: Record<string, string> = {};
  events: Record<string, (ev?: unknown) => unknown> = {};
  children: (Element | string)[] = [];
  constructor(tag: string) { this.tag = tag; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener(k: string, fn: () => unknown) { this.events[k] = fn; }
  append(c: Element | string) { this.children.push(c); }
  all(tag: string): Element[] {
    return [...(this.tag === tag ? [this] : []), ...this.children.flatMap(c => typeof c === "string" ? [] : c.all(tag))];
  }
}

const session = {
  sessionId: "id", phase: "build", role: "builder", originalMode: "update", driver: "claude-code", model: "original",
  effort: "high", status: "paused", eligibility: "resumable", updatedAt: "2026-12-01T00:00:00Z",
  attempts: [], summary: "<img src=x> [link](https://example.org)", cause: "outage",
  token: "version", canResume: true, canRetry: true, models: ["new-default", "other"],
};

function page() {
  const settings = { confirm: true, post: 200, get: 200, sessions: [{ ...session }] };
  const prompts: string[] = [], errors: string[] = [], posts: object[] = [];
  const fetch = async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      assert.equal(path, "/api/recovery");
      assert.equal(new Headers(init.headers).get("x-csrf-token"), "csrf");
      posts.push(JSON.parse(String(init.body)));
      return Response.json(settings.post === 200 ? {} : { error: "stale" }, { status: settings.post });
    }
    assert.match(path, /^\/api\/sessions\?/);
    assert.equal(init.cache, "no-store");
    return Response.json({ sessions: settings.sessions }, { status: settings.get });
  };
  const section = (a: string, b: string) => PAGE_JS.slice(PAGE_JS.indexOf(a), PAGE_JS.indexOf(b, PAGE_JS.indexOf(a)));
  const build = new Function("T", "Node", "document", "fetch", "confirm", "alert",
    'const LANG = "en", CSRF = "csrf", statusAt = 0, last = null, sel = "a/b#7";' +
    'function load() {} function renderDetail() {}' +
    section("const fmt =", "const body =") + section("async function post(", "// ---------- Theme") +
    section("const since =", ";") + ";" + section("let sessionPanel =", "function gapText(") +
    'const draw = () => sessionsNode("a/b", 7); draw(); return { draw, refresh: () => fetchSessions(sessionPanel) };');
  const ui: { draw: () => Element; refresh: () => Promise<void> } = build(ADMIN_TEXT.en, Element, {
    createElement: (tag: string) => new Element(tag), createTextNode: (text: string) => text,
  }, fetch, (text: string) => { prompts.push(text); return settings.confirm; }, (text: string) => errors.push(text));
  return { ...ui, settings, prompts, errors, posts };
}

test("private inspection renders text only and disappears on permission loss or empty history", async () => {
  const ui = page();
  await ui.refresh();
  const panel = ui.draw();
  assert.deepEqual(panel.all("pre")[0].children, [session.summary]);
  assert.deepEqual(panel.all("a"), []);
  assert.deepEqual(panel.all("img"), []);
  ui.settings.get = 403;
  await ui.refresh();
  assert.equal(ui.draw(), null);
  ui.settings.get = 200;
  ui.settings.sessions = [];
  await ui.refresh();
  assert.equal(ui.draw(), null);
});

test("resume asks for confirmation, ignores retry model and submits only once", async () => {
  const ui = page();
  await ui.refresh();
  ui.draw().all("select")[0].events.change({ target: { value: "other" } });
  const resume = ui.draw().all("button")[0].events.click;
  ui.settings.confirm = false;
  await resume();
  assert.equal(ui.posts.length, 0);
  ui.settings.confirm = true;
  const first = resume();
  assert.ok(ui.draw().all("button").every(b => "disabled" in b.attrs));
  await Promise.all([first, resume()]);
  assert.ok(ui.prompts.every(p => p.includes("original") && !p.includes("other")));
  assert.deepEqual(ui.posts, [{ repo: "a/b", issue: 7, sessionId: "id", token: "version", action: "resume" }]);
  assert.equal(ui.draw().all("button").length, 0);
});

test("retry selects a fresh model, refreshes after a stale action and never silently replaces a removed choice", async () => {
  const ui = page();
  await ui.refresh();
  const select = ui.draw().all("select")[0];
  assert.equal(select.all("option").find(o => "selected" in o.attrs)?.attrs.value, "new-default");
  select.events.change({ target: { value: "other" } });
  const retry = ui.draw().all("button")[1].events.click;
  ui.settings.post = 409;
  ui.settings.sessions[0].models = ["new-default"];
  ui.settings.sessions[0].canResume = false;
  await retry();
  assert.deepEqual(ui.posts, [{ repo: "a/b", issue: 7, sessionId: "id", token: "version", action: "retry", model: "other" }]);
  assert.match(ui.prompts[0], /other/);
  assert.ok(ui.errors[0].includes(ADMIN_TEXT.en.error_stale));
  assert.equal(ui.draw().all("button").length, 1);
  assert.ok("disabled" in ui.draw().all("button")[0].attrs);
});
