import assert from "node:assert/strict";
import { test } from "node:test";
import { roadForm } from "../admin/workspace-feature-fixture.ts";
import { browserState, options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

for (const [lang,theme,mode] of [["en","light","normal"],["de","navy","lost"]]) {
  test("#137 browser from notebook to reviewed road check, handover and clarification at 200% (" + lang + ")",options,async t => {
    const page = await walkthrough(t,"workspace-feature-demo.ts","0",mode);
    const { wait, evaluate, navigate, url, insertText, tabTo, click, choose } = page;
    const keyboard = lang === "de", use = reviewControl(page,keyboard), field = keyboard ? tabTo : click;
    const action = (key: string) => use("#feature [data-feature=" + key + "]:enabled");
    const zoom = async () => assert.equal(await evaluate(
      'document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'),"32px");
    const fits = async () => assert.ok(await evaluate(
      'document.querySelector("#feature").scrollWidth <= document.querySelector("#feature").clientWidth + 1'));
    const text = () => evaluate('document.getElementById("feature").innerText');
    await navigate(url + "?view=context&lang=" + lang + "&theme=" + theme + "#notebook");
    await wait("#notebook [data-book=open]");
    assert.deepEqual(await evaluate('[document.documentElement.lang,document.documentElement.dataset.theme]'),[lang,theme]);
    await zoom();
    await use("#notebook [data-book=open]");
    await use(".notebook-ask summary");
    await wait(".notebook-ask option[value=off-engine]");
    await tabTo(".notebook-ask [name=project]");
    await page.key("ArrowDown");
    await wait(".notebook-ask option[value=off-engine]:checked");
    await field(".notebook-ask .ask-fields:not([inert]):not([hidden]) > label [name=question]");
    await insertText("Do endpoint checks prove road connectivity?");
    await use("[data-ask=ask]:enabled");
    await wait("[data-ask=inspect]");
    await field(".notebook-ask [name=decision]");
    await insertText("Measure connectivity by counting isolated groups.");
    await field(".notebook-ask [name=example]");
    await insertText("Private example using Elm Street.");
    for (const key of ["save","prepare","write"]) await use("[data-ask=" + key + "]:enabled:not([hidden])");
    await action("repo");
    await action("create");
    await wait("#feature [name=delivery]");
    assert.match(await text(),/Elm Street/);
    const delivery = await evaluate('document.querySelector("#feature [name=delivery]").options[1].value');
    await choose("#feature [name=delivery]",delivery);
    for (const [key,value] of Object.entries(roadForm)) {
      if (key === "id" || !value) continue;
      await field("#feature [name=" + key + "]");
      await insertText(value);
    }
    if (keyboard) await page.saveShortcut();
    else await action("save");
    await wait("[data-feature=preview]");
    await page.reload();
    await wait("[data-feature=preview]");
    await zoom();
    assert.equal(await evaluate('document.querySelector("#feature [name=delivery]").value'),delivery);
    assert.match(await text(),/Elm Street/);
    await fits();
    await action("preview");
    await wait("[data-check=ready]");
    assert.doesNotMatch(await text(),/Elm Street|isolated groups/);
    assert.match(await text(),/features\/INDEX.md/);
    await fits();
    const consent = "#feature input[type=checkbox]";
    if (keyboard) { await tabTo(consent); await page.key("Space"); }
    else await click(consent);
    await action("publish");
    await wait("[data-review=created]");
    assert.equal(await evaluate('!!document.querySelector("[data-feature=check]")'),false);
    await use("[data-demo=merge]");
    await wait("[data-review=merged]");
    await action("check");
    await wait("[data-feature=confirm]");
    const issue = await text();
    assert.match(issue,/Spec: features\/PROJ-1-road-connectivity\/spec.md/);
    assert.match(issue,/Road network checks/);
    assert.doesNotMatch(issue,/Elm Street|isolated groups/);
    await fits();
    await action("cancel");
    await action("check");
    await action("confirm");
    if (mode === "lost") await action("refresh");
    await wait("[data-handover=confirmed] a");
    const link = 'document.querySelector("[data-handover=confirmed] a").href';
    const item = await evaluate(link);
    assert.match(item,/workspace\?item=/);
    assert.match(await text(),/#43/);
    await use("[data-demo=clarify]");
    await wait("[data-next=clarification] a");
    assert.match(await text(),lang === "en" ? /Answer the clarification/ : /Rückfrage beantworten/);
    assert.match(await text(),/Elm Street/);
    assert.equal(await evaluate('document.querySelector("[data-next=clarification] a").textContent'),"off-demo/shared #43");
    assert.doesNotMatch(await evaluate(browserState),/Elm Street|off-demo|road-connectivity|components|guide\.md/);
    assert.equal(await evaluate('window.dispatchEvent(new Event("session-unavailable")), document.getElementById("feature").open'),false);
  });
}
