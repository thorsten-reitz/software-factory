// Run the browser portions against the two real workspace projections of
// the isolated rehearsal. No browser-side responses or grants are injected.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  acceptedHunk, askInWorkbench, browserState, draftValue, editor, localBrowser, pendingHunk, reviewRoadCriteria, versionCount,
} from "./workspace-browser-fixture.ts";

export async function offBrowser(t: TestContext, url: string, language: "en" | "de", canary: string) {
  const browser = await localBrowser(t);
  if (!browser) return;
  const page = { ...browser, url };
  const { wait, evaluate, insertText, navigate, key } = page;
  const en = language === "en", theme = en ? "light" : "navy";
  const question = await askInWorkbench(page, language, theme);
  const { focus, keyboard, select } = question;
  const activate = keyboard ? page.enter : page.click;
  const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
  await wait(".assistant-turn .assistant-question", 30000);
  assert.ok(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
  assert.match(await text(".assistant-turn .assistant-answer"), en ? /disconnected road loops/ : /getrennte Straßenringe/);
  assert.match(await text(".assistant-uncertainties"), en ? /No graph traversal/ : /kein Traversierungsergebnis/);
  assert.match(await text(".assistant-question"), en ? /Measure connected components/ : /Komponenten zählen/);

  // Check the second project's coverage limit as well as the endpoint
  // rule inspected in reviewRoadCriteria. Both links must name a revision.
  const limit = ".assistant-actions:has(.assistant-source) ~ .assistant-actions .assistant-source";
  assert.match(await text(".assistant-source"), /checks\/endpoints\.md @ a{40} /);
  assert.match(await text(limit), /checks\/coverage\.md @ b{40} /);
  await activate(limit);
  await wait(".assistant-passage:focus");
  assert.equal(await text(".assistant-passage"), "A local match does not establish network-wide connectivity.");
  await select(".assistant-back");
  await wait(editor + ":focus");
  await reviewRoadCriteria(page, question);
  await select(pendingHunk + " .assistant-accept:enabled");
  await wait(acceptedHunk + " ~ " + acceptedHunk);
  const draft = "Match endpoints within one metre. Measure connected components.";
  assert.equal(await evaluate(draftValue), draft);
  assert.equal(await evaluate(versionCount), 3);

  // Keep the synthetic customer excerpt in the private prompt. The host
  // independently checks the outbound bytes at each recording receiver.
  await focus(editor);
  await evaluate("document.activeElement.select()");
  await focus(".assistant-prompt:enabled");
  await insertText("Explain " + canary);
  await select(".assistant-ask:enabled");
  await wait('.assistant-progress[data-state="refused"]', 30000);
  assert.match(await text(".assistant-progress"), en ? /customer excerpt was withheld/ : /Kundenauszug wurde zurückgehalten/);
  assert.equal(await evaluate(draftValue), draft);
  assert.doesNotMatch(await evaluate(browserState), /PRIVATE_CUSTOMER_CANARY|Measure components|What is checked/);
  if (await evaluate('!!document.querySelector(".assistant-prompt").value')) await select(".assistant-discard");
  await navigate("about:blank");

  // The host calls this after independent acceptance. Even with passing
  // checks, a recording must still say Simulation.
  async function inspect(head: string) {
    await navigate(url + "?view=work&project=off-engine&lang=" + language + "&theme=" + theme);
    const row = 'li[data-key="off-demo/shared/pr/44"] .work-row';
    await wait(row + ' .pr-proof[data-status="recording"]');
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    if (await evaluate('document.querySelector(' + JSON.stringify(row) + ').closest("details")?.open === false'))
      await activate("#work-waiting > summary");
    await activate(row);
    await wait("#work-detail[open] .pr-evidence");
    if (await evaluate('document.querySelector("#work-detail").lang') !== language)
      await activate('#work-detail button[data-action="temporary-language"]');
    if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
      await activate('#work-detail button[data-action="temporary-theme"]');
    await wait('#work-detail[lang="' + language + '"][data-theme="' + theme + '"] .pr-evidence');
    await activate(".pr-evidence summary");
    await wait(".pr-evidence details[open]");
    if (keyboard) await wait(".pr-evidence summary:focus-visible");
    assert.equal(await text(".pr-evidence .pr-proof"), "Simulation");
    assert.equal(await text(".pr-evidence > p code"), head);
    assert.equal(await evaluate('document.querySelector(".pr-evidence .pr-links a[data-action=proof-issue]").href'),
      "https://github.com/off-demo/shared/issues/43");
    assert.match(await evaluate('document.querySelector(".pr-evidence .pr-links a[data-action=proof-spec]").href'),
      /^https:\/\/github\.com\/off-demo\/shared\/blob\/[a-f0-9]{40}\/features\/PROJ-55-roads\/spec\.md$/);
    const proof = await text(".pr-evidence");
    assert.match(proof, en ? /Merge blocked/ : /Merge blockiert/);
    assert.match(proof, en ? /Release blocked/ : /Release blockiert/);
    const passed = await evaluate('Array.from(document.querySelectorAll(' +
      '".pr-evidence li:has(.pr-check[data-result=success]) .pr-check-title"), el => el.innerText)');
    for (const label of en ? ["Build test", "Secret scan", "Independent acceptance", "PR publication", "CI"] :
      ["Build-Test", "Geheimnissuche", "Unabhängige Abnahme", "PR-Veröffentlichung", "CI"])
      assert.ok(passed.some((title: string) => title.startsWith(label)), "Missing successful " + label);
    const ci = '.pr-evidence li:has(a[data-action="proof-check-ci"])';
    assert.equal(await text(ci + " code"), head);
    assert.equal(await evaluate('document.querySelector(' + JSON.stringify(ci + " a") + ').href'),
      "https://github.com/off-demo/shared/actions/runs/789/job/42");
    assert.equal(await evaluate('document.querySelectorAll(".pr-evidence :is(button, form, input)").length'), 0);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".pr-evidence, .pr-evidence li")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), /PRIVATE_CUSTOMER_CANARY|Measure components/);
    await key("Escape");
    await wait(row + ":focus");
  }
  return { inspect };
}
