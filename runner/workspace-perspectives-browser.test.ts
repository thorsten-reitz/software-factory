import assert from "node:assert/strict";
import { test } from "node:test";
import { browserState, options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

const ui = "ui-ux", domain = "product-delivery-domain";
const security = "security-data-protection", engineering = "architecture-engineering-operations";
const ready = '.perspective-view:not([data-busy="true"])';
const action = (name: string) => '#work-detail [data-action="' + name + '"]';
const toggle = (id: string) => action("toggle-" + id);
const finding = '#work-detail [data-action^="finding-"]';

for (const [lang, theme] of [["en", "light"], ["de", "navy"]]) {
  const keyboard = lang === "de";
  test("#215 personal PR perspectives, evidence and return at 200% by " +
      (keyboard ? "keyboard" : "pointer") + " (" + lang + ", " + theme + ")", options, async t => {
    const page = await walkthrough(t, "workspace-perspective-demo.ts", "0", lang, theme);
    const { url, otherUrl, navigate, reload, wait, evaluate } = page;
    assert.ok(otherUrl);
    const activate = reviewControl(page, keyboard);
    async function select(selector: string, reverse = false) {
      // From the title, Shift+Tab reaches the toolbar before the long list of evidence links.
      if (reverse && keyboard) await page.tabTo(selector, true);
      await activate(selector);
    }
    const count = (selector: string) => evaluate("document.querySelectorAll(" + JSON.stringify(selector) + ").length");
    const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
    async function zoom() {
      assert.deepEqual(await evaluate(`(() => {
        const root = document.documentElement;
        root.style.fontSize = "200%";
        return [root.lang, root.dataset.theme, getComputedStyle(root).fontSize];
      })()`), [lang, theme, "32px"]);
    }
    async function fits() {
      assert.ok(await evaluate(`[...document.querySelectorAll("#work-detail, .perspective-view, .perspective-finding, .perspective-originals")]
        .every(el => el.scrollWidth <= el.clientWidth + 1)`));
    }
    async function open(base: string, number: number) {
      await navigate(base + "?view=work&project=off-engine");
      const row = 'li[data-key="off-demo/' + (number === 44 ? "shared/pr/44" : "engine/pr/45") + '"] .work-row';
      await wait(row);
      await zoom();
      assert.equal(await count(row), 1);
      const choose = keyboard ? page.enter : page.click;
      if (base === otherUrl) await choose("#work-waiting > summary");
      await choose(row);
      await wait('#work-detail[open][lang="' + lang + '"][data-theme="' + theme + '"]');
      await select(action("perspectives"), true);
      await wait(ready + '[data-state="' + (number === 44 ? "available" : "missing") + '"]');
      assert.equal(await evaluate("location.hash"), "#review");
      await fits();
    }
    async function selection(mode: string, ids: string[]) {
      await wait(ready + '[data-mode="' + mode + '"]');
      assert.equal(await count('.perspective-view [data-action^="toggle-"][aria-pressed]'), 4);
      for (const id of [ui, security, engineering, domain])
        await wait(toggle(id) + '[aria-pressed="' + ids.includes(id) + '"]');
    }

    await open(url, 44);
    await selection("all", [ui, security, engineering, domain]);
    await select(action("back"), true);
    await wait(action("perspectives") + ":focus");
    await select(action("perspectives"));
    await wait(ready + '[data-state="available"]');
    assert.equal(await count(".perspective-finding"), 1);
    assert.ok(await evaluate(`!!(document.querySelector(".perspective-finding").compareDocumentPosition(
      document.querySelector('.perspective-view [data-action^="toggle-"]')) & Node.DOCUMENT_POSITION_FOLLOWING)`));

    // Narrow to UI alone. An outstanding security requirement survives filtering.
    for (const id of [security, engineering, domain]) {
      await select(toggle(id));
      await wait(ready + ' [data-action="toggle-' + id + '"][aria-pressed="false"]');
    }
    await selection("override", [ui]);
    await wait(toggle(ui) + '[aria-disabled="true"]');
    assert.match(await text(".perspective-required"), keyboard ? /geschützte Straßendaten/ : /restricted road data/);
    await select(action("set-default"));
    await wait(ready + '[data-default="true"]');
    await select(toggle(domain), true);
    await selection("override", [ui, domain]);
    await select(action("dismiss-" + ui), true);
    await wait(action("restore-" + ui) + ":focus");
    await select(action("restore-" + ui));
    await wait(action("dismiss-" + ui) + ":focus");

    const bookmark = await evaluate("location.href");
    await reload();
    await zoom();
    await selection("override", [ui, domain]);
    assert.equal(await count(".perspective-finding"), 1);
    await select(finding);
    await wait(".perspective-originals");
    assert.match(await evaluate("location.hash"), /^#review\/[a-f0-9]{64}$/);
    const original = await text(".perspective-originals");
    assert.match(original, /AC-2/);
    assert.match(original, /src\/import\.ts/);
    assert.match(original, keyboard ? /fehlte der zweite Abschnitt/ : /second segment was lost/);
    await fits();
    await select(action("back"), true);
    await wait(finding + ":focus");
    await select(action("checks"), true);
    await wait(".perspective-view .pr-evidence");
    assert.equal(await evaluate("location.hash"), "#review/checks");
    await fits();
    await select(action("back"), true);
    await wait(action("checks") + ":focus");
    await selection("override", [ui, domain]);
    assert.equal(await evaluate("location.href"), bookmark);
    assert.doesNotMatch(await evaluate(browserState), /road-import|two-roads|ui-ux|product-delivery-domain/);

    // The other PR inherits UI only. The same PR for another account still shows all four.
    await open(url, 45);
    await selection("default", [ui]);
    assert.equal(await count(".perspective-finding"), 0);
    await wait('.perspective-view a[href="https://github.com/off-demo/engine/pull/45"]');
    await open(otherUrl, 44);
    await selection("all", [ui, security, engineering, domain]);
    await wait(ready + '[data-default="false"]');
    await open(otherUrl, 45);
    await selection("all", [ui, security, engineering, domain]);

    await navigate(bookmark);
    await zoom();
    await selection("override", [ui, domain]);
    await select(action("reset-pr"));
    await selection("default", [ui]);
    await select(action("clear-default"));
    await selection("all", [ui, security, engineering, domain]);
    await wait(ready + '[data-default="false"]');
  });
}
