import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { credentialHandler } from "./inference-credentials.ts";
import type { KeyRequest, KeyView } from "./inference-vault.ts";
import { adoptionFixture } from "./security-adoption-fixture.ts";
import { browserState, localBrowser, options, reviewControl } from "./workspace-browser-fixture.ts";

test("#300 write-only enrolment, recovery, validation, rotation and revocation at 200% text size", options, async t => {
  const page = (await localBrowser(t))!;
  const { cfg } = adoptionFixture(t);
  cfg.admin!.inferenceCredentials = true;
  let view: KeyView, lost: boolean, offline: boolean, denied: boolean;
  const actions: string[] = [];
  const service = credentialHandler(() => cfg, {
    async status(_, id) {
      if (offline) return { status: "unavailable" };
      return id && id === view.result?.requestId ? view : { status: view.status, version: view.version };
    },
    async manage(_, input) {
      const { action, requestId, expected } = input as KeyRequest;
      actions.push(action);
      const previous = view.version ?? "new";
      const status = expected !== previous ? "stale" :
        ({ add: "added", rotate: "rotated", validate: "validated", revoke: "revoked" } as const)[action];
      if (action !== "validate") view = {
        status: action === "revoke" ? "revoked" : "active", version: String(actions.length).repeat(64),
      };
      view.result = { requestId, status };
      return view;
    },
  });

  // Browser uses a fresh local origin. Only its own POSTs can stand in for
  // the signed-in, same-origin request Caddy sends to the private socket.
  const server = createServer(async (req, res) => {
    const addr = server.address(), post = req.method === "POST";
    if (!addr || typeof addr === "string" || req.headers.host !== "127.0.0.1:" + addr.port ||
        (post && req.headers.origin !== "http://" + req.headers.host)) return res.writeHead(403).end();
    const site = "https://" + cfg.admin!.domain;
    let body = "";
    for await (const chunk of req) body += chunk;
    const response = await service(new Request(site + req.url, {
      method: req.method, body: post ? body : undefined, headers: {
        "content-type": req.headers["content-type"] ?? "", "x-forwarded-user": denied ? "auditor" : "contributor",
        origin: site, "x-csrf-token": req.headers["x-csrf-token"] as string ?? "",
      },
    }));
    if (lost && req.url === "/credentials/manage") {
      lost = false;
      return res.writeHead(503).end();
    }
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const url = "http://127.0.0.1:" + addr.port + "/credentials/";
  const { navigate, wait, evaluate, insertText } = page;
  const state = (name: string) => wait('#message[data-state="' + name + '"]');
  for (const lang of ["en", "de"]) for (const theme of ["light", "navy"]) for (const keyboard of [false, true]) {
    view = { status: "empty" };
    actions.length = 0;
    offline = lost = true;
    denied = false;
    const select = reviewControl(page, keyboard);
    const fill = async (value: string) => {
      await (keyboard ? page.tabTo : page.click)("#key");
      await insertText(value);
      await select("#submit");
    };
    await navigate(url + "?lang=" + lang + "&theme=" + theme);
    await state("unavailable");
    await wait('html[lang="' + lang + '"][data-theme="' + theme + '"]');
    assert.equal(await evaluate('document.documentElement.style.fontSize="200%",getComputedStyle(document.documentElement).fontSize'), "32px");
    offline = false;
    await select("#refresh");
    await state("empty");
    await fill("sk-ant-oat01-" + "PRIVATE_SUBSCRIPTION_MARKER");
    await state("invalid");
    assert.deepEqual(actions, []);
    await fill("sk-ant-api03-" + "PRIVATE_FIRST_MARKER");
    await state("added"); // The POST reply was lost. A status check confirmed the same request.
    assert.deepEqual(actions, ["add"]);
    assert.equal(await evaluate('document.getElementById("key").value'), "");
    view.version = "b".repeat(64); // Simulate a change from a second device.
    await select("#validate");
    await state("stale");
    await select("#validate");
    await state("validated");
    await fill("sk-ant-api03-" + "PRIVATE_SECOND_MARKER");
    await state("rotated");
    assert.equal(await evaluate('document.getElementById("version").textContent'), view.version);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.doesNotMatch(await evaluate(browserState + " + document.documentElement.outerHTML"), /PRIVATE_/);
    await select("#revoke");
    await select("#cancel");
    await state("active");
    await select("#revoke");
    await select("#confirm");
    await state("revoked");
    assert.deepEqual(actions, ["add", "validate", "validate", "rotate", "revoke"]);
    denied = true;
    await select("#refresh");
    await state("denied");
    await wait("#entry[hidden]");
  }
});
