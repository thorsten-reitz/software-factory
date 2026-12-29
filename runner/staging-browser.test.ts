import assert from "node:assert/strict";
import { test } from "node:test";
import { browserState, options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

const demo = "workspace-rehearsal-demo.ts";
for (const [lang,theme,scenario] of [["en","light","stage"],["de","navy","stage-lost"]]) {
  test("#287 browser · request staging and cancel from the rehearsal at 200% · "+lang,options,async t => {
    const page = await walkthrough(t,demo,"0","owner",scenario);
    const {navigate,url,wait,evaluate} = page;
    const keyboard = lang === "de", use = reviewControl(page,keyboard);
    const text = () => evaluate('document.querySelector("#rehearsal").innerText');
    const zoom = async () => assert.equal(await evaluate(
      'document.documentElement.style.fontSize="200%",getComputedStyle(document.documentElement).fontSize'),"32px");
    const fits = () => evaluate('document.querySelector("#rehearsal").scrollWidth <= document.querySelector("#rehearsal").clientWidth+1');
    await navigate(url+"?view=work&lang="+lang+"&theme="+theme+"#rehearsals");
    assert.deepEqual(await evaluate('[document.documentElement.lang,document.documentElement.dataset.theme]'),[lang,theme]);
    assert.ok(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
    await zoom();
    await use("#rehearsals [data-run=open]");
    await wait("[data-staging=ready] [data-run=stage-start]:disabled");
    assert.match(await text(),keyboard ? /Lokale Simulation/ : /Local simulation/);
    assert.match(await text(),keyboard ? /Kostenlimit/ : /Cost limit/);
    assert.match(await text(),/v0\.6\.2 → v0\.7\.0/);
    await use("[data-manifests] > summary");
    await wait("[data-manifests][open]");
    const versions = await evaluate('document.querySelector("[data-manifests]").innerText');
    assert.equal(versions.match(/sha256:[a-f0-9]{64}/g)?.length,6);
    assert.match(versions,keyboard ? /Originale CI-Prüfungen/ : /Original CI checks/);
    assert.ok(await fits());

    const consent = "[data-staging] input[type=checkbox]";
    if (keyboard) {
      await page.tabTo(consent);
      assert.ok(await evaluate('document.activeElement.matches(":focus-visible")'));
      await page.key("Space");
    } else await page.click(consent);
    await use("[data-run=stage-start]:enabled");
    if (scenario === "stage-lost") {
      await wait("[data-run=retry]");
      assert.match(await text(),/Antwort ausgeblieben/);
      await use("[data-run=retry]");
    }
    await wait("[data-staging=queued] [data-run=stage-cancel]");
    assert.match(await text(),keyboard ? /Anfrage vorgemerkt/ : /Request queued/);
    const bookmark = await evaluate("location.href");
    await page.reload();
    await zoom();
    await wait("[data-staging=queued] [data-run=stage-cancel]");
    assert.equal(await evaluate("location.href"),bookmark);
    assert.equal(await evaluate('document.querySelectorAll("[data-run=stage-start]").length'),0);
    await use("[data-run=stage-cancel]");
    await wait("[data-staging=cleaning] #staging-heading:focus");
    assert.match(await text(),keyboard ? /Abbau angefordert/ : /Cleanup requested/);
    assert.ok(await fits());
    assert.doesNotMatch(await evaluate(browserState),/staging-|sha256:|off-demo|synthetic|confirmation/);
    await evaluate('window.dispatchEvent(new Event("session-unavailable"))');
    assert.equal(await evaluate('document.querySelector("#rehearsal").textContent'),"");
  });
}
