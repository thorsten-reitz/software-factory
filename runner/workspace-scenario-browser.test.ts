import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { options,reviewControl,walkthrough } from "./workspace-browser-fixture.ts";

const entry = '#work-detail button[data-action^="scenario-"]';
const preview = '#work-detail [data-action="open-preview"]';
const save = '#work-detail [data-action="save-observation"]';
const saved = '.scenario-saved[data-result="mismatch"]';

async function openGuide(t:TestContext,keyboard:boolean,mode="current") {
  const lang = keyboard ? "de" : "en", theme = keyboard ? "navy" : "light";
  const page = await walkthrough(t,"workspace-scenario-demo.ts","0",lang,theme,mode);
  const { url,otherUrl,wait,evaluate } = page;
  assert.ok(otherUrl);
  const activate = reviewControl(page,keyboard);
  const zoom = async () => assert.deepEqual(await evaluate(`(() => {
    const root = document.documentElement;
    root.style.fontSize = "200%";
    return [root.lang,root.dataset.theme,getComputedStyle(root).fontSize];
  })()`),[lang,theme,"32px"]);
  const fits = async () => assert.ok(await evaluate(`[...document.querySelectorAll(
    "#work-detail,.scenario-guide,.scenario-row,.scenario-versions,#preview")].every(el => el.scrollWidth <= el.clientWidth + 1)`));
  await page.navigate((keyboard ? otherUrl : url) + "?view=work&project=off-engine");
  const row = 'li[data-key="off-demo/shared/pr/44"] .work-row';
  await wait(row);
  await zoom();
  await (keyboard ? page.enter : page.click)(row);
  const review = '#work-detail [data-action="perspectives"]';
  if (keyboard) await page.tabTo(review,true);
  await activate(review);
  await wait(entry);
  assert.equal(await evaluate(`document.querySelectorAll('${entry}').length`),1);
  await activate(entry);
  await wait('.scenario-guide[data-preview="' + (mode === "current" ? "available" : mode) + '"] .scenario-versions');
  assert.match(await evaluate("location.hash"),/^#review\/scenario\/[a-f0-9]{64}$/);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(".scenario-row")].map(el =>
    [el.dataset.record,el.dataset.changed,el.dataset.mismatch])`),[
    ["connected","false","false"],["disconnected","true","false"],["bridge","true","true"],
  ]);
  await fits();
  return { page,activate,zoom,fits,otherUrl };
}

test("#216 consultant saves the bridge mismatch once and returns to the shared finding at 200% (en, light)",options,async t => {
  const { page,zoom,otherUrl } = await openGuide(t,false);
  const { click,wait,evaluate } = page;
  const note = "The bridge passes above the road. The warning is incorrect.";
  const link = new URL(await evaluate("location.href"));
  await page.choose("#observation-record","bridge");
  await page.choose("#observation-result","mismatch");
  await click("#observation-note");
  await page.insertText(note);
  await click(save);
  await wait(saved);
  assert.ok(await evaluate(`document.querySelector('${saved}').innerText.includes(${JSON.stringify(note)})`));
  await page.reload();
  await wait(saved);
  await zoom();
  assert.ok(await evaluate(`document.querySelector('${saved}').innerText.includes(${JSON.stringify(note)})`));
  await click('#work-detail [data-action="back"]');
  await wait(entry + ":focus");
  assert.equal(await evaluate("location.hash"),"#review");
  // The contributor can inspect the same direct link without inheriting
  // the consultant's private annotation.
  await page.navigate(otherUrl + link.search + link.hash);
  await wait(".scenario-guide #observation-note");
  assert.ok(await evaluate(`!document.querySelector(".scenario-saved") && !document.querySelector("#observation-note").value`));
});

test("#216 frontend reviewer checks the pinned preview and recovers by keyboard at 200% (de, navy)",options,async t => {
  const { page,activate,zoom,fits } = await openGuide(t,true);
  const { wait,evaluate,tabTo } = page;
  const guide = await evaluate("location.href");
  await page.withPreview(() => activate(preview),async () => {
    await wait('#preview #feedback[role="status"][data-state="idle"]');
    await zoom();
    assert.ok(await evaluate('window.opener === null && document.referrer === ""'));
    assert.equal(await evaluate('document.querySelector("#build").textContent'),"b".repeat(40));
    await activate("#before");
    assert.equal(await evaluate('document.querySelector("#build").textContent'),"a".repeat(40));
    await activate("#check");
    await wait('#feedback[data-state="ready"]');
    await wait('#results:not([hidden]) [data-record="bridge"][data-flagged="false"]');
    await tabTo("#candidate",true);
    await activate("#candidate");
    // Observe the loading announcement without depending on machine speed.
    await evaluate(`new MutationObserver(() => {
      const status = document.querySelector("#feedback");
      if (status.dataset.state === "loading" && status.textContent) window.loadingSeen = true;
    }).observe(document.querySelector("#feedback"),{childList:true})`);
    await activate("#simulate-error");
    await wait('#feedback[data-state="error"]');
    assert.ok(await evaluate("window.loadingSeen"));
    await wait("#retry:focus");
    await activate("#retry");
    await wait('#feedback[data-state="ready"]');
    await wait('#results:not([hidden]) [data-record="bridge"][data-flagged="true"]');
    await wait("#check:focus");
    assert.equal(await evaluate('document.querySelector("#build").textContent'),"b".repeat(40));
    await fits();
  });
  await wait(":root:not([hidden]) #work-detail[open] .scenario-guide #observation-note");
  assert.deepEqual(await evaluate("[document.visibilityState,location.href]"),["visible",guide]);
});

for (const state of ["expired","stale"]) {
  test("#216 " + state + " preview retains the captured comparison and reproducible steps",options,async t => {
    const { page } = await openGuide(t,false,state);
    assert.ok(await page.evaluate(`!document.querySelector('${preview}:enabled')`));
    await page.wait(".scenario-guide #observation-note");
    assert.match(await page.evaluate('document.querySelector(".scenario-guide").innerText'),/0\.1 m/);
  });
}
