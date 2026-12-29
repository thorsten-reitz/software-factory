// Real Workbench controls against a synthetic projection. Reject every
// submission locally after capturing the request. No model or vault adapter.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { conversationLabels } from "../admin/workspace-conversation-view.ts";
import { workbenchServer } from "../scripts/workspace-run-demo.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import { browserState, documentState, editor, localBrowser, openWorkbench, options, reviewControl } from "./workspace-browser-fixture.ts";

async function fixture(t: TestContext, ionos = false) {
  const x = conversationFixture(t), handler = x.handler();
  await x.worker.tick();
  await conversationClient(x).save(roadDraft);
  const requests: { offer?: string; personal?: string; requestId?: string; action?: string }[] = [];
  const server = workbenchServer("owner", {
    domain: x.f.cfg.admin!.domain, endpoint: "/workspace/conversation", mode: "normal",
    async handle(req) {
      const path = new URL(req.url).pathname;
      if (path === "/workspace/conversation" && req.method === "POST") {
        const { requestId, action } = await req.json();
        Object.assign(requests.at(-1)!, { requestId, action });
        return new Response(null, { status: 400 });
      }
      const response = await handler(req);
      if (path !== "/workspace/assistant" || !response.ok) return response;
      const data = await response.json(), { live } = data;
      const { provider, model, limits, audience, sources } = live;
      const expires = Date.now() + 120000;
      const offers = ionos ? [{
        id: "c".repeat(64), account: "OFF pilot", actions: ["ask"], provider: "ionos",
        model: "mistral-small-24b", destination: "ionos-chat", limits, audience, sources, expires,
        billing: { ownerType: "project", projects: ["off-engine"], expiresAt: expires },
      }] : ["personal", "project"].map((ownerType, i) => ({
        id: (i ? "b" : "a").repeat(64), account: i ? "OFF team" : "My OFF key",
        actions: [i ? "edit" : "ask"],
        provider, model, limits, audience, destination: audience[1], sources, expires,
        billing: { ownerType, projects: ["off-engine", "off-portal"], expiresAt: expires },
      }));
      return Response.json({ ...data, live: { ...live, mode: "live", expires, offers } });
    },
  });
  // Observe the actual browser headers before the demo's forwarding allowlist.
  server.prependListener("request", req => {
    if (req.method === "POST" && req.url?.startsWith("/workspace/conversation?"))
      requests.push({ offer: req.headers["x-workbench-offer"] as string,
        personal: req.headers["x-workbench-personal"] as string });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const page = { ...(await localBrowser(t))!, url: "http://127.0.0.1:" + address.port + "/workspace" };
  return { page, requests };
}

for (const [lang, theme] of [["en", "light"], ["de", "navy"], ["en", "navy"], ["de", "light"]] as const) {
  test("#301 IONOS Ask and separate local edit controls at 200% (" + lang + ", " + theme + ")", options, async t => {
    const { page, requests } = await fixture(t, true);
    const { evaluate, wait, tabTo, click, choose, insertText } = page;
    const keyboard = theme === "navy", focus = keyboard ? tabTo : click;
    const offer = "c".repeat(64);
    await openWorkbench(page, "engine/issue/42", lang, theme, keyboard, "off-engine");
    await wait(documentState("saved"));
    await wait(".assistant-mode:enabled");
    await focus(editor);
    await evaluate("document.activeElement.select()");
    await choose(".assistant-mode", "live");
    await wait(".assistant-edit[hidden]:disabled");
    await choose(".assistant-offer", offer);
    await wait(".assistant-scope[open] .assistant-allowedActions");
    const text = (key: string) => evaluate('document.querySelector(".assistant-' + key + '").textContent');
    assert.equal(await text("allowedActions"), lang === "en" ? "Ask" : "Fragen");
    assert.equal(await text("behaviour"), conversationLabels[lang].askOnly);
    assert.equal(await text("destination"), "ionos-chat");
    await focus(".assistant-prompt:enabled");
    assert.match(await evaluate('document.activeElement.getAttribute("aria-describedby")'), /assistant-behaviour/);
    await insertText("Which source?");
    await wait(".assistant-ask:enabled");
    assert.equal(await evaluate('document.querySelector(".assistant-edit").getClientRects().length'), 0);
    await tabTo(".assistant-mode", true);
    await choose(".assistant-mode", "local");
    await focus(".assistant-prompt:enabled");
    assert.equal(await evaluate("document.activeElement.value"), "");
    await insertText("Local suggestion");
    await wait(".assistant-edit:not([hidden]):enabled");
    await tabTo(".assistant-mode", true);
    await choose(".assistant-mode", "live");
    await wait(".assistant-edit[hidden]:disabled");
    assert.equal(await evaluate('document.querySelector(".assistant-prompt").value'), "Which source?");
    assert.deepEqual(requests, []);
    await reviewControl(page, keyboard)(".assistant-ask:enabled");
    await wait('.assistant-status[data-state="error"]');
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0], { action: "ask", requestId: requests[0].requestId, personal: undefined, offer });
    assert.doesNotMatch(await evaluate(browserState), /OFF pilot|Which source\?|Local suggestion/);
  });

  test("#300 #302 approve only the selected personal action at 200% (" + lang + ", " + theme + ")", options, async t => {
    const { page, requests } = await fixture(t);
    const { evaluate, wait, tabTo, click, choose, insertText } = page;
    const labels = conversationLabels[lang], keyboard = theme === "navy";
    const focus = keyboard ? tabTo : click, activate = reviewControl(page, keyboard);
    const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").textContent");
    const personal = "a".repeat(64), shared = "b".repeat(64);
    const approve = async () => {
      await wait("label:not([hidden]) > .assistant-personal:enabled:not(:checked)");
      await wait(".assistant-ask:disabled");
      await wait(".assistant-edit:disabled");
      await focus(".assistant-personal");
      if (keyboard) await page.key("Space");
      await wait(".assistant-personal:checked");
      await wait(".assistant-ask:enabled");
      await wait(".assistant-edit:disabled");
      assert.equal(await text(".assistant-behaviour"), labels.askOnly);
    };
    await openWorkbench(page, "engine/issue/42", lang, theme, keyboard, "off-engine");
    await wait(documentState("saved"));
    await wait(".assistant-mode:enabled");
    await focus(editor);
    await evaluate("document.activeElement.select()");
    await choose(".assistant-mode", "live");
    await wait(".assistant-offer:enabled");
    assert.equal(await evaluate('document.querySelector(".assistant-offer").value'), "");
    await choose(".assistant-offer", personal);
    await wait(".assistant-scope[open] .assistant-remaining");
    assert.equal(await text(".assistant-account"), "My OFF key");
    assert.equal(await text(".assistant-payerType"), labels.payerKinds.personal);
    assert.equal(await text(".assistant-payerProjects"), "off-engine\noff-portal");
    assert.match(await text(".assistant-remaining"), /100000/);
    assert.equal(await text("label:has(> .assistant-personal)"), labels.personalConsent);
    await focus(".assistant-prompt:enabled");
    await insertText("Check the selected text");
    await approve();
    if (keyboard) await tabTo(".assistant-prompt", true);
    else await click(".assistant-prompt");
    await insertText(" again");
    await approve();
    await evaluate('document.querySelector("#workbench-editor").setSelectionRange(0, 16)');
    await wait(".assistant-personal:not(:checked)");
    await approve();
    await tabTo(".assistant-offer", true);
    await choose(".assistant-offer", shared);
    await wait("label[hidden] > .assistant-personal:not(:checked)");
    await wait(".assistant-ask:disabled");
    await wait(".assistant-edit:enabled");
    assert.equal(await text(".assistant-behaviour"), labels.editOnly);
    assert.equal(await text(".assistant-payerType"), labels.payerKinds.project);
    await choose(".assistant-offer", personal);
    await approve();
    assert.deepEqual(requests, []);
    await activate(".assistant-ask:enabled");
    await wait('.assistant-status[data-state="error"]');
    assert.equal(requests.length, 1);
    assert.ok(requests[0].requestId);
    assert.deepEqual(requests[0], { action: "ask", requestId: requests[0].requestId,
      personal: requests[0].requestId, offer: personal });
    await tabTo(".assistant-offer", true);
    await choose(".assistant-offer", personal);
    await wait(".assistant-personal:enabled:not(:checked)");
    await wait(".assistant-ask:disabled");
    await choose(".assistant-offer", shared);
    await activate(".assistant-edit:enabled");
    await wait('.assistant-status[data-state="error"]');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].personal, undefined);
    assert.equal(requests[1].offer, shared);
    assert.equal(requests[1].action, "edit");
    assert.notEqual(requests[1].requestId, requests[0].requestId);
    const persisted = await evaluate(browserState);
    for (const value of [requests[0].requestId, personal, "My OFF key"]) assert.ok(!persisted.includes(value));
  });
}
