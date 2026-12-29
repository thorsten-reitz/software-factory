// The actual workspace and session guard with a read-only synthetic statement.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createHandler } from "../admin/main.ts";
import { workspaceServer } from "../scripts/workspace-run-demo.ts";
import { adoptionFixture } from "./security-adoption-fixture.ts";
import { usageStatement } from "./usage-view-fixture.ts";
import { browserState, localBrowser, options, reviewControl } from "./workspace-browser-fixture.ts";

test("#305 read a session, change scope and recover from revoked access at 200% text size", options, async t => {
  const page = (await localBrowser(t))!;
  const { cfg, revision } = adoptionFixture(t);
  const handler = createHandler(() => cfg);
  let denied = false;
  const server = workspaceServer("owner", cfg.admin!.domain, [], async req => {
    const url = new URL(req.url);
    if (url.pathname !== "/workspace/usage") return handler(req);
    if (denied) return new Response(null, { status: 403 });
    const statement = url.searchParams.get("scope") === "project" ?
      usageStatement({ scope: "project", id: "catalogue", month: "2026-01" }) : usageStatement();
    return Response.json({ ...statement, login: "owner", revision });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port + "/workspace?view=usage";
  const { navigate, evaluate, wait, choose, tabTo } = page;
  const refresh = "#usage-form button", summary = "#usage-result summary";
  const report = () => evaluate('document.querySelector("#usage-result").textContent');
  for (const lang of ["en", "de"]) for (const theme of ["light", "navy"]) for (const keyboard of [true, false]) {
    const activate = reviewControl(page, keyboard);
    await navigate(url + "&lang=" + lang + "&theme=" + theme);
    await wait('html[lang="' + lang + '"][data-theme="' + theme + '"] ' + summary);
    assert.equal(await evaluate('document.documentElement.style.fontSize="200%",getComputedStyle(document.documentElement).fontSize'), "32px");
    await activate(summary);
    await wait("#usage-result details[open] article");
    assert.match(await report(), lang === "en" ? /Estimate · Tariff pilot.v2/ : /Schätzung · Tarif pilot.v2/);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await tabTo("#usage-scope", true);
    await choose("#usage-scope", "project:catalogue");
    await wait("#usage-result section:not(:has(details)):last-child");
    assert.match(await report(), lang === "en" ? /USD 0\.006/ : /USD 0,006/);
    assert.doesNotMatch(await report(), /example|pilot-1/);
    denied = true;
    await activate(refresh);
    await wait('#usage-status[data-state="denied"]');
    assert.equal(await report(), "");
    denied = false;
    await activate(refresh);
    await wait(summary);
    assert.doesNotMatch(await evaluate(browserState), /pilot-1|pilot\.v2|EUR|USD|example|a{64}/);
  }
});
