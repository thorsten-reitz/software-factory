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
  href = "";
  value = "";
  checked = false;
  isConnected = true;
  disabled = false;
  constructor(tag: string) { this.tag = tag; }
  replaceChildren(...nodes: Element[]) {
    for (const c of this.children) if (c instanceof Element) c.isConnected = false;
    this.children = nodes;
    for (const c of nodes) c.isConnected = true;
  }
  focus() {}
  set textContent(value: string) { this.children = [value]; }
  get textContent(): string { return this.children.map(c => typeof c === "string" ? c : c.textContent).join(""); }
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
  const dialog = new Element("section");
  const settings = { confirm: true, post: 200, get: 200, sessions: [{ ...session }], replies: {} as Record<string, object> };
  const prompts: string[] = [], errors: string[] = [], posts: object[] = [], reads: string[] = [];
  const fetch = async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      assert.equal(new Headers(init.headers).get("x-csrf-token"), "csrf");
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (path === "/api/session-export" && settings.post === 200) return Response.json(settings.replies[body.action]);
      assert.equal(path, settings.replies.options ? "/api/session-export" : "/api/recovery");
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
    'const dlgBody = {}; function openDrill() {} function closeDrill() { document.getElementById("session-export").replaceChildren(); }' +
    section("const fmt =", "const body =") + section("async function post(", "// ---------- Theme") +
    section("const since =", ";") + ";" + section("let sessionPanel =", "function gapText(") +
    'const draw = () => sessionsNode("a/b", 7); draw(); return { draw, refresh: () => fetchSessions(sessionPanel), poll: (at) => { statusAt = at; return draw(); } };');
  const ui: { draw: () => Element; refresh: () => Promise<void>; poll: (at: number) => Element } = build(ADMIN_TEXT.en, Element, {
    createElement: (tag: string) => new Element(tag), createTextNode: (text: string) => text,
    getElementById: (id: string) => { assert.equal(id, "session-export"); return dialog; },
  }, fetch, (text: string) => { prompts.push(text); return settings.confirm; }, (text: string) => errors.push(text));
  return { ...ui, settings, prompts, errors, posts, reads, dialog };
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

async function exportPage() {
  const ui = page();
  Object.assign(ui.settings.sessions[0], { canResume: false, canRetry: false, status: "completed", canExport: true });
  const dest = { name: "context", repo: "org/docs", visibility: "public", branch: "main", prompts: true, evidence: false };
  const path = "sessions/b/7-test/build-id", overview = "<img src=x> [link](https://example.org)";
  const files = [{ path: path + "/README.md", content: overview }, { path: path + "/task.md", content: "Task text" }];
  const url = "https://github.com/org/docs/pull/2";
  ui.settings.replies = {
    options: { destinations: [{ ...dest, name: "source", repo: "a/b", visibility: "private", evidence: true }, dest] },
    preview: { token: "confirmed", target: dest, description: "Our proposal", files,
      preview: { overview, path, digest: "sha256:123", omissions: ["Private notes"], diagnostics: ["No evidence"],
        files: files.map(f => ({ path: f.path, bytes: f.content.length })) } },
    publish: { url },
  };
  await ui.refresh();
  const button = (label: string) => ui.dialog.all("button").find(b => b.textContent === label)!;
  const open = () => ui.draw().all("button")[0].events.click({ currentTarget: {} });
  return { ...ui, button, open, url, overview };
}

test("#112 preview is text only and publishing submits the exact reviewed selection once", async () => {
  const { open, dialog, button, posts, overview, url, settings, refresh, draw } = await exportPage();
  const t = ADMIN_TEXT.en, source = { repo: "a/b", issue: 7, sessionId: "id" };
  await open();
  assert.deepEqual(posts, [{ ...source, action: "options" }]);
  assert.ok(!button(t.exportPublish));
  dialog.all("input")[1].checked = true;
  dialog.all("select")[0].events.change({ target: { selectedIndex: 1 } });
  assert.ok(!dialog.textContent.includes(t.exportEvidence));
  assert.ok(dialog.textContent.includes(t.exportPublic));
  dialog.all("input")[0].checked = true;
  dialog.all("input")[1].value = "Our proposal";
  await button(t.exportPreview).events.click();
  const fields = { ...source, destination: "context", description: "Our proposal", prompts: true, evidence: false };
  assert.deepEqual(posts[1], { ...fields, action: "preview" });
  assert.equal(dialog.all("pre")[0].textContent, "Our proposal");
  assert.equal(dialog.all("pre")[1].textContent, overview);
  assert.equal(dialog.all("img").length + dialog.all("a").length, 0);
  for (const label of ["org/docs", "main", "sessions/b/7-test/build-id", t.exportPublic, "sha256:123", "Private notes", "No evidence"])
    assert.ok(dialog.textContent.includes(label), label);
  dialog.all("select")[0].events.change({ target: { selectedIndex: 1 } });
  assert.equal(dialog.all("pre")[1].textContent, "Task text");
  const publish = button(t.exportPublish).events.click;
  await Promise.all([publish(), publish()]);
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[2], { ...fields, action: "publish", token: "confirmed" });
  assert.equal(dialog.all("a")[0].href, url);
  Object.assign(settings.sessions[0], { canExport: false, exports: [{ repo: "org/docs", at: session.updatedAt, operator: "sam", url }] });
  await refresh();
  assert.equal(draw().all("button").length, 0);
  assert.equal(draw().all("a")[0].href, url);
  assert.match(draw().textContent, /sam/);
  assert.equal(dialog.children.length, 0);
});

test("#112 editing or a refused publication requires another preview. No automatic retry", async () => {
  const { open, dialog, button, posts, settings } = await exportPage();
  const t = ADMIN_TEXT.en;
  await open();
  await button(t.exportPreview).events.click();
  button(t.exportEdit).events.click();
  assert.ok(!button(t.exportPublish));
  await button(t.exportPreview).events.click();
  settings.post = 409;
  await button(t.exportPublish).events.click();
  assert.equal(posts.length, 4);
  assert.ok(!button(t.exportPublish));
  assert.ok(dialog.textContent.includes(t.error_stale));
  assert.ok(!dialog.textContent.includes("org/docs"));
  assert.equal(dialog.all("pre").length, 0);
});

test("#112 a refusal keeps the choices and description, and asks for the destinations again", async () => {
  const { open, dialog, button, posts, settings } = await exportPage();
  const t = ADMIN_TEXT.en, edit = () => button(t.exportEdit).events.click();
  await open();
  dialog.all("select")[0].events.change({ target: { selectedIndex: 1 } });
  dialog.all("input")[0].checked = true;
  dialog.all("input")[1].value = "Our proposal";
  settings.post = 409;
  await button(t.exportPreview).events.click();
  assert.ok(dialog.textContent.includes(t.error_stale));
  assert.equal(dialog.all("select").length + dialog.all("input").length, 0);
  assert.equal(posts.length, 2); // Nothing is sent before the operator asks.
  await edit();
  assert.ok(button(t.exportEdit), "still offered while GitHub is unreachable");
  settings.post = 200;
  await edit();
  assert.deepEqual(posts.at(-1), { repo: "a/b", issue: 7, sessionId: "id", action: "options" });
  assert.deepEqual(dialog.all("option").map(o => "selected" in o.attrs), [false, true]);
  assert.ok(!dialog.textContent.includes(t.error_stale));
  await button(t.exportPreview).events.click();
  assert.deepEqual(posts.at(-1), { repo: "a/b", issue: 7, sessionId: "id", action: "preview",
    destination: "context", prompts: true, evidence: false, description: "Our proposal" });

  // Lost access: another destination never inherits the earlier choices, and the operator learns about the change.
  settings.post = 409;
  await button(t.exportPublish).events.click();
  settings.post = 200;
  settings.replies.options = { destinations: [{ name: "source", repo: "a/b", visibility: "private", branch: "main", prompts: true, evidence: true }] };
  await edit();
  assert.ok(dialog.textContent.includes(t.exportLost) && !dialog.textContent.includes("org/docs"));
  assert.deepEqual(dialog.all("input").map(i => i.checked || i.value), ["", "", "Our proposal"]);
  settings.replies.options = { destinations: [] };
  settings.post = 409;
  await button(t.exportPreview).events.click();
  settings.post = 200;
  await edit();
  assert.ok(dialog.textContent.includes(t.exportNone));
  assert.equal(dialog.all("select").length + dialog.all("button").length, 0);
});

test("#112 a failed refresh keeps the open export. Lost access closes it", async () => {
  const { open, dialog, button, settings, refresh, posts, url } = await exportPage();
  const t = ADMIN_TEXT.en;
  await open();
  await button(t.exportPreview).events.click();
  settings.get = 503;
  await refresh();
  assert.ok(button(t.exportPublish));
  settings.get = 200;
  await refresh();
  await button(t.exportPublish).events.click();
  assert.equal(posts.length, 3);
  assert.equal(dialog.all("a")[0].href, url);
  settings.get = 403;
  await refresh();
  assert.equal(dialog.children.length, 0);
});

test("#112 no destination means no editing or publishing controls", async () => {
  const { open, dialog, settings } = await exportPage();
  settings.replies.options = { destinations: [] };
  await open();
  assert.ok(dialog.textContent.includes(ADMIN_TEXT.en.exportNone));
  assert.equal(dialog.all("select").length + dialog.all("button").length, 0);
});
