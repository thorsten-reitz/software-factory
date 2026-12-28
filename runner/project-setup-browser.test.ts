import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as waitFor } from "node:timers/promises";
import { browserState, options, reviewControl, walkthrough } from "./workspace-browser-fixture.ts";

const action = (name: string) => '[data-setup="' + name + '"]';
const project = 'article[data-project="off"]';
const dialog = "#setup-dialog[open]";
const brief = {
  name: "OFF roads", purpose: "Validate <roads> & bridges", users: "Survey teams", outcome: "Publish errors",
  constraints: "No raw exports", sensitivity: "Synthetic", responsibilities: "Team reviews", exclusions: "Billing",
};

async function rehearsal(t: TestContext, scenario: string, keyboard = false) {
  const page = await walkthrough(t, "workspace-setup-demo.ts", "0", scenario);
  const { url, navigate, click, wait, evaluate, tabTo, key, insertText } = page;
  const select = reviewControl(page, keyboard);
  const press = (name: string) => select(action(name));
  const enlarge = async () => assert.equal(await evaluate(
    'document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
  const fits = async () => assert.ok(await evaluate(
    'Array.from(document.querySelectorAll("#setup-panel,#setup-dialog[open],.setup-project")).every(' +
    'el => el.scrollWidth <= el.clientWidth + 1)'));
  const text = () => evaluate('document.getElementById("setup-dialog").innerText');
  const type = async (keys = Object.keys(brief)) => {
    for (const id of keys) {
      await (keyboard ? tabTo : click)("#setup-" + id);
      await insertText(brief[id as keyof typeof brief]);
    }
  };
  const toggle = async (value: string) => {
    const selector = dialog + ' input[value="' + value + '"]';
    if (keyboard) { await tabTo(selector); await key("Space"); }
    else await click(selector);
    await wait(selector + ":checked");
  };
  // Publishing a revision reloads the workspace, including its JS execution
  // context. Re-read the page across that navigation, never replay a POST.
  const settle = async (selector: string) => {
    const expression = "!!document.querySelector(" + JSON.stringify(selector) + ")";
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression).catch(() => false)) { await enlarge(); return; }
      await waitFor(150);
    }
    assert.fail("Expected " + selector + " in " + await evaluate("document.body.innerText"));
  };
  const start = async () => { await press("new"); await press("project"); await wait("#setup-name"); };
  await navigate(url + "?view=projects&" + (keyboard ? "lang=de&theme=navy" : "lang=en&theme=light"));
  await wait(action("new"));
  await enlarge();
  assert.ok(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
  assert.equal(await evaluate('document.querySelectorAll("article.project, a[href^=\'/?lang\']").length'), 0);
  return { ...page, press, select, fits, text, type, toggle, settle, start };
}

test("#136 first offering and project, incomplete briefing, attach later and verify consultant scope", options, async t => {
  const p = await rehearsal(t, "normal");
  const { press, wait, evaluate, type, select, settle, start, choose, toggle, fits } = p;
  await press("new");
  await press("offering");
  await p.click("#setup-name");
  await p.insertText("Data publishing");
  await press("preview");
  await press("confirm");
  await settle('#setup-panel [data-state="complete"]');
  assert.equal(await evaluate('document.querySelectorAll(".project").length'), 0);
  await start();
  await type(["name","purpose"]);
  await press("save");
  await wait(action("resume"));
  await p.reload();
  await press("resume");
  assert.equal(await evaluate('document.querySelector("#setup-purpose").value'), brief.purpose);
  await type(Object.keys(brief).slice(2));
  await press("next");
  await choose("#setup-member-consultant", "contributor");
  await toggle("publish");
  await press("next");
  await press("preview");
  await wait(action("confirm"));
  assert.match(await p.text(), /No repositories yet/);
  assert.doesNotMatch(await evaluate(browserState), /Validate|roads|consultant|example\/engine/);
  await press("confirm");
  await settle(project + " .setup-project summary");
  await select(project + " .setup-project summary");
  await press("configure");
  await toggle("example/engine");
  await choose("#setup-delivery", "component");
  await press("preview");
  await wait(action("confirm"));
  assert.match(await p.text(), /Already registered for jobs/);
  await fits();
  await press("confirm");
  await settle(project + " .repositories li");
  await p.navigate(p.otherUrl + "?view=projects");
  await wait(project + " .repositories li");
  await select(project + " .setup-project summary");
  await wait(project + ' a[href="https://github.com/example/engine/blob/' + "d".repeat(40) + '/docs/PRD.md"]');
  const page = await evaluate("document.body.innerText");
  for (const term of ["Contributor","Data publishing",brief.purpose,"example/engine","FOSS:1"]) assert.ok(page.includes(term), term);
  assert.doesNotMatch(page, /example\/checks|managed\/strict/);
  assert.equal(await evaluate('document.querySelectorAll("[data-setup]").length'), 0);
});

test("#136 keyboard setup with two offerings and registered repositories recovers interrupted admission", options, async t => {
  const p = await rehearsal(t, "admission", true);
  const { press, select, start, type, fits, choose, toggle, evaluate, wait, settle } = p;
  await start();
  await type();
  await fits();
  await press("next");
  await choose("#setup-member-consultant", "contributor");
  await toggle("publish");
  await toggle("validate");
  await choose("#setup-primary", "publish");
  await press("next");
  await toggle("example/engine");
  await toggle("example/checks");
  await choose("#setup-delivery", "component");
  await evaluate('window.dispatchEvent(new Event("session-unavailable"))');
  await wait("#setup-dialog:not([open])");
  await evaluate('window.dispatchEvent(new Event("session-validated"))');
  await wait(dialog + ' input[value="example/checks"]:checked');
  await press("preview");
  await wait(action("confirm"));
  const review = await p.text();
  for (const term of ["Data publishing","Data validation","FOSS:1","Legacy","example/engine","example/checks",
    "docs/PRD.md","@consultant","Beaufsichtigte Assistenz"]) assert.ok(review.includes(term), term);
  await fits();
  await press("confirm");
  await settle(action("retry"));
  await press("retry");
  await settle('#setup-panel [data-state="complete"]');
  await select(project + " .setup-project summary");
  await press("switchPrimary");
  await choose("#setup-primary","validate");
  await press("preview");
  await press("confirm");
  await settle(project + ' [data-offering="validate"] strong');
  await wait(project + " .repositories li + li");
  for (const id of ["publish","validate",""]) {
    await choose("#offering-filter", id);
    assert.equal(await evaluate('document.querySelectorAll("article.project:not([hidden])").length'), 1);
    assert.match(await evaluate('document.querySelector("#project-status").innerText'), /1\/1/);
  }
  await fits();
});

test("#136 a timeout after private repository creation reconciles to one review PR", options, async t => {
  const p = await rehearsal(t, "timeout");
  const { press, start, type, wait, choose, settle } = p;
  await start();
  await type();
  await press("next");
  await press("next");
  await choose("#setup-createRepo", "example/starter");
  await choose("#setup-delivery","service");
  await press("preview");
  await wait(action("confirm"));
  const review = await p.text();
  for (const term of ["example/starter","Private","INFISICAL_PROJECT_ID","docs/PRD.md","features/INDEX.md"])
    assert.ok(review.includes(term),term);
  await press("confirm");
  await settle(action("retry"));
  await press("retry");
  const pr = project + ' a[href="https://github.com/example/starter/pull/1"]';
  await settle(pr);
  assert.equal(await p.evaluate("document.querySelectorAll(" + JSON.stringify(pr) + ").length"),1);
  assert.equal(await p.evaluate('document.querySelectorAll("#setup-panel [data-state=complete]").length'), 1);
});
