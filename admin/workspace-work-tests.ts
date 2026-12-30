import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrEvidence } from "../runner/pr-evidence.ts";
import { WORK_JS } from "./workspace-work.ts";
import { PREFERENCES_JS } from "./workspace-preference-view.ts";
import { resolvePreferences } from "./workspace-preferences.ts";

// Exercise the served script against a small DOM and independent history entries.
function tab(initial = "https://factory.example.org/workspace", saved: unknown = null, lang = "en", order?: string) {
  let y = 0, restarts = 0, active: Node;
  class Node extends EventTarget {
    tagName: string;
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    classes = new Set<string>();
    classList = {
      toggle: (name: string, value: boolean) => value ? this.classes.add(name) : this.classes.delete(name),
      contains: (name: string) => this.classes.has(name),
      remove: (name: string) => this.classes.delete(name),
      add: (name: string) => this.classes.add(name),
    };
    href = "";
    id = "";
    className = "";
    lang = "";
    open = false;
    showModal() { this.open = true; }
    close() { this.open = false; this.fire("close"); }
    scrollIntoView() {}
    contains(node: Node): boolean { return node === this || this.children.some(child => child.contains(node)); }
    get isConnected(): boolean { return get("detail").contains(this); }
    hasAttribute(key: string) { return this.attributes.has(key); }
    cloneNode() { return Object.assign(new Node(this.tagName), { href:this.href }); }
    children: Node[] = [];
    parent?: Node;
    hidden = false;
    disabled = false;
    readOnly = false;
    scrollTop = 0;
    selectionStart = 0;
    selectionEnd = 0;
    setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
    checked = false;
    textContent = "";
    value = "";
    constructor(tag: string) { super(); this.tagName = tag.toUpperCase(); }
    focus() { active = this; }
    append(...nodes: Node[]) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    add(node: Node) { this.append(node); }
    after(node: Node) { this.parent!.append(node); }
    replaceChildren(...nodes: Node[]) { this.children = []; this.append(...nodes); }
    setAttribute(key: string, value: string) { this.attributes.set(key, value); }
    getAttribute(key: string) { return this.attributes.get(key); }
    matches(key: string) {
      if (key.startsWith(".")) return this.className.split(" ").includes(key.slice(1));
      if (key === '[aria-pressed="true"]') return this.getAttribute("aria-pressed") === "true";
      if (key === "[data-action]") return !!this.dataset.action;
      if (key === "li[data-key]") return !!this.dataset.key;
      if (key === '[aria-expanded="true"]') return this.getAttribute("aria-expanded") === "true";
      return this.tagName === key.toUpperCase();
    }
    closest(key: string): Node | undefined { return this.matches(key) ? this : this.parent?.closest(key); }
    querySelectorAll(key: string): Node[] {
      return this.children.flatMap(n => n.matches(key) ? [n] : n.querySelectorAll(key));
    }
    querySelector(key: string) { return this.querySelectorAll(key)[0]; }
    fire(type: string) { this.dispatchEvent(new Event(type)); }
  }
  const controls = new Map<string,Node>();
  function get(id: string) {
    if (!controls.has(id)) controls.set(id, new Node("div"));
    return controls.get(id)!;
  }
  for (const id of ["decisions", "waiting", "delegated", "drafts"]) {
    get(id).append(new Node("span"), new Node("ul"));
    get("results").append(get(id));
  }
  get("sort").value = "priority";
  get("assignment").value = "all";
  active = get("refresh");
  const identity = { login: "alice", revision: "v1", history: "alice-v1" };
  const assigned: string[] = [];
  const location = { origin: "https://factory.example.org", href: initial, assign: (url: string) => assigned.push(url) };
  const entries = [{ url: initial, state: saved }];
  const history = {
    get state() { return entries.at(-1)!.state; },
    back() {
      entries.pop();
      location.href = entries.at(-1)!.url;
      win.dispatchEvent(new Event("popstate"));
    },
    replaceState(state: unknown, _: string, url = location.href) {
      entries[entries.length - 1] = { state, url: location.href = String(url) };
    },
    pushState(state: unknown, _: string, url = location.href) {
      entries.push({ state, url: location.href = String(url) });
    },
  };
  const win = Object.assign(new EventTarget(), { history, scrollY: 250, scrollTo(_: number, top: number) { y = top; },
    confirm: () => false });
  let clipboard = "";
  const projects = Object.assign(new Node("a"), {href:location.origin + "/workspace?view=projects"});
  const doc = {
    querySelectorAll: (selector: string) => selector === "nav a" ? [projects] : [], documentElement: { lang, dataset: { theme: "navy" } }, body: { dataset: identity }, get activeElement() { return active; },
    getElementById: (id: string) => id.startsWith("work-") ? get(id.slice(5)) :
      get("preferences").querySelectorAll("select").find(node => node.id === id) ?? get(id),
    querySelector: () => get("detail").querySelectorAll("button").find(n => n.dataset.action === "preferences"),
    createElement: (tag: string) => new Node(tag),
  };
  const requests: ((r: Response) => void)[] = [];
  const urls: string[] = [];
  const decisions: RequestInit[] = [];
  const scenarios: RequestInit[] = [];
  const specialists: RequestInit[] = [];
  const documents: RequestInit[] = [];
  const fetch = (url: string, init: RequestInit = {}) => {
    urls.push(url);
    if (url === "/workspace/session") return Promise.resolve(Response.json(identity));
    if (url.startsWith("/workspace/specialists?")) {
      assert.match(url, /^\/workspace\/specialists\?revision=v1&ref=[a-zA-Z0-9_-]+&finding=[a-f0-9]{64}$/);
      specialists.push(init);
    } else if (url.startsWith("/workspace/scenario?")) {
      assert.match(url, /^\/workspace\/scenario\?revision=v1&ref=[a-zA-Z0-9_-]+&finding=[a-f0-9]{64}$/);
      scenarios.push(init);
    } else if (url.startsWith("/workspace/perspectives?") || url.startsWith("/workspace/changes?")) {
      assert.match(url, /^\/workspace\/(?:perspectives|changes)\?revision=v1&ref=[a-zA-Z0-9_-]+$/);
    } else if (url.startsWith("/workspace/document?")) {
      assert.match(url, /^\/workspace\/document\?revision=v1&ref=[a-zA-Z0-9_-]+&scope=alice-v1(?:&version=\d+)?$/);
      documents.push(init);
    } else if (url.startsWith("/workspace/context?")) {
      assert.match(url, /^\/workspace\/context\?revision=v1&ref=[a-zA-Z0-9_-]+&scope=alice-v1$/);
    } else if (url.startsWith("/workspace/review?")) {
      assert.match(url, /^\/workspace\/review\?revision=v1&ref=[a-zA-Z0-9_-]+&scope=alice-v1$/);
      decisions.push(init);
    } else assert.match(url, /^\/workspace\/(?:work\?revision=v1(?:&ref=[a-zA-Z0-9_-]+(?:&workbench=1)?)?|answer\/(?:preview|confirm)|action\?revision=v1&ref=[a-zA-Z0-9_-]+&kind=\w+&stamp=[a-zA-Z0-9_-]+&scope=alice-v1)$/);
    return new Promise<Response>(resolve => requests.push(resolve));
  };
  const preferenceCalls: {url: string; body?: string}[] = [];
  if (order) {
    Object.assign(get("app").dataset, { order, view:"work", project:"", orderVersion:"0" });
    const preferenceFetch = (url: string, options: RequestInit) => {
      preferenceCalls.push({url, body:options.body as string | undefined});
      return new Promise<Response>(resolve => requests.push(resolve));
    };
    new Function("document","window","sessionGuard","fetch","Option","location", PREFERENCES_JS)(
      doc, win, { restart() { ++restarts; } }, preferenceFetch, Node, location,
    );
  }
  new Function("document","window","sessionGuard","fetch","Option","location","navigator", WORK_JS)(
    doc, win, { restart() { ++restarts; } }, fetch, Node, location, { clipboard:{ writeText:async (value: string) => { clipboard = value; } } },
  );
  return {
    get, requests, urls, history, location, projects, decisions, copied: () => clipboard, state: () => ({ active, y, restarts }),
    back: history.back, preferenceCalls, documents, assigned, scenarios, specialists,
    follow(link: Node) {
      const event = new Event("click", {cancelable:true});
      Object.defineProperty(event, "target", { value:link });
      link.focus();
      get("detail").querySelector(".workbench-body").dispatchEvent(event);
      assert.ok(event.defaultPrevented);
    },
    event: (name: string) => win.dispatchEvent(new Event("session-" + name)),
    rows: (id = "decisions") => get(id).querySelectorAll("li[data-key]"),
    async fail(status: number) {
      requests.shift()!(new Response("", {status}));
      await new Promise(resolve => setImmediate(resolve));
    },
    async show(items: unknown[], extra = {}, status = 200) {
      requests.shift()!(Response.json({ ...identity, projects: [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], items, ...extra }, {status}));
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test("temporary shortcuts and resets apply to one open item, never its copied link, another tab or the account", async () => {
  const initial = "https://factory.example.org/workspace?item=" + b.ref;
  const original = tab(initial, null, "en", "priority");
  const preferences = resolvePreferences(null, undefined, {});
  await original.show([], { selection, preferences });
  const panel = original.get("detail");
  const control = (key: string) => panel.querySelectorAll("button").find(n => n.dataset.action === key)!;
  control("temporary-language").fire("click");
  control("temporary-theme").fire("click");
  assert.equal(panel.lang, "de");
  assert.equal(panel.dataset.theme, "navy");
  assert.equal(control("copy").textContent, "Link kopieren");
  control("copy").fire("click");
  assert.equal(original.copied(), initial);
  assert.equal(original.location.href, initial);
  assert.equal(original.preferenceCalls.length, 0);
  const recipient = tab(original.copied(), original.history.state, "en", "priority");
  await recipient.show([], {selection, preferences});
  assert.equal(recipient.get("detail").lang, "en");
  assert.equal(recipient.get("detail").dataset.theme, "light");
  control("preferences").fire("click");
  assert.equal(original.preferenceCalls[0].url, "/workspace/preferences?revision=v1&project=b");
  await original.show([], {preferences, token:"only-this-account"});
  const dialog = original.get("preferences");
  assert.equal(dialog.querySelectorAll("select").length, 2);
  assert.equal(dialog.querySelector("select").value, "de");
  dialog.querySelectorAll("button").find(n => n.textContent === "Zurücksetzen")!.fire("click");
  dialog.close();
  assert.equal(panel.lang, "en");
  assert.equal(panel.dataset.theme, "navy");
  assert.equal(original.preferenceCalls.length, 1);
  panel.querySelectorAll("a").find(n => n.dataset.action === "related")!.fire("click");
  await original.show([], { selection:{...selection, item:second, ref:other.ref, related:[]}, preferences });
  assert.equal(panel.dataset.theme, "light");
  original.back();
  await original.show([], { selection, preferences });
  assert.equal(panel.dataset.theme, "light");
  control("temporary-theme").fire("click");
  original.event("ended");
  assert.equal(panel.open, false);
  assert.equal(panel.children.length, 0);
  assert.equal(original.preferenceCalls.length, 1);
});

test("the account editor checks unknown outcomes, shows the current value on conflict and reapplies one field", async () => {
  const w = tab(undefined, null, "en", "project");
  await w.show([second,first]);
  assert.equal(w.get("sort").value, "project");
  assert.deepEqual(w.rows("waiting").map(row => row.dataset.key), [first.key,second.key]);
  const dialog = w.get("preferences");
  const button = (text: string) => dialog.querySelectorAll("button").find(n => n.textContent === text)!;
  const language = () => dialog.querySelector("select");
  w.get("open-preferences").fire("click");
  await w.show([], {token:"csrf",preferences:resolvePreferences(null, undefined, {})});
  const theme = () => dialog.querySelectorAll("select")[1];
  theme().value = "navy";
  theme().fire("change");
  language().value = "de";
  language().fire("change");
  button("Save").fire("click");
  assert.deepEqual(JSON.parse(w.preferenceCalls.at(-1)!.body!), {field:"language",value:"de",version:"0"});
  await w.fail(503);
  button("Check again").fire("click");
  assert.equal(w.preferenceCalls.at(-1)?.body, undefined);
  const server = (value: string, version: string) => ({
    preferences:resolvePreferences(null, undefined, {language:{value,version}}), token:"csrf",
  });
  await w.show([], server("en","v1"));
  button("Reapply · Deutsch").fire("click");
  await w.show([], server("en","v2"), 412);
  assert.equal(language().value, "en");
  assert.ok(dialog.querySelectorAll("p").some(n => /confirmed value/.test(n.textContent)));
  button("Reapply · Deutsch").fire("click");
  assert.deepEqual(JSON.parse(w.preferenceCalls.at(-1)!.body!), {field:"language",value:"de",version:"v2"});
  await w.show([], server("de","v3"));
  assert.equal(language().value, "de");
  assert.ok(dialog.querySelectorAll("p").some(n => /Saved for your account/.test(n.textContent)));
  assert.equal(theme().value, "navy");
  language().value = "en";
  button("Save").fire("click");
  await w.fail(503);
  button("Check again").fire("click");
  await w.show([], server("en","v4"));
  assert.ok(dialog.querySelectorAll("p").some(n => /Saved for your account/.test(n.textContent)));
  assert.ok(!button("Reapply · English"));
  assert.equal(w.preferenceCalls.at(-1)?.body, undefined);
});

test("a pending account save blocks Done and Escape only until success, conflict or failure", async () => {
  const w = tab(undefined, null, "en", "priority");
  const dialog = w.get("preferences");
  const button = (text: string) => dialog.querySelectorAll("button").find(n => n.textContent === text)!;
  const escapeAllowed = () => dialog.dispatchEvent(new Event("cancel", {cancelable:true}));
  const snapshot = { token:"token", preferences:resolvePreferences(null, undefined, {}) };
  await w.show([]);
  w.get("open-preferences").fire("click");
  await w.show([], snapshot);
  for (const status of [200,412,503]) {
    button("Save").fire("click");
    assert.equal(button("Done").disabled, true);
    assert.equal(escapeAllowed(), false);
    assert.ok(dialog.open);
    if (status === 503) await w.fail(status);
    else await w.show([], snapshot, status);
    assert.ok(dialog.open);
    assert.equal(button("Done").disabled, false);
    assert.equal(escapeAllowed(), true);
    if (status === 200) assert.ok(dialog.querySelectorAll("p").some(n => /Saved for your account/.test(n.textContent)));
    if (status === 412) assert.ok(button("Reapply · English"));
    if (status === 503) assert.ok(button("Check again"));
  }
});

test("two independent conflicts survive other saves until their own reapplication", async () => {
  const w = tab(undefined, null, "en", "priority");
  const dialog = w.get("preferences");
  const retry = (text: string) => dialog.querySelectorAll("button").find(n => n.textContent === "Reapply · " + text);
  const save = (index: number, value: string) => {
    dialog.querySelectorAll("select")[index].value = value;
    dialog.querySelectorAll("button").filter(n => n.textContent === "Save")[index].fire("click");
  };
  const snapshot = (account = {}) => ({ token:"token", preferences:resolvePreferences(null, undefined, account) });
  await w.show([]);
  w.get("open-preferences").fire("click");
  await w.show([], snapshot());
  save(0, "de");
  const language = {value:"en",version:"v1"}, theme = {value:"light",version:"v2"};
  await w.show([], snapshot({language}), 412);
  save(1, "navy");
  await w.show([], snapshot({language,theme}), 412);
  save(2, "oldest");
  const order = {value:"oldest",version:"v3"};
  await w.show([], snapshot({language,theme,order}));
  assert.ok(retry("Deutsch"));
  assert.ok(retry("Navy"));
  retry("Deutsch")!.fire("click");
  assert.deepEqual(JSON.parse(w.preferenceCalls.at(-1)!.body!), {field:"language", value:"de", version:"v1"});
  await w.show([], snapshot({language:{value:"de",version:"v4"},theme,order}));
  assert.equal(retry("Deutsch"), undefined);
  assert.ok(retry("Navy"));
  retry("Navy")!.fire("click");
  assert.deepEqual(JSON.parse(w.preferenceCalls.at(-1)!.body!), {field:"theme", value:"navy", version:"v2"});
  await w.show([], snapshot({language:{value:"de",version:"v4"},theme:{value:"navy",version:"v5"},order}));
  assert.equal(retry("Navy"), undefined);
});

test("My Work filters one shared row, restores focus and selection on refresh, then forgets stale results", async () => {
  const { get, requests, state, event, rows, show, projects } = tab();
  const item = { key: "q", repo: "org/repo", number: 7, group: "decisions", title: "Question", projects: ["a", "b"],
    assignment: "mine", assignmentSource: "assignees", reason: "question", actor: "you", actions: ["answer"],
    contexts: [{project:"a", ref:"a".repeat(50), identity:"alpha"}, {project:"b", ref:"b".repeat(50), identity:"beta"}],
    type:"issue", since: "2026-03-04", url: "https://github.com/org/repo/issues/7" };
  const other = { ...item, key: "r", number: 8, contexts: [], projects: ["a"], title: "Review", assignment: "others", since: "2026-01-03" };
  const job = { ...item, key: "j", group: "delegated", reason: "running", delegatedByMe: true };
  const change = (id: string, value: string) => { get(id).value = value; get(id).fire(id === "search" ? "input" : "change"); };
  const keys = (id?: string) => rows(id).map(row => row.dataset.key);
  await show([item, other, job, { ...job, key: "k", delegatedByMe: false }]);
  assert.deepEqual(keys(), ["q", "r"]);
  change("sort", "oldest");
  assert.deepEqual(keys(), ["r", "q"]);
  change("project", "b");
  assert.deepEqual(keys(), ["q"]);
  get("mine").checked = true;
  get("mine").fire("change");
  assert.deepEqual(keys("delegated"), ["j"]);
  get("reset").fire("click");
  assert.deepEqual(keys("delegated"), ["j", "k"]);
  change("search", "REVIEW");
  assert.deepEqual(keys(), ["r"]);
  change("search", "#7");
  change("assignment", "mine");
  assert.equal(requests.length, 0);
  const button = rows()[0].querySelector("button");
  button.focus();
  button.fire("click");
  assert.equal(get("detail").querySelector("h1").textContent, "Choose a project");
  assert.equal(requests.length, 0);
  get("detail").querySelectorAll("button")[1].fire("click");
  await show([], { selection: { item, ref:item.contexts[0].ref, project:"a", related:[] } });
  assert.equal(get("detail").querySelector("h1").textContent, "Question");
  get("detail").fire("cancel");
  await show([item, other]);
  get("refresh").fire("click");
  await show([item, other]);
  assert.equal(state().active, rows()[0].querySelector("button"));
  assert.equal(state().y, 250);
  assert.equal(state().active.getAttribute("aria-current"), "true");
  assert.equal(get("search").value, "#7");
  assert.equal(new URL(projects.href).searchParams.get("project"), "a");
  change("project", "b");
  assert.equal(new URL(projects.href).searchParams.get("project"), "b");
  get("refresh").fire("click");
  await show([{ ...item, assignment: "others" }, other]);
  assert.deepEqual(keys(), []);
  get("reset").fire("click");
  assert.deepEqual(keys(), ["q", "r"]);
  assert.equal(new URL(projects.href).searchParams.get("project"), null);
  get("refresh").fire("click");
  event("unavailable");
  await show([item]);
  assert.deepEqual(keys(), []);
  assert.ok(get("results").hidden);
  event("validated");
  await show([other], { revision: "v2" });
  assert.equal(state().restarts, 1);
});

const a = {project:"a", identity:"first-a", ref:"A".repeat(120)};
const b = {project:"b", identity:"first-b", ref:"B".repeat(120)};
const other = {project:"b", identity:"second-b", ref:"C".repeat(120)};
const first = {
  key:"org/shared/issue/8", number:8, repo:"org/shared", projects:["a","b"], contexts:[a,b], type:"issue",
  assignment:"mine", assignmentSource:"assignees", actor:"you", actions:["github"], group:"waiting",
  title:"Find this item", reason:"ci", since:"2026-03-04", url:"https://github.com/org/shared/issues/8",
};
const second = { ...first, key:"org/rb/issue/8", repo:"org/rb", projects:["b"], contexts:[other], title:"Other item" };
const selection = { project:"b", ref:b.ref, item:first, related:[{...second,relation:"blocks"}] };

test("#215 a scoped review reloads after an interrupted save and clears the finding on a denied return", async () => {
  const url = "https://factory.example.org/workspace?item=" + b.ref + "#review";
  const w = tab(url), panel = w.get("detail");
  const control = (action:string) => panel.querySelectorAll("button").find(n => n.dataset.action === action)!;
  const id = "9".repeat(64), base = "a".repeat(40), head = "b".repeat(40);
  const item = { ...first,type:"pr",url:"https://github.com/org/shared/pull/8",sourceRevision:head };
  const review = {
    head,base,state:"available",token:"private-token",applicability:[],
    preferences:{ selected:["ui-ux","product-delivery-domain"],dismissed:[],version:"v0" },
    findings:[{ id,base,head,perspectives:["ui-ux"],verification:"untested",accounts:[{
      phase:"build",request:"Examine this change",change:"A change",relevance:"Visible",
      claims:[],criteria:[],examples:[],evidence:[],files:[],reported:"passed",evidenceState:"missing"
    }] }],
  };
  const show = () => w.show([],{selection:{...selection,source:"github",item,review}});
  await show();
  control("copy").fire("click");
  assert.equal(w.copied(),url);
  control("toggle-ui-ux").fire("click");
  await w.fail(503);
  assert.match(panel.querySelector("h1").textContent,/interrupted/);
  panel.querySelectorAll("button").find(n => n.textContent === "Try again")!.fire("click");
  await show();
  control("finding-" + id).fire("click");
  await show();
  assert.equal(w.location.href,url + "/" + id);
  assert.ok(panel.querySelector(".perspective-originals"));
  control("back").fire("click");
  assert.equal(w.location.href,url);
  assert.equal(panel.querySelector(".perspective-originals"),undefined);
  await w.fail(404);
  assert.equal(panel.querySelector(".perspective-view"),undefined);
  assert.equal(panel.querySelectorAll("a").length,0);
  assert.equal(w.decisions.length,0);
  assert.equal(w.urls.filter(s => s.startsWith("/workspace/perspectives?")).length,5);
});

test("#219 same-revision evidence opens only the assessed accounts and rechecks access on return",async () => {
  const id = "9".repeat(64), perspective = "ui-ux", head = "a".repeat(40), base = "b".repeat(40);
  const url = "https://factory.example.org/workspace?item=" + b.ref + "#review/changes";
  const w = tab(url), panel = w.get("detail");
  const click = (action:string) => panel.querySelectorAll("button").find(n => n.dataset.action === action)!.fire("click");
  const item = { ...first,type:"pr",url:"https://github.com/org/shared/pull/8",sourceRevision:head };
  const accounts = ["Initial report","Additional report"].map(change => ({
    phase:"build",change,claims:[],criteria:[],examples:[],evidence:[],files:[],reported:"passed",evidenceState:"missing",
  }));
  const review = { head,base,state:"available",applicability:[],preferences:{selected:[perspective],dismissed:[]},
    findings:[{ id,base,head,perspectives:[perspective],accounts }],
    changes:{ topics:[{ perspective,required:false,baseline:"available",policyRevision:"policy",attention:true,
      reasons:[],rows:[{ before:id,beforeAccounts:[0],after:id,status:"changed",reasons:["criteria"],open:[] }] }] } };
  const show = () => w.show([],{ selection:{...selection,item,source:"github",review} });
  await show();
  const action = "previous-" + id + "-" + perspective;
  click(action);
  await show();
  const sources = () => panel.querySelector(".perspective-originals").querySelectorAll("section").length;
  assert.equal(sources(),1);
  click("back");
  await show();
  assert.equal(w.state().active.dataset.action,action);
  click("finding-" + id + "-" + perspective);
  await show();
  assert.equal(sources(),2);
  click("back");
  await w.fail(404);
  assert.equal(panel.querySelector(".perspective-view"),undefined);
  assert.equal(w.specialists.length,0);
});

test("#218 keep a draft through refresh and reconcile an interrupted request with the authorised timeline",async t => {
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  const finding = "9".repeat(64), perspective = "ui-ux", head = "a".repeat(40), base = "b".repeat(40);
  const url = "https://factory.example.org/workspace?item=" + b.ref + "#review/specialists/" + finding;
  const w = tab(url), panel = w.get("detail");
  const control = (id:string) => panel.querySelectorAll("[data-action]").find(n => n.dataset.action === "specialist-" + id)!;
  const item = { ...first,type:"pr",url:"https://github.com/org/shared/pull/8",sourceRevision:head };
  const topic = { perspective,required:false,state:"optional",policyRevision:"rule",reviewers:["bob"],
    canRequest:true,canAssess:false,evidence:["tests"],due:[],events:[] };
  const show = (version:string,changes = {}) => w.show([],{selection:{...selection,item,source:"github",review:{
    head,base,state:"available",applicability:[],preferences:{selected:[perspective],dismissed:[]},
    findings:[{ id:finding,base,head,perspectives:[perspective],accounts:[{phase:"build",change:"New field"}] }],
    specialists:{ finding,version,token:"csrf",topics:[{...topic,...changes}] }
  }}});
  const enter = (name:string,value:string) => {
    const field = control(name);
    field.value = value;
    field.fire(name === "kind" ? "change" : "input");
  };
  const posts = () => w.specialists.filter(r => r.method === "POST");
  const refresh = () => { now += 300_000; w.event("validated"); };
  const retry = () => panel.querySelectorAll("button").find(n => n.textContent === "Try again")!.fire("click");
  const submit = () => panel.querySelector("form").fire("submit");
  const text = "Can a keyboard user reach this field?";
  await show("v1");
  enter("kind","investigate");
  enter("to","bob");
  enter("text",text);
  refresh();
  await show("v1");
  assert.equal(control("text").value,text);
  assert.doesNotMatch(JSON.stringify(w.history.state),/keyboard user|bob|csrf/);
  submit();
  submit();
  const action = {version:"v1",perspective,kind:"investigate",to:"bob",text};
  assert.equal(posts().length,1);
  assert.deepEqual(JSON.parse(String(posts()[0].body)),action);
  await w.fail(503);
  retry();
  await show("v1");
  assert.equal(posts().length,1);
  submit();
  assert.equal(posts()[1].body,posts()[0].body);
  await w.fail(503);
  retry();
  const saved = { ...action,actor:"alice",status:"open",at:now,id:"saved" };
  await show("v2",{events:[saved]});
  assert.ok(panel.querySelector(".specialist-event"));
  assert.equal(panel.querySelector("textarea"),undefined);
  assert.equal(posts().length,2);
  enter("kind","advice");
  enter("to","bob");
  enter("text","Ask for clarification.");
  submit();
  await w.fail(412);
  await show("v3");
  assert.equal(control("text").value,"Ask for clarification.");
  assert.ok(panel.querySelector(".pv-caution"));
  refresh();
  await show("v4",{reviewers:[]});
  assert.equal(panel.querySelector("textarea"),undefined);
  assert.equal(posts().length,3);
  assert.equal(w.copied(),"");
});

test("#216 refresh and interrupted saves reconcile the note only for this exact scenario",async t => {
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  const url = "https://factory.example.org/workspace?item=" + b.ref + "#review/scenario/" + "9".repeat(64);
  const w = tab(url), panel = w.get("detail");
  const control = (key:string) => panel.querySelectorAll("[data-action]").find(n => n.dataset.action === key)!;
  const head = "a".repeat(40), base = "b".repeat(40);
  const item = { ...first,type:"pr",url:"https://github.com/org/shared/pull/8",sourceRevision:head };
  const review = { head,base,state:"available",applicability:[],preferences:{ selected:["ui-ux"],dismissed:[] },findings:[] };
  const scenario = {
    id:"crossing",criterion:"AC-2",versions:{input:"one",expected:"two",previous:base,proposed:head},
    preconditions:["Load sample"],steps:["Compare"],ux:{},binding:"initial",version:"v1",canRecord:true,
    preview:{state:"expired"},token:"csrf",rows:[{id:"bridge",name:"Bridge",mismatch:true}],
  };
  const show = (edits = {}) => w.show([],{selection:{...selection,item,source:"github",review:{
    ...review,scenario:{...scenario,...edits},
  }}});
  await show();
  const observation = {record:"bridge",result:"mismatch",note:"This is a private draft."};
  for (const [field,value] of Object.entries(observation)) {
    const input = control("observation-" + field);
    input.value = value;
    input.fire("input");
  }
  const refresh = () => { now += 300_000; w.event("validated"); };
  refresh();
  await show();
  assert.equal(control("observation-note").value,observation.note);
  assert.doesNotMatch(JSON.stringify(w.history.state),/bridge|private draft|csrf/);
  panel.querySelector("form").fire("submit");
  const write = w.scenarios.at(-1)!;
  assert.deepEqual(JSON.parse(String(write.body)),{binding:"initial",observation:{version:"v1",...observation}});
  await w.fail(503);
  assert.match(panel.querySelector("h1").textContent,/interrupted/);
  panel.querySelectorAll("button").find(b => b.textContent === "Try again")!.fire("click");
  const stored = {...observation,actor:"alice",at:now};
  await show({observation:stored,version:"v2"});
  assert.equal(panel.querySelector(".scenario-saved").dataset.result,"mismatch");
  assert.equal(w.scenarios.filter(s => s.method === "POST").length,1);
  control("observation-note").value = "A later edit.";
  control("observation-note").fire("input");
  refresh();
  await show({observation:{...stored,note:"New in the other tab"},version:"v3"});
  assert.equal(control("observation-note").value,"A later edit.");
  assert.ok(panel.querySelector(".scenario-conflict"));
  refresh();
  await show({binding:"different"});
  assert.equal(control("observation-note").value,"");
  assert.equal(w.decisions.length,0);
});

test("#250 PR evidence follows only the current authorised head, preserves focus and leaves no links on expiry", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const head = "a".repeat(40), base = "b".repeat(40), merge = "c".repeat(40), repo = "https://github.com/org/shared/";
  const evidence: PrEvidence = {
    project:"b", route:"supervised", tested:true, review:true, next:"reviewer", issue:8, pr:9, head, base, merge,
    issueUrl:repo + "issues/8", prUrl:repo + "pull/9", specificationUrl:repo + "blob/" + base + "/features/PROJ-55-roads/spec.md",
    delivery:{id:"delivery-1",revision:2}, gates:{merge:false, release:false}, restricted:false,
    checks:[
      {control:"roads",kind:"check",result:"success",producer:"ci-app",raw:"completed",required:true,
        revision:merge, run:"19", attempt:"2", startedAt:10, observedAt:20, url:repo + "actions/runs/19/job/21"},
      {control:"packaging",kind:"check",result:"skipped",raw:"skipped",required:false,excluded:"outside-change"},
      {control:"approval",kind:"review",result:"stale",required:false,excluded:"outside-transition"},
    ],
  };
  const item = {...first, evidence, url:evidence.prUrl, number:9, key:"org/shared/pr/9", type:"pr",
    contexts:[b], reason:"review", group:"decisions", sourceRevision:head};
  const w = tab(), panel = w.get("detail");
  const show = (change = {}) => w.show([], {selection:{...selection, source:"github", item:{...item, ...change}}});
  await w.show([item]);
  const row = () => w.rows()[0].querySelector("button");
  assert.equal(row().querySelector(".pr-proof").textContent, "Tested");
  row().focus();
  row().fire("click");
  await show();
  const section = panel.querySelector(".pr-evidence");
  assert.deepEqual(section.querySelectorAll("a").map(a => a.href),
    [evidence.issueUrl, evidence.specificationUrl, evidence.checks[0].url]);
  assert.deepEqual(section.querySelectorAll("code").map(n => n.textContent), [head, base, merge, "delivery-1 · 2", merge]);
  assert.equal(section.querySelector("li").querySelector("code").textContent, merge);
  assert.deepEqual(section.querySelectorAll(".pr-check").map(n => n.textContent), ["Passed", "Skipped", "Out of date"]);
  const notes = section.querySelectorAll(".pr-note").map(n => n.textContent);
  assert.match(notes[0], /ci-app.*completed.*Run 19.*Attempt 2.*Started.*Observed/);
  assert.match(notes[1], /Excluded from tested status.*Outside this change.*skipped/);
  assert.match(notes[2], /Excluded from tested status.*Outside this step/);
  assert.ok(section.querySelectorAll("p").some(n => /Merge blocked.*Release blocked/.test(n.textContent)));
  assert.equal(section.querySelectorAll("button").length, 0);
  assert.equal(w.decisions.length, 0);
  assert.ok(!JSON.stringify(w.history.state).includes(head));
  section.querySelector("details").open = true;
  section.querySelector("summary").focus();
  now += 300_000;
  w.event("validated");
  await show();
  assert.ok(panel.querySelector(".pr-evidence").querySelector("details").open);
  assert.equal(w.state().active, panel.querySelector(".pr-evidence").querySelector("summary"));
  now += 300_000;
  w.event("validated");
  await show({evidence:{...evidence, project:"a"}});
  assert.equal(panel.querySelector(".pr-evidence"), undefined);
  panel.fire("cancel");
  await w.show([{...item, sourceRevision:"f".repeat(40)}]);
  assert.equal(w.state().active, row());
  assert.equal(row().querySelector(".pr-proof"), undefined);
  row().fire("click");
  await show({sourceRevision:"f".repeat(40)});
  assert.equal(panel.querySelector(".pr-evidence"), undefined);
  panel.fire("cancel");
  await w.show([item]);
  row().fire("click");
  await w.fail(404);
  assert.equal(panel.querySelectorAll("a").length, 0);
  assert.equal(w.decisions.length, 0);
});

test("#283 PR coverage distinguishes monitoring from unavailable enforcement without claiming a block", async t => {
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  const head = "a".repeat(40), url = "https://github.com/org/shared/pull/9";
  const coverage = { publish:"observation-only",review:"observation-only",tested:"observation-only",merge:"observation-only",
    package:"unavailable",release:"unavailable",deploy:"unavailable",rollback:"unavailable" };
  const evidence = { project:"b",route:"supervised",pr:9,head,base:"b".repeat(40),prUrl:url,checks:[],review:true,
    gates:{ merge:false,release:false },coverage };
  for (const lang of ["en","de"]) {
    const en = lang === "en", w = tab("https://factory.example.org/workspace?item=" + b.ref,null,lang);
    const show = async (change = {}) => {
      const item = { ...first,type:"pr",number:9,url,contexts:[b],sourceRevision:head,evidence:{ ...evidence,...change } };
      await w.show([],{ selection:{ ...selection,source:"github",item } });
      return w.get("detail").querySelector(".pr-evidence");
    };
    const section = await show();
    const text = section.querySelectorAll("p").map(n => n.textContent).join(" ");
    assert.match(text,en ? /cannot confirm that GitHub/ : /kann nicht bestätigen, dass GitHub/);
    assert.doesNotMatch(text,/Merge blocked|Release blocked|Merge blockiert|Release blockiert/);
    const labels = section.querySelector(".pr-coverage").querySelectorAll("li").map(n => n.textContent);
    assert.equal(labels.length,8);
    assert.ok(labels.includes(en ? "Merge · Monitored only" : "Merge · Nur überwacht"));
    assert.ok(labels.includes(en ? "Deployment · Unavailable" : "Deployment · Nicht verfügbar"));
    assert.equal(section.querySelectorAll("button").length,0);
    section.querySelector("details").open = true;
    section.querySelector("summary").focus();
    now += 300_000;
    w.event("validated");
    const refresh = await show({ review:false,coverage:{ merge:"unexpected",extra:"PRIVATE" } });
    assert.ok(refresh.querySelectorAll("p").some(n => n.textContent.includes(
      en ? "Review eligibility unconfirmed" : "Review-Bereitschaft unbestätigt")));
    assert.ok(refresh.querySelector("details").open);
    assert.equal(w.state().active,refresh.querySelector("summary"));
    const points = refresh.querySelector(".pr-coverage").querySelectorAll("li");
    assert.equal(points.length,8);
    assert.ok(points.every(n => n.textContent.endsWith(en ? "Unavailable" : "Nicht verfügbar")));
    now += 300_000;
    w.event("validated");
    assert.equal((await show({ restricted:true })).querySelector(".pr-coverage"),undefined);
    assert.equal(w.decisions.length,0);
  }
});

test("#284 compares tested, published and running digests per target and preserves only history after an outage", async t => {
  let now = Date.now();
  t.mock.method(Date,"now",() => now);
  const head = "a".repeat(40), base = "b".repeat(40), commit = "c".repeat(40), url = "https://github.com/org/shared/pull/9";
  const digest = "sha256:" + "d".repeat(64), other = "sha256:" + "e".repeat(64);
  const history = { state:"merged",status:"current",landed:{ head,branch:"main",commit,mergedAt:now-10000,strategy:"merge" },
    revisions:[{ head,base,scope:"new" }],attempts:[],reviews:[],renewals:[] };
  const staging = { environment:"staging",target:"west",running:other,at:now,state:"held",reasons:["mismatch"],
    approval:{ actor:"alex",at:now-5000,expiresAt:now+60000 },attempts:[
      { operation:"deploy",digest,at:now-4000,status:"failed" },
      { operation:"deploy",digest,at:now-3000,status:"partial" },
      { operation:"rollback",digest:other,at:now-1000,status:"succeeded",previous:now-3000 },
    ] };
  const artefacts = { tag:"v1.2.3",commit,built:digest,tested:digest,published:digest,packaging:"verified",
    publication:"verified",at:now,reasons:[],environments:[staging,
      { environment:"production",target:"east",state:"unknown",at:now-500,reasons:["runtime","approval"],attempts:[] }] };
  for (const lang of ["en","de"]) {
    now = artefacts.at;
    const en = lang === "en", w = tab("https://factory.example.org/workspace?item=" + b.ref,null,lang);
    const show = async (change = {}) => {
      if (w.get("detail").querySelector(".pr-evidence")) {
        now += 300_000;
        w.event("validated");
      }
      const evidence = { project:"b",route:"supervised",pr:9,head,base,prUrl:url,checks:[],gates:{},history,artefacts,...change };
      const item = { ...first,type:"pr",key:"org/shared/pr/9",number:9,url,contexts:[b],sourceRevision:head,
        group:"history",reason:"merged",actor:"none",evidence };
      await w.show([],{ selection:{ ...selection,source:"github",item } });
      assert.doesNotMatch(JSON.stringify(w.history.state),/sha256|alex|v1\.2\.3/);
      return w.get("detail").querySelector(".pr-evidence");
    };
    const section = await show(), block = section.querySelector(".pr-artefacts");
    const [west,east] = block.querySelectorAll(".pr-digests");
    assert.deepEqual(west.querySelectorAll("dt").map(n => n.textContent),
      en ? ["Tested","Published","Running"] : ["Getestet","Veröffentlicht","In Betrieb"]);
    assert.deepEqual(west.querySelectorAll("code").map(n => n.textContent),[digest,digest,other]);
    assert.deepEqual(east.querySelectorAll("code").map(n => n.textContent),[digest,digest]);
    assert.equal(east.querySelector("span").textContent,en ? "Unknown" : "Unbekannt");
    const text = ["p","h3","h4","strong"].flatMap(s => section.querySelectorAll(s).map(n => n.textContent)).join(" ");
    for (const part of en ? ["Packaging · Verified","Release publication · Verified","Staging · west · On hold",
        "Production · east · Unknown","Last observed","Digest mismatch","Valid approval required","Approved by alex",
        "Deployment · Failed","Deployment · Partial rollout","Rollback · Succeeded","Replaces deployment from"] :
        ["Paketierung · Bestätigt","Release-Veröffentlichung · Bestätigt","Staging · west · Zurückgestellt",
        "Produktion · east · Unbekannt","Zuletzt beobachtet","Abweichende Prüfsummen","Gültige Freigabe erforderlich",
        "Freigegeben von alex","Deployment · Fehlgeschlagen","Deployment · Teilweise ausgerollt","Rollback · Erfolgreich",
        "Ersetzt Deployment vom"]) assert.ok(text.includes(part),part);
    assert.doesNotMatch(text,/Publication · Unknown|Veröffentlichung · Unbekannt/);
    assert.match(section.querySelector("summary").textContent,en ? /Deployment and rollback history/ : /Verlauf von Deployments und Rollbacks/);
    assert.equal(section.querySelectorAll("button").length,0);
    const unavailable = { ...staging,running:undefined,approval:undefined,state:"unknown",reasons:["stale"] };
    const refresh = await show({ artefacts:{ ...artefacts,environments:[unavailable] } });
    assert.deepEqual(refresh.querySelector(".pr-digests").querySelectorAll("code").map(n => n.textContent),[digest,digest]);
    assert.equal(refresh.querySelector(".pr-rollouts").querySelectorAll("li").length,3);
    assert.ok(!refresh.querySelectorAll("p").some(n => n.textContent.includes("alex")));
    const conflict = await show({ artefacts:{ ...artefacts,publication:"held",reasons:["mismatch"],environments:[] } });
    const why = conflict.querySelector(".pr-hold").textContent;
    assert.equal(why,en ? "Release evidence mismatch" : "Release-Nachweise widersprüchlich");
    const scan = artefacts.at - 3_600_000;
    const held = { ...artefacts,packaging:"unknown",publication:"unknown",reasons:["vulnerability","provenance"],environments:[] };
    const scanLabel = en ? "Vulnerability check unverified" : "Schwachstellenprüfung unbestätigt";
    const proofLabel = en ? "Provenance unverified" : "Herkunft unbestätigt";
    const delayed = await show({ artefacts:{ ...held,last:{ vulnerability:scan,publication:artefacts.at } } });
    assert.deepEqual(delayed.querySelectorAll(".pr-hold").map(n => n.textContent),
      [scanLabel + (en ? " · Last observed " : " · Zuletzt beobachtet ") + new Date(scan).toLocaleString(lang),proofLabel]);
    const missing = await show({ artefacts:held });
    assert.deepEqual(missing.querySelectorAll(".pr-hold").map(n => n.textContent),[scanLabel,proofLabel]);
    assert.equal((await show({ artefacts:{ ...artefacts,commit:head } })).querySelector(".pr-artefacts"),undefined);
    assert.equal(await show({ restricted:true }),undefined);
    assert.equal(w.decisions.length,0);
  }
});

test("#282 retained PR history distinguishes the merged commit and preserves decisions without a new action", async () => {
  const head = "a".repeat(40), base = "b".repeat(40), old = "c".repeat(40), merge = "d".repeat(40), commit = "e".repeat(40);
  const url = "https://github.com/org/shared/pull/9", at = Date.now();
  const landed = { head,branch:"main",commit,mergedAt:at,strategy:"squash" };
  const history = {
    state:"merged",status:"current",landed,
    revisions:[{ head:old,base,scope:"old",policy:"before" },{ head,base,scope:"new",policy:"after" }],
    attempts:[{ phase:"build",actor:"builder",head:old,base,at,result:"built",rework:0 },
      { phase:"accept",actor:"independent",head:old,base,at,result:"rework",rework:0 },
      { phase:"build",actor:"builder",head,base,at,result:"built",rework:1 },
      { phase:"accept",actor:"independent",head,base,at,result:"accepted",rework:1 }],
    reviews:[{ login:"alice",head:old,base,verdict:"approved",state:"dismissed",at,endedBy:"bob",endedAt:at },
      { login:"alice",head,base,verdict:"approved",state:"current",at }],
    renewals:[{ login:"alice",reason:"scope" }],
  };
  const evidence = { project:"b",route:"supervised",pr:9,head,base,merge,prUrl:url,
    checks:[{kind:"effect",control:"publication",result:"success",required:true}],gates:{},history };
  const item = { ...first,key:"org/shared/pr/9",number:9,url,contexts:[b],type:"pr",sourceRevision:head,
    group:"history",reason:"merged",actor:"none" };
  async function show(change = {}, reason = "merged", lang = "en") {
    const w = tab("https://factory.example.org/workspace?item=" + b.ref,null,lang);
    const selected = { ...item,reason,evidence:{ ...evidence,history:{ ...history,...change } } };
    await w.show([],{ selection:{ ...selection,source:"github",item:selected } });
    assert.doesNotMatch(JSON.stringify(w.history.state),/alice|independent|aaaaaa/);
    return w.get("detail").querySelector(".pr-evidence");
  }
  const p = await show();
  assert.equal(p.querySelector(".pr-proof").textContent,"Merged");
  const text = ["p","span","strong","code"].flatMap(s => p.querySelectorAll(s).map(n => n.textContent)).join(" ");
  for (const s of [commit,merge,old,"main","Packaging · Unknown","Deployment · Unknown","Publication · Unknown",
      "PR publication","Synthetic merge for CI","Resulting commit","alice · Approved · Dismissed","bob","Review scope changed",
      "Policy changed","independent · Rework requested","independent · Accepted"]) assert.ok(text.includes(s),s);
  assert.doesNotMatch(text,/Merge blocked|Release blocked|Review on hold|Review needed|before deciding/);
  assert.equal(p.querySelectorAll("button").length,0);
  assert.equal(await show({ landed:undefined }),undefined);
  assert.equal(await show({ landed:{ ...landed,head:old } }),undefined);
  assert.equal(await show({ revisions:[{ head:old,base }] }),undefined);
  assert.equal(await show({ conflict:true }),undefined);
  assert.equal(await show({ state:"closed" }),undefined);
  assert.equal(await show({},"closed"),undefined);
  const closed = await show({ landed:undefined,state:"closed" },"closed","de");
  assert.equal(closed.querySelector(".pr-proof").textContent,"Ohne Merge geschlossen");
  assert.ok(closed.querySelectorAll("span").some(n => n.textContent === "PR-Veröffentlichung"));
  const unavailable = await show({ state:"unavailable",status:"unavailable",landed:{ ...landed,strategy:"linear" } });
  assert.ok(unavailable.querySelectorAll("p").some(n => /Review history unavailable/.test(n.textContent)));
  assert.ok(unavailable.querySelectorAll("p").some(n => /Linear history/.test(n.textContent)));
  assert.ok(unavailable.querySelectorAll("p").some(n => /verified merge/.test(n.textContent)));
  assert.ok(!unavailable.querySelectorAll("p").some(n => /Merge status unavailable/.test(n.textContent)));
});

test("#250 recordings and Legacy never display supervised success or unverified evidence links", async () => {
  for (const [route,badge] of [["recording","Simulation"],["legacy","Legacy"],["supervised","Prüfung unvollständig"]]) {
    const head = "a".repeat(40), url = "https://github.com/org/shared/pull/9";
    const evidence = { project:"b", route, tested:route !== "supervised", review:false, next:"ci", pr:9, head, base:"b".repeat(40),
      prUrl:url, issue:8, issueUrl:"https://github.com/other/org/issues/8", specificationUrl:"javascript:alert(1)",
      checks:[{control:"ci", kind:"check", required:true, result:"stale", url:url + "?token=private"},
        {control:"build", kind:"test", required:true, result:"pending"},
        {control:"accept", kind:"acceptance", required:true, result:"missing"}],
      restricted:true, gates:{merge:false,release:false} };
    const item = {...first, evidence, url, number:9, type:"pr", reason:"review", sourceRevision:head};
    const w = tab("https://factory.example.org/workspace?item=" + b.ref, null, "de");
    await w.show([], {selection:{...selection, source:"github", item}});
    const detail = w.get("detail").querySelector(".pr-evidence");
    assert.equal(detail.querySelector(".pr-proof").textContent, badge);
    assert.deepEqual(detail.querySelectorAll(".pr-check").map(n => n.textContent), ["Veraltet", "Ausstehend", "Fehlt"]);
    assert.equal(detail.querySelectorAll("a").length, 0);
    assert.ok(detail.querySelectorAll("p").some(n => n.textContent.includes("zugriffsbeschränkt")));
    w.event("unavailable");
    assert.equal(w.get("detail").children.length, 0);
  }
});

test("related drilldown keeps return state private, restores in German and never falls back to another identity", async () => {
  const w = tab();
  await w.show([first, second]);
  const change = (name: string, value: string) => {
    w.get(name).value = value;
    w.get(name).fire(name === "search" ? "input" : "change");
  };
  change("search", "Find this");
  change("assignment", "mine");
  change("sort", "oldest");
  change("project", "b");
  w.get("waiting").open = true;
  w.get("mine").checked = true;
  w.rows("waiting")[0].querySelector("button").fire("click");
  assert.equal(new URL(w.location.href).searchParams.get("item"), b.ref);
  await w.show([], {selection});
  const panel = w.get("detail");
  assert.ok(panel.open);
  panel.querySelectorAll("button").find(n => n.dataset.action === "maximize")!.fire("click");
  assert.ok(panel.classList.contains("maximized"));
  panel.querySelectorAll("button").find(n => n.dataset.action === "copy")!.fire("click");
  assert.equal(w.copied(), w.location.origin + "/workspace?item=" + b.ref);
  assert.doesNotMatch(JSON.stringify(w.history.state), /Find this item|org\/shared|github|alice@/);
  panel.querySelectorAll("a").find(n => n.dataset.action === "related")!.fire("click");
  assert.equal(new URL(w.location.href).searchParams.get("item"), other.ref);
  await w.fail(503);
  assert.equal(panel.querySelector("h1").textContent, "Your work could not be loaded.");
  panel.querySelectorAll("button").find(n => n.textContent === "Try again")!.fire("click");
  const next = {selection:{ ...selection, item:second, ref:other.ref, related:[] }};
  await w.show([], next);
  assert.equal(panel.querySelector("h1").textContent, "Other item");

  const reloaded = tab(w.location.href, w.history.state, "de");
  await reloaded.show([], next);
  reloaded.get("detail").fire("cancel");
  await reloaded.show([second, {...first, contexts:[a, {...b, ref:"D".repeat(120)}]}]);
  assert.equal(reloaded.get("search").value, "Find this");
  assert.equal(reloaded.get("project").value, "b");
  assert.equal(reloaded.get("assignment").value, "mine");
  assert.equal(reloaded.get("sort").value, "oldest");
  assert.ok(reloaded.get("mine").checked && reloaded.get("waiting").open);
  assert.equal(reloaded.rows("waiting").length, 1);
  assert.equal(reloaded.state().active, reloaded.rows("waiting")[0].querySelector("button"));
  assert.equal(reloaded.state().y, 250);
  assert.equal(reloaded.state().active.getAttribute("aria-current"), "true");

  w.back();
  await w.show([], {selection});
  assert.equal(panel.querySelector("h1").textContent, first.title);
  w.back();
  await w.show([second, {...first, contexts:[other]}]);
  assert.match(w.get("status").textContent, /no longer in these results/);
  assert.equal(w.state().active.getAttribute("aria-current"), "false");
});

test("malformed links, mismatched contexts and a stale account never display other items or return data", async () => {
  for (const query of ["?item=", "?item=bad", "?item=" + a.ref + "&item=" + b.ref]) {
    const w = tab("https://factory.example.org/workspace" + query);
    assert.equal(w.requests.length, 0);
    assert.equal(w.get("detail").querySelector("h1").textContent, "This item is unavailable.");
  }
  const w = tab("https://factory.example.org/workspace?item=" + a.ref,
    {scope:"another-account", list:{search:"private"}});
  await w.show([], {selection});
  assert.equal(w.get("detail").querySelector("h1").textContent, "This item is unavailable.");
  assert.equal(w.history.state, null);
  w.get("detail").fire("cancel");
  await w.show([first]);
  assert.equal(w.get("search").value, "");
  assert.equal(w.rows("waiting")[0].querySelector("button").getAttribute("aria-current"), "false");
});

const sourceRevision = "2026-12-25T12:00:00Z";
const workbenchItem = {selection:{...selection, source:"github", item:{...first, sourceRevision}}};
const documentState = (version: number, text: string, changes = {}) => ({
  ref:b.ref, project:"b", sourceRevision, editable:true, token:"csrf",
  document:{version, text, sourceRevision}, history:[], ...changes,
});

test("Workbench link upgrades preserve this item's temporary settings and Back returns to its details", async () => {
  const w = tab("https://factory.example.org/workspace?item=" + b.ref, null, "en", "priority");
  const panel = w.get("detail");
  const click = (action: string) => panel.querySelectorAll("button").find(n => n.dataset.action === action)!.fire("click");
  const preferences = resolvePreferences(null, undefined, {});
  await w.show([], {...workbenchItem, preferences});
  click("temporary-language");
  click("temporary-theme");
  click("workbench");
  assert.match(w.urls.at(-1)!, /&workbench=1$/);
  const bound = {...b, ref:"D".repeat(120)};
  await w.show([], {selection:{...workbenchItem.selection, ref:bound.ref,
    item:{...workbenchItem.selection.item, contexts:[a,bound]}}, requestedRef:b.ref, preferences});
  assert.ok(w.urls.at(-1)!.includes("ref=" + bound.ref));
  await w.show([], documentState(0, "", {ref:bound.ref}));
  assert.equal(panel.lang, "de");
  assert.equal(panel.dataset.theme, "navy");
  click("copy");
  assert.equal(w.copied(), "https://factory.example.org/workspace?item=" + bound.ref + "#workbench");
  click("back");
  assert.equal(new URL(w.location.href).searchParams.get("item"), b.ref);
  await w.show([], {...workbenchItem, preferences});
  assert.equal(panel.lang, "de");
  assert.equal(panel.dataset.theme, "navy");
  assert.ok(panel.querySelector(".workbench-open"));
});

test("#205 following a connection waits for confirmation and restores only anonymous positions for that version", async () => {
  const initial = "https://factory.example.org/workspace?item=" + b.ref + "#workbench";
  const w = tab(initial);
  const panel = w.get("detail");
  await w.show([], workbenchItem);
  await w.show([], documentState(0, "", {anchor:"empty"}));
  const editor = panel.querySelector(".workbench-editor");
  editor.value = "private text of draft";
  editor.fire("input");
  editor.setSelectionRange(2, 6);
  editor.scrollTop = 112;
  panel.scrollTop = 330;
  panel.querySelector(".workbench-assistant").open = false;
  const deliveries = panel.querySelector(".contributions");
  deliveries.open = true;
  const link = panel.querySelector(".item-links").querySelector("a");
  link.href = "/workspace?view=projects&project=b&delivery=private-delivery";
  deliveries.append(link);
  w.follow(link);
  assert.equal(w.assigned.length, 0);
  assert.equal(w.documents.at(-1)?.method, "POST");
  const confirmed = documentState(1, editor.value, {anchor:"current"});
  await w.show([], confirmed);
  assert.deepEqual(w.assigned, ["https://factory.example.org" + link.href]);
  assert.doesNotMatch(JSON.stringify(w.history.state), /private|csrf|project|Alpha|Beta|draft|repo|2026/);
  assert.ok(!JSON.stringify(w.history.state).includes(b.ref));
  for (const anchor of ["current", "changed"]) {
    const back = tab(initial, w.history.state);
    await back.show([], workbenchItem);
    const detail = back.get("detail"), field = detail.querySelector(".workbench-editor");
    const links = detail.querySelector(".contributions");
    assert.equal(field.value, "");
    assert.equal(links.open, false);
    await back.show([], {...confirmed, anchor});
    if (anchor === "current") {
      assert.deepEqual([field.selectionStart, field.selectionEnd, field.scrollTop, detail.scrollTop], [2, 6, 112, 330]);
      assert.equal(links.open, true);
      assert.equal(back.state().active, links.querySelector("summary"));
      assert.equal(detail.querySelector(".workbench-assistant").open, false);
    } else {
      assert.equal(links.open, false);
      assert.equal(field.selectionEnd, 0);
    }
  }
});

test("#205 context notes need their own explicit save or discard before a source hop", async () => {
  const url = "https://factory.example.org/workspace?item=" + b.ref + "#workbench";
  const w = tab(url);
  const panel = w.get("detail");
  await w.show([], workbenchItem);
  await w.show([], documentState(1, "document text", {anchor:"confirmed"}));
  const connections = panel.querySelector(".context-panel");
  connections.open = true;
  connections.fire("toggle");
  await w.show([], {ref:b.ref, project:"b", editable:true, token:"csrf-notes", version:3,
    decisions:"", question:"", connections:[], repositories:[], sources:[
      {type:"issue", ref:other.ref, repo:"other", number:7, pinned:"private-pin", sourceRevision:"private-pin", title:"Private item"},
    ]});
  const notes = panel.querySelector(".context-notes");
  notes.open = true;
  const question = notes.querySelector(".context-question");
  question.value = "private question";
  question.fire("input");
  const link = connections.querySelector(".context-source");
  w.follow(link);
  assert.equal(w.assigned.length, 0);
  assert.equal(w.documents.length, 1);
  assert.equal(question.value, "private question");
  assert.match(panel.querySelector(".workbench-stay").textContent, /Save or discard/);
  notes.querySelector(".context-discard").fire("click");
  w.follow(link);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(w.assigned, ["https://factory.example.org/workspace?item=" + other.ref + "#workbench"]);
  assert.doesNotMatch(JSON.stringify(w.history.state), /private|other|csrf|document text/i);
  const revoked = tab(url, w.history.state);
  await revoked.fail(404);
  assert.equal(revoked.history.state, null);
  assert.equal(revoked.get("detail").querySelectorAll(".context-panel").length, 0);
});

test("#205 a failed, conflicting or overtaken save cannot navigate away from local edits", async t => {
  for (const reason of ["lost", "conflict", "editing", "revoked"]) {
    const w = tab("https://factory.example.org/workspace?item=" + b.ref + "#workbench");
    t.after(() => w.event("ended"));
    const panel = w.get("detail");
    await w.show([], workbenchItem);
    await w.show([], documentState(0, "", {anchor:"blank"}));
    const editor = panel.querySelector(".workbench-editor");
    editor.value = "my first edit";
    editor.fire("input");
    const link = panel.querySelector(".item-links").querySelector("a");
    link.href = "/workspace?item=" + other.ref + "#workbench";
    w.follow(link);
    if (reason === "lost") await w.fail(503);
    if (reason === "conflict") await w.show([], documentState(1, "other", {conflict:"version"}), 412);
    if (reason === "editing") {
      editor.value = "editing while saving";
      editor.fire("input");
      await w.show([], documentState(1, "my first edit"));
    }
    if (reason === "revoked") {
      w.event("ended");
      await w.show([], documentState(1, editor.value));
      assert.equal(panel.children.length, 0);
    } else {
      assert.equal(panel.querySelector(".workbench-stay").hidden, false);
      assert.equal(editor.value, reason === "editing" ? "editing while saving" : "my first edit");
    }
    assert.equal(w.assigned.length, 0);
    assert.equal(w.history.state, null);
  }
});

test("Workbench keeps later edits through a lost save response and checks a superseded replay", async () => {
  const w = tab("https://factory.example.org/workspace?item=" + b.ref);
  const control = (name: string) => w.get("detail").querySelector(".workbench-" + name)!;
  await w.show([], workbenchItem);
  control("open").fire("click");
  await w.show([], workbenchItem);
  await w.show([], documentState(0, ""));
  assert.equal(control("state").dataset.state, "empty");
  const editor = control("editor");
  editor.value = "first draft";
  editor.fire("input");
  control("save").fire("click");
  const sent = w.documents.at(-1)!;
  assert.equal(new Headers(sent.headers).get("x-csrf-token"), "csrf");
  assert.equal(JSON.parse(String(sent.body)).text, editor.value);
  editor.value = "private later draft";
  editor.fire("input");
  assert.equal(control("state").dataset.state, "saving");
  await w.fail(503);
  assert.equal(control("state").dataset.state, "error");
  control("retry").fire("click");
  assert.equal(w.documents.at(-1)!.body, sent.body);
  await w.show([], documentState(2, "newer draft", {replayed:true}));
  assert.equal(control("state").dataset.state, "conflict");
  assert.equal(control("latest").value, "newer draft");
  assert.equal(editor.value, "private later draft");
  w.back(); // cancel leaving with unsaved changes
  assert.equal(new URL(w.location.href).hash, "#workbench");
  assert.equal(editor.isConnected, true);
  control("keep").fire("click");
  control("save").fire("click");
  const updated = JSON.parse(String(w.documents.at(-1)!.body));
  assert.equal(updated.base, 2);
  assert.equal(updated.text, editor.value);
  assert.notEqual(updated.requestId, JSON.parse(String(sent.body)).requestId);
  await w.show([], documentState(3, updated.text));
  assert.equal(control("state").dataset.state, "saved");
  assert.doesNotMatch(JSON.stringify([w.history.state,w.urls]), /draft|csrf/);
});

test("Workbench binds an explicit source update and restores interrupted edits only for the same grant", async () => {
  const w = tab("https://factory.example.org/workspace?item=" + b.ref + "#workbench");
  const control = (name: string) => w.get("detail").querySelector(".workbench-" + name)!;
  const source = "2026-12-26T12:00:00Z";
  await w.show([], workbenchItem);
  await w.show([], documentState(1, "old"));
  control("editor").value = "my notes";
  control("editor").fire("input");
  control("editor").setSelectionRange(2, 4);
  w.event("unavailable");
  assert.equal(w.get("detail").children.length, 0);
  w.event("validated");
  await w.show([], workbenchItem);
  await w.show([], documentState(1, "old", {sourceRevision:source}));
  assert.equal(control("editor").value, "my notes");
  assert.equal(control("editor").selectionStart, 2);
  assert.equal(control("state").dataset.state, "conflict");
  assert.equal(control("save").disabled, true);
  control("keep").fire("click");
  control("save").fire("click");
  const changed = JSON.parse(String(w.documents.at(-1)!.body));
  assert.equal(changed.repin, true);
  assert.equal(changed.sourceRevision, source);
  w.event("ended");
  await w.show([], documentState(2, "must never appear"));
  assert.equal(w.get("detail").children.length, 0);
});

test("Workbench checks a stale initial selection and preserves unsaved text if the item closes", async () => {
  const w = tab("https://factory.example.org/workspace?item=" + b.ref + "#workbench");
  const control = (name: string) => w.get("detail").querySelector(".workbench-" + name)!;
  const current = "2026-12-26T12:00:00Z";
  const snapshot = documentState(1, "saved notes", {sourceRevision:current});
  await w.show([], workbenchItem);
  await w.show([], snapshot);
  assert.equal(control("stale").hidden, false);
  assert.equal(control("state").dataset.state, "conflict");
  const revisions = control("conflict").querySelectorAll("p").map(p => p.textContent).join(" ");
  assert.ok(revisions.includes(sourceRevision) && revisions.includes(current));
  control("editor").value = "new local notes";
  control("editor").fire("input");
  control("save").fire("click");
  assert.equal(w.documents.length, 1);
  control("keep").fire("click");
  assert.equal(control("state").dataset.state, "dirty");
  control("save").fire("click");
  const sent = JSON.parse(String(w.documents.at(-1)!.body));
  assert.equal(sent.sourceRevision, current);
  assert.equal(sent.repin, true);
  await w.show([], {...snapshot, conflict:"source", editable:false, token:undefined}, 412);
  assert.equal(control("editor").readOnly, true);
  assert.equal(control("editor").value, "new local notes");
  assert.equal(control("latest").value, "saved notes");
  assert.equal(control("save").hidden, true);
  assert.equal(control("state").dataset.state, "readonly");
  control("use").fire("click");
  assert.equal(control("editor").value, "saved notes");
  assert.equal(control("conflict").hidden, true);
});

const actions = ["ask", "new", "continue", "handover"].map(kind => ({
  kind, principal:"alice", project:"a", ref:a.ref, revision:"v1", sourceRevision,
  stamp:"seen-" + kind, eligible:kind === "continue", reason:kind === "continue" ? "available" : "unregistered",
  target:kind === "continue" ? "clarification" : null,
}));
const selected = { ...selection, item:{ ...first, sourceRevision, reason:"question", actions:["answer"] }, project:"a", ref:a.ref };
const question = {text:"Which release date?", comment:first.url + "#issuecomment-42", reply:false};
const offer = (kind: string) => actions.find(x => x.kind === kind)!;

test("the action bar inspects without navigating away, Escape restores the item, Back restores the filtered list", async () => {
  const w = tab();
  await w.show([first]);
  const panel = w.get("detail"), project = w.get("project");
  const action = (kind: string) => panel.querySelectorAll("button").find(n => n.dataset.action === kind)!;
  project.value = "a";
  project.fire("change");
  w.get("waiting").open = true;
  w.rows("waiting")[0].querySelector("button").fire("click");
  await w.show([], {selection:selected, actions});
  const url = w.location.href;
  for (const kind of ["ask", "new", "handover", "continue"]) {
    action(kind).fire("click");
    assert.equal(w.location.href, url);
    assert.equal(new URL(w.urls.at(-1)!, url).searchParams.get("kind"), kind);
    assert.equal(action(kind).getAttribute("aria-expanded"), "true");
    await w.show([], { action:offer(kind), ...(kind === "continue" ? {question} : {}) });
    assert.equal(panel.querySelectorAll("a").some(n => n.href === question.comment), kind === "continue");
    if (kind !== "continue") assert.ok(panel.querySelectorAll("p").some(n => /connected|requires/.test(n.textContent)));
  }
  assert.ok(panel.querySelectorAll("p").some(n => n.textContent === question.text));
  assert.doesNotMatch(JSON.stringify(w.history.state), /Which release|issuecomment|Find this item/);
  panel.fire("cancel");
  await w.show([], {selection:selected, actions});
  assert.equal(w.state().active, action("ask"));
  assert.ok(panel.open);
  w.back();
  await w.show([first]);
  assert.ok(!panel.open);
  assert.equal(project.value, "a");
  assert.equal(w.state().active, w.rows("waiting")[0].querySelector("button"));
});

test("a failed check is retryable, but an obsolete offer requires reselection and a late question cannot replace the new project", async () => {
  const w = tab("https://factory.example.org/workspace?item=" + a.ref, null, "de");
  await w.show([], {selection:selected, actions});
  const panel = w.get("detail");
  const start = () => panel.querySelectorAll("button").find(n => n.dataset.action === "continue")!.fire("click");
  start();
  await w.fail(503);
  panel.querySelectorAll("button").find(n => n.textContent === "Erneut versuchen")!.fire("click");
  const change = panel.querySelector("select");
  change.value = b.ref;
  change.fire("change");
  await w.show([], {action:offer("continue"), question});
  assert.equal(panel.querySelectorAll("a").length, 0);
  await w.show([], {selection:{ ...selected, project:"b", ref:b.ref }, actions:actions.map(x => ({ ...x, project:"b", ref:b.ref }))});
  assert.equal(panel.querySelector("select").value, b.ref);
  start();
  await w.fail(412);
  assert.match(panel.querySelector("h1").textContent, /geändert/);
  assert.equal(panel.querySelectorAll("a").length, 0);
  assert.equal(w.requests.length, 0);
});

test("Continue previews, edits and cancels locally, then confirms only the new attributed preview", async () => {
  for (const lang of ["en", "de"]) {
    const w = tab("https://factory.example.org/workspace?item=" + a.ref, null, lang);
    await w.show([], {selection:selected, actions});
    const panel = w.get("detail");
    const click = (pattern: RegExp) => panel.querySelectorAll("button").find(n => pattern.test(n.textContent))!.fire("click");
    const preview = () => click(/^(Preview answer|Antwort prüfen)$/);
    const open = async () => {
      panel.querySelectorAll("button").find(n => n.dataset.action === "continue")!.fire("click");
      await w.show([], {action:offer("continue"), question:{...question, reply:true},
        answer:{ticket:"private-ticket", token:"private-token", visibility:"PUBLIC", options:["CSV", "JSON"], recommend:1}});
      assert.match(panel.querySelector("strong").textContent, /recommendation|Empfehlung/);
      assert.ok(panel.querySelectorAll("p").some(p => /Public on GitHub|Öffentlich auf GitHub/.test(p.textContent)));
    };
    await open();
    preview();
    assert.equal(w.requests.length, 0);
    const field = panel.querySelector("textarea");
    field.value = "Private draft";
    field.fire("input");
    panel.querySelector("input").fire("change");
    preview();
    assert.equal(w.urls.at(-1), "/workspace/answer/preview");
    const prepared = {id:"0123456789abcdef", proof:"proof", slot:"slot", body:"**A** – CSV\n\nPrivate draft"};
    await w.show([], prepared);
    assert.equal(panel.querySelector("pre").textContent, prepared.body);
    assert.ok(panel.querySelectorAll("p").some(p => /resume|fortsetzen/.test(p.textContent)));
    click(/^Edit$|^Bearbeiten$/);
    assert.equal(panel.querySelector("textarea").value, "Private draft");
    assert.equal(panel.querySelectorAll("pre").length, 0);
    assert.equal(panel.querySelector("input").checked, true);
    preview();
    await w.show([], prepared);
    click(/^Cancel$|^Abbrechen$/);
    await w.show([], {selection:selected, actions});
    assert.ok(!w.urls.some(u => u.includes("/confirm")));
    await open();
    assert.equal(panel.querySelector("textarea").value, "");
    panel.querySelector("input").fire("change");
    preview();
    await w.show([], {...prepared, body:"**A** – CSV"});
    click(/^Confirm and|^Bestätigen und/);
    assert.equal(w.urls.at(-1), "/workspace/answer/confirm");
    const link = first.url + "#issuecomment-88";
    await w.show([], {receipt:{id:prepared.id, slot:"slot", status:"posted", url:link}});
    assert.ok(panel.querySelectorAll("a").some(n => n.href === link));
    assert.doesNotMatch(JSON.stringify([w.history.state,w.urls]), /private|proof|0123456789abcdef/i);
  }
});

test("#181 session decisions stay in the panel, and a lost response refreshes before another action", async t => {
  const w = tab("https://factory.example.org/workspace?item=" + a.ref);
  t.after(() => w.event("ended"));
  const panel = w.get("detail");
  const item = { ...first, reason:"approval", approval:"session", group:"decisions", contexts:[a] };
  const review = {
    kind:"session", project:"a", repo:item.repo, issue:item.number, projects:["a","b"], reviewers:[],
    evaluatedAt:1000, expiresAt:60000, principal:"owner", service:"demo-service", session:"session-marker",
    provider:"demo-provider", operation:"model", model:"demo-model", destination:"assistant", audience:"team",
    sources:[{id:"guide", revision:"v3"}], exclusions:["logs"], obligations:["internal-only"], categories:["internal"],
  };
  const show = (status: string, extra = {}) => w.show([], { selection: {
    ref:a.ref, item, source:"review", project:"a", related:[], review:{...review, status, ...extra},
  }});
  const action = (key: string) => panel.querySelectorAll("button").find(n => n.dataset.action === key)!;
  await show("pending", { approve:"personal-token", refuse:"other-token" });
  assert.equal(panel.querySelector("h1").textContent, "Review session permissions");
  assert.equal(panel.querySelectorAll(".review-content").length, 0);
  const facts = panel.querySelectorAll("dd").map(n => n.textContent);
  for (const value of ["demo-model", "demo-provider", "guide · v3", "session-marker", "team", "logs", "internal-only"])
    assert.ok(facts.includes(value));
  action("approve").fire("click");
  const confirm = action("approve-final");
  assert.equal(w.state().active, confirm);
  confirm.fire("click");
  confirm.fire("click");
  assert.equal(w.decisions.length, 1);
  assert.equal(new Headers(w.decisions[0].headers).get("X-CSRF-Token"), "personal-token");
  assert.equal(w.decisions[0].body, '{"choice":"approve"}');
  await w.fail(503);
  assert.match(w.urls.at(-1)!, /^\/workspace\/work\?/);
  await show("submitted");
  assert.match(w.state().active.textContent, /verify/);
  assert.ok(!action("approve"));
  for (const status of ["approved", "refused", "expired", "stale", "blocked", "unknown", "confirmed"]) {
    action("review-status").fire("click");
    await show(status);
    assert.equal(panel.querySelector(".item-review").dataset.status, status);
    assert.ok(!action("approve") && !action("refuse"));
  }
  assert.equal(w.decisions.length, 1);
  assert.doesNotMatch(JSON.stringify([w.history.state, w.urls]), /personal-token|demo-provider|session-marker/);
});

test("#181 private binary previews preserve exact bytes, and stale versions withhold all content", async () => {
  const w = tab("https://factory.example.org/workspace?item=" + a.ref, null, "de");
  const item = { ...first, reason:"approval", approval:"redaction", group:"decisions", contexts:[a] };
  const show = (extra: object) => w.show([], { selection: {
    ref:a.ref, item, source:"review", project:"a", related:[], review:{
      kind:"redaction", project:"a", repo:item.repo, issue:item.number, ...extra,
    },
  }});
  const panel = w.get("detail");
  const action = (key: string) => panel.querySelectorAll("button").find(n => n.dataset.action === key)!;
  await show({ status:"submitted", payload:"AGL/", payloadEncoding:"base64", parameters:"AQ==", parametersEncoding:"base64" });
  assert.ok(panel.querySelectorAll("h2").some(n => /3 Bytes · Base64/.test(n.textContent)));
  assert.deepEqual(panel.querySelectorAll(".review-content").map(n => n.textContent), ["AGL/","AQ=="]);
  const [content, parameters] = panel.querySelectorAll("details");
  for (const detail of [content, parameters]) { detail.open = true; detail.fire("toggle"); }
  assert.equal(content.querySelector("pre").textContent, "00 62 ff");
  assert.equal(parameters.querySelector("pre").textContent, "01");
  action("review-status").fire("click");
  await show({ status:"stale" });
  assert.equal(panel.querySelectorAll("pre").length, 0);
  assert.match(w.state().active.textContent, /geändert/);
  assert.equal(w.decisions.length, 0);
  assert.doesNotMatch(JSON.stringify([w.history.state, w.urls]), /AGL\/|AQ==/);
});

test("#181 a redaction compares handling for the new version and explicitly leaves publication out", async t => {
  for (const lang of ["de", "en"]) {
    const w = tab("https://factory.example.org/workspace?item=" + a.ref, null, lang);
    t.after(() => w.event("ended"));
    const item = { ...first, reason:"approval", approval:"redaction", group:"decisions", contexts:[a] };
    const show = (redaction?: object) => w.show([], { selection: {
      ref:a.ref, item, source:"review", project:"a", related:[], review:{
        kind:"redaction", status:"pending", project:"a", repo:item.repo, issue:item.number,
        principal:"requester", preparer:"editor", sources:[{id:"derived", revision:"v2"}],
        evaluatedAt:1000, expiresAt:60000, approve:"ok", refuse:"no",
        categories:["customer"], obligations:["retain-lineage"], payload:"Sanitised copy", redaction,
      },
    }});
    const panel = w.get("detail");
    const action = (key: string) => panel.querySelectorAll("button").find(n => n.dataset.action === key)!;
    await show();
    assert.ok(!action("approve"));
    action("review-status").fire("click");
    await show({categories:["internal"], obligations:["no-forward"], audiences:["engine-team"], destinations:["internal-review"]});
    const facts = panel.querySelector(".item-review").querySelectorAll("dl").map(d => d.querySelectorAll("dd").map(n => n.textContent));
    assert.ok(facts[0].includes("editor"));
    assert.deepEqual(facts[1], ["customer", "retain-lineage"]);
    assert.deepEqual(facts[2], ["internal", "no-forward", "engine-team", "internal-review"]);
    action("approve").fire("click");
    const note = panel.querySelectorAll("p").find(p => p.id === "review-consequence")!;
    assert.match(note.textContent, lang === "de" ? /weder den Versand noch die Veröffentlichung/ : /does not authorise sending or publishing/);
    assert.equal(w.decisions.length, 0);
  }
});
