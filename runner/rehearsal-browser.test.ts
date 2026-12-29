import assert from "node:assert/strict";
import { test } from "node:test";
import { options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

const demo = "workspace-rehearsal-demo.ts";
test("#286 a missing original is labelled on the affected check",options,async t => {
  const page = await walkthrough(t,demo,"0","owner","missing");
  await page.navigate(page.url+"?view=work&lang=en#rehearsals");
  await page.click("#rehearsals [data-run=open]");
  await page.wait("[data-step=assistant][data-state=unknown]");
  assert.match(await page.evaluate('document.querySelector("[data-step=assistant] summary").textContent'),/Required evidence missing/);
});

for (const [lang,theme,who,scenario] of [["en","light","owner","normal"],["de","navy","author","uncertain"]]) {
  test("#286 browser · resume a private rehearsal at 200% · "+lang,options,async t => {
    const page = await walkthrough(t,demo,"0",who,scenario);
    const { navigate,url,evaluate,wait } = page;
    const keyboard = lang === "de", use = reviewControl(page,keyboard);
    const text = () => evaluate('document.querySelector("#rehearsal").innerText');
    await navigate(url+"?view=work&lang="+lang+"&theme="+theme+"#rehearsals");
    await evaluate('document.documentElement.style.fontSize="200%"');
    await use("#rehearsals [data-run=open]");
    await wait("#rehearsal[open] [data-step=domain][open]");
    assert.match(await text(),keyboard ? /Fachliches Ergebnis abgleichen/ : /Compare the domain result/);
    assert.match(await text(),/Two disconnected loops/);
    await use("[data-step=assistant] > summary");
    await wait("[data-step=assistant][open] article");
    assert.equal(await evaluate('document.querySelectorAll("[data-step=assistant] article").length'),4);
    assert.match(await text(),/The tolerance is one metre/);
    assert.match(await text(),/Check connectivity. → Count connected components/);
    assert.ok(await evaluate('document.querySelector("#rehearsal").scrollWidth <= document.querySelector("#rehearsal").clientWidth + 1'));
    await use("[data-step=assistant] [data-run=checkpoint]");
    if (scenario === "uncertain") {
      await wait("#rehearsal [data-run=retry]");
      assert.match(await text(),/ursprüngliche Ergebnis/);
      await use("#rehearsal [data-run=retry]");
    }
    await wait("[data-step=assistant][open] article");
    assert.match(await text(),keyboard ? /Gespeicherte Stelle/ : /Saved place/);
    const bookmark = await evaluate("location.href");
    assert.match(bookmark,/#rehearsal-[a-f0-9-]{36}$/);
    const other = await page.anotherBrowser();
    await other.navigate(bookmark);
    await other.wait("#rehearsal[open] [data-step=assistant][open] article");
    assert.equal(await other.evaluate('document.querySelectorAll("#rehearsal article").length'),4);
    assert.doesNotMatch(await evaluate("JSON.stringify([history.state,location.href,localStorage,sessionStorage])"),
      /components|tolerance|Road checks|off-east|endpoints\.md/);
    await use("[data-report=draft] > summary");
    const summary = await evaluate('document.querySelector("[data-report] pre").textContent');
    assert.doesNotMatch(summary,/owner|author|Road checks|off-east|endpoints|tolerance/);
    if (who === "author") {
      await use("[data-run=review]");
      await wait("[data-report=reviewed]");
    } else {
      assert.equal(await evaluate('document.querySelectorAll("[data-run=review]").length'),0);
      await use("[data-effort] > summary");
      await use("[data-run=start-review]");
      await wait("[data-effort=review][open]");
      await use("[data-run=stop]");
      await wait("[data-effort=idle][open]");
    }
    await page.reload();
    await wait("#rehearsal[open] [data-step=assistant][open]");
    assert.equal(await evaluate('window.dispatchEvent(new Event("session-unavailable")),document.querySelector("#rehearsal").textContent'),"");
    await evaluate('window.dispatchEvent(new Event("session-validated"))');
    await wait("#rehearsal[open] [data-step=assistant][open]");
  });
}

test("#286 browser · open the selected release from Projects and return to its delivery",options,async t => {
  const page = await walkthrough(t,demo,"0","owner","changed");
  await page.navigate(page.url+"?view=projects&project=off-engine&lang=en");
  await page.click("[data-project=off-engine] a[data-delivery]");
  await page.click("#delivery .delivery-rehearsal");
  await page.click("#rehearsal [data-run=open]");
  await page.wait("[data-step=engineering][data-state=stale]");
  await page.click("#rehearsal [data-run=close]");
  await page.wait("#delivery[open] .delivery-rehearsal");
});
