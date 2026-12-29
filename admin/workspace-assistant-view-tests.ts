import assert from "node:assert/strict";
import { test } from "node:test";
import { pageHtml, PAGE_JS } from "./page.ts";
import { ADMIN_TEXT } from "./strings.ts";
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
  hidden = false;
  focused = false;
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection = "backward";
  scrollTop = 0;
  constructor(_: string, text = "", name = "") {
    super();
    this.className = name;
    this.textContent = text;
  }
  setAttribute() {}
  focus() { this.focused = true; }
  setSelectionRange(start: number, end: number, direction: string) {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction;
  }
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
  const state = { current: true, clean: true, restarted: false, reconciled: 0, bump: () => { doc.document.version++; } };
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

const offer = {
  mode: "test", token: "conversation-csrf", provider: "OFF", model: "roads/v1", expires: Date.now() + 300_000,
  private: true, audience: ["OFF project team"], sources: ["network/check.ts@abc"], excluded: ["customer","experiments"],
  limits: { turns: 4, tools: 3, bytes: 8192, durationMs: 90000, tokens: 2000 },
};
const steps = [{ operation: "model", evidence: "sent" }, { operation: "read", evidence: "read" }];
const evidence = {
  mode: "test", provider: "OFF", model: "roads/v1", steps,
  citations: [{label: "network/check.ts@abc", text: "checkEndpoints() <b>OFF</b>"}],
  uncertainties: ["No evidence of graph connectivity"], question: "Measure components or require connectivity?",
};
const answer = {...turn, action: "ask", prompt: "What do we check?", answer: "Endpoints match.", hunks: [], live: evidence};
const selectMode = (f: ReturnType<typeof fixture>, mode = "test") => {
  const select = f.get("mode");
  select.value = mode;
  select.fire("change");
};

const choices = [
  {id:"a".repeat(64),provider:"anthropic",model:"claude-haiku-5-5",destination:"messages",account:"Pilot"},
  {id:"b".repeat(64),provider:"anthropic",model:"claude-haiku-4-5-20251001",destination:"messages",account:"Lab",
    audience:["Lab team"], sources:["network/check.ts@abc"], decision:"Measure components",
    limits:{...offer.limits,tokens:1234}},
];
const installed = {...offer, ...choices[0], mode:"live", offers:choices};

const chooseValue = (f: ReturnType<typeof fixture>, field: string, value: string) => {
  f.get(field).value = value;
  f.get(field).fire("change");
};
const east = { ...choices[0], deployment:"east", operator:"Atlas", locations:["DE"], actions:["ask"] };
const west = { ...east, id:choices[1].id, deployment:"west", operator:"Orbit", locations:["BE","NL"], account:"Lab",
  actions:["ask","edit"], limits:{...offer.limits,tokens:1234} };
const liveHosts = { ...installed, offers:[east,west] };
const projectChoice = { project:"Road safety", state:"available", selected:east.id };
const owner = { expected:"e".repeat(64), token:"project-only", selected:"x".repeat(64),
  options:[{id:"x".repeat(64),label:"East pilot"},{id:"y".repeat(64),label:"West pilot"}] };

for (const lang of ["en","de"]) {
  test("#303 one model on two hosts, tab-local override, explicit reset and fresh session (" + lang + ")", async () => {
    const f = fixture(lang), other = fixture(lang);
    for (const tab of [f,other]) {
      await tab.show({live:liveHosts,projectChoice});
      selectMode(tab,"live");
      assert.equal(tab.get("offer").value,east.id);
      assert.match(tab.get("origin").textContent,lang === "en" ? /Road safety.*Project default/ : /Road safety.*Projektstandard/);
      assert.equal(tab.get("operator").textContent,east.operator);
      assert.equal(tab.get("deployment").textContent,east.deployment);
      assert.equal(tab.get("locations").textContent,"DE");
      assert.equal(tab.get("allowedActions").textContent,lang === "en" ? "Ask" : "Fragen");
      tab.prompt("What is missing?");
      assert.equal(tab.get("edit").disabled,true);
      assert.equal(tab.panel.find("defaultMenu"),undefined);
    }
    chooseValue(f,"offer",west.id);
    assert.equal(other.get("offer").value,east.id);
    assert.equal(f.get("account").textContent,west.account);
    assert.equal(f.get("operator").textContent,west.operator);
    assert.equal(f.get("locations").textContent,"BE, NL");
    assert.match(f.get("remaining").textContent,/1234/);
    assert.equal(f.get("edit").disabled,false);
    assert.match(f.get("origin").textContent,lang === "en" ? /this session only/ : /diese Sitzung/);
    assert.equal(f.requests.length,0);
    f.get("resetModel").fire("click");
    assert.equal(f.get("offer").value,east.id);
    assert.equal(f.get("resetModel").hidden,true);
    chooseValue(f,"offer",west.id);
    f.get("refresh").fire("click");
    await f.show({live:liveHosts,projectChoice});
    assert.equal(f.get("offer").value,west.id);
    f.get("ask").fire("click");
    const headers = new Headers(f.requests[0].options.headers);
    assert.equal(headers.get("x-workbench-offer"),west.id);
    assert.equal(headers.has("x-workbench-personal"),false);
    assert.doesNotMatch(String(f.requests[0].options.body),/Road safety|Orbit|west|Lab|default/);
    const requestId = f.command().requestId;
    await f.show({live:{...liveHosts,...west,pending:{requestId,status:"review",steps}},projectChoice});
    assert.equal(f.panel.find("offer"),undefined);
    assert.equal(f.get("deployment").textContent,west.deployment);
    f.get("refresh").fire("click");
    await f.show({live:liveHosts,base:"base2",projectChoice});
    assert.equal(f.get("offer").value,east.id);
    assert.equal(f.requests.length,0);
  });

  test("#303 changed, removed or unavailable choice never redirects the saved selection (" + lang + ")", async () => {
    const f = fixture(lang);
    await f.show({live:liveHosts,projectChoice});
    selectMode(f,"live");
    chooseValue(f,"offer",west.id);
    f.prompt("My selection");
    f.get("refresh").fire("click");
    await f.show({projectChoice,live:{...liveHosts,offers:[east]}});
    assert.equal(f.get("offer").value,"");
    assert.match(f.get("origin").textContent,lang === "en" ? /choose again/ : /wähle erneut/);
    assert.equal(f.get("ask").disabled,true);
    f.get("ask").fire("click");
    assert.equal(f.requests.length,0);
    f.get("resetModel").fire("click");
    assert.equal(f.get("offer").value,east.id);
    f.get("ask").fire("click");
    await f.show({conflict:true,live:liveHosts,projectChoice:{...projectChoice,selected:west.id}},412);
    assert.equal(f.get("offer").value,"");
    assert.equal(f.get("prompt").value,"My selection");
    assert.equal(f.get("ask").disabled,true);
    assert.deepEqual([f.editor.selectionStart,f.editor.selectionEnd],[7,12]);
    assert.equal(f.requests.length,0);
    const other = fixture(lang);
    await other.show({live:{...installed,offers:[east]},projectChoice:{project:"Water",state:"unavailable"}});
    selectMode(other,"live");
    assert.equal(other.get("offer").value,"");
    assert.match(other.get("origin").textContent,lang === "en" ? /Water.*unavailable/ : /Water.*nicht verfügbar/);
    chooseValue(other,"offer",east.id);
    other.prompt("Independent");
    assert.equal(other.get("ask").disabled,false);
    other.get("refresh").fire("click");
    await other.show({live:{mode:"unavailable",reason:"eligibility"},projectChoice:{project:"Water",state:"unavailable"}});
    assert.equal(other.panel.find("offer"),undefined);
    assert.ok(other.draft.dirtyAssistant());
    assert.equal(other.get("prompt").value,"");
    assert.equal(other.editor.value,"roads, roads");
  });

  test("#303 only the sole eligible shared choice can be preselected without a default (" + lang + ")", async () => {
    const personal = {...west,billing:{ownerType:"personal",projects:["roads"]},account:"Personal"};
    const base = {project:"Road safety",state:"none"};
    const f = fixture(lang);
    await f.show({projectChoice:base,live:liveHosts});
    selectMode(f,"live");
    assert.equal(f.get("offer").value,"");
    f.get("refresh").fire("click");
    await f.show({projectChoice:{...base,selected:east.id},live:{...installed,offers:[east]}});
    assert.equal(f.panel.find("offer"),undefined);
    assert.equal(f.get("deployment").textContent,east.deployment);
    assert.match(f.get("origin").textContent,lang === "en" ? /Only eligible/ : /Einzige zulässige/);
    f.prompt("Explain");
    f.get("ask").fire("click");
    assert.equal(new Headers(f.requests[0].options.headers).get("x-workbench-offer"),east.id);
    const user = fixture(lang);
    await user.show({projectChoice:{...base,selected:personal.id},live:{...installed,offers:[personal]}});
    selectMode(user,"live");
    assert.equal(user.get("offer").value,"");
    chooseValue(user,"offer",personal.id);
    user.prompt("Explain");
    assert.equal(user.get("ask").disabled,true);
    user.get("ask").fire("click");
    assert.equal(user.requests.length,0);
    Object.assign(user.get("personal"),{checked:true});
    user.get("personal").fire("change");
    assert.equal(user.get("ask").disabled,false);
    user.get("refresh").fire("click");
    await user.show({projectChoice:base,live:{...installed,offers:[personal]}});
    assert.equal(user.get("ask").disabled,true);
  });

  test("#303 changing a project default is independent and a lost reply is read back once (" + lang + ")", async () => {
    const f = fixture(lang);
    await f.show({live:liveHosts,projectChoice:{...projectChoice,owner}});
    selectMode(f,"live");
    f.prompt("Preserve the draft");
    chooseValue(f,"defaultMenu",owner.options[1].id);
    assert.equal(f.get("offer").value,east.id);
    assert.equal(f.requests.length,0);
    f.get("refresh").fire("click");
    await f.show({live:liveHosts,projectChoice:{...projectChoice,owner}});
    assert.equal(f.get("defaultMenu").value,owner.options[1].id);
    f.get("setDefault").fire("click");
    f.get("setDefault").fire("click");
    assert.equal(f.requests.length,1);
    const {requestId} = f.command();
    assert.match(f.requests[0].url,/^\/workspace\/model-default\?revision=map&ref=item&scope=account$/);
    assert.deepEqual(f.command(),{requestId,project:"roads",expected:owner.expected,choice:owner.options[1].id});
    assert.equal(new Headers(f.requests[0].options.headers).get("x-csrf-token"),owner.token);
    assert.equal(new Headers(f.requests[0].options.headers).has("x-workbench-offer"),false);
    await f.show({},503);
    const check = () => {
      assert.ok(f.requests[0].url.endsWith("&requestId=" + requestId));
      assert.equal(f.requests[0].options.body,undefined);
    };
    check();
    await f.show({},503);
    assert.equal(f.get("clearDefault").disabled,true);
    assert.equal(f.get("checkDefault").disabled,false);
    f.get("checkDefault").fire("click");
    check();
    await f.show({result:{status:"saved",requestId}});
    assert.ok(f.requests[0].url.startsWith("/workspace/assistant?"));
    await f.show({live:liveHosts,projectChoice:{...projectChoice,selected:west.id,owner:{...owner,selected:owner.options[1].id}}});
    assert.match(f.get("defaultStatus").textContent,lang === "en" ? /saved/ : /gespeichert/);
    assert.equal(f.get("offer").value,"");
    assert.equal(f.get("ask").disabled,true);
    f.get("resetModel").fire("click");
    assert.equal(f.get("offer").value,west.id);
    assert.equal(f.get("prompt").value,"Preserve the draft");
    assert.deepEqual([f.editor.selectionStart,f.editor.selectionEnd],[7,12]);
    f.get("clearDefault").fire("click");
    assert.equal(f.command().choice,null);
    await f.show({},412);
    await f.show({live:{mode:"unavailable",reason:"eligibility"},
      projectChoice:{project:"Road safety",state:"unavailable",owner:{...owner,selected:undefined,options:[]}}});
    assert.match(f.get("defaultStatus").textContent,lang === "en" ? /changed/ : /geändert/);
    assert.equal(f.get("setDefault").disabled,true);
    assert.equal(f.get("clearDefault").disabled,false);
    f.get("clearDefault").fire("click");
    await f.show({},403);
    await f.show({live:liveHosts,projectChoice});
    assert.match(f.get("defaultStatus").textContent,lang === "en" ? /owner/ : /Projektverantwortliche/);
    assert.equal(f.panel.find("clearDefault"),undefined);
    assert.equal(f.requests.length,0);
  });
}

test("#292 the operator sees aggregate reports and unknown usage, never private diagnostics", () => {
  const script = PAGE_JS.match(/function renderAssistant\(a\) \{[\s\S]+?\n\}/)![0];
  for (const lang of ["en","de"] as const) {
    const labels = ADMIN_TEXT[lang], tile = {hidden:true,text:""};
    const el = (_tag: string, _attrs: object, ...children: unknown[]) => children.flat().join("");
    const show = new Function("T", "LANG", "document", "el", "fill", script + ";return renderAssistant;")(
      labels, lang, {getElementById:() => tile}, el, (_id: string, ...children: unknown[]) => { tile.text = children.join(""); });
    assert.match(pageHtml(labels,"operator","csrf",lang), /id="system"[^]*id="workbench-assistant"/);
    show({enabled:true,reason:"ready",models:[{model:"test-one",accountLabel:"Pilot",credential:"PRIVATE"}],
      usage:[{model:"test-one",input:41,output:23,unknown:0},{model:"test-two",input:0,output:0,unknown:1}],
      held:5,rejected:2,lastError:"spending",prompt:"PRIVATE"});
    assert.equal(tile.hidden,false);
    assert.match(tile.text,/test-one.*Pilot.*test-one.*41.*23.*test-two/);
    for (const text of [labels.assistantReason_spending, labels.assistantHeld + " · 5", labels.assistantRejected + " · 2",
      labels.assistantUnknown + " · 1"]) assert.ok(tile.text.includes(text));
    assert.doesNotMatch(tile.text,/PRIVATE|test-two.* 0/);
    show({enabled:false,reason:"service",lastError:"PRIVATE"});
    assert.ok(tile.text.includes(labels.assistantReason_service));
    assert.doesNotMatch(tile.text,/PRIVATE|test-one/);
    show({enabled:false,reason:"eligibility"});
    assert.ok(tile.text.includes(labels.assistantReason_eligibility));
    show(undefined);
    assert.equal(tile.hidden,true);
    assert.equal(tile.text,"");
  }
});

for (const lang of ["en","de"]) {
  test("#301 IONOS exposes only cited Ask and keeps the separate local editor (" + lang + ")", async () => {
    const f = fixture(lang);
    const ionos = { ...choices[0], provider:"ionos", model:"mistral-small-24b",
      destination:"ionos-chat", actions:["ask"] };
    const live = { ...offer, ...ionos, mode:"live", offers:[ionos] };
    await f.show({ live });
    f.prompt("Local suggestion");
    selectMode(f,"live");
    assert.equal(f.get("edit").hidden,true);
    assert.equal(f.get("prompt").value,"");
    f.prompt("Which source?");
    assert.equal(f.get("ask").disabled,true);
    f.get("offer").value = ionos.id;
    f.get("offer").fire("change");
    assert.equal(f.get("destination").textContent,ionos.destination);
    assert.equal(f.get("allowedActions").textContent,lang === "en" ? "Ask" : "Fragen");
    assert.match(f.get("behaviour").textContent,lang === "en" ? /Only questions/ : /nur Fragen/);
    assert.equal(f.get("ask").disabled,false);
    assert.equal(f.get("edit").hidden,true);
    assert.equal(f.get("edit").disabled,true);
    f.get("edit").fire("click");
    assert.equal(f.requests.length,0);
    f.get("ask").fire("click");
    assert.match(f.requests[0].url,/^\/workspace\/conversation\?/);
    assert.equal(new Headers(f.requests[0].options.headers).get("x-workbench-offer"),ionos.id);
    assert.equal(f.command().action,"ask");
    await f.show({ live });
    selectMode(f,"local");
    assert.equal(f.get("prompt").value,"Local suggestion");
    assert.equal(f.get("edit").hidden,false);
    assert.equal(f.get("edit").disabled,false);
    f.get("edit").fire("click");
    assert.match(f.requests[0].url,/^\/workspace\/assistant\?/);
    assert.equal(f.command().action,"edit");
    assert.equal(new Headers(f.requests[0].options.headers).has("x-workbench-offer"),false);
  });

  test("#302 restrict each selected offer and keep the local preview independent (" + lang + ")", async () => {
    const f = fixture(lang);
    const offers = choices.map((o,i) => ({...o,actions:[i ? "edit" : "ask"]}));
    await f.show({live:{...installed,offers}});
    selectMode(f,"live");
    f.prompt("Review the selected text");
    const choose = (i: number) => {
      f.get("offer").value = offers[i].id;
      f.get("offer").fire("change");
    };
    choose(0);
    assert.equal(f.get("allowedActions").textContent,lang === "en" ? "Ask" : "Fragen");
    assert.match(f.get("behaviour").textContent,lang === "en" ? /Only questions.*local preview/ : /nur Fragen.*lokale Vorschau/);
    assert.equal(f.get("ask").disabled,false);
    assert.equal(f.get("edit").disabled,true);
    f.get("edit").fire("click");
    choose(1);
    assert.equal(f.get("allowedActions").textContent,lang === "en" ? "Suggest edits" : "Änderungen vorschlagen");
    assert.match(f.get("behaviour").textContent,lang === "en" ? /Only edit suggestions/ : /nur Änderungsvorschläge/);
    assert.equal(f.get("edit").disabled,false);
    assert.equal(f.get("ask").disabled,true);
    f.get("ask").fire("click");
    assert.equal(f.requests.length,0);
    selectMode(f,"local");
    f.prompt("Local draft");
    assert.equal(f.get("ask").disabled,false);
    assert.equal(f.get("edit").disabled,false);
    selectMode(f,"live");
    f.get("refresh").fire("click");
    await f.show({live:{...installed,offers:[offers[0]]}});
    assert.equal(f.get("prompt").value,"Review the selected text");
    assert.equal(f.get("offer").value,"");
    assert.equal(f.panel.find("account"),undefined);
    assert.equal(f.panel.find("included"),undefined);
    assert.equal(f.get("ask").disabled,true);
    assert.equal(f.get("edit").disabled,true);
    f.get("refresh").fire("click");
    await f.show({live:{...installed,offers:[choices[0]]}});
    assert.equal(f.get("offer").value,"");
    assert.equal(f.get("ask").disabled,true);
    choose(0);
    f.get("ask").fire("click");
    assert.equal(new Headers(f.requests[0].options.headers).get("x-workbench-offer"),offers[0].id);
    await f.show({conflict:true,live:{mode:"unavailable",reason:"eligibility"}},412);
    assert.equal(f.panel.find("offer"),undefined);
    assert.equal(f.panel.find("account"),undefined);
    assert.equal(f.get("prompt").value,"Local draft");
    assert.equal(f.requests.length,0);
  });

  test("#292 disclose only the selected offer and submit its opaque ID once (" + lang + ")", async () => {
    const f = fixture(lang);
    await f.show({live:installed});
    selectMode(f,"live");
    assert.match(f.get("notice").textContent, lang === "en" ? /customer.*confidential/ : /Kundendaten.*vertraulichen/);
    f.prompt("Explain the missing check");
    assert.equal(f.get("ask").disabled,true);
    const choose = (value: string) => {
      f.get("offer").value = value;
      f.get("offer").fire("change");
    };
    choose("forged");
    f.get("ask").fire("click");
    assert.equal(f.requests.length,0);
    choose(choices[1].id);
    assert.equal(f.get("provider").textContent,"anthropic");
    assert.equal(f.get("model").textContent,choices[1].model);
    assert.equal(f.get("account").textContent,"Lab");
    assert.equal(f.get("destination").textContent,"messages");
    assert.equal(f.get("readers").textContent,"Lab team");
    assert.equal(f.get("sources").textContent,"network/check.ts@abc");
    assert.equal(f.get("included").textContent,"Measure components");
    assert.match(f.get("remaining").textContent,/1234/);
    assert.ok(f.get("scope").open);
    f.get("refresh").fire("click");
    await f.show({live:installed});
    assert.equal(f.get("offer").value,choices[1].id);
    assert.equal(f.get("prompt").value,"Explain the missing check");
    assert.equal(f.get("ask").disabled,false);
    choose(choices[0].id);
    assert.equal(f.panel.find("included"),undefined);
    assert.equal(f.get("account").textContent,"Pilot");
    choose(choices[1].id);
    const ask = f.get("ask");
    ask.fire("click");
    const header = () => new Headers(f.requests[0].options.headers).get("x-workbench-offer");
    assert.equal(header(),choices[1].id);
    assert.doesNotMatch(String(f.requests[0].options.body),/Lab|claude|messages|anthropic|offer|decision/);
    // A stale choice cannot survive a changed list, select another route
    // automatically, or submit the live prompt to the local shared preview.
    await f.show({conflict:true,live:installed},412);
    assert.equal(f.get("ask").disabled,true);
    ask.fire("click");
    assert.equal(f.requests.length,0);
    assert.equal(f.get("prompt").value,"Explain the missing check");
    f.get("refresh").fire("click");
    await f.show({live:{...installed,offers:[choices[0]]}});
    assert.equal(f.panel.find("offer"),undefined);
    assert.equal(f.get("model").textContent,choices[0].model);
    assert.equal(f.get("ask").disabled,false);
    f.get("edit").fire("click");
    assert.equal(header(),choices[0].id);
    const requestId = f.command().requestId;
    await f.show({live:{...installed,pending:{status:"ready",requestId,steps}}});
    assert.deepEqual(f.command(),{action:"collect",requestId});
    assert.equal(header(),null);
    await f.show({live:installed,base:"base2"});
    assert.equal(f.get("offer").value,"");
    choose(choices[0].id);
    selectMode(f,"local");
    f.prompt("Local question");
    f.get("ask").fire("click");
    assert.equal(header(),null);
    assert.match(f.requests[0].url,/^\/workspace\/assistant\?/);
  });

  test("#292 safe holds, service loss and provider spending limit preserve the draft (" + lang + ")", async () => {
    const f = fixture(lang);
    await f.show({live:{...installed,offers:[]}});
    assert.equal(f.panel.find("mode"),undefined);
    const engineering = {mode:"legacy",reason:"legacy"};
    for (const reason of ["credential","service","registration","qualification","eligibility","PRIVATE_DETAILS"]) {
      f.get("refresh").fire("click");
      await f.show({live:{mode:"unavailable",reason},routes:{local:true,engineering,assistance:{mode:"unavailable",reason}}});
      assert.doesNotMatch(f.get("assistance").textContent,/PRIVATE_DETAILS/);
      assert.match(f.get("engineering").textContent,/Legacy/);
      assert.equal(f.panel.find("mode"),undefined);
      assert.equal(f.editor.value,"roads, roads");
      if (reason === "service") assert.match(f.get("assistance").textContent,/offline/);
      if (reason === "eligibility") assert.match(f.get("assistance").textContent,
        lang === "en" ? /local preview.*project owner/ : /lokale Vorschau.*Projektleitung/);
    }
    for (const reason of ["scanner","credential-content","spending"]) {
      f.get("refresh").fire("click");
      await f.show({live:{...installed,pending:{status:"refused",reason,requestId:"held",steps:[]}}});
      const warning = f.get("progress").children.at(-1)!.textContent;
      assert.match(warning,reason === "spending" ? /spending limit|Ausgabenlimit/ : /credential|Credential|Zugangsdaten/);
      assert.equal(f.editor.value,"roads, roads");
      assert.equal(f.requests.length,0);
    }
  });
}

for (const lang of ["en", "de"]) {
  test("#231 inspect the selection, stream confirmed progress and collect one complete answer (" + lang + ")", async t => {
    t.mock.timers.enable({apis:["setTimeout"]});
    const f = fixture(lang);
    await f.show({live: offer});
    assert.equal(f.get("mode").value, "local");
    selectMode(f);
    assert.equal(f.get("context").textContent, "roads");
    assert.equal(f.get("provider").textContent, "OFF");
    assert.equal(f.get("model").textContent, "roads/v1");
    assert.equal(f.get("sources").textContent, "network/check.ts@abc");
    assert.equal(f.get("readers").textContent, "OFF project team");
    assert.match(f.get("limits").textContent, /8192/);
    assert.equal(f.get("excluded").textContent, lang === "en" ? "Customer material\nPrivate experiments" :
      "Kundenmaterial\nPrivate Experimente");
    f.editor.selectionStart = 0;
    f.editor.fire("select");
    assert.equal(f.get("context").textContent, "roads, roads");
    f.prompt(answer.prompt);
    assert.equal(f.requests.length, 0);
    f.get("ask").fire("click");
    const {requestId, ...body} = f.command();
    assert.match(f.requests[0].url, /^\/workspace\/conversation\?/);
    assert.equal(new Headers(f.requests[0].options.headers).get("x-csrf-token"), offer.token);
    assert.deepEqual(body, {base: "base1", version: 1, action: "ask", lang, selection: "roads, roads",
      start: 0, end: 12, prompt: answer.prompt});
    const pending = {requestId, status:"running", steps:[{ operation:"model" }]};
    await f.show({live:{ ...offer, pending }});
    assert.equal(f.get("step").dataset.state, "proposed");
    f.prompt("A follow-up");
    assert.ok(f.get("ask").disabled);
    t.mock.timers.tick(1000);
    assert.equal(f.requests[0].options.body, undefined);
    await f.show({live:{ ...offer, pending:{...pending, steps} }});
    assert.equal(f.get("step").dataset.state, "confirmed");
    assert.equal(f.panel.find("answer"), undefined);
    t.mock.timers.tick(1000);
    assert.match(f.requests[0].url, /progress=0/);
    await f.show({live:{ ...offer, pending:{...pending, steps, text:"Endpoints", cursor:9} }});
    assert.equal(f.get("answer").textContent, "Endpoints");
    assert.equal(f.panel.find("accept"), undefined);
    t.mock.timers.tick(1);
    assert.match(f.requests[0].url, /progress=9/);
    await f.show({live:{ ...offer, pending:{...pending, steps, status:"ready", text:answer.answer} }});
    assert.deepEqual(f.command(), {action:"collect", requestId});
    await f.show({base:"base2", live:offer, turns:[answer]});
    assert.equal(f.get("answer").textContent, answer.answer);
    assert.equal(f.get("prompt").value, "A follow-up");
    assert.equal(f.get("mode").value, "test");
    assert.equal(f.get("uncertainties").children[0].textContent, evidence.uncertainties[0]);
    assert.equal(f.panel.find("accept"), undefined);
    assert.equal(f.state.reconciled, 0);
    t.mock.timers.tick(5000);
    assert.equal(f.requests.length, 0);
  });
}

test("#231 source inspection rechecks access, restores the exact selection and preserves an unsent decision", async () => {
  const f = fixture();
  const snapshot = {live:offer, turns:[answer]};
  await f.show(snapshot);
  f.editor.scrollTop = 35;
  const decision = "Measure components";
  f.get("decision").value = decision;
  f.get("decision").fire("input");
  assert.ok(f.draft.dirtyAssistant());
  f.get("source").fire("click");
  assert.equal(f.panel.find("passage"), undefined);
  assert.equal(f.requests[0].options.body, undefined);
  await f.show(snapshot);
  assert.equal(f.get("passage").textContent, evidence.citations[0].text);
  assert.ok(f.get("passage").focused);
  f.editor.setSelectionRange(0,0,"none");
  f.editor.scrollTop = 0;
  f.get("back").fire("click");
  assert.ok(f.editor.focused);
  assert.deepEqual([f.editor.selectionStart,f.editor.selectionEnd,f.editor.selectionDirection,f.editor.scrollTop],
    [7,12,"backward",35]);
  assert.equal(f.get("decision").value, decision);
  f.get("record").fire("click");
  assert.match(f.requests[0].url, /^\/workspace\/assistant\?/);
  assert.deepEqual(f.command(), {action:"answer", answer:decision, turn:turn.id, requestId:f.command().requestId,
    base:"base1", version:1});
  const recorded = {...evidence,decision:{answer:decision,author:"sam",at:turn.at,version:1}};
  await f.show({live:{...offer,decision},turns:[{...answer,live:recorded}]});
  assert.equal(f.get("recorded").textContent, decision);
  assert.equal(f.panel.find("record"), undefined);
  assert.equal(f.draft.dirtyAssistant(), false);
  f.get("source").fire("click");
  await f.show({},404);
  assert.equal(f.panel.find("passage"), undefined);
  assert.equal(f.panel.find("answer"), undefined);
  assert.equal(f.editor.value,"roads, roads");
});

test("#231 retry after a lost send only reads, then collection and hunk review are explicit", async () => {
  const f = fixture();
  await f.show({live:offer});
  selectMode(f);
  f.prompt("Add a criterion");
  f.get("edit").fire("click");
  const {requestId} = f.command();
  assert.equal(f.command().action, "edit");
  await f.show({}, 503);
  f.get("retry").fire("click");
  assert.equal(f.requests[0].options.body, undefined);
  await f.show({live:{...offer, pending:{requestId,status:"ready",steps}}});
  assert.equal(f.requests.length, 0);
  assert.equal(f.get("prompt").value,"");
  f.get("collect").fire("click");
  assert.deepEqual(f.command(), {action:"collect",requestId});
  await f.show({live:offer,turns:[{...turn,live:{...evidence,question:undefined}}]});
  assert.match(f.get("attribution").textContent, /OFF.*roads\/v1/);
  assert.equal(f.get("before").textContent, "roads");
  assert.equal(f.get("after").textContent, "**roads**");
  f.get("accept").fire("click");
  assert.match(f.requests[0].url, /^\/workspace\/assistant\?/);
  assert.equal(f.command().action,"accept");
});

test("#231 withheld input, changed grants and disabled providers leave the draft and local preview available", async () => {
  const f = fixture("en");
  const live = {...offer,mode:"live"};
  await f.show({live});
  selectMode(f,"live");
  f.prompt("Ask about a restricted customer excerpt");
  f.get("ask").fire("click");
  const pending = {requestId:f.command().requestId,steps:[],status:"refused",reason:"excluded"};
  await f.show({live:{...live,pending}});
  assert.match(f.get("progress").children.at(-1)!.textContent,/withheld.*independent/);
  assert.match(f.get("prompt").value,/restricted/);
  assert.equal(f.editor.value, "roads, roads");
  f.prompt("Independent question");
  assert.equal(f.get("ask").disabled,false);
  f.get("refresh").fire("click");
  await f.show({live:{...live,pending:{...pending,status:"review",reason:"approval"}}});
  assert.ok(f.get("ask").disabled);
  assert.match(f.get("progress").children[0].textContent,/My Work/);
  f.get("refresh").fire("click");
  await f.show({live:{mode:"unavailable",reason:"provider"}});
  assert.equal(f.panel.find("mode"), undefined);
  assert.equal(f.get("preview").textContent,"Local preview");
  assert.equal(f.get("prompt").value,"");
  assert.ok(f.get("ask").disabled);
  f.prompt("Local verification");
  assert.equal(f.get("ask").disabled,false);
  f.get("ask").fire("click");
  assert.equal(f.command().prompt,"Local verification");
  assert.match(f.requests[0].url, /^\/workspace\/assistant\?/);
  f.state.current = false;
  await f.show({live,turns:[answer]});
  assert.equal(f.panel.find("answer"),undefined);
});

test("#231 keep unsent prompts isolated by mode and stop on expiry or an oversized follow-up", async () => {
  const f = fixture("en");
  await f.show({live:{...offer,decision:"Count components"}});
  f.prompt("Shared preview");
  selectMode(f);
  assert.equal(f.get("prompt").value,"");
  assert.equal(f.get("included").textContent,"Count components");
  f.prompt("a".repeat(3999));
  assert.ok(f.get("ask").disabled);
  f.prompt("Private instruction");
  selectMode(f,"local");
  assert.equal(f.get("prompt").value,"Shared preview");
  f.get("discard").fire("click");
  assert.ok(f.draft.dirtyAssistant());
  selectMode(f);
  assert.equal(f.get("prompt").value,"Private instruction");
  assert.equal(f.get("ask").disabled,false);
  f.get("refresh").fire("click");
  await f.show({live:{...offer,expires:Date.now()-1000}});
  assert.ok(f.get("ask").disabled);
  f.get("ask").fire("click");
  assert.equal(f.requests.length,0);
});

test("#231 a grant change during a progress read removes the old thread and stops polling", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const f = fixture();
  const snapshot = {live:{...offer,pending:{requestId:"earlier",status:"running",steps}},turns:[answer]};
  await f.show(snapshot);
  assert.equal(f.get("answer").textContent,answer.answer);
  t.mock.timers.tick(1000);
  f.state.current = false;
  await f.show(snapshot);
  assert.equal(f.panel.find("turn"),undefined);
  assert.equal(f.panel.find("step"),undefined);
  t.mock.timers.tick(5000);
  assert.equal(f.requests.length,0);
});

const session = {
  requestId:"request", reference:"ticket", receipt:"a".repeat(64), attempt:1,
  settings:{driver:"read-only",provider:"OFF",model:"roads/v1",effort:"low"},
  steps:[{operation:"read", source:"network/check.ts @ abc", evidence:"observed"},
    {operation:"model", state:"sent", destination:"provider.eu"}],
};
const interrupted = {
  ...session, status:"interrupted", checkpoint:"b".repeat(64), canResume:true,
  retry:[{...session.settings, id:"a", context:"Task\n<road> & route",reference:"transfer-a"},
    {...session.settings, id:"b", provider:"example", model:"roads/v2", effort:"high", context:"Task\nroads", reference:"transfer-b"}],
};

test("#292 a refusal on the second offer needs a fresh user choice and never retries automatically", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const f = fixture("en");
  await f.show({live:installed});
  selectMode(f,"live");
  function pick(index: number) {
    f.get("offer").value = choices[index].id;
    f.get("offer").fire("change");
  }
  pick(1);
  f.prompt("Check the endpoints");
  f.get("ask").fire("click");
  const requestId = f.command().requestId;
  const chosen = {...installed,...choices[1],offers:undefined};
  const pending = {...session,requestId,status:"running",canStop:true};
  await f.show({live:{...chosen,pending}});
  assert.equal(f.panel.find("offer"),undefined);
  const stop = f.get("stop");
  t.mock.timers.tick(1000);
  await f.show({live:{...chosen,pending,remaining:{...offer.limits,tokens:819}}});
  assert.match(f.get("remaining").textContent,/819\b/);
  assert.equal(f.get("stop"),stop);
  t.mock.timers.tick(1000);
  await f.show({live:{...chosen,offers:choices,pending:{requestId,status:"refused",reason:"spending",steps}}});
  assert.match(f.get("progress").children.at(-1)!.textContent,/spending limit/);
  assert.equal(f.get("prompt").value,"Check the endpoints");
  selectMode(f,"local");
  assert.equal(f.get("prompt").value,"");
  selectMode(f,"live");
  t.mock.timers.tick(5000);
  f.prompt("Explain this separate rule");
  assert.equal(f.get("ask").disabled,true);
  assert.equal(f.requests.length,0);
  pick(0);
  assert.equal(f.get("ask").disabled,false);
  f.get("ask").fire("click");
  const second = f.command().requestId;
  assert.notEqual(second,requestId);
  assert.equal(new Headers(f.requests[0].options.headers).get("x-workbench-offer"),choices[0].id);
  await f.show({live:{...installed,pending:{...pending,requestId:second}}});
  f.prompt("Keep this follow-up");
  t.mock.timers.tick(1000);
  await f.show({live:{...installed,pending:{requestId:second,status:"refused",reason:"scanner",steps}}});
  assert.equal(f.get("prompt").value,"Keep this follow-up");
  assert.equal(f.requests.length,0);
});

test("#303 a linked session never preselects personal billing and discloses placement before review", async () => {
  const f = fixture("en");
  const pending = {...interrupted,retry:[{...interrupted.retry[0],...west,context:undefined,
    billing:{ownerType:"personal",projects:["roads"]}}]};
  const live = {...installed,pending};
  await f.show({live,projectChoice});
  selectMode(f,"live");
  f.get("retrySetup").fire("click");
  await f.show({live,projectChoice});
  assert.equal(f.get("settings").value,"");
  assert.equal(f.get("newSession").disabled,true);
  assert.equal(f.get("omit").disabled,true);
  chooseValue(f,"settings",west.id);
  assert.match(f.get("settingDetails").textContent,/Deployment west.*Operator Orbit.*Lab.*BE, NL.*Personal/);
  assert.equal(f.get("transfer").hidden,true);
  assert.equal(f.get("newSession").disabled,true);
  assert.equal(f.requests.length,0);
});

test("#292 #302 changing an interrupted session discloses the payer and allowed actions before a transfer", async () => {
  const f = fixture("en");
  const pending = {...interrupted,retry:interrupted.retry.map((option,index) =>
    ({...option,...choices[index],actions:[index ? "ask" : "edit"]}))};
  const live = {...installed,pending};
  await f.show({live});
  selectMode(f,"live");
  assert.equal(f.panel.find("offer"),undefined);
  f.get("retrySetup").fire("click");
  await f.show({live});
  f.get("settings").value = choices[1].id;
  f.get("settings").fire("change");
  assert.match(f.get("settingDetails").textContent,/Destination messages.*Paying account Lab.*Ask/);
  assert.equal(f.get("newSession").disabled,true);
  f.get("omit").fire("click");
  f.get("newSession").fire("click");
  assert.equal(new Headers(f.requests[0].options.headers).has("x-workbench-offer"),false);
  assert.equal(f.command().transfer,false);
  assert.equal(f.command().settings,choices[1].id);
  const retry = {...pending,status:"retry",settings:pending.retry[1],retry:undefined};
  await f.show({live:{...installed,...choices[1],actions:["ask"],pending:retry}});
  assert.equal(f.panel.find("offer"),undefined);
  assert.equal(f.panel.find("included"),undefined);
  f.prompt("Independent question");
  assert.equal(f.get("edit").disabled,true);
  f.get("edit").fire("click");
  assert.equal(f.requests.length,0);
  f.get("ask").fire("click");
  assert.equal(new Headers(f.requests[0].options.headers).has("x-workbench-offer"),false);
});

for (const lang of ["de","en"]) {
  test("#232 withdraw a queued request and distinguish a send from confirmation (" + lang + ")", async t => {
    t.mock.timers.enable({apis:["setTimeout"]});
    const f = fixture(lang);
    const running = {...session,status:"running",canStop:true};
    await f.show({live:{...offer,pending:{...running,attempt:0,steps:[]}}});
    assert.equal(f.get("progress").dataset.state,"queued");
    assert.match(f.get("stop").textContent,lang === "de" ? /zurückziehen/ : /Withdraw/);
    const old = f.get("stop");
    t.mock.timers.tick(1000);
    await f.show({live:{...offer,pending:running}});
    old.fire("click");
    assert.equal(f.requests.length,0);
    assert.equal(f.get("steps").children[1].dataset.state,"sent");
    assert.match(f.get("steps").children[1].textContent, /provider\.eu/);
    assert.match(f.get("last").textContent, /network\/check\.ts @ abc/);
    assert.match(f.get("recovery").children[0].textContent,lang === "de" ? /nicht zurückholen/ : /cannot recall/);
    f.state.clean = false;
    f.sync();
    const stop = f.get("stop");
    stop.fire("click");
    stop.fire("click");
    assert.equal(f.requests.length,1);
    assert.match(f.requests[0].url,/^\/workspace\/conversation\?/);
    assert.deepEqual(f.command(),{action:"stop",requestId:session.requestId,reference:session.reference});
    await f.show({},503);
    f.get("retry").fire("click");
    assert.equal(f.requests[0].options.body,undefined);
    await f.show({live:{...offer,pending:{...interrupted,status:"uncertain",reason:"uncertain"}}});
    assert.equal(f.get("receipt").textContent,session.receipt);
    assert.equal(f.panel.find("resume"),undefined);
    assert.equal(f.panel.find("retrySetup"),undefined);
    assert.equal(f.get("progress").dataset.state,"uncertain");
    assert.equal(f.editor.value,"roads, roads");
    t.mock.timers.tick(5000);
    assert.equal(f.requests.length,0);
  });

  test("#232 review exact handover, reset on settings changes and open a fresh session (" + lang + ")", async () => {
    const f = fixture(lang);
    const snapshot = {live:{...offer,pending:interrupted}};
    await f.show(snapshot);
    f.get("retrySetup").fire("click");
    assert.equal(f.requests[0].options.body,undefined);
    assert.equal(f.panel.find("handover"),undefined);
    await f.show(snapshot);
    assert.equal(f.get("handover").textContent,interrupted.retry[0].context);
    assert.ok(f.get("settings").focused);
    assert.ok(f.get("newSession").disabled);
    f.get("transfer").fire("click");
    assert.equal(f.get("newSession").disabled,false);
    const select = f.get("settings");
    select.value = "b";
    select.fire("change");
    assert.match(f.get("settingDetails").textContent,/example.*roads\/v2.*read-only.*high/);
    assert.equal(f.get("handover").textContent,interrupted.retry[1].context);
    assert.ok(f.get("newSession").disabled);
    f.get("newSession").fire("click");
    assert.equal(f.requests.length,0);
    const transfer = lang === "en";
    f.get(transfer ? "transfer" : "omit").fire("click");
    const confirm = f.get("newSession");
    confirm.fire("click");
    confirm.fire("click");
    assert.equal(f.requests.length,1);
    assert.deepEqual(f.command(),{action:"retry",requestId:session.requestId,reference:"transfer-b",settings:"b",transfer});
    assert.doesNotMatch(String(f.requests[0].options.body),/roads|provider|decision/);
    const settings = interrupted.retry[1];
    await f.show({live:{...offer,provider:settings.provider,model:settings.model,pending:{...session,
      settings,status:transfer ? "review" : "retry", parent:"prior", restrictions:["checks/customer.csv"]}}});
    assert.equal(f.get("parent").textContent,"prior");
    assert.equal(f.get("limited").textContent,"checks/customer.csv");
    if (!transfer) {
      selectMode(f);
      assert.match(f.get("retrySettings").textContent,/example.*roads\/v2/);
      assert.equal(f.panel.find("included"),undefined);
      f.prompt("Independent input");
      assert.equal(f.get("ask").disabled,false);
      assert.equal(f.requests.length,0);
    }
  });
}

test("#232 the selected limit survives progress polling and submits only a listed opaque choice",async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const f = fixture("en");
  const limits = ["source","provider","model","tool","destination"].map((kind,i)=>({kind, id:"option-"+i,label:"Item "+i}));
  const pending = {...session, status:"running", limits};
  await f.show({live:{...offer,pending}});
  const select = f.get("limit");
  assert.equal(select.children.length,5);
  select.value = "invented";
  f.get("restrict").fire("click");
  assert.equal(f.requests.length,0);
  select.value = "option-4";
  t.mock.timers.tick(1000);
  await f.show({live:{...offer,pending:{...pending,steps:[...session.steps,{operation:"model",state:"review"}],reference:"latest"}}});
  assert.equal(f.get("limit"),select);
  assert.equal(f.get("limit").value,"option-4");
  f.get("restrict").fire("click");
  assert.deepEqual(f.command(),{action:"restrict",requestId:"request",limit:"option-4",reference:"latest"});
  await f.show({live:{...offer,pending:{...session,status:"restricted"}}});
  selectMode(f);
  f.prompt("Follow up");
  assert.ok(f.get("ask").disabled);
  selectMode(f,"local");
  f.prompt("Manual review");
  assert.equal(f.get("ask").disabled,false);
});

test("#232 resume only a compatible verified interruption and never replay on a stale response",async () => {
  const f = fixture("en");
  await f.show({live:{...offer,pending:interrupted}});
  assert.equal(f.get("checkpoint").textContent,interrupted.checkpoint);
  f.state.clean = false;
  f.sync();
  assert.ok(f.get("resume").disabled);
  f.get("resume").fire("click");
  assert.equal(f.requests.length,0);
  f.state.clean = true;
  f.sync();
  f.get("resume").fire("click");
  assert.deepEqual(f.command(),{action:"resume",requestId:"request",reference:"ticket"});
  await f.show({conflict:true,live:{...offer,pending:{...interrupted,status:"stale",reason:"changed"}}},412);
  assert.equal(f.panel.find("resume"),undefined);
  assert.equal(f.get("status").dataset.state,"stale");
  assert.equal(f.requests.length,0);
});

test("#232 Escape cancels a handover and changed access withholds the preview",async () => {
  const f = fixture();
  const snapshot = {live:{...offer,pending:interrupted}};
  await f.show(snapshot);
  f.get("retrySetup").fire("click");
  await f.show(snapshot);
  f.get("omit").fire("click");
  const confirm = f.get("newSession");
  f.get("retryForm").dispatchEvent(Object.assign(new Event("keydown"),{key:"Escape"}));
  assert.equal(f.panel.find("handover"),undefined);
  assert.ok(f.get("retrySetup").focused);
  confirm.fire("click");
  assert.equal(f.requests.length,0);
  f.get("retrySetup").fire("click");
  await f.show({live:{mode:"unavailable",reason:"changed"}});
  assert.equal(f.panel.find("handover"),undefined);
  assert.equal(f.panel.find("retrySetup"),undefined);
  assert.equal(f.panel.find("step"),undefined);
  assert.equal(f.get("prompt").disabled,false);
});

test("a document autosave leaves the prompt in place until the new conversation has arrived", async () => {
  const { panel, state, sync, prompt, get, show, requests, draft } = fixture();
  await show();
  prompt("Is this");
  sync(); // same version: nothing to load
  assert.equal(requests.length, 0);
  state.bump();
  sync();
  assert.equal(requests.length, 1);
  assert.equal(get("ask").disabled, true);
  prompt("Is this right?");
  await show({ version: 2 });
  assert.equal(get("prompt").value, "Is this right?");
  assert.equal(get("ask").disabled, false);
  assert.ok(draft.dirtyAssistant());
  state.bump();
  sync();
  await show({}, 503);
  assert.equal(panel.find("prompt"), undefined);
  assert.ok(draft.dirtyAssistant());
});
