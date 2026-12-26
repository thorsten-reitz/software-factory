import assert from "node:assert/strict";
import { test } from "node:test";
import { WORK_JS } from "./workspace-work.ts";

// Exercise the served script against a small DOM and independent history entries.
function tab(initial = "https://factory.example.org/workspace", saved: unknown = null, lang = "en") {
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
    open = false;
    showModal() { this.open = true; }
    close() { this.open = false; }
    scrollIntoView() {}
    hasAttribute(key: string) { return this.attributes.has(key); }
    cloneNode() { return Object.assign(new Node(this.tagName), { href:this.href }); }
    children: Node[] = [];
    parent?: Node;
    hidden = false;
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
  const location = { origin: "https://factory.example.org", href: initial };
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
  const win = Object.assign(new EventTarget(), { history, scrollY: 250, scrollTo(_: number, top: number) { y = top; } });
  let clipboard = "";
  const projects = Object.assign(new Node("a"), {href:location.origin + "/workspace?view=projects"});
  const doc = {
    querySelectorAll: (selector: string) => selector === "nav a" ? [projects] : [], documentElement: { lang, dataset: { theme: "navy" } }, body: { dataset: identity }, get activeElement() { return active; },
    getElementById: (id: string) => get(id.slice(5)), createElement: (tag: string) => new Node(tag),
  };
  const requests: ((r: Response) => void)[] = [];
  const urls: string[] = [];
  const fetch = (url: string) => {
    urls.push(url);
    assert.match(url, /^\/workspace\/(?:work\?revision=v1(?:&ref=[a-zA-Z0-9_-]+)?|answer\/(?:preview|confirm)|action\?revision=v1&ref=[a-zA-Z0-9_-]+&kind=\w+&stamp=[a-zA-Z0-9_-]+&scope=alice-v1)$/);
    return new Promise<Response>(resolve => requests.push(resolve));
  };
  new Function("document","window","sessionGuard","fetch","Option","location","navigator", WORK_JS)(
    doc, win, { restart() { ++restarts; } }, fetch, Node, location, { clipboard:{ writeText:async (value: string) => { clipboard = value; } } },
  );
  return {
    get, requests, urls, history, location, projects, copied: () => clipboard, state: () => ({ active, y, restarts }),
    back: history.back,
    event: (name: string) => win.dispatchEvent(new Event("session-" + name)),
    rows: (id = "decisions") => get(id).querySelectorAll("li[data-key]"),
    async fail(status: number) {
      requests.shift()!(new Response("", {status}));
      await new Promise(resolve => setImmediate(resolve));
    },
    async show(items: unknown[], extra = {}) {
      requests.shift()!(Response.json({ ...identity, projects: [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], items, ...extra }));
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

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
