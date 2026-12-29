import assert from "node:assert/strict";
import { test } from "node:test";
import { ASSESSMENT_JS } from "./workspace-assessment-view.ts";
import { CONTRIBUTION_JS } from "./workspace-contribution-view.ts";

// Drive the actual panel through reads, refresh and a role change.
class Element extends EventTarget {
  children:Element[] = [];
  dataset:Record<string,string> = {};
  classList = { add:(name:string) => this.className += " " + name };
  tag:string;
  textContent:string;
  className:string;
  parentElement?:Element;
  open = false;
  isConnected = true;
  href = "";
  constructor(tag:string,text = "",cls = "") {
    super();
    this.tag = tag;
    this.textContent = text;
    this.className = cls;
  }
  get childElementCount() { return this.children.length; }
  get text():string { return [this.textContent,...this.children.map(c => c.text)].join(" "); }
  focus = () => {};
  setAttribute() {}
  append(...nodes:Element[]) {
    for (const node of nodes) node.parentElement = this;
    this.children.push(...nodes);
  }
  replaceChildren(...nodes:Element[]) { this.children = []; this.append(...nodes); }
  contains(node:Element):boolean { return node === this || this.children.some(c => c.contains(node)); }
  fire(name = "click") { this.dispatchEvent(new Event(name)); }
  querySelectorAll(key:string):Element[] {
    return this.children.flatMap(c => [
      ...(key === c.tag || key.startsWith(".") && c.className.split(" ").includes(key.slice(1)) ? [c] : []),
      ...c.querySelectorAll(key),
    ]);
  }
  querySelector(key:string) { return this.querySelectorAll(key)[0]; }
}

function panel(lang:string, hash = "#assessment") {
  const document:{ activeElement?:Element } = {};
  const el = (...args:ConstructorParameters<typeof Element>) => {
    const node = new Element(...args);
    node.focus = () => { document.activeElement = node; };
    return node;
  };
  const requests:((r:Response) => void)[] = [];
  const fetch = (url:string, options:RequestInit) => {
    assert.equal(url,"/workspace/delivery-assessment?revision=active&project=roads&delivery=plan");
    assert.equal(options.method,undefined);
    return new Promise<Response>(send => requests.push(send));
  };
  const location = new URL("https://factory.test/workspace" + hash);
  const initial = { scope:"view",catalogue:{offering:"validation"} };
  const history = { state:initial,replaceState(state:typeof initial) { this.state = state; } };
  const box:Element = new Function("lang","el","document","fetch","history","location",`
    const login="alex", revision="active", sessionGuard={}, x={human:"human",owner:"Owner"};
    const scope="view", time=at=>at;
    function button(text,click,cls) {
      const node = el("button",text,cls);
      node.addEventListener("click",click);
      return node;
    }
    function row(...nodes) { const r=el("div"); r.append(...nodes); return r; }
    ${CONTRIBUTION_JS}
    currentWorkspaceScope=live=>live();
    ${ASSESSMENT_JS}
    return assessmentPanel("roads",{id:"plan",revision:3,assessment:2,criteria:[{id:"a",text:"Quality"}]},false);
  `)(lang,el,document,fetch,history,location);
  const show = async (criteria:object[],change = {}) => {
    requests.shift()!(Response.json({ login:"alex",revision:"active",project:"roads",delivery:"plan",
      planRevision:3,assessment:2,complete:false,progress:"confirmed",review:"confirmed",tested:"failed",
      merge:"unknown",release:"unknown",deployment:"unknown",outcome:"na",criteria,...change }));
    await new Promise(resolve => setImmediate(resolve));
  };
  box.fire("toggle");
  assert.equal(history.state.catalogue.offering,"validation");
  return { box,document,requests,show };
}

test("#285 My Work preserves the list but only pins an assessment return after checking the selected head", async () => {
  const location = new URL("https://factory.test/workspace?view=work&item=ordinary#contributions");
  const state = { scope:"view", list:{ search:"Repair" } };
  const history = { state, replaceState(saved:typeof state, title:string, url:URL) {
    assert.equal(saved,state);
    location.href = url.href;
  } };
  const head = "a".repeat(40);
  let observed = head;
  const fetch = async () => Response.json({
    login:"alex",revision:"active",project:"roads",count:1,assessmentPin:{head:observed,ref:"sealed"},
    deliveries:[{id:"plan",kind:"release",state:"planned",name:"Validation",history:[]}],
  });
  const el = (...args:ConstructorParameters<typeof Element>) => new Element(...args);
  const panel:Element = new Function("el","fetch","location","window","head",`
    const login="alex", revision="active", sessionGuard={}, lang="en";
    ${CONTRIBUTION_JS}
    currentWorkspaceScope=live=>live();
    return contributionPanel("roads",null,"ordinary",()=>{},head);
  `)(el,fetch,location,{history},head);
  panel.fire("toggle");
  await new Promise(resolve => setImmediate(resolve));
  const link = panel.querySelector(".contribution-assessment");
  assert.equal(link.href,"/workspace?view=projects&project=roads&delivery=plan#assessment");
  assert.equal(location.searchParams.get("item"),"ordinary");
  link.fire();
  assert.equal(location.searchParams.get("item"),"sealed");
  assert.equal(location.hash,"#contributions");
  observed = "b".repeat(40);
  panel.fire("toggle");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.querySelectorAll("a").length,0);
  assert.match(panel.text,/plan or source changed/);
});

test("#285 a missing original cannot silently select different evidence after reopening the plan",async () => {
  const { box,document,show } = panel("en","#assessment=" + "a".repeat(64));
  const check = { kind:"release",state:"confirmed",record:"b".repeat(64) };
  await show([{ id:"a",state:"confirmed",checks:[check],history:[] }],{ complete:true });
  assert.equal(document.activeElement,box.querySelector(".assessment-status"));
  assert.match(document.activeElement.text,/selected evidence is unavailable/);
  assert.ok(!box.text.includes("a".repeat(64)));
});

test("#285 the held change, permitted action and original evidence follow the authorised revision", async () => {
  const repo = "off/service", head = "a".repeat(40), revision = "b".repeat(40);
  const check = { kind:"gate",state:"failed",subject:"Topology · off/service",observedAt:"2026-02-01",
    reason:"failed",role:"builder",raw:"skipped",coverage:"observation-only",route:"supervised",
    record:"d".repeat(64),policy:"e".repeat(64),ref:"sealed",revision:head,commit:revision,
    repo,issueUrl:"https://github.com/" + repo + "/issues/7",
    specificationUrl:"https://github.com/" + repo + "/blob/" + revision + "/features/PROJ-8/spec.md" };
  const item = { id:"a",state:"failed",checks:[check],history:[] };
  for (const language of ["en","de"]) {
    const { box,show,requests } = panel(language), en = language === "en";
    await show([item]);
    const get = (name:string) => box.querySelector(".assessment-" + name);
    assert.equal(get("facts").querySelectorAll("dt").length,7);
    assert.equal(get("review").dataset.state,"confirmed");
    assert.equal(get("tested").dataset.state,"failed");
    assert.equal(get("merge").dataset.state,"unknown");
    assert.match(get("hold").text,en ? /skipped/ : /übersprungen/);
    assert.match(get("role").text,en ? /Developer/ : /Entwicklung/);
    assert.equal(get("hold").querySelectorAll("a").length,1);
    assert.equal(get("next").href,"/workspace?item=sealed#contributions");
    const details = get("details");
    assert.equal(details.open,false);
    for (const value of [check.policy,check.raw,check.observedAt,head,revision,check.record,
        en ? "Supervised" : "Beaufsichtigt",en ? "Monitored only" : "Nur überwacht"])
      assert.ok(details.text.includes(value),value);
    assert.deepEqual(details.querySelectorAll("a").map(n => n.href),[check.issueUrl,check.specificationUrl]);
    details.open = true;
    get("refresh").fire();
    assert.equal(get("hold"),undefined);
    await show([item]);
    assert.ok(get("details").open);
    get("refresh").fire();
    const replacement = { ...check,revision:"c".repeat(40),record:"f".repeat(64),route:"legacy",
      specificationUrl:"https://github.com/other/project/blob/" + revision + "/features/PROJ-8/spec.md",
      issueUrl:"javascript:alert(1)",raw:"PRIVATE" };
    await show([{ ...item,checks:[replacement] }]);
    assert.equal(get("details").open,false);
    assert.match(get("details").text,/Legacy/);
    assert.doesNotMatch(get("details").text,/PRIVATE/);
    assert.deepEqual(get("details").querySelectorAll("a"),[]);
    get("refresh").fire();
    await show([{ ...item,state:"unknown",checks:[] }]);
    assert.equal(get("next"),get("refresh"));
    assert.equal(box.querySelectorAll("a").length,0);
    assert.doesNotMatch(box.text,/Topology|off\/service|sealed/);
    assert.equal(requests.length,0);
  }
});

test("#285 the next step can focus an offered human decision without submitting or granting one", async () => {
  const { box,document,show,requests } = panel("en");
  const c = { id:"a",human:true,state:"pending",checks:[],history:[] };
  await show([{ ...c,stamp:"decision",choices:["accept","refuse"] }],{ token:"csrf" });
  box.querySelector(".assessment-next").fire();
  assert.equal(document.activeElement,box.querySelector(".assessment-criterion").querySelector("h3"));
  assert.equal(requests.length,0);
  box.querySelector(".assessment-refresh").fire();
  await show([c]);
  assert.equal(box.querySelector(".assessment-accept"),undefined);
  assert.equal(box.querySelector(".assessment-next"),box.querySelector(".assessment-refresh"));
  assert.equal(requests.length,0);
});
