import assert from "node:assert/strict";
import { test } from "node:test";
import { WORK_JS } from "./workspace-work.ts";

// Small DOM for the script actually served to the tab. No storage or item detail API.
function tab() {
  let y = 0, restarts = 0, active: Node;
  class Node extends EventTarget {
    tagName: string;
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    classList = { toggle() {} };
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
  const identity = { login: "alice", revision: "v1" };
  const win = Object.assign(new EventTarget(), { scrollY: 250, scrollTo(_: number, top: number) { y = top; } });
  const doc = {
    documentElement: { lang: "en" }, body: { dataset: identity }, get activeElement() { return active; },
    getElementById: (id: string) => get(id.slice(5)), createElement: (tag: string) => new Node(tag),
  };
  const requests: ((r: Response) => void)[] = [];
  const fetch = (url: string) => {
    assert.equal(url, "/workspace/work?revision=v1");
    return new Promise<Response>(resolve => requests.push(resolve));
  };
  new Function("document","window","sessionGuard","fetch","Option","location", WORK_JS)(
    doc, win, { restart() { ++restarts; } }, fetch, Node, { origin: "https://factory.example.org" },
  );
  return {
    get, requests, state: () => ({ active, y, restarts }),
    event: (name: string) => win.dispatchEvent(new Event("session-" + name)),
    rows: (id = "decisions") => get(id).querySelectorAll("li[data-key]"),
    async show(items: unknown[], extra = {}) {
      requests.shift()!(Response.json({ ...identity, projects: [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }], items, ...extra }));
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test("My Work filters one shared row, restores focus and selection on refresh, then forgets stale results", async () => {
  const { get, requests, state, event, rows, show } = tab();
  const item = { key: "q", repo: "org/repo", number: 7, group: "decisions", title: "Question", projects: ["a", "b"],
    assignment: "mine", assignmentSource: "assignees", reason: "question", actor: "you", actions: ["answer"],
    since: "2026-03-04", url: "https://github.com/org/repo/issues/7" };
  const other = { ...item, key: "r", number: 8, projects: ["a"], title: "Review", assignment: "others", since: "2026-01-03" };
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
  get("refresh").fire("click");
  await show([item, other]);
  assert.equal(state().active, rows()[0].querySelector("button"));
  assert.equal(state().y, 250);
  assert.equal(state().active.getAttribute("aria-expanded"), "true");
  assert.equal(get("search").value, "#7");
  get("refresh").fire("click");
  await show([{ ...item, assignment: "others" }, other]);
  assert.deepEqual(keys(), []);
  get("reset").fire("click");
  assert.deepEqual(keys(), ["q", "r"]);
  get("refresh").fire("click");
  event("unavailable");
  await show([item]);
  assert.deepEqual(keys(), []);
  assert.ok(get("results").hidden);
  event("validated");
  await show([other], { revision: "v2" });
  assert.equal(state().restarts, 1);
});
