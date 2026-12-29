import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { workspaceServer } from "../scripts/workspace-run-demo.ts";
import { effortPending } from "./guided-effort.ts";
import { guidedFixture } from "./guided-fixture.ts";
import { guidedPreview, guidedStores, requestGuided } from "./guided-state.ts";
import { visibleRehearsal } from "./rehearsal-record.ts";
import { localBrowser, options, reviewControl } from "./workspace-browser-fixture.ts";

for (const [lang,theme] of [["en","light"],["de","navy"]]) {
  test("#288 operator times an activity and checks the private effort report · "+lang,options,async t => {
    const f = guidedFixture(t), {cfg,source:{run}} = f;
    const owner = visibleRehearsal(cfg,"owner",run)!;
    const pending = () => effortPending(cfg,visibleRehearsal(cfg,"owner",run)!);
    const confirmation = guidedPreview(cfg,owner)!.confirmation;
    assert.equal(requestGuided(cfg,owner,{operation:"request",rollback:true,requestId:randomUUID(),confirmation},()=>true),200);
    const firstSave = Promise.withResolvers<number>(), handle = f.handler();
    const server = workspaceServer("owner",cfg.admin!.domain,["/workspace/rehearsals"],async req => {
      const response = await handle(req);
      if (req.method === "POST") firstSave.resolve(response.status);
      return response;
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(() => { server.close(); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const page = (await localBrowser(t))!, keyboard = lang === "de", use = reviewControl(page,keyboard);
    const {navigate,evaluate,wait} = page;
    const url = "http://127.0.0.1:"+address.port+"/workspace?view=work&lang="+lang+"&theme="+theme+"#rehearsal-"+run;
    await navigate(url);
    const showTime = async () => {
      assert.equal(await evaluate('document.documentElement.style.fontSize="200%",getComputedStyle(document.documentElement).fontSize'),"32px");
      await use("[data-run=show-effort]");
      await wait("[data-effort][open]");
    };
    await wait("[data-auto-time=approvals]");
    // Inspect the plan and leave without a decision. Navigation must checkpoint
    // the elapsed interval before the session guard clears private content.
    await use("[data-guided-plan] > summary");
    await wait("[data-guided-plan][open]");
    assert.equal(await evaluate("document.hasFocus() && !document.hidden"),true);
    await navigate("about:blank");
    const deadline = setTimeout(() => firstSave.reject(Error("Missing time checkpoint on navigation")),5000);
    try { assert.equal(await firstSave.promise,200); } finally { clearTimeout(deadline); }
    await navigate(url);
    await wait("[data-auto-time=approvals]");
    assert.ok(await evaluate('document.querySelector("#guide-effort input[name=approvals]").valueAsNumber > 0'));
    await showTime();
    await page.choose("[data-effort-timer]","approvals");
    await use("[data-run=start-effort]");
    await wait("[data-effort=approvals][open]");
    // Manual timers take precedence even if the current step is actionable.
    await use("[data-run=show-work]");
    await wait("[data-guide=approve]:not([hidden])");
    assert.equal(await evaluate('document.querySelectorAll("[data-auto-time]").length'),0);
    await showTime();
    await use("[data-run=stop]");
    await wait("[data-effort=idle][open]");
    assert.equal(pending(),false);
    const now = Date.now();
    assert.ok(guidedStores(cfg,run).work.append(0,{startedAt:now,stopped:"failed",finishedAt:now},now));
    assert.ok(pending());
    await page.reload();
    await showTime();
    assert.equal(await evaluate('document.querySelectorAll("[data-effort-group][open]").length'),0);
    await use("[data-effort-edit] > summary");
    await use("[data-effort-group=work] > summary");
    const field = "[data-effort-group] input[name=coordination]";
    if (keyboard) await page.tabTo(field);
    else await page.click(field);
    await page.insertText("7");
    const confirm = "[data-run=confirmEffort]";
    await wait(confirm+":enabled:not([hidden])");
    assert.ok(await evaluate('document.querySelector("[data-effort-zero]").closest("label").hidden'));
    assert.ok(await evaluate('document.querySelector("#rehearsal").scrollWidth <= document.querySelector("#rehearsal").clientWidth+1'));
    await use("[data-run=correct]:enabled");
    await wait("[data-effort][open] [data-run=correct]:disabled");
    assert.ok(pending());
    await use(confirm+":enabled");
    await wait("[data-effort][data-confirmed=true][open]");
    assert.equal(pending(),false);
    await use("[data-effort-team] > summary");
    await use("[data-effort-report] > summary");
    const report = await evaluate('JSON.parse(document.querySelector("[data-effort-report] pre").textContent)');
    assert.ok(report.current.breakdown.coordination > 0);
    assert.ok(report.current.breakdown.approvals > 0);
    assert.equal(report.pair,"pending");
    assert.doesNotMatch(JSON.stringify(report),/owner|off-demo|contributor/);
  });
}
