import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { browserState,options,reviewControl,walkthrough } from "./workspace-browser-fixture.ts";

const entry = '#work-detail [data-action^="specialists-"]';
const back = '#work-detail [data-action="back"]';
const save = '[data-action="save-specialist"]';
const guide = ".specialist-guide";
const event = (kind:string) => '.specialist-event[data-kind="' + kind + '"]';

async function start(t:TestContext,keyboard:boolean) {
  const lang = keyboard ? "de" : "en", theme = keyboard ? "navy" : "light";
  const mode = keyboard ? "required" : "optional";
  const perspective = keyboard ? "security-data-protection" : "product-delivery-domain";
  const page = await walkthrough(t,"workspace-specialist-demo.ts","0",lang,theme,mode);
  const { url,otherUrl,wait,evaluate } = page;
  assert.ok(otherUrl);
  const activate = reviewControl(page,keyboard);
  const text = (selector:string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
  const fits = async () => assert.ok(await evaluate(`[...document.querySelectorAll(
    "#work-detail,.specialist-guide,.specialist-event,.specialist-topic"
  )].every(el => el.scrollWidth <= el.clientWidth + 1)`));
  async function open(address:string) {
    await page.navigate(address + "?view=work&project=off-engine");
    const row = 'li[data-key="off-demo/shared/pr/44"] .work-row';
    await wait(row);
    assert.equal(await evaluate(`document.querySelectorAll('${row}').length`),1);
    if (address === url) {
      assert.match(await text(row),keyboard ? /Fachprüfung/ : /Specialist review/);
      assert.doesNotMatch(await text(row),/Wer kann die Warnungen|Are the steps in the right order/);
    }
    assert.deepEqual(await evaluate(`(() => {
      const root = document.documentElement;
      root.style.fontSize = "200%";
      return [root.lang,root.dataset.theme,getComputedStyle(root).fontSize,matchMedia("(prefers-reduced-motion:reduce)").matches];
    })()`),[lang,theme,"32px",true]);
    await (keyboard ? page.enter : page.click)(row);
    const review = '#work-detail [data-action="perspectives"]';
    if (keyboard) await page.tabTo(review,true);
    await activate(review);
    await wait(entry,20000);
    assert.match(await text(entry),keyboard ? /Fachprüfung/ : /Specialist review/);
    await activate(entry);
    await wait(guide,20000);
    await page.choose("#specialist-perspective",perspective);
    await wait('.specialist-topic[data-perspective="' + perspective + '"]');
    assert.match(await text(guide),keyboard ? /Nur beobachtet/ : /Optional feedback/);
    await fits();
  }
  async function submit(kind:string,message:string) {
    await (keyboard ? page.tabTo : page.click)("#specialist-text");
    await page.insertText(message);
    await activate(save);
    // The save rechecks current grants, then the page reopens the finding.
    await wait(event(kind) + ":focus",30000);
    assert.ok((await text(event(kind))).includes(message));
    assert.ok(!(await evaluate(browserState)).includes(message));
    await fits();
  }
  async function finish() {
    if (keyboard) await page.tabTo(back,true);
    await activate(back);
    await wait(entry + ":focus",20000);
    assert.equal(await evaluate("location.hash"),"#review");
  }
  await open(otherUrl);
  return { page,submit,activate,finish,asReviewer:() => open(url) };
}

test("#218 ask for optional advice about the corrected guide and respond by pointer at 200% (en, light)",options,async t => {
  const { page,submit,asReviewer,finish } = await start(t,false);
  await page.choose("#specialist-kind","advice");
  await page.choose("#specialist-to","owner");
  await submit("advice","Are the steps in the right order?");
  await asReviewer();
  await page.wait(event("advice") + '[data-status="open"]');
  await page.choose("#specialist-kind","assess");
  await page.choose("#specialist-judgement","clear");
  await submit("assess","The example starts with file selection.");
  await page.wait(event("advice") + '[data-status="answered"]');
  await finish();
});

test("#218 investigate, assess and withdraw by keyboard at 200% (de, navy)",options,async t => {
  const { page,activate,submit,asReviewer,finish } = await start(t,true);
  await page.choose("#specialist-kind","investigate");
  await page.choose("#specialist-to","owner");
  await submit("investigate","Wer kann die Warnungen lesen?");
  await asReviewer();
  await activate('[data-action^="specialist-answer-"]');
  await submit("answer","Der Support kann die Warnungen lesen.");
  await page.wait('.specialist-topic[data-state="outstanding"]');
  await page.choose("#specialist-kind","assess");
  await page.choose("#specialist-judgement","clear");
  await submit("assess","Die Aufbewahrungsfrist entspricht der Vorgabe.");
  await page.wait('.specialist-topic[data-state="confirmed"]');
  await activate('[data-action^="specialist-withdraw-"]');
  await submit("withdraw","Der Zugriff auf ältere Warnungen ist noch unklar.");
  await page.wait(event("assess") + '[data-status="withdrawn"]');
  await page.wait('.specialist-topic[data-state="outstanding"]');
  await finish();
});
