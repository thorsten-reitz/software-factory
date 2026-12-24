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
  token: "version", canResume: true, canRetry: true, models: ["new-default", "other"], defaultModel: "new-default",
  queued: undefined as undefined | { action: string; model?: string; at: string },
  refused: undefined as undefined | { action: string; at: string; reason: string },
};

function page() {
  const settings = { confirm: true, post: 200, get: 200, sessions: [{ ...session }] };
  const prompts: string[] = [], errors: string[] = [], posts: object[] = [], reads: string[] = [];
  const fetch = async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      assert.equal(path, "/api/recovery");
      assert.equal(new Headers(init.headers).get("x-csrf-token"), "csrf");
      posts.push(JSON.parse(String(init.body)));
      return Response.json(settings.post === 200 ? {} : { error: "stale" }, { status: settings.post });
    }
    assert.match(path, /^\/api\/sessions\?/);
    reads.push(path);
    assert.equal(init.cache, "no-store");
    return Response.json({ sessions: settings.sessions }, { status: settings.get });
  };
  const section = (a: string, b: string) => PAGE_JS.slice(PAGE_JS.indexOf(a), PAGE_JS.indexOf(b, PAGE_JS.indexOf(a)));
  const build = new Function("T", "Node", "document", "fetch", "confirm", "alert",
    'const LANG = "en", CSRF = "csrf", last = null, sel = "a/b#7";' +
    'let statusAt = 0; function load() {} function renderDetail() {}' +
    section("const fmt =", "const body =") + section("async function post(", "// ---------- Theme") +
    section("const since =", ";") + ";" + section("let sessionPanel =", "function gapText(") +
    'const draw = () => sessionsNode("a/b", 7); draw(); return { draw, refresh: () => fetchSessions(sessionPanel), poll: (at) => { statusAt = at; return draw(); } };');
  const ui: { draw: () => Element; refresh: () => Promise<void>; poll: (at: number) => Element } = build(ADMIN_TEXT.en, Element, {
    createElement: (tag: string) => new Element(tag), createTextNode: (text: string) => text,
  }, fetch, (text: string) => { prompts.push(text); return settings.confirm; }, (text: string) => errors.push(text));
  return { ...ui, settings, prompts, errors, posts, reads };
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

test("eligibility is read once a minute, a queued request with every status poll", async () => {
  const ui = page(), start = Date.now();
  await ui.refresh();
  for (const s of [5, 10, 55]) ui.poll(start + s * 1000);
  assert.equal(ui.reads.length, 1);
  ui.poll(start + 65_000);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ui.reads.length, 2);
  ui.settings.sessions[0].eligibility = "queued";
  await ui.refresh();
  ui.poll(Date.now() + 5000);
  assert.equal(ui.reads.length, 4);
});

test("only the configured default is labelled as such", async () => {
  const ui = page();
  ui.settings.sessions[0].defaultModel = "original"; // refused by the provider, so not on offer
  await ui.refresh();
  const labels = ui.draw().all("option").map(o => o.children.join(""));
  assert.deepEqual(labels, ["new-default", "other"]);
});

test("a waiting request names the choice and can be withdrawn; a refused one is explained", async () => {
  const ui = page(), at = "2026-12-01T00:00:00Z";
  Object.assign(ui.settings.sessions[0], { eligibility: "queued", token: "", canResume: false, canRetry: false,
    queued: { action: "retry", model: "other", at } });
  await ui.refresh();
  const text = (e: Element): string => e.children.map(c => typeof c === "string" ? c : text(c)).join(" ");
  assert.match(text(ui.draw()), /Requested .* ago: Retry with other/);
  const buttons = ui.draw().all("button");
  assert.equal(buttons.length, 1);
  await buttons[0].events.click();
  assert.deepEqual(ui.posts, [{ repo: "a/b", issue: 7, sessionId: "id", action: "cancel" }]);
  Object.assign(ui.settings.sessions[0], { eligibility: "resumable", token: "next", canResume: true, queued: undefined, cause: "credentials",
    refused: { action: "retry", at, reason: "The branch changed." } });
  await ui.refresh();
  assert.match(text(ui.draw()), /Last request \(Retry, .* ago\) did not run: The branch changed\./);
  await ui.draw().all("button")[0].events.click();
  assert.match(ui.prompts.at(-1)!, /same account is signed in again/);
});
