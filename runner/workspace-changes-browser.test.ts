import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { browserState,options,reviewControl,walkthrough } from "./workspace-browser-fixture.ts";

const entry = '#work-detail [data-action="changes"]';
const back = '#work-detail [data-action="back"]';
const security = '.changes-topic[data-perspective="security-data-protection"]';
const ui = '.changes-topic[data-perspective="ui-ux"]';
const parser = security + ' .changes-row[data-status="changed"]';
const renew = parser + ' [data-action^="renew-"]';

async function compare(t:TestContext,keyboard:boolean) {
  const lang = keyboard ? "de" : "en", theme = keyboard ? "navy" : "light";
  const page = await walkthrough(t,"workspace-changes-demo.ts","0",lang,theme);
  const { url,otherUrl,wait,evaluate } = page;
  assert.ok(otherUrl);
  const activate = reviewControl(page,keyboard);
  const text = (selector:string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
  async function returnTo(action:string) {
    if (keyboard) await page.tabTo(back,true);
    await activate(back);
    await wait(action + ":focus",30000);
    assert.equal(await evaluate("location.hash"),"#review/changes");
  }
  async function open(address:string,previous:string) {
    await page.navigate(address + "?view=work&project=off-engine");
    const row = 'li[data-key="off-demo/shared/pr/44"] .work-row';
    await wait(row,30000);
    assert.deepEqual(await evaluate(`(() => {
      const root = document.documentElement;
      root.style.fontSize = "200%";
      return [root.lang,root.dataset.theme,getComputedStyle(root).fontSize,matchMedia("(prefers-reduced-motion:reduce)").matches];
    })()`),[lang,theme,"32px",true]);
    await (keyboard ? page.enter : page.click)(row);
    const review = '#work-detail [data-action="perspectives"]';
    if (keyboard) await page.tabTo(review,true);
    await activate(review);
    await wait(entry,30000);
    assert.match(await text(entry),keyboard ? /Seit deiner letzten Prüfung/ : /Since your last review/);
    await activate(entry);
    await wait(renew,30000);
    assert.equal(await evaluate("location.hash"),"#review/changes");
    for (const topic of [ui,security]) {
      const prior = topic + '[open] .changes-previous a[href$="/';
      await wait(prior + 'commit/' + previous + '"]');
      await wait(prior + 'compare/' + previous + '..' + "9".repeat(40) + '"]');
    }
    assert.match(await text(parser),/road-parser 1\.0\.0/);
    assert.match(await text(parser),/road-parser 1\.1\.0/);
    assert.match(await text(security + ' .changes-row[data-status="added"]'),/importerId/);
    assert.match(await text(security),keyboard ? /Nur beobachtet/ : /Monitored only/);
    assert.ok(await evaluate(`[...document.querySelectorAll(
      "#work-detail,.changes-guide,.changes-topic,.changes-row,.changes-pair"
    )].every(el => el.scrollWidth <= el.clientWidth + 1)`));
    assert.doesNotMatch(await evaluate(browserState),/road-parser|importerId/);
  }
  await open(url,"b".repeat(40));
  assert.match(await text(ui),keyboard ? /Fehlende Straßen melden/ : /Flag missing roads/);
  assert.match(await text(ui),keyboard ? /Welche Straße fehlt/ : /Which road is missing/);
  assert.match(await text(parser),keyboard ? /Straßennamen preisgeben/ : /expose a road name/);
  await open(otherUrl,"e".repeat(40));
  assert.doesNotMatch(await text(ui),/Fehlende Straßen melden|Flag missing roads/);
  assert.match(await text(ui + ' .changes-row[data-status="unchanged"]'),
    keyboard ? /Erklären, welche Straßen fehlen/ : /Explain which roads are missing/);
  for (const [side,version] of [["first","1.0.0"],["last","1.1.0"]]) {
    const source = parser + " .changes-pair > div:" + side + "-child button";
    await activate(source);
    await wait(".perspective-originals",30000);
    assert.ok((await text(".perspective-originals")).includes("road-parser " + version));
    await returnTo(source);
  }
  // The parser also belongs to UI. Renewal must open security, with no
  // judgement inferred from the earlier assessment or evidence visits.
  await activate(renew);
  await wait('.specialist-topic[data-perspective="security-data-protection"][data-state="outstanding"]',30000);
  assert.equal(await evaluate('document.querySelector("#specialist-perspective").value'),"security-data-protection");
  assert.match(await text(".specialist-guide"),/road-parser 1\.1\.0/);
  await returnTo(renew);
  await wait(security + ' .changes-previous a[href$="/commit/' + "e".repeat(40) + '"]');
}

test("#219 compare two reviewers and revisit security by pointer at 200% (en, light)",options,t => compare(t,false));
test("#219 compare two reviewers and revisit security by keyboard at 200% (de, navy)",options,t => compare(t,true));
