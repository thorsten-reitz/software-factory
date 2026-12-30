// The real workspace and session guard with a recording of reviewed handover responses.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createHandler } from "../admin/main.ts";
import { workspaceServer } from "../scripts/workspace-run-demo.ts";
import type { LocalCommand, LocalPage } from "./local-contract.ts";
import { localFixture } from "./local-handover-fixture.ts";
import { localViewItem } from "./local-view-fixture.ts";
import { adoptionFixture } from "./security-adoption-fixture.ts";
import { browserState, localBrowser, options, reviewControl } from "./workspace-browser-fixture.ts";

test("#306 OFF walkthrough through the real request inbox and a separate recording worker", options, async t => {
  const page = (await localBrowser(t))!;
  const f = await localFixture(t);
  const server = workspaceServer("owner", f.cfg.admin!.domain, ["/workspace/local"], f.handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const { navigate, wait, click, insertText, evaluate } = page;
  const url = "http://127.0.0.1:" + addr.port + "/workspace?view=local&lang=en";
  await navigate(url);
  await click("#local-confirm");
  await click("#local-claim:enabled");
  await wait('#local-status[data-state="pending"]');
  f.connect().tick();
  f.record();
  await click("#local-refresh");
  await wait("#local-download");
  await click("#local-commit");
  await insertText(f.candidate.commit);
  await click("#local-review");
  await click("#local-finish");
  await click("#local-return:enabled");
  await wait('#local-status[data-state="pending"]');
  f.connect().tick();
  await click("#local-refresh");
  await wait('#local-status[data-state="returned"]');
  assert.ok((await evaluate('document.querySelector("#local-detail").textContent')).includes(f.candidate.commit));
  assert.deepEqual(f.starts, []);
});

test("#306 review, claim, resume and return at 200% text size by keyboard and pointer", options, async t => {
  const page = (await localBrowser(t))!;
  const { cfg, revision } = adoptionFixture(t);
  const handler = createHandler(() => cfg, undefined, undefined, { local: () => undefined });
  let item = localViewItem(), result: LocalPage["result"];
  const commands: LocalCommand[] = [];
  const server = workspaceServer("owner", cfg.admin!.domain, ["/workspace/local"], async req => {
    const url = new URL(req.url);
    if (url.pathname !== "/workspace/local") return handler(req);
    if (req.method === "POST") {
      const command = await req.json() as LocalCommand;
      commands.push(command);
      const { action, requestId } = command;
      item = localViewItem(action === "return" ? "returned" : "claimed");
      if (action === "resume") item.attempts = 2;
      result = { requestId, action, status: "confirmed" };
      return Response.json({ requestId }, { status: 202 });
    }
    return Response.json({ revision, login: "owner", token: "test-csrf", items: [item],
      result: url.searchParams.has("requestId") ? result : undefined });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port + "/workspace?view=local";
  const { navigate, evaluate, wait, tabTo, click, key, insertText } = page;
  for (const lang of ["en", "de"]) for (const theme of ["light", "navy"]) for (const keyboard of [true, false]) {
    const activate = reviewControl(page, keyboard);
    const approve = async (selector: string) => {
      if (keyboard) { await tabTo(selector); await key("Space"); }
      else await click(selector);
      await wait(selector + ":checked");
    };
    commands.length = 0;
    item = localViewItem();
    await navigate(url + "&lang=" + lang + "&theme=" + theme);
    await wait('html[lang="' + lang + '"][data-theme="' + theme + '"] #local-claim:disabled');
    assert.equal(await evaluate('document.documentElement.style.fontSize="200%",getComputedStyle(document.documentElement).fontSize'), "32px");
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    const detail = 'document.querySelector("#local-detail").textContent';
    assert.match(await evaluate(detail), /Synthetic roads <local>.*model-service.example.*telemetry.example/);
    assert.match(await evaluate(detail), lang === "de" ? /persönliches Abo/ : /personal subscription/);
    await approve("#local-confirm");
    await activate("#local-claim:enabled");
    await wait('#local-status[data-state="claimed"]');
    await activate("#local-resume");
    await wait("#local-download");
    assert.match(await evaluate(detail), lang === "de" ? /Versuche2/ : /Attempts2/);
    assert.equal(await evaluate('document.querySelector("#local-pr").getClientRects().length'), 0);
    await (keyboard ? tabTo : click)("#local-commit");
    await insertText("b".repeat(40));
    await activate("#local-review");
    await wait("#local-return:disabled");
    assert.match(await evaluate(detail), /branch:review\/roads/);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await approve("#local-finish");
    await activate("#local-return:enabled");
    await wait('#local-status[data-state="returned"]');
    assert.deepEqual(commands.map(c => c.action), ["claim", "resume", "return"]);
    assert.deepEqual(commands[2].candidate, { ref: "branch:review/roads", commit: "b".repeat(40) });
    assert.doesNotMatch(await evaluate(browserState), /roads|team-laptop|test-csrf|model-service|a{40}|b{40}/);
    item = { ...localViewItem("held"), reason: "service" };
    await activate("#local-refresh");
    await wait('#local-status[data-state="held"]');
    assert.doesNotMatch(await evaluate(detail), /roads|team-laptop|model-service|a{40}|b{40}/);
    assert.match(await evaluate('document.querySelector("#local-status").textContent'), lang === "de" ? /externe Dienst/ : /external service/);
  }
});
