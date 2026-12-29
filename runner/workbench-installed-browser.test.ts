// A fresh Chrome profile and synthetic signed-in workspace on loopback.
// Run the actual assistant in its own process against the local Messages
// receiver. Advance the worker after observing each queued request.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createHandler } from "../admin/main.ts";
import { installedQueue } from "../admin/workspace-installed.ts";
import { workbenchServer } from "../scripts/workspace-run-demo.ts";
import { installation } from "./workbench-service-fixture.ts";
import {
  acceptedHunk, browserState, documentState, draftValue, editor, localBrowser, openWorkbench, options,
  pendingHunk, rejectedHunk, reviewControl, versionCount,
} from "./workspace-browser-fixture.ts";

for (const [lang,theme] of [["en","light"],["de","navy"],["en","navy"],["de","light"]]) {
  test("#292 choose a session model, follow a citation and review edits at 200% (" + lang + ", " + theme + ")",
    {...options,timeout:180_000}, async t => {
    const x = await installation(t), {row, actor} = x;
    const load = () => x.cfg;
    const server = workbenchServer("owner", {
      domain:x.cfg.admin!.domain, endpoint:"/workspace/conversation", mode:"normal",
      async handle(req) {
        const handler = createHandler(load, undefined, async () => [], {
          ...await installedQueue(load, req, x.path),
          read: async (_, repo) => repo !== row.repo ? [] :
            [{...row,stage:"review",assignment:[actor],since:row.sourceRevision}],
          contributions: async (_, repo, numbers) => ({
            sources: repo === row.repo && (!numbers || numbers.includes(row.number)) ? [row] : [], incomplete:false,
          }),
          historical: async () => null, clarification: async () => null,
        });
        return handler(req);
      },
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(() => { server.close(); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const page = {...(await localBrowser(t))!,url:"http://127.0.0.1:" + address.port + "/workspace"};
    const {wait,evaluate,insertText} = page, keyboard = theme === "navy";
    const focus = keyboard ? page.tabTo : page.click;
    const activate = reviewControl(page,keyboard);
    const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
    async function send(prompt: string, action = "ask") {
      await focus(".assistant-prompt:enabled");
      await insertText(prompt);
      await activate(".assistant-" + action + ":enabled");
      await wait('.assistant-progress[data-state="queued"]');
      assert.equal(await x.chat().call(),true);
    }

    await openWorkbench(page,"engine/issue/42",lang,theme,keyboard,"off-engine");
    await wait(documentState("saved"));
    await wait(".assistant-mode:enabled");
    await focus(editor);
    await evaluate("document.activeElement.select()");
    await page.choose(".assistant-mode","live");
    const selected = keyboard ? x.other : x.primary;
    const offers = await evaluate('Array.from(document.querySelectorAll(".assistant-offer option"),o => [o.value,o.text])');
    assert.equal(offers.length,3); // Empty prompt and two approved choices.
    const [id] = offers.find(([,label]:string[]) => label.includes(selected.model));
    await page.choose(".assistant-offer",id);
    await wait(".assistant-scope[open] .assistant-remaining");
    assert.match(await text(".assistant-notice"),lang === "en" ? /customer.*confidential/ : /Kundendaten.*vertraulichen/);
    assert.equal(await text(".assistant-account"),selected.accountLabel);
    const deployment = x.profile.registrations.find(r => r.catalogue.model === selected.model)!;
    assert.equal(await text(".assistant-destination"),deployment.catalogue.routes.model!.destination);
    assert.equal(await text(".assistant-model"),selected.model);
    assert.match(await text(".assistant-sources"),/checks\/coverage\.md @ a{40}/);
    assert.equal(await text(".assistant-context"),x.text);
    assert.ok(await evaluate('[".assistant-disclosure",".workbench-assistant","#work-detail"].every(s => {' +
      'const p = document.querySelector(s); return p.scrollWidth <= p.clientWidth + 1 })'));
    await send("What evidence do we have?");
    await wait(".assistant-turn .assistant-question",30000);
    assert.equal(await evaluate(draftValue),x.text);

    // A new access check on citation inspection also sees the smaller list.
    x.setModels(selected);
    assert.match(await text(".assistant-source"),/checks\/coverage\.md @ a{40}/);
    await (keyboard ? page.enter : page.click)(".assistant-source");
    await wait(".assistant-passage:focus");
    assert.equal(await text(".assistant-passage"),x.profile.resources[0].text);
    assert.equal(await evaluate('document.querySelector(".assistant-offer") === null'),true);
    assert.equal(await text(".assistant-model"),selected.model);
    await activate(".assistant-back");
    await wait(editor + ":focus");
    await send("Does matching endpoints prove connectivity?");
    await wait(".assistant-turn + .assistant-turn .assistant-question",30000);
    assert.equal(await evaluate(versionCount),1);
    if (keyboard) await page.tabTo(".assistant-prompt:enabled",true);
    await send("Suggest two more precise criteria","edit");
    await wait(pendingHunk + " .assistant-accept:enabled",30000);
    assert.equal(await evaluate('document.querySelectorAll(".assistant-hunk").length'),2);
    assert.equal(await evaluate(draftValue),x.text);
    await activate(pendingHunk + " .assistant-accept:enabled");
    await wait(acceptedHunk);
    await activate(pendingHunk + " .assistant-reject:enabled");
    await wait(rejectedHunk);
    assert.equal(await evaluate(draftValue),"Match endpoints within one metre. Check connectivity.");
    await activate(acceptedHunk + " .assistant-undo:enabled");
    await wait('.assistant-hunk[data-state="undone"]');
    assert.equal(await evaluate(draftValue),x.text);
    assert.equal(await evaluate(versionCount),3);
    assert.equal(x.sends.length,6);
    assert.ok(x.sends.every(bytes => JSON.parse(bytes.toString()).model === selected.model));
    const persisted = await evaluate(browserState);
    assert.ok(!persisted.includes(id) && !persisted.includes(selected.accountLabel));
    assert.doesNotMatch(persisted,/matching endpoints|Measure components/);
  });
}
