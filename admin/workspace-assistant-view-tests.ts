import assert from "node:assert/strict";
import { test } from "node:test";
import { ASSISTANT_JS } from "./workspace-assistant-view.ts";

// Drive the served script across document saves, panel disclosures and
// delayed responses. The browser suite supplies the real editor and host.
class Element extends EventTarget {
  children: Element[] = [];
  className: string;
  textContent: string;
  dataset: Record<string, string> = {};
  value = "";
  open = true;
  disabled = false;
  constructor(_: string, text = "", name = "") {
    super();
    this.className = name;
    this.textContent = text;
  }
  setAttribute() {}
  focus() {}
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  fire(name: string) { this.dispatchEvent(new Event(name)); }
  find(key: string): Element | undefined {
    if (this.className.split(" ").includes("assistant-" + key)) return this;
    for (const child of this.children) {
      const found = child.find(key);
      if (found) return found;
    }
  }
}

const turn = {
  id: "turn1", author: "sam", at: "2026-12-27T10:00:00Z", version: 1, sourceRevision: "pinned",
  start: 7, end: 12, action: "edit", prompt: "Emphasise", answer: "Reply",
  citations: [{repo: "off/r", number: 4, sourceRevision: "other"}],
  hunks: [{ start: 7, end: 12, before: "roads", after: "**roads**", state: "pending" }],
};

function fixture(lang = "de") {
  const panel = new Element("details"), connections = new Element("details");
  const draft = {} as { dirtyAssistant(): boolean };
  const editor = Object.assign(new Element("textarea"), { value: "roads, roads", selectionStart: 7, selectionEnd: 12 });
  const doc = { assistant: true, editable: true, document: { version: 1 }, sourceRevision: "pinned" };
  const state = { current: true, clean: true, restarted: false, reconciled: 0 };
  const requests: { url: string; options: RequestInit; send: (res: Response) => void }[] = [];
  const fetch = (url: string, options: RequestInit) => new Promise<Response>(send => requests.push({url, options, send}));
  const args = {
    panel, editor, connections, draft, selection: { ref: "item", project: "roads" },
    live: () => true, clean: () => state.clean, documentState: () => doc,
    reconcile: () => { state.reconciled++; doc.document.version++; },
  };
  const sync = new Function("el", "state", "args", "fetch", "document", "lang",
    'const login="sam", revision="map", scope="account";' +
    'const sessionGuard={restart(){state.restarted=true}}, currentWorkspaceScope=live=>live() && state.current;' +
    ASSISTANT_JS + ';return assistantPanel(args);')(
      (...args: ConstructorParameters<typeof Element>) => new Element(...args), state, args, fetch, {}, lang);
  const get = (key: string) => {
    const node = panel.find(key);
    assert.ok(node, "Expected " + key);
    return node;
  };
  const show = async (patch = {}, status = 200) => {
    requests.shift()!.send(Response.json({ login: "sam", revision: "map", ...args.selection, version: 1,
      editable: true, base: "base1", token: "csrf", sourceRevision: doc.sourceRevision, turns: [], ...patch }, {status}));
    await new Promise(resolve => setImmediate(resolve));
  };
  const prompt = (text: string) => { get("prompt").value = text; get("prompt").fire("input"); };
  const command = () => JSON.parse(String(requests[0].options.body));
  sync();
  return { panel, editor, draft, connections, state, sync, prompt, get, show, requests, command };
}

for (const lang of ["en", "de"]) {
  test("#226 display separate routes and preserve the local draft when assistance changes (" + lang + ")", async () => {
    const { get, show, panel, requests, prompt } = fixture(lang);
    const engineering = { mode: "legacy", reason: "observed" };
    await show({ routes: { local: true, assistance: { mode: "live", reason: "live" }, engineering } });
    assert.match(get("assistance").textContent, lang === "en" ? /Supervised live assistance/ : /Beaufsichtigte Live-Assistenz/);
    assert.match(get("engineering").textContent, lang === "en" ? /Legacy.*would hold/ : /Legacy.*sperren/);
    assert.equal(get("preview").textContent, lang === "en" ? "Local preview" : "Lokale Vorschau");
    prompt("OFF draft");
    get("refresh").fire("click");
    assert.equal(panel.find("assistance"), undefined);
    assert.equal(requests[0].options.body, undefined);
    await show({ routes: { local: true, assistance: { mode: "unavailable", reason: "provider" }, engineering } });
    assert.match(get("assistance").textContent, lang === "en" ? /No provider/ : /Kein Modellanbieter/);
    assert.match(get("engineering").textContent, /Legacy/);
    assert.equal(get("prompt").value, "OFF draft");
    assert.equal(get("ask").disabled, false);
    get("refresh").fire("click");
    await show({ editable: false, turns: [turn], routes: { local: false,
      assistance: { mode: "unavailable", reason: "OFF_PRIVATE" }, engineering: { mode: "held", reason: "policy" } } });
    assert.doesNotMatch(get("assistance").textContent, /OFF_PRIVATE/);
    assert.match(get("engineering").textContent, lang === "en" ? /held.*Security/ : /gesperrt.*Sicherheit/);
    assert.match(get("preview").textContent, lang === "en" ? /unavailable/ : /nicht verfügbar/);
    assert.equal(get("ask").disabled, true);
    assert.equal(get("answer").textContent, "Reply");
    assert.equal(requests.length, 0);
  });
}

test("#206 ask uses only the confirmed selection and a separate explicit action requests edits", async () => {
  const { editor, draft, state, sync, prompt, get, show, requests, command } = fixture();
  await show();
  prompt("Was prüfen?");
  assert.ok(draft.dirtyAssistant());
  for (const end of [7, 12]) {
    editor.selectionEnd = end;
    editor.fire("select");
    assert.equal(get("edit").disabled, end === 7);
  }
  state.clean = false;
  sync();
  assert.ok(get("ask").disabled);
  get("edit").fire("click");
  assert.equal(requests.length, 0);
  state.clean = true;
  sync();
  get("ask").fire("click");
  assert.match(requests[0].url, /^\/workspace\/assistant\?revision=map&ref=item&scope=account$/);
  assert.equal(new Headers(requests[0].options.headers).get("x-csrf-token"), "csrf");
  const {requestId, ...question} = command();
  assert.deepEqual(question, { action: "ask", prompt: "Was prüfen?", selection: "roads", start: 7, end: 12,
    lang: "de", version: 1, base: "base1" });
  await show({ base: "base2", turns: [{ ...turn, action: "ask", answer: "roads", hunks: [] }] });
  assert.equal(state.reconciled, 0);
  assert.equal(get("answer").textContent, "roads");
  assert.ok(!draft.dirtyAssistant());
  prompt("Betonen");
  get("edit").fire("click");
  assert.equal(command().action, "edit");
  assert.equal(command().base, "base2");
  assert.notEqual(command().requestId, requestId);
  await show({ turns: [turn] });
  assert.match(get("range").textContent, /8–12/);
  assert.equal(get("before").textContent, "roads");
  assert.equal(get("after").textContent, "**roads**");
  assert.equal(editor.value, "roads, roads");
});

test("#206 retry the same pending hunk after a lost reply without accepting twice", async () => {
  const { panel, draft, state, get, show, requests, command } = fixture();
  await show({turns: [turn]});
  const accept = get("accept");
  accept.fire("click");
  accept.fire("click");
  assert.equal(requests.length, 1);
  const first = command();
  assert.deepEqual(first, { action: "accept", turn: turn.id, hunk: 0, requestId: first.requestId, base: "base1", version: 1 });
  await show({}, 503);
  assert.ok(draft.dirtyAssistant());
  assert.equal(panel.find("before"), undefined);
  get("retry").fire("click");
  assert.deepEqual(command(), first);
  await show({ version: 2, base: "base2", replayed: true, turns: [{ ...turn, hunks: [{ ...turn.hunks[0], state: "accepted" }] }] });
  assert.equal(get("status").dataset.state, "saved");
  assert.equal(state.reconciled, 1);
  assert.equal(draft.dirtyAssistant(), false);
  get("undo").fire("click");
  assert.equal(command().action, "undo");
  assert.equal(command().version, 2);
  assert.equal(command().base, "base2");
});

test("#206 a stale comparison keeps the prompt and removes all actionable diffs", async () => {
  const { panel, prompt, get, show, draft } = fixture();
  await show({turns: [turn]});
  prompt("Another suggestion");
  get("edit").fire("click");
  await show({version: 2, conflict: true, turns: [{...turn, stale: true}]}, 412);
  assert.equal(get("status").dataset.state, "stale");
  assert.ok(draft.dirtyAssistant());
  assert.equal(get("prompt").value, "Another suggestion");
  assert.equal(get("turn").dataset.state, "stale");
  for (const key of ["accept", "reject", "cancel", "before", "after"]) assert.equal(panel.find(key), undefined);
  get("discard").fire("click");
  assert.equal(draft.dirtyAssistant(), false);
});

test("#206 a late conversation cannot cross disclosure or grant changes", async () => {
  const {panel, state, connections, get, show} = fixture();
  await show({turns: [turn]});
  connections.fire("workbench-layout");
  assert.equal(panel.find("turn"), undefined);
  panel.open = false;
  panel.fire("toggle");
  panel.open = true;
  panel.fire("toggle");
  await show({turns: [turn]});
  assert.equal(panel.find("turn"), undefined);
  await show({turns: [turn], editable: false});
  assert.equal(get("answer").textContent, "Reply");
  assert.equal(panel.find("prompt"), undefined);
  assert.equal(panel.find("accept"), undefined);
  get("refresh").fire("click");
  state.current = false;
  await show({turns: [turn]});
  assert.equal(panel.find("answer"), undefined);
});

test("#206 an unavailable source withholds the conversation and rechecks the independent draft", async () => {
  const {panel, editor, state, get, show, draft, prompt} = fixture();
  await show({turns: [turn]});
  prompt("Private question");
  get("ask").fire("click");
  await show({}, 404);
  assert.equal(state.reconciled, 1);
  assert.equal(editor.value, "roads, roads");
  assert.equal(get("status").dataset.state, "error");
  assert.equal(draft.dirtyAssistant(), false);
  assert.equal(panel.find("turn"), undefined);
  assert.doesNotMatch(JSON.stringify(draft), /Private question/);
});
