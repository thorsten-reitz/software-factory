// Serve the real assistant against two synthetic, same-model offers. The
// fixture refuses every write and has no model or credential transport.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { conversationLabels } from "../admin/workspace-conversation-view.ts";
import { workspaceServer } from "../scripts/workspace-run-demo.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import { browserState, documentState, draftValue, editor, localBrowser, openWorkbench, options,
  reviewControl } from "./workspace-browser-fixture.ts";

const east = "a".repeat(64), west = "b".repeat(64);
const defaultId = "d".repeat(64), expected = "e".repeat(64);
async function fixture(t: TestContext) {
  const x = conversationFixture(t), handler = x.handler();
  await x.worker.tick();
  await conversationClient(x).save(roadDraft);
  const offers = [east,west].map((id,i) => ({
    id, provider:"anthropic", model:"claude-haiku-5-5", destination:"messages",
    deployment:i ? "west" : "east", operator:i ? "Orbit" : "Atlas", locations:[i ? "BE" : "DE"],
    actions:i ? ["ask","edit"] : ["ask"], account:i ? "Lab" : "Pilot",
  }));
  const requests: (string|null)[] = [];
  const writes = ["/workspace/conversation","/workspace/model-default"];
  const server = workspaceServer("owner", x.f.cfg.admin!.domain, writes, async req => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST") {
      requests.push(req.headers.get("x-workbench-offer"));
      return new Response(null, {status:path === writes[0] ? 400 : 403});
    }
    const response = await handler(req);
    if (path !== "/workspace/assistant" || !response.ok) return response;
    const data = await response.json();
    const { audience, limits, sources } = data.live;
    const expires = Date.now() + 120000;
    return Response.json({ ...data, projectChoice:{ project:"Road safety", state:"available", selected:east,
      owner:{ token:"owner-token", expected, options:[{ id:defaultId, label:"East pilot" }], selected:defaultId } },
      live:{ ...data.live, mode:"live", expires, offers:offers.map(o => ({ ...o, audience, limits, sources, expires })) } });
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const page = { ...(await localBrowser(t))!, url:"http://127.0.0.1:" + address.port + "/workspace" };
  return { page, requests };
}

for (const lang of ["en","de"] as const) for (const theme of ["light","navy"]) {
  test("#303 inspect, override, reset and refuse at 200% (" + lang + ", " + theme + ")", options, async t => {
    const { page, requests } = await fixture(t);
    const { evaluate, wait, tabTo, click, choose, insertText } = page;
    const keyboard = theme === "navy", focus = keyboard ? tabTo : click;
    const activate = reviewControl(page,keyboard), labels = conversationLabels[lang];
    const text = (key: string) => evaluate('document.querySelector(".assistant-' + key + '").textContent');
    await openWorkbench(page, "engine/issue/42", lang, theme, keyboard, "off-engine");
    await wait(documentState("saved"));
    await wait(".assistant-mode:enabled");
    await focus(editor);
    await evaluate("document.activeElement.select()");
    await choose(".assistant-mode","live");
    await wait(".assistant-scope[open] .assistant-operator");
    assert.equal(await text("origin"), "Road safety · " + labels.projectDefault);
    assert.equal(await text("operator"), "Atlas");
    assert.equal(await text("locations"), "DE");
    assert.equal(await text("account"), "Pilot");
    assert.equal(await evaluate('document.querySelector(".assistant-offer").value'),east);
    await choose(".assistant-offer",west);
    assert.equal(await text("origin"),"Road safety · " + labels.sessionOverride);
    assert.equal(await text("deployment"),"west");
    assert.equal(await text("operator"),"Orbit");
    assert.equal(await text("locations"),"BE");
    assert.equal(await text("account"),"Lab");
    await activate(".assistant-resetModel:not([hidden])");
    assert.equal(await text("deployment"),"east");
    await choose(".assistant-offer",west);
    await focus(".assistant-prompt:enabled");
    await insertText("Preserved session question");
    assert.deepEqual(requests,[]);
    await activate(".assistant-ask:enabled");
    await wait('.assistant-status[data-state="error"]');
    assert.deepEqual(requests,[west]);
    assert.equal(await evaluate('document.querySelector(".assistant-prompt").value'),"Preserved session question");
    assert.equal(await evaluate(draftValue),roadDraft);
    const summary = ".assistant-defaultAdmin > summary";
    if (keyboard) await tabTo(summary,true);
    await activate(summary);
    await wait(".assistant-defaultAdmin[open]");
    await activate(".assistant-clearDefault:enabled");
    await wait(".assistant-defaultAdmin[open] .assistant-setDefault:disabled");
    await wait(".assistant-clearDefault:enabled");
    assert.equal(await text("defaultStatus"),labels.defaultDenied);
    assert.deepEqual(requests,[west,null]);
    assert.equal(await evaluate(draftValue),roadDraft);
    assert.equal(await evaluate('document.querySelector(".assistant-prompt").value'),"Preserved session question");
    const persisted = await evaluate(browserState);
    for (const value of [east,west,defaultId,"owner-token","Preserved session question","Orbit"])
      assert.ok(!persisted.includes(value));
  });
}
