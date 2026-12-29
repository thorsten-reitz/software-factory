// Real Admin script and modal, with a deterministic loopback request inbox.
// The registry, service authority and synthetic receivers have separate tests.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { DEPLOYMENT_JS } from "../admin/model-deployments-view.ts";
import { PAGE_CSS, PAGE_JS, pageHtml } from "../admin/page.ts";
import { ADMIN_TEXT } from "../admin/strings.ts";
import { parseDeploymentRequest, type DeploymentRequest, type DeploymentView, type Preset, type Revision } from "./model-deployment-contract.ts";
import { browserState, localBrowser, options, reviewControl } from "./workspace-browser-fixture.ts";

const preset: Preset = {
  id:"haiku", model:"claude-haiku-5-5", modelRevision:"2026", operator:"Example", provider:"anthropic",
  protocol:"messages", destination:"synthetic-east", deployment:"staging", target:"off-east",
  locations:["DE"], runtime:"direct", audience:"engine-team",
  accountLabel:"Synthetic pilot", maxOutputTokens:2048, effort:true,
};

async function fixture(t: TestContext, lang: "en" | "de") {
  const requests: DeploymentRequest[] = [];
  const data: DeploymentView = {
    deployments:[], presets:[preset], preview:["Read <img src=x> and cite the passage.", "16 × 30 s"], rejected:0,
  };
  let denied = false, conflict = false, resultRead = false, measuring = false;
  const next = () => requests.length.toString().padStart(64, "a");
  function record(request: DeploymentRequest) {
    requests.push(request);
    const { deploymentId, requestId, expected, action } = request;
    let entry = data.deployments[0];
    if ((entry?.expected ?? "new") !== expected || conflict) {
      conflict = false;
      entry.expected = next();
      return { requestId, status:"stale" } as const;
    }
    if (!entry) data.deployments.push(entry = { deploymentId, expected });
    entry.expected = next();
    const event = { actor:"operator", at:Date.now() };
    if (action === "save") {
      entry.draft = { selection:request.selection, summary:preset, revision:next(), status:"declared", saved:event,
        ask:"declared", edit:"declared", consent:next() };
      return { requestId, status:"saved" } as const;
    }
    if (action === "test" && request.consent === entry.draft?.consent) {
      entry.draft = { ...entry.draft, status:"tested", ask:"tested", edit:"tested", consent:next(),
        testRef:next(), tested:event };
      return { requestId, status:"tested" } as const;
    }
    if (action === "activate" && entry.draft?.status === "tested") {
      entry.active = { ...entry.draft, status:"active", activated:event };
      delete entry.draft;
      return { requestId, status:"activated" } as const;
    }
    if (action === "deactivate") {
      delete entry.active;
      return { requestId, status:"deactivated" } as const;
    }
    return { requestId, status:"failed" } as const;
  }
  const server = createServer(async (req, res) => {
    const host = server.address();
    if (!host || typeof host === "string" || req.headers.host !== "127.0.0.1:" + host.port)
      return res.writeHead(403).end();
    const origin = "http://" + req.headers.host;
    const url = new URL(req.url!, origin);
    const reply = (mime:string, value:string, status = 200) => res.writeHead(status, { "content-type":mime }).end(value);
    const json = (value:object, status = 200) => reply("application/json", JSON.stringify(value), status);
    if (url.origin !== origin) return res.writeHead(403).end();
    if (url.pathname === "/") {
      res.setHeader("content-security-policy", "default-src 'self'; form-action 'none'");
      return reply("text/html; charset=utf-8", pageHtml(ADMIN_TEXT[lang], "operator", "csrf", lang));
    }
    if (url.pathname === "/app.css") return reply("text/css", PAGE_CSS);
    if (url.pathname === "/app.js") return reply("application/javascript; charset=utf-8", PAGE_JS);
    if (url.pathname === "/api/identity") return json({ login:"operator", operator:true });
    if (url.pathname !== "/api/model-deployments") return res.writeHead(404).end();
    if (denied) return res.writeHead(403).end();
    if (req.method === "GET") {
      const { result, ...snapshot } = data;
      if (!result || url.searchParams.get("requestId") !== result.requestId) return json(snapshot);
      if (result.status === "tested" && !measuring) {
        measuring = true;
        const inProgress = structuredClone(snapshot);
        Object.assign(inProgress.deployments[0].draft!, { status:"testing", consent:undefined });
        return json({ ...inProgress, result:{ ...result, status:"pending" } });
      }
      if (result.status === "activated" && !resultRead) {
        resultRead = true;
        return json({ ...snapshot, result:{ ...result, status:"pending" } });
      }
      return json(data);
    }
    if (req.method !== "POST" || req.headers.origin !== origin || req.headers["x-csrf-token"] !== "csrf")
      return res.writeHead(403).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const request = parseDeploymentRequest(JSON.parse(raw));
    if (!request) return res.writeHead(400).end();
    data.result = record(request);
    // Lose the activation response. No second activation may be submitted.
    if (request.action === "activate") return res.writeHead(503).end();
    return json({ requestId:request.requestId }, 202);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { url:"http://127.0.0.1:" + address.port, requests, deny() { denied = true; }, change() { conflict = true; } };
}

test("#299 the Admin modal contains a localised, inert Models tab", () => {
  for (const lang of ["en","de"] as const) {
    const t = ADMIN_TEXT[lang];
    assert.match(pageHtml(t, "operator", "csrf", lang), new RegExp('data-tab="models"[^>]*>' + t.modelDeployments + "<"));
  }
  assert.doesNotThrow(() => new Function(PAGE_JS));
  assert.doesNotMatch(PAGE_JS, /innerHTML|insertAdjacentHTML|document\.write/);
});

// Exercise the served script even on hosts without Chrome. Each synthetic
// snapshot gets a fresh view. No activation, qualification or POST is made.
for (const lang of ["en", "de"]) {
  test("#301 only live evidence can enable activation of a tested Ask-only revision (" + lang + ")", async () => {
    const summary = { ...preset, id:"ionos", provider:"ionos", model:"mistral-small-24b", operator:"ionos",
      destination:"ionos-chat", protocol:"chat-completions", effort:false };
    const render = async (patch: Partial<Revision>) => {
      const draft: Revision = { summary, selection:{ preset:summary.id, maxOutputTokens:2048 },
        revision:"a".repeat(64), status:"tested", consent:"b".repeat(64), ask:"tested", edit:"unavailable",
        preview:["Cite one synthetic passage."], ...patch };
      const view: DeploymentView = { presets:[summary], rejected:0, preview:["Unrelated edit test"],
        deployments:[{ deploymentId:"east", expected:"c".repeat(64), draft }] };
      const ids = new Set<string>(), text: string[] = [];
      const el = (_tag: string, attrs: { id?: string }, ...children: unknown[]) => {
        if (attrs.id) ids.add(attrs.id);
        for (const child of children) if (typeof child === "string") text.push(child);
        return { dataset:{}, append() {}, replaceChildren() {} };
      };
      const ui = new Function("LANG", "el", "window", "document", "sessionGuard", "time", "fetch",
        DEPLOYMENT_JS + "\nreturn modelDeployments;")(lang, el, new EventTarget(),
          { getElementById:() => el("section", {}) }, {}, (ms: number) => new Date(ms).toISOString(),
          async () => Response.json(view));
      await ui.refresh();
      assert.ok(ids.has("model-preview"));
      assert.ok(text.includes("Cite one synthetic passage."));
      assert.ok(!text.includes("Unrelated edit test"));
      assert.match(text.join(" "), lang === "en" ? /Only Ask with citations/ : /nur Fragen mit Quellen/);
      return { activate:ids.has("model-activate"), text:text.join(" ") };
    };
    const simulation = await render({ evidenceMode:"test", askUsage:{ calls:6, input:150, output:66, testedAt:1 } });
    assert.match(simulation.text, /150 \/ 66/);
    assert.ok(simulation.text.includes(new Date(1).toISOString()));
    assert.match(simulation.text, lang === "en" ? /Model calls/ : /Modellaufrufe/);
    assert.equal(simulation.activate,false);
    assert.match(simulation.text,lang === "en" ? /Live qualification is still required/ : /Live-Prüfung steht noch aus/);
    assert.equal((await render({})).activate,false);
    assert.equal((await render({ evidenceMode:"live", ask:"failed" })).activate,false);
    assert.equal((await render({ evidenceMode:"live", edit:"tested" })).activate,false);
    assert.equal((await render({ evidenceMode:"live" })).activate,true);
  });
}

for (const lang of ["en","de"] as const) for (const theme of ["light","navy"]) {
  test("#299 deployment review at 200% (" + lang + ", " + theme + ")", options, async t => {
    const server = await fixture(t, lang);
    const page = (await localBrowser(t))!;
    const { wait, evaluate, insertText } = page;
    const keyboard = theme === "navy";
    const activate = reviewControl(page, keyboard);
    const focus = keyboard ? page.tabTo : page.click;
    const state = (code:string) => wait('#models [role=status][data-state="' + code + '"]');
    await page.navigate(server.url + "/?lang=" + lang);
    await evaluate('document.documentElement.style.fontSize = "200%"; localStorage.setItem("sf-theme", "' + theme + '"); applyTheme()');
    await activate('[data-drill="models"]');
    await wait('[data-tab="models"][aria-current="true"]');
    await wait("#model-create:enabled");
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#models")).fontSize'), "28px");
    assert.equal(await evaluate('document.querySelector("#model-create").innerText'), lang === "de" ? "Bereitstellung erstellen" : "Create deployment");
    await activate("#model-create");
    await focus("#model-id");
    await insertText("east-1");
    await page.choose("#model-effort", "medium");
    await activate("#model-refresh");
    await wait("#model-save:enabled");
    assert.equal(await evaluate('document.querySelector("#model-id").value'), "east-1");
    assert.equal(await evaluate('document.querySelector("#model-effort").value'), "medium");
    assert.equal(server.requests.length, 0);
    await activate("#model-save");
    await state("saved");
    await activate("#model-preview summary");
    await wait("#model-test:disabled");
    const preview = await evaluate('document.querySelector("#model-preview").innerText');
    for (const value of ["<img src=x>", "16 × 30 s", "2048", "off-east", "synthetic-east", "Synthetic pilot"]) assert.ok(preview.includes(value));
    assert.equal(await evaluate('document.querySelector("#models img, #model-activate") === null'), true);
    if (keyboard) { await page.tabTo("#model-consent"); await page.key("Space"); }
    else await page.click("#model-consent");
    await wait("#model-test:enabled");
    assert.deepEqual(server.requests.map(r => r.action), ["save"]);
    await activate("#model-test");
    await state("testing");
    await wait('#model-create:enabled');
    await state("tested");
    await wait('[data-version="draft"][data-status="tested"]');
    assert.equal(await evaluate('document.querySelector("#models [data-version=active]") === null'), true);
    await activate("#model-activate");
    await state("activated");
    await wait('[data-version="active"][data-status="active"]');
    assert.deepEqual(server.requests.map(r => r.action), ["save","test","activate"]);
    await activate("#model-copy");
    await page.choose("#model-effort", "high");
    await activate("#model-save");
    await state("saved");
    await wait('#models [data-version="active"] + [data-version="draft"]');
    assert.ok(await evaluate('["#models","#drill-body",".model-grid"].every(s => { const n = document.querySelector(s); return n.scrollWidth <= n.clientWidth + 1 })'));
    await activate("#model-edit");
    await page.choose("#model-effort", "low");
    server.change();
    await activate("#model-save");
    await state("stale");
    await wait("#model-save:disabled");
    assert.equal(await evaluate('document.querySelector("#model-effort").value'), "low");
    await activate("#model-cancel");
    await activate("#model-stop summary");
    await activate("#model-deactivate");
    await state("deactivated");
    assert.equal(await evaluate('document.querySelector("#models [data-version=active]") === null'), true);
    assert.deepEqual(server.requests.map(r => r.action), ["save","test","activate","save","save","deactivate"]);
    assert.equal(new Set(server.requests.map(r => r.requestId)).size, server.requests.length);
    assert.doesNotMatch(await evaluate(browserState), /Synthetic pilot|east-1|synthetic-east/);
    server.deny();
    await activate("#model-refresh");
    await state("denied");
    assert.doesNotMatch(await evaluate('document.querySelector("#models").innerText'), /Synthetic pilot|east-1/);
  });
}
