import assert from "node:assert/strict";
import { test } from "node:test";
import { browserState, options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

const action = (name: string) => '#watch-panel [data-action="' + name + '"]';
const first = "a".repeat(40), second = "b".repeat(40);

for (const [lang, theme, scenario] of [["en","light","lost"], ["de","navy","advance"]]) {
  const keyboard = lang === "de";
  test("#173 register a watch without a project, inspect a pin and detach at 200% (" + lang + ")", options, async t => {
    const page = await walkthrough(t, "workspace-watch-demo.ts", "0", "keeper", scenario);
    const { url, navigate, wait, evaluate, tabTo, click, insertText, choose } = page;
    const use = reviewControl(page, keyboard);
    const press = (name: string) => use(action(name));
    const text = () => evaluate('document.getElementById("watches").innerText');
    const fits = async () => assert.ok(await evaluate('Array.from(document.querySelectorAll("#watches,.watch-card")).every(' +
      'element => element.scrollWidth <= element.clientWidth + 1)'));
    await navigate(url + "?lang=" + lang + "&theme=" + theme);
    await wait('#app[data-view="context"]');
    await wait(action("add"));
    assert.deepEqual(await evaluate('[document.documentElement.lang, document.documentElement.dataset.theme]'), [lang, theme]);
    assert.ok(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    assert.equal(await evaluate('document.querySelectorAll(".project, .work-row, a[href^=\'/?lang\']").length'), 0);
    await press("add");
    await wait("#watch-root");
    assert.deepEqual(await evaluate('["scope","repository","branch","root"].map(k => document.getElementById("watch-" + k).value)'),
      ["off", "handbook", "main", ""]);
    await (keyboard ? tabTo : click)("#watch-root");
    await insertText("guides");
    await press("preview");
    await wait(action("confirm"));
    const review = await text();
    for (const term of ["Open Fitness Framework", "off-demo/context", "main", "guides", first, "keeper", "reader"])
      assert.ok(review.includes(term), term);
    await fits();
    await press("confirm");
    await wait(action("read"));
    assert.equal(await evaluate('document.querySelectorAll("article.watch-card").length'), 1);
    if (scenario === "lost") assert.match(await text(), /reply was lost/);
    await fits();
    await press("read");
    await wait("#watch-file");
    await press("read");
    await wait("pre.watch-passage");
    assert.match(await text(), /Road connectivity/);
    assert.ok((await text()).includes(first));
    assert.doesNotMatch(await evaluate(browserState), /guides|off-demo|Road connectivity|README\.md/);
    await fits();
    await press("close");
    await wait(action("refresh"));
    if (scenario === "advance") {
      await press("refresh");
      await wait('article[data-health="updated"] [data-action="read"]');
      await press("read");
      await wait(action("compare"));
      await press("compare");
      await wait("pre.watch-passage ~ pre.watch-passage");
      const compared = await text();
      assert.ok(compared.includes(first) && compared.includes(second));
      await press("close");
    }
    await press("pause");
    await press("confirm");
    await wait(action("resume"));
    assert.equal(await evaluate('document.querySelectorAll("[data-action=refresh]").length'), 0);
    await press("change");
    await choose("#watch-branch", "reviewed");
    await press("preview");
    await wait(action("confirm"));
    assert.match(await text(), lang === "en" ? /starts updates/ : /regelmäßig geprüft/);
    await press("confirm");
    await wait(action("pause"));
    assert.match(await text(), /reviewed/);
    await press("remove");
    await wait(action("confirm"));
    assert.match(await text(), lang === "en" ? /stops new retrieval/ : /keine Inhalte mehr/);
    await press("confirm");
    await wait(action("add"));
    await page.reload();
    await wait(action("add"));
    assert.equal(await evaluate('document.querySelectorAll("article.watch-card").length'), 0);
    assert.doesNotMatch(await text(), /off-demo|guides|README\.md/);
  });
}

test("#173 a reader can inspect permitted Markdown without setup controls and a lost session clears it", options, async t => {
  const { url, navigate, wait, evaluate, click } = await walkthrough(t, "workspace-watch-demo.ts", "0", "reader");
  await navigate(url + "?view=context&lang=en");
  await wait(action("read"));
  const controls = await evaluate('Array.from(document.querySelectorAll("#watches button"), b => b.dataset.action)');
  assert.deepEqual(controls, ["reload", "read"]);
  await click(action("read"));
  await wait("#watch-file");
  await click(action("read"));
  await wait("pre.watch-passage");
  assert.match(await evaluate('document.getElementById("watch-panel").innerText'), /Road connectivity/);
  assert.equal(await evaluate('window.dispatchEvent(new Event("session-unavailable")), document.getElementById("watch-panel").textContent'), "");
});
