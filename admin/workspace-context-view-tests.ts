import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTEXT_JS } from "./workspace-context-view.ts";

// Drive the delivered panel one response at a time, including late responses
// from a disclosure that was closed or recreated during a request.
class Element extends EventTarget {
  children: Element[] = [];
  className: string;
  textContent: string;
  dataset: Record<string, string> = {};
  hidden = false;
  open = false;
  value = "";
  disabled = false;
  readOnly = false;
  constructor(_: string, text = "", name = "") {
    super();
    this.className = name;
    this.textContent = text;
  }
  setAttribute() {}
  focus = () => {};
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  fire(event: string) { this.dispatchEvent(new Event(event)); }
  find(key: string): Element | undefined {
    if (this.className.split(" ").includes("context-" + key)) return this;
    for (const child of this.children) {
      const match = child.find(key);
      if (match) return match;
    }
  }
}

function fixture(lang = "en") {
  const selection = { project: "roads", ref: "sealed" };
  const data = { ...selection, login: "sam", revision: "map", version: "first", editable: true, token: "csrf",
    sources: [], repositories: [], decisions: "Initial", question: "", connections: [] };
  const requests: { url: string; body?: string; send: (res: Response) => void }[] = [];
  const fetch = (url: string, options: RequestInit) => new Promise<Response>(send =>
    requests.push({ url, body: options.body as string | undefined, send }));
  const draft = {} as { dirtyContext(): boolean };
  const page = { scrollTop: 134 };
  const guard = { current: true, gone: false, restarted: false };
  const document: { activeElement?: Element } = {};
  const el = (...args: ConstructorParameters<typeof Element>) => {
    const node = new Element(...args);
    node.focus = () => { document.activeElement = node; };
    return node;
  };
  const panel: Element = new Function("el", "fetch", "page", "selection", "draft", "guard", "lang", "document",
    'const login="sam",revision="map",scope="sam-map",t={gone:"gone"};' +
    'const sessionGuard={restart(){guard.restarted=true}}, currentWorkspaceScope=live=>live() && guard.current;' +
    'const detailMessage=()=>{guard.gone=true};' + CONTEXT_JS +
    'return contextPanel({selection,live:()=>true,draft});')(el, fetch, page, selection, draft, guard, lang, document);
  const get = (key: string) => {
    const node = panel.find(key);
    assert.ok(node, "Expected " + key);
    return node;
  };
  const toggle = () => { panel.open = !panel.open; panel.fire("toggle"); };
  const show = async (patch = {}, status = 200) => {
    requests.shift()!.send(Response.json({ ...data, ...patch }, { status }));
    await new Promise(resolve => setImmediate(resolve));
  };
  const input = (key: string, text: string) => { get(key).value = text; get(key).fire("input"); };
  return { get, input, show, toggle, requests, draft, guard, page, panel, document };
}

test("#205 a competing note edit needs an explicit comparison and a new save against the current base", async () => {
  const { get, toggle, input, requests, show, draft } = fixture();
  assert.equal(requests.length, 0);
  toggle();
  await show();
  input("decisions", "Proposed");
  input("question", "Still needed?");
  assert.ok(draft.dirtyContext());
  get("save").fire("click");
  const first = JSON.parse(requests[0].body!);
  assert.equal(first.base, "first");
  await show({}, 412);
  assert.equal(requests[0].body, undefined);
  const newer = { version: "second", decisions: "Other editor" };
  await show(newer);
  assert.equal(get("decisions").value, "Proposed");
  assert.equal(get("question").value, "Still needed?");
  assert.equal(get("latest").hidden, false);
  assert.equal(get("save").disabled, true);
  get("keep").fire("click");
  assert.equal(get("save").disabled, false);
  get("save").fire("click");
  const second = JSON.parse(requests[0].body!);
  assert.equal(second.base, "second");
  assert.notEqual(second.requestId, first.requestId);
  await show({}, 503);
  get("retry").fire("click");
  assert.deepEqual(JSON.parse(requests[0].body!), second);
  await show({ version: "third", decisions: second.decisions, question: second.question });
  assert.equal(get("status").dataset.state, "saved");
  assert.equal(draft.dirtyContext(), false);
});

test("#205 a replay after a later editor's save must retain both the proposal and the confirmed state", async () => {
  const { get, toggle, input, requests, show, draft } = fixture();
  toggle();
  await show();
  input("decisions", "My proposal");
  input("question", "Who reviews?");
  get("save").fire("click");
  const original = requests[0].body;
  await show({}, 503);
  get("retry").fire("click");
  assert.equal(requests[0].body, original);
  await show({ version: "third", decisions: "Other editor", question: "What changed?", replayed: true });
  assert.equal(get("status").dataset.state, "conflict");
  assert.equal(get("decisions").value, "My proposal");
  assert.equal(get("question").value, "Who reviews?");
  assert.ok(get("save").disabled);
  assert.ok(draft.dirtyContext());
  get("discard").fire("click");
  assert.equal(get("decisions").value, "Other editor");
  assert.equal(get("question").value, "What changed?");
  assert.equal(draft.dirtyContext(), false);
});

test("#205 a more restrictive inherited grant prevents a new edit even when the host item is editable", async () => {
  const { get, toggle, show, panel } = fixture();
  toggle();
  await show({ notesEditable: false, sources: [
    { type: "issue", title: "Shared", repo: "off/s", number: 7, pinned: "old", sourceRevision: "next",
      editable: false, ref: "bound" },
  ] });
  assert.equal(get("decisions").readOnly, true);
  assert.equal(get("question").readOnly, true);
  for (const name of ["save", "keep", "discard", "accept", "remove"]) assert.equal(panel.find(name), undefined);
});

test("#205 a hidden source clears inherited edits and stale context cannot repopulate the panel", async () => {
  const { get, toggle, input, show, guard, panel, draft } = fixture();
  toggle();
  await show();
  input("decisions", "Restricted input");
  get("refresh").fire("click");
  await show({ notesAvailable: false, decisions: "", question: "" });
  assert.equal(panel.find("notes"), undefined);
  assert.equal(draft.dirtyContext(), false);
  assert.doesNotMatch(JSON.stringify(draft), /Restricted input/);
  get("refresh").fire("click");
  toggle();
  toggle();
  await show({ question: "Old disclosure" });
  assert.equal(panel.find("question"), undefined);
  guard.current = false;
  await show({ question: "Late disclosure" });
  assert.equal(panel.find("question"), undefined);
  guard.current = true;
  toggle();
  toggle();
  await show({}, 404);
  assert.equal(guard.gone, true);
});

test("#205 connections require a fresh inspection and a fresh projection on return", async () => {
  const { get, toggle, show, panel, requests, page, document } = fixture("de");
  const connection = { kind: "session", id: "opaque", phase: "accept", status: "paused", createdAt: "2026-12-01T13:00:00Z" };
  const list = { connections: [connection] };
  toggle();
  await show(list);
  assert.match(get("caption").textContent, /Abnahme · Pausiert/);
  get("session").fire("click");
  assert.match(requests[0].url, /connection=opaque$/);
  assert.equal(panel.find("session"), undefined);
  const editor = document.activeElement = new Element("textarea");
  await show({ ...list, detail: { ...connection, attempts: [
    { sequence: 1, outcome: "failed", startedAt: connection.createdAt },
  ] } });
  assert.equal(document.activeElement, editor);
  assert.match(get("summary").textContent, /Versuch 1 · Fehlgeschlagen\n/);
  page.scrollTop = 0;
  get("back").fire("click");
  assert.doesNotMatch(requests[0].url, /opaque/);
  await show(list);
  assert.equal(page.scrollTop, 134);
  assert.equal(document.activeElement, get("session"));
  get("session").fire("click");
  await show({}, 404);
  await show();
  assert.equal(panel.find("session"), undefined);
  assert.equal(panel.find("summary"), undefined);
});

test("typed notes survive a closed item or an unreachable source until they are discarded or access is lost", async () => {
  const { get, toggle, input, show, panel, draft } = fixture();
  toggle();
  await show();
  input("decisions", "My unsaved decision");
  get("refresh").fire("click");
  await show({ notesEditable: false });
  assert.equal(get("decisions").value, "My unsaved decision");
  assert.equal(get("decisions").readOnly, true);
  assert.equal(get("status").dataset.state, "conflict");
  assert.match(get("status").textContent, /Copy them/);
  assert.ok(draft.dirtyContext());
  assert.equal(panel.find("save"), undefined);
  get("refresh").fire("click");
  await show();
  assert.equal(get("decisions").readOnly, false);
  assert.equal(get("save").disabled, false);
  get("refresh").fire("click");
  await show({ notesEditable: false });
  get("discard").fire("click");
  await show({ notesEditable: false });
  assert.equal(get("decisions").value, "Initial");
  assert.equal(draft.dirtyContext(), false);
});
