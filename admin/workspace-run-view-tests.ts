import assert from "node:assert/strict";
import { test } from "node:test";
import { RUN_JS } from "./workspace-run-view.ts";

// Drive the served script. A manual clock distinguishes read-only polling
// from user-initiated writes, including when a response never reaches us.
class Element extends EventTarget {
  children: Element[] = [];
  className: string;
  textContent: string;
  dataset: Record<string, string> = {};
  open = true;
  disabled = false;
  focused = false;
  constructor(_: string, text = "", name = "") {
    super();
    this.className = name;
    this.textContent = text;
  }
  setAttribute() {}
  contains() { return false; }
  focus() { this.focused = true; }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  fire(name: string) { this.dispatchEvent(new Event(name)); }
  find(key: string): Element | undefined {
    if (this.className.split(" ").includes("run-" + key)) return this;
    for (const child of this.children) {
      const found = child.find(key);
      if (found) return found;
    }
  }
}

function fixture(run = true) {
  const panel = new Element("details"), connections = new Element("details");
  const editor = Object.assign(new Element("textarea"), { value: "🛣️ roads roads", selectionStart: 10, selectionEnd: 15 });
  const doc = { run, assistant: true, editable: true, document: { version: 1 } };
  const state = { current: true, clean: true, restarted: false, proposals: 0 };
  const requests: { url: string; options: RequestInit; send: (res: Response) => void }[] = [];
  const fetch = (url: string, options: RequestInit) => new Promise<Response>(send => requests.push({url, options, send}));
  const args = {
    panel, editor, connections, selection: { ref: "item", project: "roads" },
    live: () => true, clean: () => state.clean, documentState: () => doc,
    onProposal: () => state.proposals++,
  };
  let timer: (() => void) | undefined;
  const schedule = (fn: () => void) => { timer = fn; };
  const sync = new Function("el", "state", "args", "fetch", "document", "setTimeout", "clearTimeout",
    'const login="sam", revision="map", scope="account", lang="de";' +
    'const sessionGuard={restart(){state.restarted=true}}, currentWorkspaceScope=live=>live() && state.current;' +
    RUN_JS + ';return runPanel(args);')(
      (...args: ConstructorParameters<typeof Element>) => new Element(...args), state, args, fetch, {},
      schedule, () => { timer = undefined; });
  const get = (key: string) => {
    const node = panel.find(key);
    assert.ok(node, "Expected " + key);
    return node;
  };
  const show = async (patch = {}, status = 200) => {
    requests.shift()!.send(Response.json({ login: "sam", revision: "map", ...args.selection, version: 1,
      base: "base1", token: "csrf", steps: ["read","tool","proposal"], actor: "sam", service: "worker",
      tool: "issue-reader", destination: "preview", completed: 0, status: "ready", ...patch }, {status}));
    await new Promise(resolve => setImmediate(resolve));
  };
  const poll = () => { assert.ok(timer); timer(); assert.equal(requests[0].options.method, undefined); };
  const idle = () => { assert.equal(timer, undefined); assert.equal(requests.length, 0); };
  const command = () => {
    const { url, options } = requests[0];
    assert.equal(url, "/workspace/run?revision=map&ref=item&scope=account");
    assert.equal(options.method, "POST");
    assert.equal(new Headers(options.headers).get("x-csrf-token"), "csrf");
    return JSON.parse(String(options.body));
  };
  sync();
  return { panel, editor, doc, state, sync, get, show, requests, command, poll, idle };
}

const progress = {
  completed: 1, stop: "stop-key", correlation: "request-ref",
  last: { operation: "source-read", result: "observed", at: 1700000000000 },
  file: { name: "roads.md", revision: "pinned", bytes: 30, preview: "<script>plain text</script>" },
};
const confirmed = { ...progress, status: "confirmed", completed: 3, canPropose: true, stop: undefined };

test("#207 unavailable runners have no controls, starts require an exact selection from a clean draft", async () => {
  const { panel, doc, sync, show, idle, editor, state, get, command } = fixture(false);
  assert.equal(get("status").dataset.state, "unsupported");
  assert.equal(panel.find("start"), undefined);
  idle();
  doc.run = true;
  sync();
  await show({ review: true });
  assert.deepEqual(get("plan").children.map(step => step.dataset.kind), ["read", "tool", "proposal"]);
  assert.match(get("review").textContent, /unabhängige Person/);
  assert.match(get("effect").textContent, /nicht möglich/);
  const start = get("start");
  for (const text of ["", "   ", "\ud83d", "a".repeat(16001)]) {
    editor.value = text;
    editor.selectionStart = 0;
    editor.selectionEnd = text.length;
    editor.fire("select");
    assert.ok(start.disabled);
    start.fire("click");
    idle();
  }
  Object.assign(editor, { value: "🛣️ roads roads", selectionStart: 10, selectionEnd: 15 });
  state.clean = false;
  sync();
  assert.ok(start.disabled);
  start.fire("click");
  idle();
  state.clean = true;
  sync();
  assert.ok(!start.disabled);
  start.fire("click");
  start.fire("click");
  assert.deepEqual(command(), { action: "start", base: "base1", version: 1, start: 10, end: 15,
    selection: "roads", lang: "de" });
  await show({}, 503);
  assert.equal(get("status").dataset.state, "error");
  assert.equal(panel.find("start"), undefined);
  idle();
});

test("#207 reconnect and approval polling only read, stopping needs fresh confirmation even with dirty edits", async () => {
  const { panel, state, sync, show, get, poll, idle, command, requests } = fixture();
  await show({}, 503);
  get("refresh").fire("click");
  assert.equal(requests[0].options.method, undefined);
  await show({ ...progress, status: "blocked", reason: "approval" });
  assert.equal(get("reason").dataset.reason, "approval");
  poll();
  const running = { ...progress, status: "in-flight" };
  await show(running);
  get("stop").fire("click");
  assert.ok(get("confirm").focused);
  get("cancel").fire("click");
  assert.ok(get("stop").focused);
  get("stop").fire("click");
  const old = get("confirm");
  poll();
  await show(running);
  assert.equal(get("confirm"), old);
  poll();
  await show({ ...running, stop: "new-key" });
  old.fire("click");
  assert.equal(requests.length, 0);
  state.clean = false;
  sync();
  get("stop").fire("click");
  get("confirm").fire("click");
  assert.deepEqual(command(), { action: "stop", stop: "new-key" });
  await show({ ...progress, status: "unknown", reason: "uncertain", stopRequested: true });
  assert.ok(get("requested").textContent);
  assert.match(get("last").textContent, /Datei gelesen/);
  assert.equal(panel.find("stop"), undefined);
  assert.equal(panel.find("start"), undefined);
  idle();
});

test("#207 confirmed inspection is inert, a lost proposal reply is recovered in the conversation by reading once", async () => {
  const { panel, editor, show, get, state, requests, idle, command } = fixture();
  await show(confirmed);
  assert.equal(get("file").children.at(-1)?.textContent, progress.file.preview);
  assert.equal(state.proposals, 0);
  idle();
  get("diff").fire("click");
  assert.deepEqual(command(), { action: "propose", base: "base1" });
  await show({}, 503);
  assert.equal(state.proposals, 0);
  for (let i = 0; i < 2; i++) {
    get("refresh").fire("click");
    assert.equal(requests[0].options.method, undefined);
    await show({ ...confirmed, proposed: true });
    assert.equal(state.proposals, 1);
    assert.equal(panel.find("diff"), undefined);
    assert.equal(editor.value, "🛣️ roads roads");
    idle();
  }
});

test("#207 stale and superseded replies cannot expose previous file contents or enable edits", async () => {
  const { panel, doc, sync, get, show, state, idle } = fixture();
  await show(confirmed);
  doc.document.version++;
  sync();
  assert.equal(get("status").focused, false);
  assert.equal(panel.find("file"), undefined);
  await show({ ...confirmed, reason: "stale", conflict: true }, 412);
  assert.equal(get("reason").dataset.reason, "stale");
  assert.equal(panel.find("diff"), undefined);
  assert.equal(panel.find("file"), undefined);
  get("refresh").fire("click");
  panel.open = false;
  panel.fire("toggle");
  await show({ ...confirmed, version: 2 });
  assert.equal(panel.find("file"), undefined);
  panel.open = true;
  panel.fire("toggle");
  state.current = false;
  await show({ ...confirmed, version: 2 });
  assert.equal(panel.find("file"), undefined);
  idle();
});

test("#207 a mismatched project restarts the session without rendering the result", async () => {
  const { panel, show, state, idle } = fixture();
  await show({ ...confirmed, project: "other" });
  assert.ok(state.restarted);
  assert.equal(panel.find("file"), undefined);
  idle();
});
