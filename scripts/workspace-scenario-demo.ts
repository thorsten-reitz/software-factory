// Disposable OFF demo. The preview replays only this fixed synthetic
// capture on a separate loopback origin. It cannot access the workspace.
import { once } from "node:events";
import { createServer,type Server } from "node:http";
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { scenarioFixture } from "../admin/workspace-scenario-fixture.ts";
import { workspaceServer } from "./workspace-run-demo.ts";

// No PR code, uploads, client storage, or outbound requests in this demo.
const replay = `
  const byId = id => document.getElementById(id);
  const before = byId("before"), candidate = byId("candidate"), check = byId("check");
  const error = byId("simulate-error"), retry = byId("retry"), feedback = byId("feedback");
  const results = byId("results"), build = byId("build");
  function announce(state) {
    feedback.dataset.state = state;
    feedback.textContent = feedback.dataset[state];
  }
  function select(button) {
    for (const tab of [before,candidate]) tab.setAttribute("aria-pressed",String(tab === button));
    build.textContent = button.dataset.commit;
    results.hidden = true;
    retry.hidden = true;
    announce("idle");
  }
  function run(fail) {
    const recovering = !retry.hidden;
    retry.hidden = results.hidden = true;
    const controls = [before,candidate,check,error];
    controls.forEach(button => button.setAttribute("aria-disabled","true"));
    results.setAttribute("aria-busy","true");
    announce("loading");
    setTimeout(() => {
      controls.forEach(button => button.removeAttribute("aria-disabled"));
      results.removeAttribute("aria-busy");
      if (fail) {
        announce("error");
        retry.hidden = false;
        retry.focus();
        return;
      }
      const key = before.getAttribute("aria-pressed") === "true" ? "previous" : "proposed";
      let warnings = 0;
      for (const record of results.children) {
        const outcome = record.dataset[key];
        const flagged = outcome === results.dataset.warning;
        if (flagged) ++warnings;
        record.dataset.flagged = String(flagged);
        record.querySelector("strong").textContent = outcome;
      }
      results.hidden = false;
      announce("ready");
      feedback.textContent += " · " + warnings + " / " + results.children.length;
      if (recovering) check.focus();
    },300);
  }
  for (const button of [before,candidate,check,error,retry]) button.addEventListener("click",() => {
    if (feedback.dataset.state === "loading") return;
    if (button === before || button === candidate) select(button);
    else run(button === error);
  });
  select(candidate);
`;

function previewServer(fixture:ReturnType<typeof scenarioFixture>,lang:string,theme:string) {
  const {grant,input,previous,proposed} = fixture;
  const say = (en:string,de:string) => lang === "de" ? de : en;
  const html = `<!doctype html>
<html lang="${lang}" data-theme="${theme}">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>OFF · ${say("Road import","Straßenimport")}</title>
<style>
* { box-sizing:border-box }
body { --ink:#142b44; --paper:#f4f7fb; --card:white; --blue:#1455a3; --on:white; --warn:#963b09;
  margin:0; background:var(--paper); color:var(--ink); font:1rem/1.5 system-ui,sans-serif }
[data-theme=navy] body { --ink:#eaf2ff; --paper:#0d1c31; --card:#182e48; --blue:#a3c8ff; --on:#112137; --warn:#ffc089 }
main { margin:4vh auto; max-width:56rem; padding:1rem; overflow-wrap:anywhere }
h1 { margin:.25rem 0; line-height:1.2 }
small { color:var(--blue); font-weight:700; letter-spacing:.06em }
section { background:var(--card); padding:1.2rem; margin-block:1.2rem; border-radius:1rem }
div { display:flex; gap:.8rem; flex-wrap:wrap }
button { max-width:100%; padding:.7rem 1rem; font:inherit; font-weight:600; cursor:pointer; overflow-wrap:anywhere;
  border:1px solid var(--blue); border-radius:.55rem; background:var(--card); color:var(--blue) }
button[aria-pressed=true], #check, #retry { color:var(--on); background:var(--blue) }
button:focus-visible { outline:3px solid var(--ink); outline-offset:3px }
button[aria-disabled=true] { cursor:wait }
#feedback { font-weight:600 }
[data-state=error], [data-flagged=true] strong { color:var(--warn) }
ul { margin:0; padding:0 }
li { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.7rem; padding-block:1rem;
  border-top:1px solid var(--blue) }
code { display:block; font-size:.88rem; margin-block:.25rem }
</style>
<main id="preview">
<small>OFF · ${say("Synthetic preview","Synthetische Vorschau")}</small>
<h1>${say("Road import","Straßenimport")}</h1>
<p>${say("Check three road samples for gaps over 0.1 m.","Drei Straßenbeispiele auf Lücken über 0,1 m prüfen.")}</p>
<section>
<div>
<button id="before" data-commit="${previous.revision}">${say("Before","Vorher")}</button>
<button id="candidate" data-commit="${proposed.revision}">${say("Candidate","Neue Version")}</button>
</div>
<p>Build <code id="build"></code></p>
<div>
<button id="check">${say("Check connections","Verbindungen prüfen")}</button>
<button id="simulate-error">${say("Simulate error","Fehler simulieren")}</button>
<button id="retry" hidden>${say("Retry","Erneut versuchen")}</button>
</div>
<p role="status" aria-atomic="true" id="feedback" data-idle="${say("Ready to check","Bereit zur Prüfung")}"
 data-loading="${say("Checking connections…","Verbindungen werden geprüft…")}"
 data-error="${say("Sample unavailable. Retry with the same input.","Beispiel nicht verfügbar. Erneut mit derselben Eingabe versuchen.")}"
 data-ready="${say("Records with warnings","Datensätze mit Warnungen")}"></p>
<ul id="results" hidden data-warning="${say("Gap warning","Lückenwarnung")}">
${input.rows.map((record,i) => `<li data-record="${record.id}" data-previous="${previous.rows[i].result}" data-proposed="${proposed.rows[i].result}">
<span>${record.name}<code>${record.sample}</code></span><strong></strong></li>`).join("\n")}
</ul></section>
</main><script src="/preview.js"></script></html>`;
  const server = createServer((req,res) => {
    const address = server.address();
    if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port ||
        req.method !== "GET" || !grant.permitted || Date.now() >= grant.expiresAt || !grant.preview.running ||
        grant.preview.sha !== proposed.revision || !["/","/preview.js"].includes(req.url!)) return res.writeHead(404).end();
    const script = req.url === "/preview.js";
    res.writeHead(200,{
      "content-type":(script ? "text/javascript" : "text/html") + "; charset=utf-8",
      "content-security-policy":"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "x-content-type-options":"nosniff","referrer-policy":"no-referrer","cache-control":"no-store",
    }).end(script ? replay : html);
  });
  return server;
}

async function listen(server:Server,port=0) {
  server.listen(port,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") throw Error("Loopback unavailable");
  return address.port;
}

if (import.meta.main) {
  const [port="0",lang="en",theme="light",mode="current",extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port)>65535 || (lang !== "en" && lang !== "de") ||
      (theme !== "light" && theme !== "navy") || !["current","expired","stale"].includes(mode) || extra !== undefined)
    throw Error("Expected [port] [en|de] [light|navy] [current|expired|stale]");
  const lifetime = { after(cleanup:()=>void) { process.once("exit",cleanup); } } as TestContext;
  const fixture = scenarioFixture(lifetime,lang,theme);
  const {cfg,sources,grant} = fixture;
  const handle = createHandler(() => cfg,undefined,async () => [],sources);
  const preview = previewServer(fixture,lang,theme);
  const workspace = ["owner","contributor"].map(login =>
    workspaceServer(login,cfg.admin!.domain,["/workspace/perspectives","/workspace/scenario"],handle));
  const close = () => [preview,...workspace].forEach(server => server.close());
  try {
    grant.preview.slot = await listen(preview) - 4000;
    if (mode === "expired") grant.expiresAt = Date.now()-1;
    if (mode === "stale") grant.preview.sha = grant.subject.base;
    const urls = await Promise.all(workspace.map(async (server,i) =>
      "http://127.0.0.1:" + await listen(server,i ? 0 : Number(port)) + "/workspace?view=work&project=off-engine"));
    console.log("Owner " + urls[0] + "\nContributor " + urls[1]);
    for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,close);
  } catch (error) {
    close();
    throw error;
  }
}
