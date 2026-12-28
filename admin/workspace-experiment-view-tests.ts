import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPERIMENT_JS } from "./workspace-experiment-view.ts";

// Exercise the served UI with delayed responses. Chrome covers the actual
// controls, history navigation and account isolation against the demo host.
class Element extends EventTarget {
  children: Element[] = [];
  dataset: Record<string, string> = {};
  open = false;
  value = "";
  disabled = false;
  isConnected = true;
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection = "none";
  scrollTop = 0;
  textContent: string;
  className: string;
  constructor(_: string, text = "", name = "") { super(); this.className = name; this.textContent = text; }
  attributes: Record<string,string> = {};
  setAttribute(key:string,value:string) { this.attributes[key] = value; }
  setSelectionRange(a: number, b: number, direction: string) {
    this.selectionStart = a;
    this.selectionEnd = b;
    this.selectionDirection = direction;
  }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  detach() {
    this.isConnected = false;
    this.children.forEach(node => node.detach());
  }
  replaceChildren(...nodes: Element[]) {
    this.children.forEach(node => node.detach());
    this.children = nodes;
  }
  fire(name = "click") { this.dispatchEvent(new Event(name)); }
  find(name: string): Element | undefined {
    if (this.className.split(" ").includes(name)) return this;
    for (const child of this.children) {
      const result = child.find(name);
      if (result) return result;
    }
  }
}

const item = { id:"private", locator:"opaque", label:"Roads", status:"active", base:1, version:2 };
const selected = { ...item, editable:true, canPromote:true, canDiscard:true, original:"Before", current:"Before",
  text:"Alternative", diverged:false, pins:[{repo:"off/r",number:4,revision:"abc"}],
  history:[{action:"fork", actor:"sam",at:"2026-12-27T11:00:00Z",version:1}] };
const scope = { ref:"item",project:"roads" };

function fixture() {
  const connections = new Element("details"), doc = { editable:true, experiments:true, document:{ version:1 } };
  const draft = {} as { dirtyExperiment: () => boolean };
  const state = { clean:true, current:true, restarted:false, reconciled:0 };
  const requests: { url:string; options:RequestInit; send:(response:Response) => void }[] = [];
  const fetch = (url:string, options:RequestInit) => new Promise<Response>(send => requests.push({url,options,send}));
  const document: { activeElement?: Element } = {};
  const el = (...args: ConstructorParameters<typeof Element>) => {
    const node = new Element(...args);
    return Object.assign(node, {focus() { document.activeElement = node; }});
  };
  const args = { selection:scope, live:() => true, draft, connections, documentState:() => doc, clean:() => state.clean,
    reconcile:() => { state.reconciled++; doc.document.version++; } };
  const panel = new Function("el", "state", "args", "fetch", "document",
    'const login="sam", revision="map", scope="account", lang="en";' +
    'const sessionGuard={restart(){state.restarted=true}}, currentWorkspaceScope=live=>live() && state.current;' +
    EXPERIMENT_JS + ';return experimentPanel(args);')(el,state,args,fetch,document);
  const find = (key:string): Element | undefined => panel.find("experiment-" + key);
  const get = (key:string) => {
    const node = find(key);
    assert.ok(node, "Missing " + key);
    return node;
  };
  const show = async (patch:object = {}, status = 200) => {
    assert.equal(requests.length, 1);
    requests.shift()!.send(Response.json({ login:"sam", revision:"map", ...scope, version:doc.document.version,
      base:"base", token:"csrf", canFork:true, items:[item], ...patch }, {status}));
    await new Promise(resolve => setImmediate(resolve));
  };
  const path = "/workspace/experiment?revision=map&ref=item&scope=account";
  const command = () => {
    assert.equal(requests.length, 1);
    const {url, options} = requests[0];
    assert.equal(url, path);
    assert.equal(options.method, "POST");
    assert.equal(new Headers(options.headers).get("x-csrf-token"), "csrf");
    return JSON.parse(String(options.body));
  };
  function read(id = "") {
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, path + (id ? "&id=" + id : ""));
    assert.equal(requests[0].options.method, undefined);
  }
  const idle = () => assert.equal(requests.length, 0);
  const input = (key:string, value:string) => {
    get(key).value = value;
    get(key).fire("input");
  };
  const open = async () => {
    await show();
    get("open").fire();
    read(item.id);
    await show({selected});
  };
  panel.open = true;
  panel.sync();
  return { get, find, open, show, command, read, input, idle, panel, connections, doc, draft, state, document };
}

test("#209 private copies require a clean saved document and a name, only edits send alternative text", async () => {
  const { get, panel, state, show, input, command, idle, draft } = fixture();
  await show();
  assert.ok(get("fork").disabled);
  state.clean = false;
  input("name", "  Roads  ");
  get("fork").fire();
  idle();
  state.clean = true;
  panel.sync();
  get("fork").fire();
  const fork = command();
  assert.deepEqual(fork, {action:"fork",base:"base",label:"Roads",requestId:fork.requestId});
  await show({selected});
  input("editor", "Check privately");
  assert.ok(draft.dirtyExperiment());
  get("compare").fire();
  get("back").fire();
  idle();
  get("save").fire();
  const edit = command();
  assert.deepEqual(edit, {action:"edit",id:item.id,version:2,text:"Check privately",requestId:edit.requestId});
  assert.notEqual(edit.requestId, fork.requestId);
  await show({selected:{...selected,version:3,text:edit.text}});
  assert.equal(draft.dirtyExperiment(), false);
});

test("#209 comparison points to the first changed line without altering Markdown or treating it as HTML", async () => {
  const { get, open, show } = fixture();
  await open();
  get("compare").fire();
  const original = "Plan\nRoads\nCheck";
  const text = "Plan\nRoads\n<b>Check</b>";
  await show({selected:{...selected,original,current:original,text}});
  assert.match(get("current").attributes["aria-label"],/Unchanged from base/);
  assert.match(get("alternative").attributes["aria-label"],/line 3$/);
  assert.equal(get("alternative").textContent,text);
});

test("#209 changing the working version invalidates approval and requires an explicit new choice", async () => {
  const { get, find, open, show, command, state, idle } = fixture();
  await open();
  get("compare").fire();
  await show({selected});
  assert.equal(get("base").textContent, selected.original);
  assert.equal(get("current").textContent, selected.current);
  assert.equal(get("alternative").textContent, selected.text);
  get("promote").fire();
  assert.deepEqual(command(), {action:"review",id:item.id,version:2,base:"base",resolve:false});
  await show({selected,review:"old"});
  get("confirm").fire();
  assert.equal(command().review, "old");
  const current = {selected:{...selected, current:"Newer", diverged:true}, version:2, base:"new"};
  await show({...current,conflict:true},412);
  assert.equal(state.reconciled,1);
  assert.equal(get("current").textContent,"Newer");
  assert.equal(find("confirm"),undefined);
  get("promote").fire();
  idle();
  get("replace").fire();
  get("promote").fire();
  assert.deepEqual(command(), {action:"review",id:item.id,version:2,base:"new",resolve:true});
  await show({...current,review:"new-proof"});
  const old = get("confirm");
  get("cancel").fire();
  old.fire();
  idle();
  assert.ok(get("promote").disabled);
});

test("#209 lost promotion replies can only retry the exact reviewed command", async () => {
  const { get, find, open, show, command, draft, state } = fixture();
  await open();
  get("compare").fire();
  await show({selected});
  get("promote").fire();
  await show({selected,review:"receipt"});
  get("confirm").fire();
  const sent = command();
  assert.equal(sent.action, "promote");
  assert.equal(sent.review, "receipt");
  await show({},503);
  assert.ok(draft.dirtyExperiment());
  assert.equal(find("confirm"),undefined);
  get("retry").fire();
  assert.deepEqual(command(),sent);
  await show({version:2,selected:{...selected,status:"promoted",promotedVersion:2},replayed:true});
  assert.equal(get("decision").dataset.state,"promoted");
  assert.equal(state.reconciled,1);
  assert.equal(draft.dirtyExperiment(),false);
});

test("#209 discarding needs independent confirmation and leaves shared state alone", async () => {
  const { get, open, show, command, state, idle } = fixture();
  await open();
  get("discard").fire();
  await show({selected});
  get("cancel").fire();
  idle();
  get("discard").fire();
  await show({selected});
  get("confirm").fire();
  const sent = command();
  assert.deepEqual(sent,{action:"discard",id:item.id,version:2,requestId:sent.requestId});
  await show({selected:{...selected,status:"discarded"}});
  assert.equal(get("decision").dataset.state,"discarded");
  assert.equal(state.reconciled,0);
});

test("#209 an edit conflict keeps both texts and sends neither until the author chooses", async () => {
  const { get, open, show, command, idle, input } = fixture();
  await open();
  input("editor","My draft");
  get("save").fire();
  await show({conflict:true,selected:{...selected,version:3,text:"Another tab"}},412);
  assert.equal(get("editor").value,"My draft");
  assert.equal(get("latest").textContent,"Another tab");
  get("save").fire();
  get("keep").fire();
  idle();
  get("save").fire();
  assert.equal(command().version,3);
});

test("#209 only an opaque locator and offsets travel with Back and reopening requires current permission", async () => {
  const { panel, open, get, read, show, document, find } = fixture();
  await open();
  Object.assign(get("editor"),{selectionStart:3,selectionEnd:7,selectionDirection:"backward",scrollTop:80});
  const pos = panel.capture();
  assert.deepEqual(pos,{locator:item.locator,version:2,selection:[3,7,"backward"],scroll:80});
  panel.open = false;
  panel.sync();
  panel.restore(pos);
  panel.sync();
  read();
  await show();
  read(item.id);
  await show({selected});
  assert.equal(document.activeElement,get("editor"));
  assert.equal(get("editor").selectionDirection,"backward");
  assert.equal(get("editor").scrollTop,80);
  get("compare").fire();
  await show({},404);
  assert.equal(find("editor"),undefined);
  assert.equal(find("alternative"),undefined);
  assert.equal(panel.capture(),undefined);
});

test("#209 a delayed response never restores a closed or newly unauthorised alternative", async () => {
  const { get, find, open, panel, show, state } = fixture();
  await open();
  get("compare").fire();
  panel.open = false;
  panel.sync();
  await show({selected});
  assert.equal(find("alternative"),undefined);
  panel.open = true;
  panel.sync();
  await show({selected,project:"another"});
  assert.equal(state.restarted,true);
  assert.equal(find("editor"),undefined);
});

test("an autosave of the shared document leaves the private editor in place until the reply has arrived", async () => {
  const { panel, get, open, show, input, doc, document } = fixture();
  await open();
  document.activeElement = get("editor");
  input("editor", "Half a");
  doc.document.version++;
  panel.sync();
  input("editor", "Half a sentence");
  await show({ selected });
  assert.equal(get("editor").value, "Half a sentence");
  assert.equal(document.activeElement, get("editor"));
});

test("a closed item or a brief conflict keeps the session and the unsaved private text", async () => {
  const { get, open, show, input, state, draft, find } = fixture();
  await open();
  input("editor", "My text");
  get("save").fire();
  await show({ conflict: true, token: undefined, canFork: false, selected: { ...selected, editable: false, canPromote: false } }, 412);
  assert.equal(state.restarted, false);
  assert.equal(get("editor").value, "My text");
  assert.equal((get("editor") as any).readOnly, true);
  assert.equal(find("save"), undefined);
  assert.ok(draft.dirtyExperiment());
  const other = fixture();
  await other.open();
  other.input("editor", "My text");
  other.get("save").fire();
  await other.show({ login: undefined, items: undefined, error: "stale" }, 412);
  assert.equal(other.state.restarted, false);
  assert.ok(other.draft.dirtyExperiment());
  other.get("retry");
});
