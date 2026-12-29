import assert from "node:assert/strict";
import { test } from "node:test";
import { browserState, options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

for (const [language,theme,mode] of [["en","light","normal"],["de","navy","lost"]]) {
  test("#288 browser · leave the build and resume as the assigned reviewer at 200% · "+language,options,async t => {
    const owner = await walkthrough(t,"workspace-guided-demo.ts","0",mode);
    const keyboard = language === "de", operator = reviewControl(owner,keyboard);
    const suffix = "?view=work&lang="+language+"&theme="+theme+"#rehearsals";
    const open = "#rehearsals [data-run=open]";
    const zoom = 'document.documentElement.style.fontSize="200%",getComputedStyle(document.documentElement).fontSize';
    const fits = 'document.querySelector("#rehearsal").scrollWidth <= document.querySelector("#rehearsal").clientWidth+1';
    const timing = 'document.querySelector("[data-auto-time]")?.dataset.autoTime';
    const own = 'Object.fromEntries(Array.from(document.querySelectorAll("#guide-effort input[type=number]"), input => [input.name,input.valueAsNumber]))';
    const report = 'JSON.parse(document.querySelector("[data-effort-report] pre").textContent).current';
    const reviewer = await owner.anotherBrowser(), use = reviewControl(reviewer,keyboard);
    // One current handoff, even when the next two roles share an identity.
    await reviewer.navigate(owner.otherUrl+suffix);
    await use(open);
    await reviewer.wait("[data-guide=ready] [data-demo=owner]");
    assert.equal(await reviewer.evaluate(timing),undefined);
    assert.equal(await reviewer.evaluate('document.querySelectorAll("[data-demo]").length'),1);
    await reviewer.navigate("about:blank");
    await owner.navigate(owner.url+suffix);
    assert.equal(await owner.evaluate(zoom),"32px");
    assert.deepEqual(await owner.evaluate('[document.documentElement.lang,document.documentElement.dataset.theme]'),[language,theme]);
    assert.ok(await owner.evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
    await operator(open);
    const consent = "[data-guide=ready] input[type=checkbox]";
    await owner.wait("[data-run=guide-request]:disabled");
    assert.equal(await owner.evaluate(timing),"selection");
    assert.match(await owner.evaluate('document.querySelector(".guide-heading").innerText'),
      keyboard ? /Betrieb \+ Projektleitung/ : /Operator \+ Project owner/);
    await owner.wait("#guide-evidence[hidden]");
    await owner.wait("[data-guided-plan]:not([open])");
    assert.match(await owner.evaluate('document.querySelector("[data-guided-plan]").textContent'),/recording-publisher/);
    if (keyboard) {
      await owner.tabTo(consent);
      assert.ok(await owner.evaluate('document.activeElement.matches(":focus-visible")'));
      await owner.key("Space");
    } else await owner.click(consent);
    await operator("[data-run=guide-request]:enabled");
    if (mode === "lost") await operator("[data-run=retry]");
    await owner.wait("[data-auto-time=approvals]");
    for (const k of ["provider","repository","publication"]) await operator("[data-run=guide-"+k+"]");
    await owner.wait("[data-guide=running]");
    assert.equal(await owner.evaluate(timing),undefined);
    const operatorTime = await owner.evaluate(own);
    assert.ok(operatorTime.selection > 0 && operatorTime.approvals > 0);
    assert.equal(operatorTime.review,0);
    const handoff = new URL(await owner.evaluate('document.querySelector("[data-demo=author]").href'));
    assert.equal(handoff.origin+handoff.pathname,owner.otherUrl);
    assert.equal(handoff.hash,await owner.evaluate("location.hash"));
    assert.match(handoff.hash,/^#rehearsal-/);
    assert.equal(handoff.search,suffix.split("#")[0]);
    assert.ok(await owner.evaluate(fits));
    await owner.key("Escape");
    await owner.navigate("about:blank");

    await reviewer.navigate(keyboard ? owner.otherUrl+suffix : handoff.href);
    assert.equal(await reviewer.evaluate(zoom),"32px");
    if (keyboard) await use(open);
    await reviewer.wait("[data-guide=review]",60000);
    assert.equal(await reviewer.evaluate(timing),"review");
    assert.equal(await reviewer.evaluate('document.querySelectorAll("[data-answer]").length'),4);
    assert.equal(await reviewer.evaluate('document.querySelectorAll("[data-edit] ins").length'),2);
    assert.ok(await reviewer.evaluate(fits));
    assert.equal(await reviewer.evaluate('document.querySelectorAll("[data-run=guide-provider]").length'),0);
    await use("[data-run=guide-accept-0]");
    await reviewer.wait('[data-run=guide-accept-0][aria-pressed=true]');
    await reviewer.reload();
    await reviewer.wait('[data-run=guide-accept-0][aria-pressed=true]');
    assert.equal(await reviewer.evaluate(timing),"review");
    assert.equal(await reviewer.evaluate(zoom),"32px");
    await use("[data-run=guide-accept-1]");
    await reviewer.wait("[data-choice-status=conflict]");
    await reviewer.wait("[data-run=guide-decide]:disabled");
    await use("[data-run=guide-reject-1]");
    await use("[data-run=guide-decide]:enabled");
    await reviewer.wait("[data-guide=complete]",30000);
    assert.equal(await reviewer.evaluate(timing),undefined);
    assert.match(await reviewer.evaluate('document.querySelector("[data-guide]").innerText'),keyboard ? /Abbau bestätigt/ : /Teardown verified/);
    await reviewer.wait("[data-effort-report]");
    assert.doesNotMatch(await reviewer.evaluate(browserState),/off-demo|recording-publisher|sha256:|confirmation/);
    // Complete the review without opening Time or starting a manual clock.
    // Its first rendering must offer a positive, editable duration.
    await use("[data-run=guide-effort]");
    await reviewer.wait("[data-effort][open] [data-run=confirmEffort]:enabled");
    const reviewerTime = await reviewer.evaluate(own);
    assert.ok(reviewerTime.review > 0);
    assert.equal(reviewerTime.approvals,0);
    assert.equal(reviewerTime.selection,0);
    assert.ok(await reviewer.evaluate('document.querySelector("[data-effort-zero]").closest("label").hidden'));
    await use("[data-run=confirmEffort]");
    await reviewer.wait("[data-effort][data-confirmed=true][open]");
    const timeOnly = new URL(await reviewer.evaluate('document.querySelector("#guide-effort [data-demo=contributor]").href'));
    assert.equal(timeOnly.hash,handoff.hash);
    await reviewer.navigate(timeOnly.href);
    await reviewer.wait("[data-guide=complete]");
    assert.equal(await reviewer.evaluate(timing),undefined);
    assert.equal(await reviewer.evaluate(zoom),"32px");
    assert.match(await reviewer.evaluate('document.querySelector(".guide-heading").innerText'),keyboard ? /Beratung/ : /Consultant/);
    assert.equal(await reviewer.evaluate('document.querySelectorAll("[data-run=guide-provider],[data-run=guide-decide],[data-run=guide-summary]").length'),0);
    await use("[data-run=guide-effort]");
    await reviewer.wait("[data-effort][open] [data-run=confirmEffort]:disabled");
    if (keyboard) {
      await reviewer.tabTo("[data-effort-zero]");
      await reviewer.key("Space");
    } else await reviewer.click("[data-effort-zero]");
    await use("[data-run=confirmEffort]:enabled");
    await reviewer.wait("[data-effort][data-confirmed=true][open]");
    await reviewer.wait("#guide-effort [data-demo=owner]");
    assert.equal(await reviewer.evaluate('document.querySelectorAll("#guide-effort [data-demo]").length'),1);
    assert.ok(await reviewer.evaluate(fits));
    const returnToOwner = await reviewer.evaluate('document.querySelector("#guide-effort [data-demo=owner]").href');
    await reviewer.evaluate('window.dispatchEvent(new Event("session-unavailable"))');
    assert.equal(await reviewer.evaluate('document.querySelector("#rehearsal").textContent'),"");

    // Leaving the build and waiting for other people cannot grow these totals.
    await owner.navigate(returnToOwner);
    await owner.wait("[data-guide=complete]");
    assert.equal(await owner.evaluate(zoom),"32px");
    await operator("[data-run=guide-effort]");
    await owner.wait("[data-effort][open] [data-run=confirmEffort]:enabled");
    assert.deepEqual(await owner.evaluate(own),operatorTime);
    await operator("[data-run=confirmEffort]");
    await owner.wait("[data-effort][data-confirmed=true][open]");
    const result = await owner.evaluate(report);
    assert.equal(result.breakdown.selection,operatorTime.selection);
    assert.equal(result.breakdown.approvals,operatorTime.approvals);
    assert.equal(result.seconds.review,reviewerTime.review);
    assert.equal(result.seconds.human,operatorTime.selection+operatorTime.approvals+reviewerTime.review);
    assert.equal(result.measured,true);
    assert.equal(result.target,"pending");
  });
}
