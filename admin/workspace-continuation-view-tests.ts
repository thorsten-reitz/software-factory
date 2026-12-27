import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTINUATION_JS } from "./workspace-continuation-view.ts";

// Run the served panel against a controlled request queue. The Linux browser
// suite also checks focus, scrolling, language and the real host contract.
class Element extends EventTarget {
  children: Element[] = [];
  className: string;
  textContent: string;
  dataset: Record<string, string> = {};
  open = true;
  value = "";
  disabled = false;
  focused = false;
  isConnected = true;
  constructor(_: string, text = "", name = "") {
    super();
    this.className = name;
    this.textContent = text;
  }
  setAttribute() {}
  focus() { this.focused = true; }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) {
    for (const child of this.children) child.isConnected = false;
    this.children = nodes;
  }
  fire(name = "click") { this.dispatchEvent(new Event(name)); }
  querySelector(selector: string): Element | undefined {
    if (this.className.split(" ").includes(selector.slice(1))) return this;
    for (const child of this.children) {
      const result = child.querySelector(selector);
      if (result) return result;
    }
  }
}

const settings = { driver: "recording", provider: "demo", model: "model-a", effort: "low" };
const other = { ...settings, model: "model-b", effort: "high" };
const session = { id: "earlier", phase: "build", status: "paused", settings, attempts: [
  { sequence: 1, outcome: "interrupted", startedAt: "2026-12-27T06:00:00Z" },
] };
const scope = { ref: "item", project: "roads" };

function fixture(enabled = true) {
  const panel = new Element("details"), connections = new Element("details");
  const editor = Object.assign(new Element("textarea"), { value: "road and road", selectionStart: 9, selectionEnd: 13,
    selectionDirection: "backward", scrollTop: 50, setSelectionRange(start: number, end: number, direction: string) {
      this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
    } });
  const doc = { continuation: enabled, editable: true, anchor: "original", document: { version: 1 } };
  const state = { current: true, clean: true, restarted: false };
  const requests: { url: string; options: RequestInit; send: (res: Response) => void }[] = [];
  const fetch = (url: string, options: RequestInit) => new Promise<Response>(send => requests.push({url, options, send}));
  const args = { panel, editor, connections, selection: scope,
    live: () => true, clean: () => state.clean, documentState: () => doc };
  let timer: (() => void) | undefined;
  const sync = new Function("el", "state", "args", "fetch", "setTimeout", "clearTimeout",
    'const login="sam", revision="map", scope="account", lang="de";' +
    'const sessionGuard={restart(){state.restarted=true}}, currentWorkspaceScope=live=>live() && state.current;' +
    CONTINUATION_JS + ';return continuationPanel(args);')(
      (...args: ConstructorParameters<typeof Element>) => new Element(...args), state, args, fetch,
      (fn: () => void) => { timer = fn; }, () => { timer = undefined; });
  const find = (key: string) => panel.querySelector(".continuation-" + key);
  const get = (key: string) => {
    const node = find(key);
    assert.ok(node, "Expected " + key);
    return node;
  };
  const show = async (patch = {}, status = 200) => {
    requests.shift()!.send(Response.json({ login: "sam", revision: "map", ...scope, version: 1,
      base: "base1", token: "csrf", settings, options: [{ ...settings, id: "one" }, { ...other, id: "two" }],
      status: "ready", reasons: [], checkpoint: {state: "current", at: "2026-12-27T10:00:00Z"},
      observed: {last: "source-read", dirty: false, head: "rev1"}, statement: "I checked the road.",
      outstanding: "Verify connectivity.", handover: {preview: "<img>safe text</img>", name: "off.md", sourceRevision: "v1"},
      sessions: [session], canResume: true, canRetry: true, ...patch }, {status}));
    await new Promise(resolve => setImmediate(resolve));
  };
  const read = () => {
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.method, undefined);
    assert.equal(requests[0].options.body, undefined);
  };
  const idle = () => { assert.equal(timer, undefined); assert.equal(requests.length, 0); };
  const poll = () => { assert.ok(timer); timer(); read(); };
  const command = () => {
    assert.equal(requests.length, 1);
    const { url, options } = requests[0];
    assert.equal(url, "/workspace/continuation?revision=map&ref=item&scope=account");
    assert.equal(options.method, "POST");
    assert.equal(new Headers(options.headers).get("x-csrf-token"), "csrf");
    return JSON.parse(String(options.body));
  };
  sync();
  return { panel, doc, editor, get, find, show, sync, state, poll, idle, read, command };
}

test("#208 only a verified checkpoint and a clean document allow the original session to resume", async () => {
  const { doc, sync, show, get, find, idle, state, command } = fixture(false);
  idle();
  doc.continuation = true;
  sync();
  await show({ checkpoint: {state: "missing"}, reasons: ["checkpoint"] });
  assert.equal(find("resume"), undefined);
  assert.equal(get("checkpoint").dataset.state, "missing");
  get("refresh").fire();
  await show();
  assert.match(get("statement").textContent, /I checked/);
  assert.match(get("observed").textContent, /Datei gelesen/);
  assert.doesNotMatch(get("observed").textContent, /I checked/);
  const resume = get("resume");
  state.clean = false;
  sync();
  assert.ok(resume.disabled);
  resume.fire();
  idle();
  state.clean = true;
  sync();
  resume.fire();
  resume.fire();
  assert.deepEqual(command(), {action:"resume", base:"base1"});
  await show({ status: "requested" });
  assert.equal(find("resume"), undefined);
  assert.equal(find("retry"), undefined);
});

test("#208 recovering a lost acknowledgement and polling only read the existing attempt", async () => {
  const { show, get, find, idle, read, poll } = fixture();
  await show();
  get("resume").fire();
  await show({}, 503);
  assert.equal(get("status").dataset.state, "error");
  assert.equal(find("resume"), undefined);
  get("refresh").fire();
  read();
  await show({ status: "requested" });
  poll();
  await show({ status: "unknown" });
  idle();
  assert.equal(find("retry"), undefined);
  get("refresh").fire();
  read();
  await show({ status: "resumed", decision: {action:"resume", actor:"sam", settings, at:1700000000000} });
  assert.equal(get("decision").dataset.action, "resume");
  assert.equal(find("resume"), undefined);
  idle();
});

for (const transfer of [true, false]) {
  test("#208 confirm the exact retry settings with transfer " + transfer, async () => {
    const { editor, show, get, find, idle, read, command } = fixture();
    await show();
    assert.equal(find("preview"), undefined);
    get("retry").fire();
    read();
    await show({ base:"new-base" });
    assert.equal(get("preview").textContent, "<img>safe text</img>");
    assert.match(get("source").textContent, /off.md.*v1/);
    const confirm = get("confirm");
    assert.ok(confirm.disabled);
    confirm.fire();
    idle();
    get("transfer").fire();
    assert.ok(!confirm.disabled);
    get("option").value = "two";
    get("option").fire("change");
    assert.ok(confirm.disabled);
    assert.match(get("choice").textContent, /model-b/);
    confirm.fire();
    idle();
    get(transfer ? "transfer" : "none").fire();
    assert.ok(confirm.focused);
    confirm.fire();
    confirm.fire();
    assert.deepEqual(command(), { action:"retry", base:"new-base", option:"two", transfer });
    await show({status:"retried", decision:{action:"retry", actor:"sam", settings:other, at:1700000000000, transfer}});
    assert.equal(get("decision").dataset.transfer, transfer ? "yes" : "no");
    assert.equal(find("preview"), undefined);
    assert.equal(editor.value, "road and road");
  });
}

test("#208 decline a transfer or cancel setup without carrying any decision over to the next preview", async () => {
  const { get, show, find, idle, command } = fixture();
  await show();
  get("retry").fire();
  await show();
  get("transfer").fire();
  const previous = get("confirm");
  get("cancel").fire();
  previous.fire();
  idle();
  assert.equal(find("preview"), undefined);
  get("retry").fire();
  await show({ handover: undefined });
  assert.ok(get("confirm").disabled);
  assert.equal(find("transfer"), undefined);
  get("none").fire();
  get("confirm").fire();
  assert.equal(command().transfer, false);
  await show({ conflict:true }, 412);
  assert.equal(find("retry"), undefined);
  assert.equal(find("resume"), undefined);
  assert.equal(get("reason").dataset.reason, "conflict");
});

test("#208 return from permitted session history with the draft, scroll and backward selection intact", async () => {
  const { editor, get, show, read, state, sync, idle } = fixture();
  const sessions = [session, { ...session, id:"latest", retryOf:"earlier", settings:other }];
  await show({sessions});
  state.clean = false;
  sync();
  get("history").fire();
  read();
  await show({sessions});
  assert.match(get("attempt").textContent, /Unterbrochen/);
  get("parent").fire();
  assert.ok(get("session").focused);
  editor.selectionStart = editor.selectionEnd = editor.scrollTop = 0;
  get("back").fire();
  assert.ok(editor.focused);
  assert.equal(editor.value, "road and road");
  assert.deepEqual([editor.selectionStart, editor.selectionEnd, editor.selectionDirection, editor.scrollTop],
    [9, 13, "backward", 50]);
  idle();
});

test("#208 stale replies and permission changes never repopulate a released handover", async () => {
  const { panel, state, doc, get, find, sync, show, idle } = fixture();
  await show();
  get("retry").fire();
  panel.open = false;
  panel.fire("toggle");
  await show();
  assert.equal(find("preview"), undefined);
  panel.open = true;
  panel.fire("toggle");
  await show();
  get("retry").fire();
  await show();
  assert.ok(find("preview"));
  doc.document.version++;
  sync();
  assert.equal(find("preview"), undefined);
  await show({version:2, status:"blocked", token:undefined, reasons:["permission"]});
  assert.equal(get("reason").dataset.reason, "permission");
  assert.equal(find("retry"), undefined);
  get("refresh").fire();
  await show({version:2, project:"another"});
  assert.ok(state.restarted);
  assert.equal(find("resume"), undefined);
  idle();
});
