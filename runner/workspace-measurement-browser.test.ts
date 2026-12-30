import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import type { PerformanceRun } from "./review-performance.ts";
import { browserState,options,reviewControl,walkthrough } from "./workspace-browser-fixture.ts";

const entry = '#work-detail button[data-action^="measurements-"]';
const back = '#work-detail [data-action="back"]';
const peak = '.measurement-metric[data-metric="peak-memory"]';
const comparison = ".measurement-comparison";

async function openComparison(t:TestContext,keyboard:boolean,mode="current") {
  const lang = keyboard ? "de" : "en", theme = keyboard ? "navy" : "light";
  const page = await walkthrough(t,"workspace-measurement-demo.ts","0",lang,theme,mode);
  const { url,wait,evaluate } = page;
  const activate = reviewControl(page,keyboard);
  const text = (selector:string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
  const count = (selector:string) => evaluate("document.querySelectorAll(" + JSON.stringify(selector) + ").length");
  const fits = async () => assert.ok(await evaluate(`[...document.querySelectorAll(
    "#work-detail,.measurement-comparison,.measurement-original,.measurement-advisory,.measurement-metric"
  )].every(el => el.scrollWidth <= el.clientWidth + 1)`));
  await page.navigate(url + "?view=work&project=off-engine");
  const row = 'li[data-key="off-demo/shared/pr/44"] .work-row';
  await wait(row);
  assert.deepEqual(await evaluate(`(() => {
    const root = document.documentElement;
    root.style.fontSize = "200%";
    return [root.lang,root.dataset.theme,getComputedStyle(root).fontSize];
  })()`),[lang,theme,"32px"]);
  await (keyboard ? page.enter : page.click)(row);
  const review = '#work-detail [data-action="perspectives"]';
  if (keyboard) await page.tabTo(review,true);
  await activate(review);
  await wait(entry);
  assert.equal(await count(entry),1);
  assert.match(await text(entry),keyboard ? /Nachweise vergleichen/ : /Compare evidence/);
  await activate(entry);
  await wait(comparison + " " + peak);
  assert.match(await evaluate("location.hash"),/^#review\/measurements\/[a-f0-9]{64}$/);
  assert.doesNotMatch(await text(comparison),/PRIVATE_LOG_SAMPLE/);
  await fits();
  return { page,activate,text,count,fits };
}

for (const keyboard of [false,true]) {
  test("#217 compare advisories and peak memory, inspect the original and return at 200% " +
      (keyboard ? "by keyboard (de, navy)" : "by pointer (en, light)"),options,async t => {
    const { page,activate,text,count,fits } = await openComparison(t,keyboard);
    const { wait,evaluate } = page;
    for (const [status,id] of [["new","OFF-002"],["existing","OFF-001"],["resolved","OFF-003"]]) {
      const advisory = '.measurement-advisory[data-status="' + status + '"]';
      assert.equal(await count(advisory),1);
      assert.ok((await text(advisory)).includes(id));
    }
    assert.match(await text(comparison),keyboard ? /Kann eine temporäre Anfragekennung importerId ersetzen\?/ :
      /Could a temporary request ID replace importerId\?/);
    assert.match(await text(peak + " .measurement-delta"),/\+64\s*MiB\s*\(\+50\s*%\)/);
    assert.match(await text(peak),keyboard ? /160 MiB · OFF-Dienstbudget v1/ : /160 MiB · OFF worker budget v1/);
    const link = await evaluate("location.href");
    const original = ".measurement-run." + (keyboard ? "baseline" : "proposed") + ' [data-action^="original-"]';
    await activate(original);
    await wait(".measurement-original");
    assert.match(await evaluate("location.hash"),/^#review\/measurements\/[a-f0-9]{64}\/[a-f0-9]{64}$/);
    const record = JSON.parse(await text(".measurement-original pre")) as { revision:string; value:PerformanceRun };
    assert.equal(record.revision,(keyboard ? "a" : "b").repeat(40));
    assert.equal(record.value.metrics.find(m => m.id === "peak-memory")?.value,keyboard ? 128 : 192);
    assert.doesNotMatch(await text(".measurement-original"),/PRIVATE_LOG_SAMPLE/);
    assert.doesNotMatch(await evaluate(browserState),/road-parser|importerId|OFF-00[123]|PRIVATE_LOG_SAMPLE/);
    await fits();
    if (keyboard) await page.tabTo(back,true);
    await activate(back);
    await wait(original + ":focus");
    assert.equal(await evaluate("location.href"),link);
    if (keyboard) await page.tabTo(back,true);
    await activate(back);
    await wait(entry + ":focus");
    assert.equal(await evaluate("location.hash"),"#review");
  });
}

test("#217 a smaller workload shows its own result without a claimed improvement",options,async t => {
  const { text,count } = await openComparison(t,false,"smaller");
  assert.match(await text(comparison),/Import 100 segments/);
  assert.match(await text(peak),/64 MiB/);
  assert.match(await text(peak),/Different workload/);
  assert.equal(await count(".measurement-delta"),0);
});

test("#217 missing captures do not imply a clean scan or a zero measurement",options,async t => {
  const { page,count,text } = await openComparison(t,false,"missing");
  await page.wait('.measurement-scan.proposed[data-state="missing"]');
  assert.match(await text(peak),/No measured difference available · Missing/);
  assert.equal(await count('.measurement-advisory[data-status="uncompared"]'),2);
  assert.equal(await count('.measurement-advisory[data-status="resolved"]'),0);
  assert.equal(await count(".measurement-delta"),0);
});
