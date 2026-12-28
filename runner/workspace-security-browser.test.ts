// Run with the Linux CI image's installed Chrome. Only this fresh child
// accepts test commands, over inherited stdio. No debug port or user profile.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const chrome = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"].find(existsSync);

// Chrome DevTools Protocol over pipe uses NUL-delimited JSON frames. Use
// actual key and pointer events so focus, native details and Escape are tested.
async function browser(executable: string, home: string, children: ChildProcess[]) {
  const child = spawn(executable, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--disable-component-update", "--disable-sync", "--disable-extensions", "--disable-gpu",
    "--user-data-dir=" + join(home, "profile"), "--remote-debugging-pipe", "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: home } });
  children.push(child);
  const input = child.stdio[3] as Writable, output = child.stdio[4] as Readable;
  let seq = 0, buffer = "", sessionId: string | undefined;
  const events = new EventEmitter();
  const pending = new Map<number, { resolve: (data: any) => void; reject: (e: Error) => void }>();
  function send(method: string, params: object = {}): Promise<any> {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      input.write(JSON.stringify({ id, sessionId, method, params }) + "\0");
    });
  }
  output.setEncoding("utf8").on("data", chunk => {
    const frames = (buffer + chunk).split("\0");
    buffer = frames.pop()!;
    for (const frame of frames) {
      const { id, error, result, method, sessionId: from } = JSON.parse(frame);
      if (method === "Page.loadEventFired" && from === sessionId) events.emit("load");
      const request = pending.get(id);
      if (!request) continue;
      pending.delete(id);
      if (error) request.reject(new Error(error.message));
      else request.resolve(result);
    }
  });
  output.once("close", () => {
    for (const request of pending.values()) request.reject(new Error("Chrome closed the test pipe"));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Page.enable");
  await send("Page.bringToFront");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const evaluate = async (expression: string) => {
    const data = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!data.exceptionDetails, data.exceptionDetails?.exception?.description);
    return data.result.value;
  };
  async function wait(selector: string, timeout = 10000) {
    const found = await evaluate(`new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), ${timeout});
      function check() {
        if (document.querySelector(${JSON.stringify(selector)})) { clearTimeout(timer); resolve(true); }
        else requestAnimationFrame(check);
      }
      check();
    })`);
    assert.ok(found, "Expected " + selector);
  }
  async function key(key: "Enter" | "Escape" | "Tab" | "Space" | "ArrowDown" | "ArrowUp", shift = false) {
    const windowsVirtualKeyCode = { Enter: 13, Escape: 27, Tab: 9, Space: 32, ArrowDown: 40, ArrowUp: 38 }[key];
    const event = { key: key === "Space" ? " " : key, code: key, windowsVirtualKeyCode, modifiers: shift ? 8 : 0 };
    const down = key === "Enter" ? { type: "keyDown", text: "\r" } : { type: "rawKeyDown" };
    await send("Input.dispatchKeyEvent", { ...event, ...down });
    await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  }
  async function tabTo(selector: string, reverse = false) {
    await wait(selector);
    for (let i = 0; i < 35; i++) {
      if (await evaluate("document.activeElement.matches(" + JSON.stringify(selector) + ")")) return;
      await key("Tab", reverse);
    }
    assert.fail("Tab did not reach " + selector);
  }
  async function enter(selector: string) {
    await tabTo(selector);
    await key("Enter");
  }
  async function choose(selector: string, value: string) {
    await tabTo(selector);
    const offset = await evaluate(`(() => {
      const field = document.activeElement;
      const option = [...field.options].find(o => o.value === ${JSON.stringify(value)});
      return option.index - field.selectedIndex;
    })()`);
    for (let i = 0; i < Math.abs(offset); i++) await key(offset > 0 ? "ArrowDown" : "ArrowUp");
    assert.equal(await evaluate("document.activeElement.value"), value);
  }
  const insertText = (text: string) => send("Input.insertText", { text });
  async function saveShortcut() {
    const event = { key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 };
    await send("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
    await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  }
  async function click(selector: string) {
    await wait(selector);
    // Repositories fill in above other projects and move the control. Measure
    // it only once they are in place, or the pointer event hits plain text.
    await wait(":root:not(:has(.repositories:empty)), #project-retry:not([hidden])");
    const point = await evaluate(`(() => {
      const control = document.querySelector(${JSON.stringify(selector)});
      control.scrollIntoView({ block: "center", behavior: "instant" });
      const rect = control.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
  async function navigate(url: string) {
    const loaded = once(events, "load");
    const result = await send("Page.navigate", { url });
    assert.ok(!result.errorText, result.errorText);
    await loaded;
  }
  // Navigating to the current #workbench fragment can stay in the same
  // document. Explicitly reload when checking persistence at the same URL.
  async function reload() {
    const loaded = once(events, "load");
    await send("Page.reload");
    await loaded;
  }
  async function clickAndWaitForLoad(selector: string) {
    const loaded = once(events, "load");
    await click(selector);
    await loaded;
  }
  async function back() {
    const { currentIndex, entries } = await send("Page.getNavigationHistory");
    const loaded = once(events, "load");
    await send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    await loaded;
  }
  return { navigate, reload, evaluate, wait, click, enter, key, tabTo, choose, insertText, saveShortcut, clickAndWaitForLoad, back };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}

const options = { skip: process.platform !== "linux" || !chrome, timeout: 90_000 };

async function walkthrough(t: TestContext, source: string, ...args: string[]) {
  const home = mkdtempSync(join(tmpdir(), "sf-security-browser-"));
  const script = fileURLToPath(new URL("../scripts/" + source, import.meta.url));
  const demo = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, TMPDIR: home } });
  const children: ChildProcess[] = [demo];
  t.after(async () => {
    for (const child of children.reverse()) await stop(child);
    rmSync(home, { force: true, recursive: true, maxRetries: 3 });
  });
  const [line] = await once(demo.stdout, "data");
  const [url, otherUrl] = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/workspace/g) ?? [];
  assert.ok(url);
  const anotherBrowser = () => browser(chrome!, mkdtempSync(join(home, "second-")), children);
  return { url, otherUrl, anotherBrowser, ...await browser(chrome!, home, children) };
}

test("#166 OFF workspace security by mouse and keyboard at 200% text size", options, async t => {
  const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(t, "workspace-security-demo.ts");
  for (const [view, language, theme] of [["projects", "de", "navy"], ["work", "en", "light"]]) {
    await navigate(url + "?view=" + view + "&lang=" + language + "&theme=" + theme);
    await wait('#app[data-view="' + view + '"]');
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    const work = view === "work";
    if (work) {
      await enter('li[data-key$="/pr/42"] .work-row');
      await enter(".item-card .sec-toggle");
    } else await click(".repositories li .sec-toggle");
    await wait('.sec-toggle[aria-expanded="true"]');
    await wait('.sec-action summary[data-key="verify-change"] .sec-badge.verified');
    for (const action of ["review-access", "release"])
      await wait('.sec-action summary[data-key="' + action + '"] .sec-badge.unverified');
    const name = work ? "Security" : "Sicherheit";
    assert.equal(await evaluate('document.querySelector(".sec-toggle").textContent'), name);
    if (work) {
      await enter('summary[data-key="verify-change"]');
      await wait('.sec-action[open] summary[data-key="verify-change"]');
      assert.ok(await evaluate('document.querySelector(".sec-action[open]").innerText.includes("fc1ef17324".repeat(4))'));
    } else {
      await click('summary[data-key="send"]');
      await wait('.sec-action[open] summary[data-key="send"]');
      assert.ok(await evaluate('document.querySelector(".sec-action[open]").innerText.includes("Straßennetzes")'));
      await click(".sec-preview");
      await wait(".sec-badge.preview");
      assert.equal(await evaluate('document.querySelectorAll(".sec-badge.verified").length'), 0);
    }
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    await key("Escape");
    await wait('.sec-toggle[aria-expanded="false"]:focus');
    if (work) await wait("#work-detail[open]");
  }
});

test("#250 inspect a revision and pending human decisions at 200% by keyboard and pointer", options, async t => {
  const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(t, "workspace-security-demo.ts");
  const row = 'li[data-key$="/pr/42"] .work-row';
  for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
    const en = language === "en", select = theme === "light" ? enter : click;
    await navigate(url + "?view=work&project=off-engine&lang=" + language + "&theme=" + theme);
    await wait(row);
    // The demo has no engineering host. Inject only the scoped presentation
    // fixture into this browser. No real PR, CLI or transition is involved.
    await evaluate(`(() => {
      document.documentElement.style.fontSize = "200%";
      const read = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        const response = await read(url, options);
        if (!String(url).startsWith("/workspace/work?") || !response.ok) return response;
        const body = await response.json();
        const pr = body.selection?.item || body.items.find(i => i.type === "pr");
        const repo = "https://github.com/" + pr.repo + "/", base = "b".repeat(40);
        pr.evidence = { project:"off-engine", route:"supervised", tested:true, review:true, next:"reviewer",
          issue:41, pr:42, head:pr.sourceRevision, base, issueUrl:repo + "issues/41", prUrl:pr.url,
          specificationUrl:repo + "blob/" + base + "/features/PROJ-55-roads/spec.md",
          gates:{merge:false,release:false}, restricted:true, checks:[
            {kind:"acceptance",control:"roads",result:"success",required:true},
            {kind:"review",control:"release",result:"missing",required:true}
          ] };
        return Response.json(body);
      };
    })()`);
    await select("#work-refresh");
    await wait(row + ' .pr-proof[data-status="tested"]');
    await select(row);
    await wait("#work-detail[open] .pr-evidence");
    if (await evaluate('document.querySelector("#work-detail").lang') !== language)
      await select('#work-detail button[data-action="temporary-language"]');
    if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
      await select('#work-detail button[data-action="temporary-theme"]');
    await wait('#work-detail[lang="' + language + '"][data-theme="' + theme + '"] .pr-evidence');
    await select(".pr-evidence summary");
    await wait(".pr-evidence details[open]");
    if (select === enter) await wait(".pr-evidence summary:focus-visible");
    const text = await evaluate('document.querySelector(".pr-evidence").innerText');
    assert.ok(text.includes("fc1ef17324".repeat(4)) && text.includes("b".repeat(40)));
    assert.match(text, en ? /Tested commit/ : /Getesteter Commit/);
    assert.match(text, en ? /Independent acceptance/ : /Unabhängige Abnahme/);
    assert.match(text, en ? /Missing/ : /Fehlt/);
    assert.match(text, en ? /Release blocked/ : /Release blockiert/);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".pr-evidence, .pr-evidence li")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    assert.equal(await evaluate('document.querySelectorAll(".pr-evidence :is(button, form, input)").length'), 0);
    await key("Escape");
    await wait(row + ":focus");
  }
});

test("#167 owner compares, confirms and checks a lost reply at 200% text size", options, async t => {
  const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(
    t, "workspace-adoption-demo.ts", "0", "owner", "lost-response");
  for (const [project, language, theme] of [["off-engine","en","light"], ["off-portal","de","navy"]]) {
    const page = url + "?view=projects&lang=" + language + "&theme=" + theme;
    await navigate(page);
    const trigger = 'article[data-project="' + project + '"] .adoption-open';
    await wait(trigger);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.querySelectorAll(".adoption-open").length'), 2);
    const approve = project === "off-engine";
    const select = approve ? enter : click;
    await select(trigger);
    await wait('.adoption[data-status="review"]');
    const summary = approve ? ".adoption summary:has(.adoption-recheck)" : ".adoption summary";
    await select(summary);
    await wait(".adoption details[open] .adoption-pair");
    assert.equal(await evaluate('document.querySelectorAll(".adoption details[open] h5").length'), 2);
    if (approve) {
      await wait(".adoption details[open] .adoption-blocked");
      await wait(".adoption details[open] .sec-badge.verified");
      await wait(".adoption details[open] .sec-badge.blocked");
    }
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".adoption, .adoption-pair")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    const choice = approve ? ".adoption-approve" : ".adoption-refuse";
    await select(choice);
    await wait(".adoption-confirm");
    assert.equal(await evaluate('document.querySelector(".adoption-decision code").textContent'), "2".padStart(40, "0"));
    await key("Escape");
    await wait(choice + ":focus");
    await select(choice);
    await select(".adoption-confirm");
    if (approve) {
      const recorded = '.adoption[data-status="pending"], .adoption[data-status="active"]';
      await wait(recorded);
      // The first response is deliberately lost. Only a status read can
      // confirm it. Let the host cycle finish before opening the next review.
      assert.match(await evaluate('document.querySelector(".adoption [role=status]").textContent'), /Response unavailable/);
      for (let i = 0; i < 10 && await evaluate('document.querySelector(".adoption").dataset.status === "pending"'); i++) {
        await new Promise(resolve => setTimeout(resolve, 700));
        await click(".adoption-refresh:enabled");
        await wait(recorded);
      }
      await wait('.adoption[data-status="active"]');
    } else await wait('.adoption[data-status="refused"]');
    assert.equal(await evaluate('document.querySelectorAll(".adoption-decision").length'), 0);
    assert.equal(await evaluate("location.href"), page);
    assert.doesNotMatch(await evaluate('document.body.innerHTML + JSON.stringify(history.state)'),
      /private-purpose|private-queue-reference|private-audience|PRIVATE-ROAD-RULE|example:disclosure-decisions/);
    await key("Escape");
    await wait(trigger + ":focus");
  }
});

test("#174 experiment status, automatic policy and shared hold at 200% text size", options, async t => {
  const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(
    t, "workspace-adoption-demo.ts", "0", "owner", "experiment");
  const card = 'article[data-project="off-engine"] ';
  for (const [language, theme] of [["en","light"], ["de","navy"]]) {
    await navigate(url + "?view=projects&lang=" + language + "&theme=" + theme);
    await wait(card + '[data-baseline="automatic"]');
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    const text = language === "en" ? "Applied automatically" : "Automatisch angewendet";
    assert.equal(await evaluate('document.querySelectorAll(\'[data-baseline="automatic"]\').length'), 2);
    assert.ok(await evaluate('document.querySelector(".sec-baseline[data-baseline=automatic]").textContent.includes(' + JSON.stringify(text) + ')'));
    assert.equal(await evaluate('document.querySelectorAll(".adoption-open").length'), 1);
    await wait('article[data-project="off-portal"] .adoption-open');
    const select = language === "en" ? enter : click;
    const toggle = card + '.sec-toggle[aria-label$="off-demo/shared"]';
    await select(toggle);
    await select(card + 'summary[data-key="send"]');
    await wait('.sec-action[open] .sec-note');
    assert.ok(await evaluate('document.querySelector(".sec-action[open]").innerText.includes(' + JSON.stringify(text) + ')'));
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-baseline, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    await key("Escape");
    await wait(toggle + ":focus");
  }
});

test("#178 inspect a synthetic agent request without dispatch at 200% text size", options, async t => {
  const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(t, "workspace-action-demo.ts");
  const toggle = 'article[data-project="off-engine"] .sec-toggle[aria-label$="off-demo/engine"]';
  for (const [language, theme] of [["en","light"], ["de","navy"]]) {
    const page = url + "?view=projects&lang=" + language + "&theme=" + theme;
    await navigate(page);
    await wait(toggle);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    const en = language === "en", select = en ? enter : click;
    await select(toggle);
    await wait('.sec-agent[data-status="allow"]');
    const text = await evaluate('document.querySelector(".sec-agent").innerText');
    assert.match(text, en ? /Agent access/ : /Agentenrechte/);
    assert.match(text, en ? /Observed calls/ : /Beobachtete Aufrufe/);
    assert.match(text, en ? /Confirmed changes/ : /Bestätigte Änderungen/);
    assert.equal(text.split(en ? "Activity data unavailable" : "Aktivitätsdaten nicht verfügbar").length, 3);
    const denied = 'button[data-key="agent-model-other-model"]';
    await select(denied);
    await wait('.sec-agent[data-status="deny"]');
    await wait(denied + '[aria-pressed="true"]:focus');
    assert.match(await evaluate('document.querySelector(".sec-agent-result").innerText'), en ? /excluded/ : /ausgeschlossen/);
    await click('button[data-key="agent-model-review-model"]');
    await wait('.sec-agent[data-status="review"]');
    assert.match(await evaluate('document.querySelector(".sec-agent-result").innerText'), en ? /Review required/ : /Prüfung erforderlich/);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-agent, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    assert.equal(await evaluate("location.href"), page);
    await key("Escape");
    await wait(toggle + ":focus");
    await select(toggle);
    await wait('.sec-agent[data-status="allow"] button[data-key="agent-model-example-model"][aria-pressed="true"]');
  }
});

async function openAgentAccess(page: Awaited<ReturnType<typeof walkthrough>>, language: string, theme: string,
  select: (selector: string) => Promise<void>) {
  const { url, navigate, evaluate, wait } = page;
  await navigate(url + "?view=work&project=off-engine&lang=" + language + "&theme=" + theme);
  await wait('#app[data-view="work"]');
  assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
  await select('li[data-key$="/issue/42"] .work-row');
  // The item resolves its own account/project defaults (#152). View URL
  // overrides never carry into a bookmark. Use the actual item shortcuts.
  await wait("#work-detail[open] .item-card");
  if (await evaluate('document.querySelector("#work-detail").lang') !== language)
    await select('#work-detail button[data-action="temporary-language"]');
  if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
    await select('#work-detail button[data-action="temporary-theme"]');
  await wait('#work-detail[lang="' + language + '"][data-theme="' + theme + '"] .item-card');
  await select(".item-card .sec-toggle");
}

test("#227 inspect reviewed assistance limits by keyboard and pointer at 200% text size", options, async t => {
  const page = await walkthrough(t, "workspace-action-demo.ts", "0", "assistance");
  const { evaluate, wait, click, enter, key } = page;
  for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
    await openAgentAccess(page, language, theme, theme === "light" ? enter : click);
    await wait('.sec-agent[data-status="allow"] .sec-assistance');
    const en = language === "en", limits = await evaluate('document.querySelector(".sec-assistance").innerText');
    assert.match(limits, /FOSS-ASSISTANT:1/);
    assert.match(limits, /example-model/);
    assert.match(limits, en ? /Workbench assistance/ : /Workbench-Assistenz/);
    assert.match(limits, en ? /Model call · Source read · Tool read/ : /Modellaufruf · Quelle lesen · Mit Werkzeug lesen/);
    assert.match(limits, en ? /Public · Synthetic/ : /Öffentlich · Synthetisch/);
    assert.match(limits, en ? /Maximum calls/ : /Maximale Aufrufe/);
    assert.match(limits, en ? /Maximum bytes/ : /Maximale Datenmenge in Byte/);
    assert.match(limits, en ? /Session expires/ : /Sitzungsende/);
    assert.match(limits, en ? /Writes · Publication · Restricted material · Unclassified content/ :
      /Schreibzugriffe · Veröffentlichung · Geschützte Inhalte · Ungeprüfte Inhalte/);
    assert.equal(await evaluate('document.querySelectorAll(".sec-assistance :is(button, input, a)").length'), 0);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-agent, .sec-assistance, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    await key("Escape");
    await wait('#work-detail[open] .sec-toggle:focus');
  }
});

test("#228 inspect exact road-check passages at 200% and clear them on close or denial", options, async t => {
  const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(t, "workspace-sources-demo.ts");
  const passages = [
    ["checks/endpoints.md", "Each road endpoint must match a neighbouring endpoint within one metre."],
    ["checks/coverage.md", "A local match does not establish network-wide connectivity."],
  ];
  const fits = 'Array.from(document.querySelectorAll("html,main,dialog")).every(e => e.scrollWidth <= e.clientWidth + 1)';
  for (const lang of ["en", "de"]) for (const theme of ["light", "navy"]) {
    await navigate(url + "?lang=" + lang + "&theme=" + theme);
    await wait('html[lang="' + lang + '"][data-theme="' + theme + '"] main');
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    const html = await evaluate("document.documentElement.outerHTML");
    assert.match(html, lang === "en" ? /Synthetic recording/ : /Synthetische Aufzeichnung/);
    assert.match(html, lang === "en" ? /all authorised sources/ : /alle freigegebenen Quellen/);
    assert.match(html, /does not prove network-wide connectivity/);
    for (const [i, [path, text]] of passages.entries()) {
      assert.ok(!html.includes(path) && !html.includes(text));
      const button = "main button:nth-of-type(" + (i + 1) + ")";
      await (i ? click : enter)(button);
      await wait('dialog[open] section:not([hidden])');
      assert.equal(await evaluate('document.querySelector("blockquote").textContent'), text);
      const [file, revision, range] = await evaluate('Array.from(document.querySelectorAll("dd"), d => d.textContent)');
      assert.equal(file, path);
      assert.match(revision, /^[0-9a-f]{40}$/);
      const bytes = /^\[(\d+), (\d+)\)$/.exec(range);
      assert.ok(bytes && Number(bytes[2]) - Number(bytes[1]) === Buffer.byteLength(text));
      assert.ok(await evaluate(fits));
      if (i) await click("dialog button");
      else await key("Escape");
      await wait(button + ":focus");
      await wait("dialog section[hidden]");
      assert.ok(await evaluate('Array.from(document.querySelectorAll("blockquote,dd")).every(e => !e.textContent)'));
    }
    await evaluate('document.querySelector("main button").dataset.ref = "0".repeat(64)');
    await click("main button");
    await wait('dialog[open] [role=status][data-state=denied]');
    const denied = await evaluate('document.querySelector("dialog [role=status]").textContent');
    assert.match(denied, lang === "en" ? /Refresh/ : /Aktualisiere/);
    assert.doesNotMatch(await evaluate("document.body.innerHTML"), /checks\/|within one metre|A local match/);
    assert.ok(await evaluate(fits));
    await key("Escape");
    await wait("main button:focus");
  }
});

test("#179 follow source restrictions through an item, branch and export at 200% text size", options, async t => {
  const page = await walkthrough(t, "workspace-action-demo.ts");
  const { evaluate, wait, click, enter, key } = page;
  for (const [language, theme] of [["de","light"], ["en","navy"]]) {
    const en = language === "en", select = en ? click : enter;
    await openAgentAccess(page, language, theme, select);
    await wait('.sec-agent[data-status="allow"] .sec-provenance');
    const bookmark = await evaluate("location.href");
    assert.match(await evaluate('document.querySelector(".sec-provenance").innerText'), en ? /\bInternal\b/ : /\bIntern\b/);
    for (const scenario of ["combined", "branch", "export", "unknown"]) {
      const choice = 'button[data-key="agent-scenario-' + scenario + '"]';
      await select(choice);
      const unresolved = scenario === "unknown";
      await wait('.sec-agent[data-status="' + (unresolved ? "review" : "deny") + '"] ' + choice + '[aria-pressed="true"]:focus');
      const history = await evaluate('document.querySelector(".sec-provenance").innerText');
      if (unresolved) {
        assert.match(history, en ? /could not be verified/ : /nicht verifiziert/);
        assert.match(history, en ? /Restricted pending review/ : /Bis zur Prüfung eingeschränkt/);
        await wait('button[data-key="agent-model-example-model"][aria-pressed="true"]');
      }
      else {
        assert.match(history, en ? /Customer/ : /Kundendaten/);
        assert.match(history, en ? /Excerpt/ : /Auszug/);
        if (scenario !== "combined") assert.match(history, en ? /Removing an attachment/ : /Entfernen eines Anhangs/);
        if (scenario === "export") {
          assert.match(await evaluate('document.querySelector(".sec-agent").innerText'), en ? /uses no model/ : /verwendet kein Modell/);
          assert.equal(await evaluate('document.querySelectorAll(".sec-agent button[data-key^=agent-model-]").length'), 0);
        }
      }
      if (scenario === "branch") {
        await click(".item-card .sec-refresh");
        await wait('.sec-agent[data-status="deny"] ' + choice + '[aria-pressed="true"]');
      }
      assert.equal(await evaluate("location.href"), bookmark);
      assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state)"), /OFF_CUSTOMER_SENTINEL/);
      assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-agent, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    }
    await key("Escape");
    await wait('#work-detail[open] .sec-toggle:focus');
  }
});

// A fresh recording per language lets each owner independently review,
// cancel and confirm the same restriction without resetting host state.
for (const [language, theme] of [["en", "light"], ["de", "navy"]]) {
  test("#180 inspect calls and restrict the recorded session at 200% text size (" + language + ")", options, async t => {
    const page = await walkthrough(t, "workspace-action-demo.ts", "0", "recorded");
    const { evaluate, wait, click, enter, key } = page;
    const en = language === "en", select = en ? enter : click;
    await openAgentAccess(page, language, theme, select);
    await wait('.sec-agent[data-status="allow"]');
    const bookmark = await evaluate("location.href");
    const sends = 'summary[data-key="calls-sends"]';
    const refusals = 'summary[data-key="calls-refusals"]';
    await select(sends);
    await wait(".sec-calls details[open] > " + sends);
    const details = await evaluate('document.querySelector(".sec-calls details[open] .sec-check").innerText');
    assert.match(details, en ? /Model call/ : /Modellaufruf/);
    assert.match(details, en ? /Send confirmed/ : /Übertragung bestätigt/);
    assert.match(details, /example-review-space/);
    const choice = '.sec-limits button[data-field="model"]';
    await select(choice);
    await wait(".limit-confirm:focus");
    assert.match(await evaluate('document.querySelector(".sec-limit-review p").innerText'),
      en ? /child sessions, including on resume/ : /Untersitzungen.*Fortsetzung/);
    if (en) await key("Escape");
    else await click(".sec-limit-review button:last-child");
    await wait(choice + ":focus");
    assert.equal(await evaluate('document.querySelectorAll(".sec-limits [data-state]").length'), 0);
    await select(choice);
    await select(".limit-confirm");
    await wait('.sec-calls details[open] .sec-limits [data-state="active"]');
    await wait('.sec-agent[data-status="deny"]');
    assert.match(await evaluate('document.querySelector(".sec-agent-result").innerText'),
      en ? /This session restricts/ : /Diese Sitzung/);
    assert.match(await evaluate('document.querySelector(".sec-limits [data-state=active]").innerText'), /example-model/);
    await select(refusals);
    await wait(".sec-calls details[open] > " + refusals);
    assert.match(await evaluate('document.querySelector(".sec-calls").innerText'),
      en ? /Blocked before dispatch/ : /Vor Ausführung gesperrt/);
    assert.equal(await evaluate('document.querySelectorAll(".sec-calls details[open] .sec-check").length'), 2);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-calls, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    assert.equal(await evaluate("location.href"), bookmark);
    assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state)"), /session-42|OFF_CUSTOMER_SENTINEL/);
    await key("Escape");
    await wait('#work-detail[open] .sec-toggle:focus');
  });
}

// Each walkthrough starts from an independent host decision. The first
// demonstration deliberately drops its reply after accepting the request.
for (const [language, theme] of [["en", "light"], ["de", "navy"]]) {
  test("#181 review exact OFF content and return to My Work at 200% text size (" + language + ")", options, async t => {
    const en = language === "en";
    const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(
      t, "workspace-review-demo.ts", "0", ...en ? ["lost-response"] : []);
    const select = en ? enter : click;
    const row = '#work-decisions .work-row[data-approval="exact"]';
    await navigate(url + "?view=work&project=off-engine&lang=" + language + "&theme=" + theme);
    await wait(row);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    assert.equal(await evaluate('document.querySelectorAll(\'[data-approval="exact"]\').length'), 1);
    assert.doesNotMatch(await evaluate('document.querySelector("#work-list").innerText'), /OFF network check complete/);
    await select(row);
    await wait("#work-detail[open] .item-review");
    if (await evaluate('document.querySelector("#work-detail").lang') !== language)
      await select('#work-detail button[data-action="temporary-language"]');
    if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
      await select('#work-detail button[data-action="temporary-theme"]');
    await wait('#work-detail[lang="' + language + '"][data-theme="' + theme + '"] .item-review[data-status="pending"]');
    const bookmark = await evaluate("location.href");
    const details = await evaluate('document.querySelector(".item-review").innerText');
    assert.match(details, /example-review-space/);
    assert.match(details, /engine-team/);
    assert.match(details, en ? /Potential readers/ : /Möglicher Leserkreis/);
    assert.equal(await evaluate('document.querySelector(".review-content").textContent'), "OFF network check complete.\n");
    await select(".item-review summary");
    await wait(".item-review details[open] pre");
    assert.match(await evaluate('document.querySelector(".item-review details pre").textContent'), /2e 0a$/);
    const choice = en ? "approve" : "refuse";
    const start = '.item-review button[data-action="' + choice + '"]';
    const confirm = '.item-review button[data-action="' + choice + '-final"]';
    await select(start);
    await wait(confirm + ":focus");
    if (en) await key("Escape");
    else await click('button[data-action="cancel-review"]');
    await wait(start + ":focus");
    await select(start);
    await select(confirm);
    await wait('.item-review[data-status="' + (en ? "approved" : "refused") + '"] .review-state:focus');
    assert.match(await evaluate('document.querySelector(".review-state").innerText'),
      en ? /Approval recorded/ : /Abgelehnt/);
    assert.equal(await evaluate('document.querySelectorAll(".item-review button").length'), 1);
    assert.equal(await evaluate("location.href"), bookmark);
    assert.doesNotMatch(await evaluate("location.href + JSON.stringify(history.state)"), /OFF network check|example-review-space|engine-team/);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".item-review, .item-review pre")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    if (en) await key("Escape");
    else await click('button[data-action="back"]');
    await wait("#work-results:not([hidden])");
    assert.equal(await evaluate('document.querySelectorAll(\'[data-approval="exact"]\').length'), 0);
    assert.equal(await evaluate('document.querySelector("#work-detail").open'), false);
  });
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#182 stop protected work without losing the last confirmed effect at 200% text size (" + language + ", " + theme + ")", options, async t => {
    const en = language === "en", keyboard = theme === "light";
    const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(
      t, "workspace-execution-demo.ts", "0", ...en ? ["lost-response"] : []);
    const select = keyboard ? enter : click;
    await navigate(url + "?view=work&project=off-engine&lang=" + language + "&theme=" + theme);
    await wait('#app[data-view="work"]');
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await select('li[data-key$="/issue/42"] .work-row');
    await wait("#work-detail[open] .item-card");
    if (await evaluate('document.querySelector("#work-detail").lang') !== language)
      await select('#work-detail button[data-action="temporary-language"]');
    if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
      await select('#work-detail button[data-action="temporary-theme"]');
    await wait('#work-detail[lang="' + language + '"][data-theme="' + theme + '"] .item-card');
    const bookmark = await evaluate("location.href");
    await select(".item-card .sec-toggle");
    await wait('.sec-execution [data-status="queued"] .execution-stop');
    const details = () => evaluate('document.querySelector(".sec-execution").innerText');
    const reference = await evaluate('document.querySelector(".sec-execution code").innerText');
    assert.ok(reference);
    assert.match(await details(), en ? /Queued/ : /In der Warteschlange/);
    assert.match(await details(), en ? /Last confirmed effect/ : /Letzte bestätigte Wirkung/);
    assert.match(await details(), en ? /Model call · Observed/ : /Modellaufruf · Beobachtet/);
    assert.match(await details(), en ? /Next step/ : /Nächster Schritt/);
    await select(".execution-stop");
    await wait(".execution-confirm:focus");
    assert.match(await details(), en ? /Work already in flight may still finish/ : /Bereits laufende Aktionen/);
    if (keyboard) await key("Escape");
    else await click(".execution-cancel");
    await wait('.sec-execution [data-status="queued"] .execution-stop:focus');
    await select(".execution-stop");
    await select(".execution-confirm");
    await wait('.sec-execution [data-status="stopped"] .execution-status:focus');
    assert.match(await details(), en ? /Stopped/ : /Gestoppt/);
    assert.match(await details(), en ? /Model call · Observed/ : /Modellaufruf · Beobachtet/);
    assert.equal(await evaluate('document.querySelector(".sec-execution code").innerText'), reference);
    assert.equal(await evaluate('document.querySelectorAll(".sec-execution button").length'), 0);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-execution, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    assert.equal(await evaluate("location.href"), bookmark);
    assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state)"), /session-42|OFF_CUSTOMER_SENTINEL/);
    await key("Escape");
    await wait('#work-detail[open] .sec-toggle:focus');
  });
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#183 verify action receipts at 200% text size (" + language + ", " + theme + ")", options, async t => {
    const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(t, "workspace-execution-demo.ts", "0");
    const keyboard = theme === "light", select = keyboard ? enter : click, en = language === "en";
    await navigate(url + "?view=work&project=off-engine&lang=" + language + "&theme=" + theme);
    await wait('#app[data-view="work"]');
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await select('li[data-key$="/issue/42"] .work-row');
    await wait("#work-detail[open] .item-card");
    if (await evaluate('document.querySelector("#work-detail").lang') !== language)
      await select('#work-detail button[data-action="temporary-language"]');
    if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
      await select('#work-detail button[data-action="temporary-theme"]');
    await wait('#work-detail[lang="' + language + '"][data-theme="' + theme + '"] .item-card');
    const bookmark = await evaluate("location.href");
    await select(".item-card .sec-toggle");
    const info = () => evaluate('document.querySelector(".sec-history").innerText');
    await wait('.sec-history[data-status="verified"] .history-toggle[aria-expanded="false"]');
    assert.match(await info(), en ? /History verified/ : /Verlauf verifiziert/);
    assert.equal(await evaluate('document.querySelectorAll(".sec-history code").length'), 0);
    await select(".history-toggle");
    await wait(".history-inspect");
    await wait(".history-heading:focus");
    assert.match(await info(), en ? /Dispatch recorded/ : /Versandabsicht erfasst/);
    assert.match(await info(), en ? /Observation confirmed/ : /Beobachtung bestätigt/);
    await select(".history-inspect");
    await wait(".history-back");
    await wait(".history-heading:focus");
    assert.match(await info(), en ? /Redacted receipt/ : /Geschwärzter Beleg/);
    assert.match(await info(), en ? /Policy revision/ : /Richtlinienrevision/);
    assert.match(await info(), en ? /Evidence/ : /Nachweis/);
    assert.doesNotMatch(await info(), /session-42|OFF_CUSTOMER|example-model|owner|road-guide/);
    const digest = await evaluate('document.querySelector(".sec-history code").textContent');
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.ok(await evaluate('Array.from(document.querySelectorAll(".sec-history, .sec-panel")).every(p => p.scrollWidth <= p.clientWidth + 1)'));
    if (keyboard) await key("Escape");
    else await click(".history-back");
    await wait(".history-inspect");
    if (keyboard) await key("Escape");
    else await click(".history-toggle");
    await wait('.history-toggle[aria-expanded="false"]:focus');
    assert.equal(await evaluate('document.querySelectorAll(".history-inspect, .sec-history code").length'), 0);
    assert.doesNotMatch(await evaluate('JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)'), new RegExp(digest));
    assert.equal(await evaluate("location.href"), bookmark);
    await key("Escape");
    await wait('#work-detail[open] .sec-toggle:focus');
  });
}

const roads = 'article[data-project="road-network"]';
const independent = 'article[data-project="independent"]';
const viewing = '#delivery[open][data-state="view"]';

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#193 plan and revisit a delivery at 200% text size (" + language + ", " + theme + ")", options, async t => {
    const release = language === "en", keyboard = theme === "light";
    const { url, navigate, evaluate, wait, click, enter, key, tabTo, choose, insertText } = await walkthrough(
      t, "workspace-delivery-demo.ts", "0", "contributor", release ? "lost-response" : "normal");
    const select = keyboard ? enter : click;
    const fill = async (selector: string, text: string) => {
      await (keyboard ? tabTo : click)(selector);
      await insertText(text);
      assert.equal(await evaluate("document.activeElement.value"), text);
    };
    await navigate(url + "?view=projects&lang=" + language + "&theme=" + theme);
    await wait(independent + " .delivery-new");
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await wait(roads + " .repositories li small");
    const routes = await evaluate(`document.querySelector('${roads} .repositories').innerText`);
    assert.match(routes, release ? /Live assistance · unavailable/ : /Live-Assistenz · nicht verfügbar/);
    assert.match(routes, release ? /Engineering · Legacy/ : /Entwicklung · Legacy/);
    assert.equal(await evaluate(`document.querySelectorAll('${independent} a[data-delivery]').length`), 0);
    assert.match(await evaluate(`document.querySelector('${independent} .deliveries').innerText`),
      release ? /No deliveries planned/ : /Noch keine Lieferungen geplant/);
    if (release) {
      await choose("#offering-filter", "validation");
      await wait(independent + "[hidden]");
    }
    const card = release ? roads : independent;
    const name = release ? "New road service" : "Routencheck";
    const target = release ? "v2.1.0" : "Ein Team kann die Route prüfen.";
    const criterion = release ? "The reviewer verifies the release notes." : "Ein Prüfer bestätigt die Route.";
    await select(card + " .delivery-new");
    await fill("#delivery-name", name);
    await choose("#delivery-kind", release ? "release" : "outcome");
    await fill("#delivery-target", target);
    await choose("#delivery-owner", "demo-owner");
    await fill(".criterion textarea", criterion);
    const human = ".criterion input[type=checkbox]";
    if (keyboard) { await tabTo(human); await key("Space"); }
    else await click(human);
    await wait(human + ":checked");
    await evaluate('window.dispatchEvent(new Event("session-unavailable"))');
    await wait("#delivery:not([open])");
    await evaluate('window.dispatchEvent(new Event("session-validated"))');
    await wait("#delivery[open] " + human + ":checked");
    assert.equal(await evaluate('document.querySelector("#delivery-name").value'), name);
    assert.ok(await evaluate('document.querySelector("#delivery").scrollWidth <= document.querySelector("#delivery").clientWidth + 1'));
    await select("#delivery button[type=submit]");
    if (release) await select('#delivery[data-state="uncertain"] .delivery-retry');
    await wait(viewing + " .delivery-edit");
    await wait(viewing + " .delivery-human");
    const shown = await evaluate('document.querySelector("#delivery").innerText');
    for (const text of [name, target, criterion, "demo-owner"]) assert.ok(shown.includes(text), shown);
    if (release) assert.match(shown, /Already saved[\s\S]+Release evidence is unconfirmed/);
    const bookmark = new URL(await evaluate("location.href"));
    const id = bookmark.searchParams.get("delivery");
    assert.match(id ?? "", /^[0-9a-f-]{36}$/);
    assert.equal(bookmark.searchParams.get("project"), release ? "road-network" : "independent");
    assert.doesNotMatch(await evaluate("location.href + JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"),
      /New road service|Routencheck|demo-owner|v2\.1\.0|Ein Team/);
    const link = card + ':not([hidden]) a[data-delivery="' + id + '"]';
    if (keyboard) await key("Escape");
    else await click(".delivery-close");
    await wait(link);
    if (release) {
      await choose("#offering-filter", "publishing");
      await select(link);
      await wait(viewing);
      assert.equal(new URL(await evaluate("location.href")).searchParams.get("delivery"), id);
      await key("Escape");
      await choose("#offering-filter", "");
      await wait(independent + ":not([hidden])");
    }
    await fill("#project-filter", name);
    await wait((release ? independent : roads) + "[hidden]");
    await wait(link);
    assert.equal(await evaluate(`document.querySelectorAll('${card} a[data-delivery]').length`), release ? 2 : 1);
    await navigate(bookmark.href);
    await wait(viewing + " .delivery-edit");
    assert.ok(await evaluate('document.querySelector("#delivery").innerText.includes(' + JSON.stringify(criterion) + ')'));
  });
}

test("#193 compare a stale draft, rename and reopen an assessed outcome", options, async t => {
  const { url, navigate, evaluate, wait, click, insertText } = await walkthrough(t, "workspace-delivery-demo.ts", "0", "owner");
  await navigate(url + "?view=projects&lang=en");
  await click(roads + " a[data-delivery]");
  await click(viewing + " .delivery-edit");
  await click("#delivery-name");
  await insertText("Draft ");
  // A second editor changes the same name while the dialog is open.
  assert.equal(await evaluate(`(async () => {
    const path = "/workspace/deliveries?revision=" + document.body.dataset.revision;
    const { projects } = await (await fetch(path)).json();
    const { token, deliveries, project } = projects.find(p => p.project === "road-network");
    const route = path + "&project=" + project;
    const { delivery } = await (await fetch(route + "&id=" + deliveries[0].id)).json();
    const { id, kind, owner, target, criteria, revision } = delivery;
    return (await fetch(route, {
      method:"POST", headers:{ "content-type":"application/json", "x-csrf-token":token },
      body:JSON.stringify({ requestId:crypto.randomUUID(), id, kind, owner, target, criteria,
        name:"Other editor", base:revision, reopen:false })
    })).status;
  })()`), 200);
  await click("#delivery button[type=submit]");
  await wait("#delivery .delivery-conflict");
  assert.match(await evaluate('document.querySelector("#delivery").innerText'), /Other editor/);
  await click(".delivery-rebase");
  assert.match(await evaluate('document.querySelector("#delivery-name").value'), /Draft/);
  await click("#delivery button[type=submit]");
  await click(viewing + " .delivery-reopen");
  await wait(viewing + ":not(:has(.delivery-reopen))");
  await click("details.delivery-history summary");
  const history = await evaluate('document.querySelector("details.delivery-history").innerText');
  for (const term of ["Road review pilot", "Other editor", "Draft", "demo-owner"]) assert.ok(history.includes(term), history);
});

test("#193 an auditor recovers from a missing list without edit controls", options, async t => {
  const { url, navigate, evaluate, click, wait } = await walkthrough(t, "workspace-delivery-demo.ts", "0", "auditor", "unavailable");
  await navigate(url + "?view=projects");
  await click(roads + " .deliveries button");
  await click(roads + " a[data-delivery]");
  await wait(viewing);
  assert.match(await evaluate('document.querySelector("#delivery").innerText'), /Road review pilot/);
  assert.equal(await evaluate('document.querySelectorAll(".delivery-new, .delivery-edit, .delivery-reopen").length'), 0);
});

test("#193 a detail delayed across grant revocation cannot restore the selection", options, async t => {
  const { url, navigate, evaluate, wait, clickAndWaitForLoad } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "contributor", "revoke");
  await navigate(url + "?view=projects");
  // The demo publishes the narrowed map while the old detail is in flight.
  // A fresh session check must invalidate it and return to the remaining scope.
  await clickAndWaitForLoad(roads + " a[data-delivery]");
  await wait(independent + " .delivery-new");
  assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state) + location.href"),
    /road-network|Road review pilot|reviewer confirms|delivery=/);
});

const planLinks = "#delivery details.contributions";
const linked = planLinks + " .contribution-links";
const r7 = ' li[data-repo="off-demo/r"][data-number="7"]';
const s7 = ' li[data-repo="off-demo/s"][data-number="7"]';

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#194 link two #7s, recover a lost reply and undo one link at 200% (" + language + ", " + theme + ")", options, async t => {
    const { url, navigate, evaluate, wait, click, enter, tabTo, insertText } = await walkthrough(
      t, "workspace-delivery-demo.ts", "0", "contributor", "lost-link");
    const keyboard = theme === "light", select = keyboard ? enter : click;
    const search = "form.contribution-search button[type=submit]:enabled";
    const results = "#delivery .contribution-results";
    const count = () => evaluate('document.querySelector("#delivery .contribution-count").textContent');
    await navigate(url + "?view=projects&lang=" + language + "&theme=" + theme);
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await select(roads + " a[data-delivery]");
    await select(planLinks + " > summary");
    await wait("#contribution-query:enabled");
    assert.equal(await count(), "0");
    await (keyboard ? tabTo : click)("#contribution-query");
    await insertText("7");
    await select(search);
    await wait(results + s7);
    assert.doesNotMatch(await evaluate('document.querySelector(".contribution-results").innerText'), /Validate geometry/);
    await select(results + r7 + " .contribution-link");
    await select("#delivery .contribution-retry");
    await wait(linked + r7);
    assert.equal(await count(), "1");
    assert.match(await evaluate('document.querySelector("#delivery .contribution-status").innerText'),
      language === "en" ? /Already saved/ : /Bereits gespeichert/);
    await select(search);
    await select(results + s7 + " .contribution-link");
    await wait(linked + s7);
    assert.equal(await count(), "2");
    const before = await evaluate('document.querySelector("#delivery .contribution-links").innerText');
    assert.match(before, /Publish roads/);
    assert.match(before, /Review topology/);
    assert.match(before, language === "en" ? /Closed/ : /Geschlossen/);
    assert.ok(await evaluate('document.querySelector("#delivery").scrollWidth <= document.querySelector("#delivery").clientWidth + 1'));
    await select(linked + r7 + " .contribution-unlink");
    await wait(linked + ":not(:has(" + r7 + "))" + s7);
    assert.equal(await count(), "1");
    await select(planLinks + " .contribution-history > summary");
    await wait(planLinks + " .contribution-history[open] li");
    assert.equal(await evaluate('document.querySelectorAll("#delivery .contribution-history li").length'), 3);
    assert.match(await evaluate('document.querySelector("#delivery .contribution-history").innerText'), /demo-contributor/);
    assert.doesNotMatch(await evaluate("location.href + JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"),
      /Review topology|Publish roads|Validate geometry|demo-contributor|off-demo/);
  });
}

test("#194 read-only links return to the selected closed issue across project and item views", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad, back, insertText } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "auditor", "links");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(planLinks + " > summary");
  await wait(linked + s7);
  assert.equal(await evaluate('document.querySelectorAll(".contribution-unlink, .contribution-link").length'), 0);
  const id = new URL(await evaluate("location.href")).searchParams.get("delivery");
  await clickAndWaitForLoad(linked + s7 + " a");
  const reverse = "#work-detail .contribution-links li a";
  await wait(reverse);
  const bookmark = await evaluate("location.href");
  assert.ok(new URL(bookmark).searchParams.has("item"));
  assert.match(await evaluate('document.querySelector("#work-detail .item-facts").innerText'), /Closed/);
  assert.match(await evaluate('document.querySelector("#work-detail .contribution-links").innerText'), /Road service release/);
  await clickAndWaitForLoad(reverse);
  await wait(linked + s7);
  assert.equal(new URL(await evaluate("location.href")).searchParams.get("delivery"), id);
  await click("#contribution-query");
  await insertText(bookmark);
  await click("form.contribution-search button[type=submit]");
  await wait(".contribution-results" + s7);
  const renewed = await evaluate('document.querySelector(".contribution-results a").href');
  assert.notEqual(new URL(renewed).searchParams.get("item"), new URL(bookmark).searchParams.get("item"));
  assert.equal(await evaluate('document.querySelectorAll(".contribution-link").length'), 0);
  await back();
  await wait(reverse);
  assert.equal(await evaluate("location.href"), bookmark);
  assert.match(await evaluate('document.querySelector("#item-title").innerText'), /Review topology/);
});

test("#194 an auditor grant on the shared repository restricts only that association", options, async t => {
  const { url, navigate, evaluate, wait, click } = await walkthrough(t, "workspace-delivery-demo.ts", "0", "mixed", "links");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(planLinks + " > summary");
  await wait(linked + s7);
  await wait(linked + r7 + " .contribution-unlink");
  assert.equal(await evaluate("document.querySelector(" + JSON.stringify(linked + s7 + " .contribution-unlink") + ") === null"), true);
});

test("#194 shared revocation suppresses an in-flight response and removes the stale count", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "contributor", "revoke-shared");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await clickAndWaitForLoad(planLinks + " > summary");
  await click(roads + " a[data-delivery]");
  await click(planLinks + " > summary");
  await wait(linked + r7);
  assert.equal(await evaluate('document.querySelector("#delivery .contribution-count").textContent'), "1");
  assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state) + location.href"),
    /Review topology|off-demo\/s|shared-pilot/);
});

const specList = planLinks + " .contribution-spec-links";
const specResults = planLinks + " .contribution-spec-results";
const specR1 = ' li[data-repo="off-demo/r"][data-revision="v1"]';
const specR2 = ' li[data-repo="off-demo/r"][data-revision="v2"]';
const specS1 = ' li[data-repo="off-demo/s"][data-revision="v1"]';

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#195 link two specification revisions and keep the independent issue at 200% (" + language + ", " + theme + ")", options, async t => {
    const { url, navigate, evaluate, wait, click, enter } = await walkthrough(
      t, "workspace-delivery-demo.ts", "0", "contributor", "handover");
    const select = theme === "light" ? enter : click;
    const search = "form.contribution-search button[type=submit]:enabled";
    const count = () => evaluate('document.querySelector("#delivery .contribution-count").textContent');
    const label = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
    await navigate(url + "?view=projects&lang=" + language + "&theme=" + theme);
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await select(roads + " a[data-delivery]");
    await select(planLinks + " > summary");
    await select(search);
    await select(specResults + specR1 + " .contribution-link");
    await wait(specList + specR1 + " .contribution-issue");
    assert.match(await label(specList + specR1), /off-demo\/r#7/);
    assert.match(await label(linked + r7 + " .contribution-via"), language === "en" ? /Via specification.*v1/ : /Über Spezifikation.*v1/);
    assert.equal(await count(), "1");
    await select(search);
    await select(planLinks + " .contribution-results" + r7 + " .contribution-link");
    await wait(linked + r7 + " .contribution-unlink");
    assert.equal(await count(), "1");
    await select(search);
    await select(specResults + specR2 + " .contribution-link");
    await wait(specList + specR2 + " .contribution-unconfirmed");
    assert.match(await label(specList + specR2), language === "en" ? /No confirmed handover/ : /Keine bestätigte Übergabe/);
    assert.doesNotMatch(await label(specList + specR2), /#7|#4/);
    assert.equal(await count(), "2");
    assert.ok(await evaluate('document.querySelector("#delivery").scrollWidth <= document.querySelector("#delivery").clientWidth + 1'));
    await select(specList + specR1 + " .contribution-unlink");
    await wait(specList + ":not(:has(" + specR1 + "))" + specR2);
    await wait(linked + r7 + " .contribution-unlink");
    assert.doesNotMatch(await label(linked + r7), /Road check/);
    assert.equal(await count(), "2");
    assert.doesNotMatch(await evaluate("document.body.innerHTML + location.href + JSON.stringify(history.state)"),
      /OFF_HANDOVER_SENTINEL|HANDOVER-101|HANDOVER-102|features\/PROJ-/);
  });
}

test("#195 follow a submitted revision to a closed issue and back without edit controls", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "auditor", "handover");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(planLinks + " > summary");
  await wait(specList + specS1 + " .contribution-issue");
  assert.equal(await evaluate('document.querySelector("#delivery .contribution-count").textContent'), "2");
  assert.equal(await evaluate('document.querySelectorAll(".contribution-unlink, .contribution-link").length'), 0);
  const plan = await evaluate("location.href");
  await clickAndWaitForLoad(specList + specS1 + " .contribution-issue");
  await wait("#work-detail .contribution-links .contribution-via");
  assert.match(await evaluate('document.querySelector("#item-title").innerText'), /Review topology/);
  const reverse = await evaluate('document.querySelector("#work-detail .contribution-links").innerText');
  assert.match(reverse, /Topology check.*v1/);
  assert.doesNotMatch(reverse, /Road check|v2/);
  await clickAndWaitForLoad("#work-detail .contribution-links li a");
  await wait(specList + specS1 + " .contribution-issue");
  assert.equal(await evaluate("location.href"), plan);
});

test("#195 losing shared access during resolution clears the specification and its issue", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "contributor", "revoke-handover");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await clickAndWaitForLoad(planLinks + " > summary");
  await click(roads + " a[data-delivery]");
  await click(planLinks + " > summary");
  await wait(specList + specR1 + " .contribution-issue");
  assert.equal(await evaluate('document.querySelector("#delivery .contribution-count").textContent'), "1");
  assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state) + location.href"),
    /Topology check|Review topology|off-demo\/s|shared-pilot/);
});

const sessionPanel = "#delivery details.delivery-sessions";
const openSessions = sessionPanel + " > summary";
const sessionR = sessionPanel + ' .session-item[data-repo="off-demo/r"][data-number="7"]';
const sessionS = sessionPanel + ' .session-item[data-repo="off-demo/s"][data-number="7"]';
const retryRow = sessionS + " .session-row:has(.session-parent)";
const earlierRow = sessionS + " .session-row:not(:has(.session-parent))";

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#196 inspect Resume and Retry in a delivery at 200% (" + language + ", " + theme + ")", options, async t => {
    const { url, navigate, evaluate, wait, click, enter } = await walkthrough(
      t, "workspace-delivery-demo.ts", "0", "contributor", "sessions");
    const select = theme === "light" ? enter : click;
    const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").textContent");
    const reads = () => evaluate('performance.getEntriesByType("resource").filter(e => new URL(e.name).pathname === "/workspace/delivery-sessions").length');
    await navigate(url + "?view=projects&lang=" + language + "&theme=" + theme);
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await select(roads + " a[data-delivery]");
    await wait(openSessions);
    assert.equal(await reads(), 0);
    await select(openSessions);
    await wait(sessionS + " .session-parent");
    assert.equal(await reads(), 1);
    assert.equal(await text(".session-totals"), language === "en" ? "3 sessions · 4 attempts" : "3 Sitzungen · 4 Versuche");
    assert.equal(await evaluate('document.querySelectorAll(".session-item").length'), 2);
    assert.equal(await evaluate('document.querySelectorAll(".session-row").length'), 3);
    assert.equal(await evaluate('document.querySelectorAll(".session-attempts, .session-issue").length'), 0);
    assert.doesNotMatch(await text(sessionPanel), /Validate geometry|#4\b/);
    assert.match(await text(sessionR + " .session-select"), /Build/);
    assert.match(await text(sessionS + " .session-select"), language === "en" ? /Check/ : /Prüfung/);
    await select(sessionR + " .session-select");
    await wait(sessionR + " .session-attempts li:nth-child(2)");
    assert.equal(await reads(), 2);
    assert.match(await text(sessionR + " .session-attempts li"), language === "en" ? /Interrupted/ : /Unterbrochen/);
    assert.match(await text(sessionR + " .session-attempts li:nth-child(2)"), language === "en" ? /Resume.*Completed/ : /Resume.*Abgeschlossen/);
    assert.ok(await evaluate('document.querySelector("#delivery").scrollWidth <= document.querySelector("#delivery").clientWidth + 1'));
    await select(retryRow + " .session-select");
    await wait(retryRow + " .session-attempts li");
    assert.equal(await evaluate('document.querySelectorAll(".session-attempts li").length'), 1);
    assert.match(await text(retryRow + " .session-parent"), language === "en" ? /Retry of session/ : /Retry von Sitzung/);
    await select(retryRow + " .session-parent");
    await wait(earlierRow + ' .session-select[aria-expanded="true"]:focus');
    assert.match(await text(earlierRow + " .session-attempts li"), language === "en" ? /Failed/ : /Fehlgeschlagen/);
    assert.doesNotMatch(await evaluate("document.body.innerHTML + location.href + JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"),
      /OFF_PRIVATE_|session\.json|attempt\.json|\/api\/sessions|\/api\/session-export/);
  });
}

test("#196 open a closed contribution and return to the same selected session as an auditor", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad, back } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "auditor", "sessions");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(openSessions);
  await click(retryRow + " .session-select");
  await wait(retryRow + " .session-issue");
  const selection = await evaluate("location.href");
  assert.match(new URL(selection).hash, /^#sessions=[0-9a-f]{64}$/);
  assert.doesNotMatch(await evaluate("JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"),
    /Topology|Publish roads|OFF_PRIVATE_|off-demo/);
  await clickAndWaitForLoad(retryRow + " .session-issue");
  await wait("#work-detail .contribution-links .contribution-via");
  assert.match(await evaluate('document.querySelector("#item-title").innerText'), /Review topology/);
  await back();
  await wait(retryRow + " .session-issue");
  assert.equal(await evaluate("location.href"), selection);
  assert.equal(await evaluate('document.querySelectorAll(".session-attempts li").length'), 1);
});

test("#196 shared grant loss in flight removes the selection, attempts, issue and counts", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "contributor", "revoke-sessions");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(openSessions);
  await clickAndWaitForLoad(retryRow + " .session-select");
  await click(roads + " a[data-delivery]");
  await click(openSessions);
  await wait(sessionR + " .session-select");
  assert.equal(await evaluate('document.querySelector(".session-totals").textContent'), "1 session · 2 attempts");
  assert.equal(await evaluate('document.querySelectorAll(".session-parent, .session-attempts, .session-issue").length'), 0);
  assert.doesNotMatch(await evaluate("document.body.innerHTML + location.href + JSON.stringify(history.state)"),
    /Review topology|off-demo\/s|shared-pilot|#sessions=/);
});

test("#196 recover an interrupted session lookup without displaying a zero", options, async t => {
  const { url, navigate, evaluate, wait, click } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "auditor", "unavailable-sessions");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(openSessions);
  await wait(sessionPanel + " .session-error");
  assert.equal(await evaluate('document.querySelectorAll(".session-totals, .session-empty").length'), 0);
  await click(sessionPanel + " .session-reload");
  await wait(sessionR + " .session-select");
  assert.equal(await evaluate('document.querySelector(".session-totals").textContent'), "3 sessions · 4 attempts");
});

test("#196 malformed session leaves other history readable with unconfirmed totals", options, async t => {
  const { url, navigate, evaluate, wait, click } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "auditor", "partial-sessions");
  await navigate(url + "?view=projects");
  await click(roads + " a[data-delivery]");
  await click(openSessions);
  await wait(sessionPanel + " .session-partial");
  assert.equal(await evaluate('document.querySelector(".session-totals").textContent'), "Totals unconfirmed");
  await click(sessionR + " .session-select");
  await wait(sessionR + " .session-attempts li:nth-child(2)");
  assert.equal(await evaluate('document.querySelectorAll(".session-parent, .session-empty").length'), 0);
});

const openAssessment = "#delivery details.delivery-assessment > summary";
const completed = '.assessment-overall[data-state="complete"]';
const outstanding = '.assessment-overall[data-state="open"]';
const deliveryLink = (index: number) => roads + " .delivery-list li:nth-child(" + index + ") a[data-delivery]";
const serviceRelease = deliveryLink(1), publishingGoal = deliveryLink(2), trainingGoal = deliveryLink(3);

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#197 separate publication, deployment and acceptance at 200% (" + language + ", " + theme + ")", options, async t => {
    const { url, navigate, evaluate, wait, click, enter, key } = await walkthrough(
      t, "workspace-delivery-demo.ts", "0", "owner", "assessment");
    const select = theme === "light" ? enter : click, en = language === "en";
    const reads = () => evaluate('performance.getEntriesByType("resource").filter(e => new URL(e.name).pathname === "/workspace/delivery-assessment").length');
    await navigate(url + "?view=projects&lang=" + language + "&theme=" + theme);
    assert.equal(await evaluate("document.documentElement.lang"), language);
    assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
    assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
    await select(serviceRelease);
    await wait(openAssessment);
    assert.equal(await reads(), 0);
    await select(openAssessment);
    await wait(completed);
    assert.equal(await reads(), 1);
    assert.equal(await evaluate('document.querySelector(".assessment-synthetic").textContent'),
      en ? "Synthetic evidence" : "Synthetische Nachweise");
    assert.equal(await evaluate('document.querySelector(".assessment-overall").textContent'), en ? "Completed" : "Abgeschlossen");
    await wait('.assessment-release[data-state="confirmed"]');
    await wait('.assessment-deployment[data-state="confirmed"]');
    await wait(".assessment-item");
    assert.equal(await evaluate('document.querySelectorAll(".assessment-facts dt").length'), 4);
    assert.ok(await evaluate('document.querySelector("#delivery").scrollWidth <= document.querySelector("#delivery").clientWidth + 1'));
    await key("Escape");

    await select(publishingGoal);
    await select(openAssessment);
    await wait(outstanding);
    await wait('.assessment-release[data-state="confirmed"]');
    await wait('.assessment-criterion[data-state="pending"] .assessment-accept');
    await select(".assessment-accept");
    await wait(completed);
    await wait('.assessment-criterion[data-state="confirmed"] h3:focus');
    await wait('.assessment-outcome[data-state="confirmed"]');
    await evaluate('document.querySelector("#delivery").style.width = "340px"');
    assert.ok(await evaluate('document.querySelector("#delivery").scrollWidth <= document.querySelector("#delivery").clientWidth + 1'));
    await select(".assessment-withdraw");
    await wait(outstanding);
    await wait('.assessment-criterion[data-state="pending"] h3:focus');
    assert.equal(await evaluate('document.querySelectorAll(".assessment-history li").length'), 2);
    assert.match(await evaluate('document.querySelector(".assessment-history").innerText'), en ? /Withdrawn/ : /Zurückgezogen/);
    assert.doesNotMatch(await evaluate("location.href + JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)"),
      /demo-owner|off-demo|Publishing exercise|OFF_PRIVATE/);
    await key("Escape");

    await select(trainingGoal);
    await select(openAssessment);
    await wait(completed);
    await wait('.assessment-release[data-state="na"]');
    await wait('.assessment-deployment[data-state="na"]');
    await wait('.assessment-outcome[data-state="confirmed"]');
    assert.equal(await evaluate('document.querySelectorAll(".assessment-accept, .assessment-origin").length'), 0);
  });
}

test("#175 and #197 follow the same release through both offerings, links, sessions and original evidence", options, async t => {
  const { url, navigate, evaluate, wait, choose, click, clickAndWaitForLoad, back } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "auditor", "assessment");
  await navigate(url + "?view=projects");
  await wait(serviceRelease);
  await choose("#offering-filter", "validation");
  await click(serviceRelease);
  const id = new URL(await evaluate("location.href")).searchParams.get("delivery");
  await click(planLinks + " > summary");
  await wait(linked + r7 + " .contribution-via");
  await wait(linked + s7 + " .contribution-via");
  assert.equal(await evaluate('document.querySelector(".contribution-count").textContent'), "2");
  await click(openSessions);
  await wait(sessionS + " .session-parent");
  assert.equal(await evaluate('document.querySelector(".session-totals").textContent'), "3 sessions · 4 attempts");
  assert.doesNotMatch(await evaluate('document.querySelector(".delivery-sessions").innerText'), /Validate geometry|#4\b/);
  await click(".delivery-close");
  await choose("#offering-filter", "publishing");
  assert.equal(await evaluate("document.querySelector(" + JSON.stringify(serviceRelease) + ").dataset.delivery"), id);
  await click(publishingGoal);
  await click(openAssessment);
  await wait(outstanding);
  assert.equal(await evaluate('document.querySelectorAll(".assessment-accept, .assessment-refuse, .assessment-reopen").length'), 0);
  const bookmark = await evaluate("location.href");
  const record = await evaluate('document.querySelector(".assessment-origin").closest("li").dataset.record');
  await clickAndWaitForLoad(".assessment-origin");
  await wait(completed);
  await wait('.assessment-check[data-record]:focus');
  assert.equal(await evaluate("document.activeElement.dataset.record"), record);
  assert.equal(new URL(await evaluate("location.href")).searchParams.get("delivery"), id);
  await back();
  await wait(outstanding);
  assert.equal(await evaluate("location.href"), bookmark);
});

test("#197 a lost decision response reconciles once, then reopen keeps the earlier assessment", options, async t => {
  const { url, navigate, evaluate, wait, click } = await walkthrough(t, "workspace-delivery-demo.ts", "0", "owner", "lost-decision");
  await navigate(url + "?view=projects");
  await click(publishingGoal);
  await click(openAssessment);
  await click(".assessment-accept");
  await wait(".assessment-retry");
  assert.equal(await evaluate('document.querySelectorAll(".assessment-overall").length'), 0);
  await click(".assessment-retry");
  await wait(completed);
  assert.match(await evaluate('document.querySelector(".assessment-status").innerText'), /already recorded/);
  assert.equal(await evaluate('document.querySelectorAll(".assessment-history li").length'), 1);
  await click(".assessment-reopen");
  await wait(".assessment-previous li");
  await wait(outstanding);
  assert.match(await evaluate('document.querySelector(".assessment-previous").innerText'), /Completed/);
  assert.equal(await evaluate('document.querySelectorAll(".assessment-withdraw, .assessment-reopen").length'), 0);
});

test("#197 reload a changed target without applying the earlier decision", options, async t => {
  const { url, navigate, evaluate, wait, click } = await walkthrough(t, "workspace-delivery-demo.ts", "0", "owner", "stale-decision");
  await navigate(url + "?view=projects");
  await click(publishingGoal);
  await click(openAssessment);
  await click(".assessment-accept");
  await click(".assessment-retry");
  await wait(outstanding);
  assert.match(await evaluate('document.querySelector("#delivery").innerText'), /two road networks/);
  assert.equal(await evaluate('document.querySelectorAll(".assessment-accept, .assessment-history li").length'), 0);
});

test("#197 an unavailable assessment can be retried without reporting success", options, async t => {
  const { url, navigate, evaluate, wait, click } = await walkthrough(t, "workspace-delivery-demo.ts", "0", "owner", "unavailable-assessment");
  await navigate(url + "?view=projects");
  await click(serviceRelease);
  await click(openAssessment);
  await wait(".assessment-retry");
  assert.equal(await evaluate('document.querySelectorAll(".assessment-overall, .assessment-reopen").length'), 0);
  await click(".assessment-retry");
  await wait(completed);
});

test("#197 revocation during the response clears protected checks and invalidates the broader result", options, async t => {
  const { url, navigate, evaluate, wait, click, clickAndWaitForLoad } = await walkthrough(
    t, "workspace-delivery-demo.ts", "0", "owner", "revoke-assessment");
  await navigate(url + "?view=projects");
  await click(serviceRelease);
  await clickAndWaitForLoad(openAssessment);
  await click(serviceRelease);
  await click(openAssessment);
  await wait(outstanding);
  assert.equal(await evaluate('document.querySelectorAll(".assessment-reopen, .assessment-history li").length'), 0);
  await click(openSessions);
  await wait(sessionR + " .session-select");
  assert.equal(await evaluate('document.querySelector(".session-totals").textContent'), "1 session · 2 attempts");
  assert.doesNotMatch(await evaluate("document.body.innerHTML + JSON.stringify(history.state) + location.href"),
    /Topology check|off-demo\/s|shared-pilot|OFF_PRIVATE|off-initiator|off-preparer/);
});

const editor = "#workbench-editor";
const documentState = (state: string) => '.workbench-state[data-state="' + state + '"]';
const browserState = "location.href + JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)";
const draftValue = 'document.querySelector("#workbench-editor").value';
const documentDemo = (t: TestContext, scenario = "workbench", role = "contributor") =>
  walkthrough(t, "workspace-delivery-demo.ts", "0", role, scenario);

async function openWorkbench(page: Awaited<ReturnType<typeof documentDemo>>, issue = "r/issue/7",
    language = "en", theme = "light", keyboard = false, project = "road-network") {
  const { url, navigate, evaluate, wait, enter, click } = page;
  const select = keyboard ? enter : click;
  await navigate(url + "?view=work&project=" + project + "&lang=" + language + "&theme=" + theme);
  const row = 'li[data-key="off-demo/' + issue + '"] .work-row';
  await wait(row);
  assert.equal(await evaluate('document.documentElement.style.fontSize = "200%", getComputedStyle(document.documentElement).fontSize'), "32px");
  await select("#work-waiting > summary");
  await select(row);
  await wait("#work-detail[open] .workbench-open");
  if (await evaluate('document.querySelector("#work-detail").lang') !== language)
    await select('#work-detail button[data-action="temporary-language"]');
  if (await evaluate('document.querySelector("#work-detail").dataset.theme') !== theme)
    await select('#work-detail button[data-action="temporary-theme"]');
  await select(".workbench-open");
  await wait('#work-detail.workbench[open][lang="' + language + '"][data-theme="' + theme + '"] ' + editor);
  const bookmark = new URL(await evaluate("location.href"));
  assert.equal(bookmark.hash, "#workbench");
  assert.match(bookmark.searchParams.get("item") ?? "", /^[A-Za-z0-9_-]{40,2048}$/);
  return url + "?item=" + bookmark.searchParams.get("item") + "#workbench";
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#204 write, fold panes, autosave and return to the Workbench at 200% (" + language + ", " + theme + ")", options, async t => {
    const page = await documentDemo(t);
    const { evaluate, wait, click, enter, key, tabTo, insertText, saveShortcut } = page;
    const keyboard = theme === "light", select = keyboard ? enter : click, focus = keyboard ? tabTo : click;
    const link = await openWorkbench(page, "r/issue/7", language, theme, keyboard);
    await wait(documentState("empty"));
    assert.equal(await evaluate(draftValue), "");
    const shown = await evaluate('document.querySelector(".workbench-body").innerText');
    for (const text of ["OFF Road network", "Publish roads", "Markdown", language === "en" ? "Save the document" : "Speichere das Dokument"])
      assert.ok(shown.includes(text), shown);
    assert.equal(await evaluate('document.querySelectorAll(".workbench-assistant :is(button, a, input, textarea)").length'), 0);
    await select(".workbench-context .contributions > summary");
    await wait(".workbench-context .contribution-links a");
    assert.match(await evaluate('document.querySelector(".contribution-links a").innerText'), /Road service release/);
    await select(".workbench-context .sec-toggle");
    await wait(".workbench-context .sec-action summary");
    await key("Escape");
    await wait('.workbench-context .sec-toggle[aria-expanded="false"]');
    assert.equal(await evaluate("location.hash"), "#workbench");
    assert.ok(await evaluate('Array.from(document.querySelectorAll("#work-detail,.workbench-grid")).every(p => p.scrollWidth <= p.clientWidth + 1)'));

    const first = "# OFF_PRIVATE\n\n- [ ] Prüfen <b id=unsafe>roads</b>";
    await focus(editor);
    await insertText(first);
    await wait(documentState("dirty"));
    if (keyboard) await saveShortcut();
    else await click(".workbench-save:enabled");
    await wait(documentState("saved"));
    assert.match(await evaluate('document.querySelector(".workbench-author").textContent'), /demo-contributor/);
    assert.match(await evaluate('document.querySelector(".workbench-pin").textContent'), /2026-11-09/);
    await focus(editor);
    await evaluate('document.activeElement.selectionStart = document.activeElement.value.length');
    await insertText("\n- [x] Finish");
    await evaluate('document.activeElement.setSelectionRange(2, 13)');
    for (const pane of [".workbench-context", ".workbench-assistant"]) {
      await select(pane + " > summary");
      await wait(pane + ":not([open])");
      await select(pane + " > summary");
      await wait(pane + "[open]");
    }
    await wait(documentState("saved"));
    const saved = first + "\n- [x] Finish";
    assert.equal(await evaluate(draftValue), saved);
    assert.equal(await evaluate('((e) => e.value.slice(e.selectionStart,e.selectionEnd))(document.querySelector("#workbench-editor"))'), "OFF_PRIVATE");
    assert.equal(await evaluate('document.querySelectorAll(".workbench-version").length'), 2);
    assert.doesNotMatch(await evaluate(browserState), /OFF_PRIVATE|Finish|Publish roads/);
    await key("Escape");
    await wait("#work-detail[open] .workbench-open");
    await select(".workbench-open");
    await wait(documentState("saved"));
    assert.equal(await evaluate(draftValue), saved);
    assert.equal(await evaluate('document.querySelectorAll("#unsafe").length'), 0);
    await page.navigate(link);
    await wait(documentState("saved"));
    assert.equal(await evaluate(draftValue), saved);
  });
}

test("#204 an unassigned document survives edits in flight and concurrent saves from a new browser", options, async t => {
  const page = await documentDemo(t, "workbench", "owner");
  const { evaluate, wait, click, insertText, saveShortcut } = page;
  const link = await openWorkbench(page, "r/issue/4");
  await wait(documentState("empty"));
  await click(".workbench-context .contributions > summary");
  await wait(".workbench-context .contribution-links:empty");
  // Hold the first real response until another edit has arrived, without a timer race.
  await evaluate(`(() => {
    const send = window.fetch;
    window.fetch = async (url, options) => {
      if (!String(url).startsWith("/workspace/document?") || options?.method !== "POST") return send(url, options);
      window.fetch = send;
      const response = send(url, options);
      await new Promise(resolve => { window.releaseSave = resolve; });
      return response;
    };
  })()`);
  await click(editor);
  await insertText("First draft");
  await saveShortcut();
  await wait(documentState("saving"));
  await insertText(" with more text");
  await evaluate("window.releaseSave()");
  await wait(documentState("saved"));
  const saved = "First draft with more text";
  assert.equal(await evaluate(draftValue), saved);
  assert.equal(await evaluate('document.querySelectorAll(".workbench-version").length'), 2);
  const other = await page.anotherBrowser();
  await other.navigate(link);
  await other.wait(documentState("saved"));
  assert.equal(await other.evaluate(draftValue), saved);
  // At ordinary desktop sizing, all three panes are visible side by side.
  assert.ok(await other.evaluate(`(() => {
    const [left, center, right] = Array.from(document.querySelectorAll(".workbench-grid > *"), e => e.getBoundingClientRect());
    return left.right <= center.left && center.right <= right.left;
  })()`));
  await other.click(".workbench-history > summary");
  await other.click(".workbench-history li:last-child .workbench-version");
  await other.wait(".workbench-previous[readonly]");
  assert.equal(await other.evaluate('document.querySelector(".workbench-previous").value'), "First draft");
  assert.equal(await other.evaluate(draftValue), saved);

  async function replace(p: typeof other, text: string) {
    await p.click(editor);
    await p.evaluate("document.activeElement.select()");
    await p.insertText(text);
    await p.saveShortcut();
  }
  await replace(page, "Updated on first browser");
  await wait(documentState("saved"));
  await replace(other, "Proposed on second browser");
  await other.wait(documentState("conflict"));
  assert.equal(await other.evaluate(draftValue), "Proposed on second browser");
  assert.equal(await other.evaluate('document.querySelector(".workbench-latest").value'), "Updated on first browser");
  await other.click(".workbench-keep");
  await other.wait(documentState("dirty"));
  await other.click(".workbench-save:enabled");
  await other.wait(documentState("saved"));
  await replace(page, "Abandoned edit");
  await wait(documentState("conflict"));
  await click(".workbench-use");
  await wait(documentState("saved"));
  assert.equal(await evaluate(draftValue), "Proposed on second browser");
  assert.equal(await evaluate('document.querySelectorAll(".workbench-version").length'), 4);
});

for (const scenario of ["unavailable-document", "failed-document", "lost-document"]) {
  test("#204 retry a document read or unconfirmed save exactly once (" + scenario + ")", options, async t => {
    const page = await documentDemo(t, scenario);
    const { click, evaluate, wait, insertText, navigate } = page;
    const link = await openWorkbench(page);
    if (scenario === "unavailable-document") {
      await wait(documentState("error"));
      await wait(editor + ":disabled");
      await click(".workbench-retry:not([hidden])");
    }
    await wait(documentState("empty"));
    await click(editor);
    await insertText("Recover this draft");
    await click(".workbench-save:enabled");
    if (scenario !== "unavailable-document") {
      await wait(documentState("error"));
      assert.equal(await evaluate(draftValue), "Recover this draft");
      await click(".workbench-retry:not([hidden])");
    }
    await wait(documentState("saved"));
    await navigate(link);
    await wait(documentState("saved"));
    assert.equal(await evaluate(draftValue), "Recover this draft");
    assert.equal(await evaluate('document.querySelectorAll(".workbench-version").length'), 1);
  });
}

test("#204 a changed source requires review and explicit save to update the pin", options, async t => {
  const page = await documentDemo(t, "stale-document");
  const { click, evaluate, wait, insertText, navigate } = page;
  const link = await openWorkbench(page);
  await wait(documentState("empty"));
  assert.match(await evaluate('document.querySelector(".workbench-pin").textContent'), /2026-11-09/);
  await click(editor);
  await insertText("Review before repinning");
  await click(".workbench-save:enabled");
  await wait(documentState("conflict"));
  assert.match(await evaluate('document.querySelector(".workbench-conflict").innerText'), /2026-11-10/);
  assert.equal(await evaluate(draftValue), "Review before repinning");
  await wait(".workbench-save:disabled");
  await click(".workbench-keep");
  await wait(documentState("dirty"));
  assert.equal(await evaluate('document.querySelectorAll(".workbench-version").length'), 0);
  await click(".workbench-save:enabled");
  await wait(documentState("saved"));
  await navigate(link);
  await wait(documentState("saved"));
  assert.match(await evaluate('document.querySelector(".workbench-pin").textContent'), /2026-11-10/);
  assert.equal(await evaluate(draftValue), "Review before repinning");
});

for (const role of ["auditor", "mixed"]) {
  test("#204 an auditor grant prevents editing the shared issue (" + role + ")", options, async t => {
    const page = await documentDemo(t, "workbench", role);
    if (role === "mixed") {
      await openWorkbench(page);
      await page.wait(documentState("empty"));
      await page.click(editor);
      await page.insertText("Private R#7 text");
      await page.saveShortcut();
      await page.wait(documentState("saved"));
    }
    await openWorkbench(page, "s/issue/7");
    await page.wait(documentState("readonly"));
    await page.wait(editor + "[readonly]");
    await page.wait(".workbench-save[hidden]");
    assert.equal(await page.evaluate(draftValue), "");
    assert.equal(await page.evaluate('document.querySelector(".workbench-body h1").textContent'), "Review topology");
  });
}

test("#204 revoke a shared grant during a save and revisit the old link", options, async t => {
  const page = await documentDemo(t, "revoke-document");
  const { wait, click, clickAndWaitForLoad, insertText, evaluate, navigate } = page;
  const link = await openWorkbench(page, "s/issue/7");
  await wait(documentState("empty"));
  await click(editor);
  await insertText("OFF_PRIVATE shared text");
  await clickAndWaitForLoad(".workbench-save:enabled");
  await wait('li[data-key="off-demo/r/issue/7"]');
  const privateData = /OFF_PRIVATE|Review topology|off-demo\/s|shared-pilot/;
  assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), privateData);
  await navigate(link);
  await wait("#work-detail[open] #item-title");
  assert.match(await evaluate('document.querySelector("#item-title").innerText'), /unavailable/);
  assert.equal(await evaluate('document.querySelectorAll(".workbench-body, #workbench-editor").length'), 0);
  assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), privateData);
});

type WorkbenchPage = Awaited<ReturnType<typeof documentDemo>>;
const contextState = (state: string) => '.context-status[data-state="' + state + '"]';
const pinnedLink = ".context-pins .context-source";
const linkedPlan = ".workbench-context .contribution-links a";

async function inspectSource(page: WorkbenchPage, repo: string, number: number, keyboard = false) {
  const select = keyboard ? page.enter : page.click;
  await select(".context-panel > summary");
  await page.wait(contextState("ready"));
  await select(".context-picker > summary");
  await page.choose(".context-repo", repo);
  await (keyboard ? page.tabTo : page.click)(".context-number");
  await page.insertText(String(number));
  await select(".context-inspect:enabled");
  await page.wait(".context-candidate .context-pin:enabled");
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#205 inspect, pin, compare and remove a source at 200% (" + language + ", " + theme + ")", options, async t => {
    const page = await documentDemo(t, "stale-context");
    const { wait, evaluate, enter, click } = page;
    const keyboard = theme === "light", select = keyboard ? enter : click;
    await openWorkbench(page, "r/issue/7", language, theme, keyboard);
    await wait(documentState("empty"));
    await inspectSource(page, "off-demo/r", 4, keyboard);
    const text = (sel: string) => evaluate("document.querySelector(" + JSON.stringify(sel) + ").textContent");
    assert.match(await text(".context-candidate"), /Validate geometry/);
    await select(".context-pin");
    await wait(pinnedLink);
    assert.match(await text(".context-pinned"), /2026-11-09/);
    await select(".context-refresh");
    await wait(".context-review");
    assert.match(await text(".context-pinned"), /2026-11-09/);
    assert.match(await text(".context-current"), /2026-11-10/);
    await select(".context-review");
    await wait(".context-accept");
    assert.match(await text(".context-pinned"), /2026-11-09/);
    assert.ok(await evaluate('document.querySelector("#work-detail").scrollWidth <= document.querySelector("#work-detail").clientWidth + 1'));
    await select(".context-accept");
    await wait(contextState("saved"));
    assert.match(await text(".context-pinned"), /2026-11-10/);
    await select(".context-remove");
    await wait(".context-ready:not(:has(.context-pins .context-source))");
    assert.doesNotMatch(await evaluate(browserState), /Validate geometry|off-demo|2026-11-10|off-signs-v1/);
  });
}

test("#205 an unconfirmed save prevents leaving the draft for a delivery", options, async t => {
  const page = await documentDemo(t, "failed-document");
  const { click, insertText, wait, evaluate } = page;
  await openWorkbench(page);
  await wait(documentState("empty"));
  await click(".workbench-context .contributions > summary");
  await wait(linkedPlan);
  await click(editor);
  await insertText("Keep this draft");
  await click(linkedPlan);
  await wait(".workbench-stay:not([hidden])");
  await wait(documentState("error"));
  assert.equal(await evaluate(draftValue), "Keep this draft");
  assert.equal(await evaluate("location.hash"), "#workbench");
  await click(".workbench-retry:not([hidden])");
  await wait(documentState("saved"));
});

test("#205 a delayed pin response cannot reveal a revoked shared source", options, async t => {
  const page = await documentDemo(t, "revoke-context");
  const { wait, evaluate, navigate, click } = page;
  const link = await openWorkbench(page);
  await inspectSource(page, "off-demo/s", 7);
  assert.match(await evaluate('document.querySelector(".context-candidate").textContent'), /Review topology/);
  await page.clickAndWaitForLoad(".context-pin");
  await wait('li[data-key="off-demo/r/issue/7"]');
  const privateSource = /Review topology|off-demo\/s|shared-pilot|Topology check/;
  assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), privateSource);
  await navigate(link);
  await click(".context-panel > summary");
  await wait(contextState("ready"));
  assert.equal(await evaluate('document.querySelectorAll(".context-pins .context-source").length'), 0);
  assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), privateSource);
});

test("#205 reopen a decision and question on the same project only after a lost reply", options, async t => {
  const page = await documentDemo(t, "failed-context");
  const { click, insertText, wait, evaluate } = page;
  const bookmark = await openWorkbench(page, "s/issue/7");
  await wait(documentState("empty"));
  await click(".context-panel > summary");
  await click(".context-notes > summary");
  const decision = "Review topology before publication <b id=unsafe>now</b>";
  const question = "Who checks the crossings?";
  await click(".context-decisions");
  await insertText(decision);
  await click(".context-question");
  await insertText(question);
  await click(".workbench-context .contributions > summary");
  await click(linkedPlan);
  await wait(".workbench-stay:not([hidden])");
  assert.equal(await evaluate('document.querySelector(".context-question").value'), question);
  await click(".context-save:enabled");
  await wait(contextState("error"));
  await click(".context-retry");
  await wait(contextState("saved"));
  assert.doesNotMatch(await evaluate(browserState), /before publication|crossings|Topology check/);
  const other = await page.anotherBrowser();
  await other.navigate(bookmark);
  async function readNotes(browser: typeof other, expected: string[]) {
    await browser.click(".context-panel > summary");
    await browser.click(".context-notes > summary");
    assert.deepEqual(await browser.evaluate('[".context-decisions",".context-question"].map(s => document.querySelector(s).value)'), expected);
    assert.equal(await browser.evaluate('document.querySelectorAll("#unsafe").length'), 0);
  }
  await readNotes(other, [decision, question]);
  // The other project has the same repository, issue number and GitHub node.
  await openWorkbench(page, "s/issue/7", "en", "light", false, "shared-pilot");
  assert.match(await evaluate('document.querySelector(".workbench-project").textContent'), /Shared pilot/);
  await readNotes(page, ["", ""]);
  assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), /before publication|crossings|Topology check/);
});

test("#205 return from a source and a delivery to the same saved edit, selection, scroll and task", options, async t => {
  const page = await documentDemo(t, "context");
  const { wait, click, evaluate, clickAndWaitForLoad, back, insertText } = page;
  await openWorkbench(page);
  await wait(documentState("empty"));
  const location = await evaluate("location.href");
  await inspectSource(page, "off-demo/r", 4);
  await click(".context-pin");
  await wait(pinnedLink);
  const draft = "Plan\n" + "Road data\n".repeat(120);
  await click(editor);
  await insertText(draft);
  await wait(documentState("dirty"));
  await evaluate('document.activeElement.setSelectionRange(105, 114, "backward"); document.activeElement.scrollTop = 200');
  async function checkReturn(panel: string) {
    await back();
    await wait(documentState("saved"));
    await wait(panel + "[open] > summary:focus");
    assert.equal(await evaluate("location.href"), location);
    assert.equal(await evaluate(draftValue), draft);
    assert.deepEqual(await evaluate('((e) => [e.selectionStart, e.selectionEnd, e.selectionDirection, e.scrollTop])(document.querySelector("#workbench-editor"))'),
      [105, 114, "backward", 200]);
    assert.doesNotMatch(await evaluate(browserState), /Road data|Publish roads|Road service release|Validate geometry|off-demo|off-signs-v1/);
  }
  await clickAndWaitForLoad(pinnedLink);
  await wait(documentState("empty"));
  assert.equal(await evaluate('document.querySelector("#item-title").textContent'), "Validate geometry");
  await checkReturn(".context-panel");
  await wait(pinnedLink);
  await click(".workbench-context .contributions > summary");
  await wait(linkedPlan);
  assert.match(await evaluate('document.querySelector(".workbench-context .contribution-via").textContent'), /Road check.*v1/);
  await clickAndWaitForLoad(linkedPlan);
  await wait(linked + r7 + " .contribution-unlink"); // Direct and via the confirmed specification.
  await wait(specList + specR1 + " .contribution-issue");
  await click(openSessions);
  await click(sessionR + " .session-select");
  await wait(sessionR + " .session-attempts li:nth-child(2)");
  await checkReturn(".contributions");
});

test("#205 inspect the permitted session, factory result and experiment without disclosing their private records", options, async t => {
  const page = await documentDemo(t, "context");
  const { click, wait, evaluate } = page;
  await openWorkbench(page);
  await wait(documentState("empty"));
  await click(".context-panel > summary");
  for (const kind of ["session", "result", "experiment"]) {
    await click(".context-ready .context-" + kind);
    await wait(".context-detail .context-back");
    if (kind === "experiment")
      assert.match(await evaluate('document.querySelector(".context-detail").textContent'), /Test road signs under low visibility/);
    assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), /OFF_PRIVATE_|OFF_HANDOVER_SENTINEL|off-signs-v1/);
    assert.doesNotMatch(await evaluate(browserState), /Compare road signs|low visibility|off-demo|Publish roads/);
    await click(".context-detail .context-back");
    await wait(contextState("ready"));
  }
});

const excerpt = "Check the roads";
// Select the second occurrence. Applying by substring would change the wrong sentence.
const lead = "Check the roads first.\n\n", tail = " before publication.";
const assistantDraft = lead + excerpt + tail;
const pendingHunk = '.assistant-hunk[data-state="pending"]';
const acceptedHunk = '.assistant-hunk[data-state="accepted"]';
const rejectedHunk = '.assistant-hunk[data-state="rejected"]';
const versionCount = 'document.querySelectorAll(".workbench-version").length';

async function selectParagraph(page: WorkbenchPage, keyboard = false) {
  await page.wait(documentState("empty"));
  await (keyboard ? page.tabTo : page.click)(editor);
  await page.insertText(assistantDraft);
  if (keyboard) await page.saveShortcut();
  else await page.click(".workbench-save:enabled");
  await page.wait(documentState("saved"));
  await page.wait(".assistant-prompt:enabled");
  await (keyboard ? page.tabTo : page.click)(editor);
  await page.evaluate("document.activeElement.setSelectionRange(" + lead.length + "," + (lead.length + excerpt.length) + ")");
}

async function proposeEmphasis(page: WorkbenchPage, keyboard = false) {
  await (keyboard ? page.tabTo : page.click)(".assistant-prompt:enabled");
  await page.insertText("Emphasise the first and last words");
  await (keyboard ? page.enter : page.click)(".assistant-edit:enabled");
  await page.wait(pendingHunk + " .assistant-accept:enabled");
  assert.equal(await page.evaluate(draftValue), assistantDraft);
}

// Use the same focus requirements for both ways of requesting a diff.
function reviewControl(page: WorkbenchPage, keyboard: boolean) {
  return async (selector: string) => {
    if (!keyboard) return page.click(selector);
    await page.tabTo(selector);
    assert.ok(await page.evaluate(`(() => {
      const el = document.activeElement, rect = el.getBoundingClientRect();
      return el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none" &&
        el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })()`), "Visible keyboard focus on " + selector);
    await page.key("Enter");
  };
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#206 ask, review individual changes and undo at 200% (" + language + ", " + theme + ")", options, async t => {
    const page = await documentDemo(t, "assistant");
    const { wait, evaluate, click, tabTo, insertText } = page;
    const keyboard = theme === "light";
    const select = reviewControl(page, keyboard);
    const link = await openWorkbench(page, "r/issue/7", language, theme, keyboard);
    await inspectSource(page, "off-demo/r", 4, keyboard);
    await (keyboard ? page.enter : click)(".context-pin");
    await wait(pinnedLink);
    await selectParagraph(page, keyboard);
    await wait('.run-status[data-state="unsupported"]');
    assert.equal(await evaluate('document.querySelectorAll(".run-start,.run-diff,.run-stop").length'), 0);
    await wait('.assistant-status[role="status"]');
    await wait('label[for="assistant-prompt"]');
    // #226. A local question and independent engineering use different services.
    await wait('.assistant-routes[role="status"] .assistant-assistance');
    assert.match(await evaluate('document.querySelector(".assistant-assistance").textContent'),
      language === "en" ? /Live assistance · unavailable/ : /Live-Assistenz · nicht verfügbar/);
    assert.match(await evaluate('document.querySelector(".assistant-engineering").textContent'), /Legacy/);
    assert.equal(await evaluate('document.querySelector(".assistant-preview").textContent'),
      language === "en" ? "Local preview" : "Lokale Vorschau");
    await (keyboard ? tabTo : click)(".assistant-prompt");
    await insertText("What needs checking? <b id=unsafe>OFF_PRIVATE</b>");
    await select(".assistant-ask:enabled");
    await wait(".assistant-turn .assistant-answer");
    assert.match(await evaluate('document.querySelector(".assistant-answer").textContent'), /Check the roads/);
    const message = await evaluate('document.querySelector(".assistant-turn").innerText');
    assert.match(message, /demo-contributor/);
    assert.match(message, /off-demo\/r#4.*2026-11-09/);
    assert.equal(await evaluate('document.querySelectorAll(".assistant-hunk,#unsafe").length'), 0);
    assert.equal(await evaluate(draftValue), assistantDraft);
    assert.equal(await evaluate(versionCount), 1);

    await proposeEmphasis(page, keyboard);
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".assistant-hunk"), h => ' +
      '[h.querySelector("del.assistant-before").textContent, h.querySelector("ins.assistant-after").textContent])'),
      [["Check", "**Check**"], ["roads", "**roads**"]]);
    assert.ok(await evaluate('["#work-detail",".workbench-grid",".workbench-assistant"].every(s => {' +
      'const p = document.querySelector(s); return p.scrollWidth <= p.clientWidth + 1 })'));
    await select(pendingHunk + " .assistant-accept:enabled");
    await wait(acceptedHunk);
    await wait(pendingHunk + " .assistant-reject:enabled");
    const accepted = lead + "**Check** the roads" + tail;
    assert.equal(await evaluate(draftValue), accepted);
    assert.equal(await evaluate(versionCount), 2);
    await select(pendingHunk + " .assistant-reject:enabled");
    await wait(rejectedHunk);
    assert.equal(await evaluate(draftValue), accepted);
    assert.equal(await evaluate(versionCount), 2);
    assert.doesNotMatch(await evaluate(browserState), /OFF_PRIVATE|Check the roads|Emphasise/);

    const other = await page.anotherBrowser();
    await other.navigate(link);
    await other.wait(acceptedHunk + " .assistant-undo:enabled");
    await other.wait(rejectedHunk);
    assert.equal(await other.evaluate(draftValue), accepted);
    assert.equal(await other.evaluate('document.querySelectorAll(".assistant-turn").length'), 2);
    assert.match(await other.evaluate('document.querySelector(".workbench-assistant").innerText'), /OFF_PRIVATE/);
    assert.equal(await other.evaluate('document.querySelectorAll("#unsafe").length'), 0);
    await other.click(acceptedHunk + " .assistant-undo:enabled");
    await other.wait('.assistant-hunk[data-state="undone"]');
    assert.equal(await other.evaluate(draftValue), assistantDraft);
    assert.equal(await other.evaluate(versionCount), 3);
    await page.navigate(link);
    await wait('.assistant-hunk[data-state="undone"]');
    await wait(rejectedHunk);
    assert.equal(await evaluate(draftValue), assistantDraft);
    assert.equal(await evaluate(versionCount), 3);
  });
}

async function askInWorkbench(page: WorkbenchPage, language: string, theme: string) {
  const { wait, evaluate, insertText } = page;
  const keyboard = language === "de";
  const focus = keyboard ? page.tabTo : page.click;
  const select = reviewControl(page, keyboard);
  const link = await openWorkbench(page, "engine/issue/42", language, theme, keyboard, "off-engine");
  const draft = "Match endpoints. Check connectivity.";
  await wait(documentState("empty"));
  await focus(editor);
  await insertText(draft);
  await page.saveShortcut();
  await wait(documentState("saved"));
  await wait(".assistant-mode:enabled");
  await focus(editor);
  await evaluate("document.activeElement.select()");
  await page.choose(".assistant-mode", "test");
  await (keyboard ? page.enter : page.click)(".assistant-scope summary");
  await wait(".assistant-scope[open] .assistant-sources");
  assert.equal(await evaluate('document.querySelector(".assistant-context").textContent'), draft);
  assert.ok(await evaluate('document.querySelector(".assistant-excluded").textContent.trim()'));

  await focus(".assistant-prompt:enabled");
  await insertText("What is checked?");
  await select(".assistant-ask:enabled");
  return { keyboard, focus, select, link, draft };
}

for (const [language, theme] of [["en", "light"], ["de", "navy"]])
test("#231 ask, inspect a citation and review across browsers at 200% (" + language + ", " + theme + ")", options, async t => {
  const page = await walkthrough(t, "workspace-conversation-demo.ts", "0", "owner");
  const { wait, evaluate, insertText } = page;
  const { keyboard, focus, select, link, draft } = await askInWorkbench(page, language, theme);
  await wait(".assistant-turn .assistant-question", 30000);
  assert.match(await evaluate('document.querySelector(".assistant-source").textContent'), /checks\/endpoints\.md/);
  await (keyboard ? page.enter : page.click)(".assistant-source");
  await wait(".assistant-passage:focus");
  assert.match(await evaluate('document.querySelector(".assistant-passage").textContent'),
    /Each road endpoint must match a neighbouring endpoint within one metre\./);
  await select(".assistant-back");
  await wait(editor + ":focus");
  assert.deepEqual(await evaluate("[document.activeElement.selectionStart, document.activeElement.selectionEnd]"),
    [0, draft.length]);
  await focus(".assistant-decision");
  await insertText("Measure components");
  await select(".assistant-record:enabled");
  await wait(".assistant-turn .assistant-recorded");
  assert.equal(await evaluate(draftValue), draft);
  assert.equal(await evaluate(versionCount), 1);

  await focus(".assistant-prompt:enabled");
  await insertText("Draft two criteria");
  await select(".assistant-edit:enabled");
  await wait(pendingHunk + " .assistant-accept:enabled", 30000);
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".assistant-hunk"), h => ' +
    '[h.querySelector("del").textContent, h.querySelector("ins").textContent])'),
    [["Match endpoints.", "Match endpoints within one metre."], ["Check connectivity.", "Measure connected components."]]);
  assert.equal(await evaluate(draftValue), draft);
  await select(pendingHunk + " .assistant-accept:enabled");
  await wait(acceptedHunk);
  await select(pendingHunk + " .assistant-reject:enabled");
  await wait(rejectedHunk);
  assert.doesNotMatch(await evaluate(browserState), /Match endpoints|Measure components|What is checked/);

  const other = await page.anotherBrowser();
  await other.navigate(link);
  await other.wait(acceptedHunk + " .assistant-undo:enabled");
  await other.wait(rejectedHunk);
  assert.equal(await other.evaluate('document.querySelector(".assistant-turn .assistant-recorded").textContent'),
    "Measure components");
  assert.equal(await other.evaluate(draftValue), "Match endpoints within one metre. Check connectivity.");
  assert.equal(await other.evaluate(versionCount), 2);
  await reviewControl(other, keyboard)(acceptedHunk + " .assistant-undo:enabled");
  await other.wait('.assistant-hunk[data-state="undone"]');
  assert.equal(await other.evaluate(draftValue), draft);
  assert.equal(await other.evaluate(versionCount), 3);
});

for (const [language, theme] of [["en", "light"], ["de", "navy"]])
test("#232 cancel a changed retry and resume the original request at 200% (" + language + ", " + theme + ")", options, async t => {
  const page = await walkthrough(t, "workspace-conversation-demo.ts", "0", "interrupt");
  const { wait, evaluate, tabTo } = page;
  const { keyboard, select, draft } = await askInWorkbench(page, language, theme);
  const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").textContent");
  const confirmed = 'document.querySelectorAll(".assistant-progress .assistant-step[data-state=confirmed]").length';
  await wait('.assistant-progress[data-state="interrupted"] .assistant-checkpoint', 30000);
  assert.equal(await text(".assistant-attempt"), "1");
  assert.equal(await evaluate(confirmed), 2); // Model proposal, then the source read.
  const receipt = await text(".assistant-receipt");
  assert.match(receipt, /^[a-f0-9]{64}$/);
  assert.match(await text(".assistant-last"), language === "de" ? /Quelle lesen/ : /Read source/);
  assert.match(await text(".assistant-resume:enabled"), language === "de" ? /Sitzung fortsetzen/ : /Resume session/);
  await select(".assistant-retrySetup:enabled");
  await wait(".assistant-settings:focus", 30000);
  const task = language === "de" ? "Erkläre die Auswahl mit Quellen." : "Explain the selection with citations.";
  assert.equal(await text(".assistant-handover"), task + "\n\n" + draft);
  await wait(".assistant-newSession:disabled");
  await select(".assistant-transfer:enabled");
  await wait(".assistant-newSession:enabled:focus");
  await wait('.assistant-transfer[aria-pressed="true"]');

  // Return to the model selector from the confirmation button using Shift+Tab.
  await tabTo(".assistant-settings", true);
  const other = await evaluate('Array.from(document.activeElement.options).find(o => o.text.includes("review-model")).value');
  await page.choose(".assistant-settings", other);
  assert.match(await text(".assistant-settingDetails"), /review-model/);
  await wait(".assistant-newSession:disabled");
  assert.equal(await evaluate('document.querySelectorAll(".assistant-recovery [aria-pressed=true]").length'), 0);
  assert.ok(await evaluate('[".assistant-recovery",".workbench-assistant","#work-detail"].every(s => {' +
    'const p = document.querySelector(s); return p.scrollWidth <= p.clientWidth + 1 })'));
  if (keyboard) await page.key("Escape");
  else await page.click(".assistant-retryCancel");
  await wait(".assistant-retrySetup:focus");
  assert.equal(await evaluate('document.querySelectorAll(".assistant-handover,.assistant-newSession").length'), 0);

  if (keyboard) await tabTo(".assistant-resume:enabled", true);
  await select(".assistant-resume:enabled");
  await wait(".assistant-collect:enabled", 30000);
  assert.equal(await text(".assistant-receipt"), receipt);
  assert.equal(await text(".assistant-attempt"), "2");
  assert.equal(await evaluate(confirmed), 3); // Only the final model answer is new.
  assert.doesNotMatch(await text(".assistant-currentSettings"), /review-model/);
  await select(".assistant-collect:enabled");
  await wait(".assistant-turn .assistant-question", 30000);
  assert.equal(await evaluate('document.querySelectorAll(".assistant-turn").length'), 1);
  assert.equal(await evaluate(draftValue), draft);
  assert.equal(await evaluate(versionCount), 1);
  assert.doesNotMatch(await evaluate(browserState), /Match endpoints|What is checked|review-model/);
});

test("#206 an edit in another browser invalidates a pending proposal before acceptance", options, async t => {
  const page = await documentDemo(t, "assistant");
  const link = await openWorkbench(page);
  await selectParagraph(page);
  await proposeEmphasis(page);
  const other = await page.anotherBrowser();
  await other.navigate(link);
  await other.wait(pendingHunk + " .assistant-accept:enabled");
  await other.click(editor);
  await other.evaluate("document.activeElement.select()");
  await other.insertText("Inspect the crossings instead.");
  await other.saveShortcut();
  await other.wait(documentState("saved"));

  await page.click(pendingHunk + " .assistant-accept:enabled");
  await page.wait('.assistant-turn[data-state="stale"]');
  const unavailable = 'document.querySelectorAll(".assistant-before,.assistant-after,.assistant-accept,.assistant-reject").length';
  assert.equal(await page.evaluate(unavailable), 0);
  await page.navigate(link);
  await page.wait('.assistant-turn[data-state="stale"]');
  assert.equal(await page.evaluate(unavailable), 0);
  assert.equal(await page.evaluate(draftValue), "Inspect the crossings instead.");
  assert.equal(await page.evaluate(versionCount), 2);
});

test("#206 retry an unconfirmed acceptance once and cancel only the remaining change", options, async t => {
  const page = await documentDemo(t, "lost-assistant");
  const link = await openWorkbench(page);
  await selectParagraph(page);
  await proposeEmphasis(page);
  await page.click(pendingHunk + " .assistant-accept:enabled");
  await page.wait('.assistant-status[data-state="error"]');
  assert.equal(await page.evaluate(draftValue), assistantDraft);
  await page.click(".assistant-retry:enabled");
  await page.wait(acceptedHunk);
  await page.wait(pendingHunk + " .assistant-accept:enabled");
  assert.equal(await page.evaluate(versionCount), 2);
  await page.click(".assistant-cancel:enabled");
  await page.wait('.assistant-hunk[data-state="cancelled"]');
  await page.navigate(link);
  await page.wait('.assistant-hunk[data-state="cancelled"]');
  await page.wait(acceptedHunk + " .assistant-undo:enabled");
  assert.equal(await page.evaluate('document.querySelectorAll(".assistant-accept,.assistant-reject").length'), 0);
  assert.equal(await page.evaluate(draftValue), lead + "**Check** the roads" + tail);
  assert.equal(await page.evaluate(versionCount), 2);
});

test("#206 revoke a shared grant while the assistant response is in flight", options, async t => {
  const page = await documentDemo(t, "revoke-assistant");
  const link = await openWorkbench(page, "s/issue/7");
  await selectParagraph(page);
  await page.click(".assistant-prompt");
  await page.insertText("OFF_PRIVATE shared question");
  await page.clickAndWaitForLoad(".assistant-ask:enabled");
  await page.wait('li[data-key="off-demo/r/issue/7"]');
  const privateData = /OFF_PRIVATE|Review topology|Check the roads|off-demo\/s|shared-pilot/;
  assert.doesNotMatch(await page.evaluate("document.body.innerHTML + " + browserState), privateData);
  await page.navigate(link);
  await page.wait("#work-detail[open] #item-title");
  assert.equal(await page.evaluate('document.querySelectorAll(".workbench-body,.assistant-turn").length'), 0);
  assert.doesNotMatch(await page.evaluate("document.body.innerHTML + " + browserState), privateData);
});

const runState = (state: string) => '.run-status[data-state="' + state + '"]';
const runSecrets = /session-42|OFF_CUSTOMER_SENTINEL|attempt-1|inspect-guide|prepare-suggestion|read-current-issue|example:access-reviews/;

async function workbenchRun(t: TestContext, mode: string, language = "en", theme = "navy") {
  const page = await walkthrough(t, "workspace-run-demo.ts", "0", mode);
  const keyboard = theme === "light";
  const link = await openWorkbench(page, "engine/issue/42", language, theme, keyboard, "off-engine");
  await selectParagraph(page, keyboard);
  const select = reviewControl(page, keyboard);
  const text = (selector: string) => page.evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
  return { page, link, select, text };
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#207 inspect protected work and accept a proposed change at 200% (" + language + ", " + theme + ")", options, async t => {
    const { page, link, select, text } = await workbenchRun(t, "normal", language, theme);
    const { wait, evaluate } = page;
    await wait(runState("ready"));
    await wait(".run-review");
    await wait(".run-effect");
    await wait(".assistant-routes .assistant-engineering");
    assert.match(await text(".assistant-assistance"), language === "en" ? /test recording only/ : /nur Testaufzeichnung/);
    assert.match(await text(".assistant-engineering"), language === "en" ? /Engineering · held/ : /Entwicklung · gesperrt/);
    assert.match(await text(".run-status"), language === "en" ? /Ready to request/ : /Bereit zur Anforderung/);
    assert.match(await text(".run-recording"), language === "en" ? /simulated operations/ : /simulierte Aktionen/);
    assert.match(await text(".run-review"), language === "en" ? /independent reviewer/ : /unabhängige Person/);
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".run-step"), el => el.dataset.kind)'),
      ["read", "tool", "proposal"]);
    assert.match(await text(".run-plan"), /read-issue/);
    assert.equal(await text(".run-actor"), "owner");
    assert.equal(await text(".run-service"), "recording-assistant");
    assert.equal(await text(".run-destination"), "example-review-space");
    assert.equal(await evaluate('document.querySelectorAll(".run-file,.run-diff,.run-stop").length'), 0);
    await select(".run-start:enabled");
    await wait(runState("confirmed"));
    await wait(".run-file pre");
    assert.match(await text(".run-file"), /guides\/road-network\.md/);
    assert.match(await text(".run-file pre"), /Check connectivity/);
    assert.match(await text(".run-last"), language === "en" ? /Model call/ : /Modellaufruf/);
    assert.ok(await evaluate('[".run-panel",".workbench-assistant","#work-detail"].every(s => {' +
      'const p = document.querySelector(s); return p.scrollWidth <= p.clientWidth + 1 })'));
    assert.equal(await evaluate('document.querySelectorAll(".assistant-hunk").length'), 0);
    assert.equal(await evaluate(draftValue), assistantDraft);
    await select(".run-diff:enabled");
    await wait(pendingHunk + " .assistant-accept:enabled");
    assert.equal(await evaluate(draftValue), assistantDraft);
    assert.equal(await evaluate(versionCount), 1);
    assert.equal(await text(".assistant-before"), "Check");
    await select(pendingHunk + " .assistant-accept:enabled");
    await wait(acceptedHunk);
    assert.equal(await evaluate(draftValue), lead + "**Check** the roads" + tail);
    assert.equal(await evaluate(versionCount), 2);
    assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), runSecrets);
    assert.doesNotMatch(await evaluate(browserState), /Check the roads|road-network\.md/);
    await page.navigate(link);
    await wait(acceptedHunk);
    assert.equal(await evaluate(draftValue), lead + "**Check** the roads" + tail);
    assert.equal(await evaluate('document.querySelectorAll(".assistant-turn").length'), 1);
  });
}

test("#207 a stop requested during a tool call leaves the outstanding effect unknown, even after reload", options, async t => {
  const { page, link, select, text } = await workbenchRun(t, "slow");
  const { wait, evaluate } = page;
  await select(".run-start:enabled");
  await wait(runState("in-flight"));
  await wait(".run-file");
  await wait(".run-last");
  const last = await text(".run-last");
  await select(".run-stop:enabled");
  await wait(".run-confirm:focus");
  await select(".run-cancel");
  await wait(".run-stop:focus");
  await select(".run-stop:enabled");
  await select(".run-confirm");
  await wait(runState("unknown"));
  await wait(".run-requested");
  assert.equal(await text(".run-last"), last);
  await page.navigate(link);
  await wait(runState("unknown"));
  assert.equal(await text(".run-last"), last);
  assert.ok(await text(".run-reason"));
  assert.ok(await text(".run-next"));
  assert.equal(await evaluate('document.querySelectorAll(".run-start,.run-diff,.assistant-turn").length'), 0);
  assert.equal(await evaluate(draftValue), assistantDraft);
  assert.doesNotMatch(await evaluate("document.body.innerHTML + " + browserState), runSecrets);
});

test("#207 reconnect after a lost start response, verify one approved tool effect and inspect its protected history", options, async t => {
  const { page, link, select, text } = await workbenchRun(t, "lost");
  const { wait, evaluate } = page;
  await select(".run-start:enabled");
  await wait(runState("error"));
  assert.equal(await evaluate('document.querySelectorAll(".run-start").length'), 0);
  assert.equal(await evaluate(draftValue), assistantDraft);
  await select(".run-refresh:enabled");
  await wait(runState("confirmed"));
  await wait(".run-last");
  const last = await text(".run-last");
  // Reopen from the work-item link with no copy of the start request.
  // Reading progress must never replay the recorded operations.
  await page.navigate(link);
  await wait(runState("confirmed"));
  assert.equal(await text(".run-last"), last);
  assert.equal(await evaluate(draftValue), assistantDraft);
  await select(".run-history");
  await wait('.sec-history[data-status="verified"] .history-toggle[aria-expanded="false"]');
  await select(".history-toggle");
  await wait(".history-events .history-inspect");
  const history = await evaluate('Array.from(document.querySelectorAll(".history-events strong"), el => el.innerText)');
  for (const kind of ["Approved", "Dispatch recorded", "Observation confirmed"])
    assert.equal(history.filter((event: string) => event === kind + " · Tool read").length, 1, history.join(", "));
  for (const operation of ["Source read", "Model call"])
    assert.equal(history.filter((event: string) => event === "Dispatch recorded · " + operation).length, 1);
  await select('.history-inspect[aria-label$="Approved"]');
  await wait(".history-back");
  assert.match(await text(".sec-history"), /Redacted receipt/);
  assert.match(await text(".sec-history"), /Policy revision/);
  assert.doesNotMatch(await text(".sec-history"), runSecrets);
  const receipt = await text(".sec-history code");
  assert.match(receipt, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(await evaluate(browserState), new RegExp(receipt));
  assert.doesNotMatch(await evaluate(browserState), /Check the roads|road-network\.md/);
});

test("#207 a refused read keeps the saved document editable and withholds the file and proposal", options, async t => {
  const { page, text } = await workbenchRun(t, "denied");
  const { wait, evaluate } = page;
  await wait(runState("blocked"));
  await wait('.run-reason[data-reason="permission"]');
  assert.ok(await text(".run-next"));
  assert.equal(await evaluate('document.querySelectorAll(".run-start,.run-file,.run-diff,.assistant-turn").length'), 0);
  assert.doesNotMatch(await text(".run-panel"), /Check connectivity|OFF_CUSTOMER_SENTINEL/);
  assert.equal(await evaluate(draftValue), assistantDraft);
  await page.click(editor);
  await evaluate("document.activeElement.select()");
  await page.insertText("Inspect the roads manually.");
  await page.saveShortcut();
  await wait(documentState("saved"));
  assert.equal(await evaluate(draftValue), "Inspect the roads manually.");
  assert.equal(await evaluate(versionCount), 2);
});

test("#207 Escape dismisses the stop confirmation, then stopping an unapproved tool request persists", options, async t => {
  const { page, link, select, text } = await workbenchRun(t, "review", "en", "light");
  const { wait, evaluate } = page;
  await select(".run-start:enabled");
  await wait(runState("blocked"));
  await wait('.run-reason[data-reason="approval"]');
  const last = await text(".run-last");
  assert.match(last, /File read/);
  await select(".run-stop:enabled");
  await wait(".run-confirm:focus");
  await page.key("Escape");
  await wait(".run-stop:focus");
  await wait('.run-reason[data-reason="approval"]');
  await select(".run-stop");
  await select(".run-confirm");
  await wait(runState("stopped"));
  await wait('.run-reason[data-reason="cancelled"]');
  assert.equal(await text(".run-last"), last);
  await page.navigate(link);
  await wait(runState("stopped"));
  assert.equal(await text(".run-last"), last);
  assert.equal(await evaluate(draftValue), assistantDraft);
  assert.equal(await evaluate('document.querySelectorAll(".run-start,.run-stop,.run-requested,.run-diff,.assistant-turn").length'), 0);
});

const continuationState = (state: string) => '.continuation-status[data-state="' + state + '"]';
const continuationSecrets = /off-first|off-native-1|OFF_PRIVATE|OFF_CUSTOMER_SENTINEL|read-current-issue|\.jsonl/;

async function continuationDemo(t: TestContext, mode = "normal", language = "en", theme = "navy") {
  const page = await walkthrough(t, "workspace-continuation-demo.ts", "0", mode);
  const keyboard = theme === "light";
  const link = await openWorkbench(page, "engine/issue/42", language, theme, keyboard, "off-engine");
  await selectParagraph(page, keyboard);
  const select = reviewControl(page, keyboard);
  const text = (selector: string) => page.evaluate("document.querySelector(" + JSON.stringify(selector) + ").innerText");
  async function unchanged() {
    assert.equal(await page.evaluate(draftValue), assistantDraft);
    assert.equal(await page.evaluate(versionCount), 1);
    assert.doesNotMatch(await page.evaluate("document.body.innerHTML + " + browserState), continuationSecrets);
    assert.doesNotMatch(await page.evaluate(browserState), /Check the roads|example-model|review-model|Check connectivity|roads\.md/);
  }
  async function history(attempts: number[]) {
    await select(".continuation-history");
    await page.wait(".continuation-session .continuation-attempt");
    assert.deepEqual(await page.evaluate('Array.from(document.querySelectorAll(".continuation-session"), ' +
      'row => row.querySelectorAll(".continuation-attempt").length)'), attempts);
    assert.equal(await page.evaluate('document.querySelectorAll(".continuation-parent").length'), attempts.length - 1);
    await unchanged();
  }
  return { page, link, select, text, unchanged, history };
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#208 inspect the checkpoint, return to the selection and resume at 200% (" + language + ", " + theme + ")", options, async t => {
    const { page, link, select, text, history, unchanged } = await continuationDemo(t, "normal", language, theme);
    const { wait, evaluate } = page;
    await wait(continuationState("ready"));
    await wait('.continuation-checkpoint[data-state="current"]');
    assert.match(await text(".continuation-resume"), language === "en" ? /Resume session/ : /Sitzung fortsetzen/);
    assert.match(await text(".continuation-settings"), /example-model/);
    assert.match(await text(".continuation-statement"), /I inspected the road guide/);
    assert.match(await text(".continuation-outstanding"), /Check road connectivity/);
    assert.doesNotMatch(await text(".continuation-observed"), /I inspected/);
    assert.ok(await evaluate('[".continuation-panel",".workbench-assistant","#work-detail"].every(s => {' +
      'const p = document.querySelector(s); return p.scrollWidth <= p.clientWidth + 1 })'));
    await history([1]);
    await select(".continuation-back");
    await wait(editor + ":focus");
    assert.deepEqual(await evaluate("[document.activeElement.selectionStart, document.activeElement.selectionEnd]"),
      [lead.length, lead.length + excerpt.length]);
    await select(".continuation-resume:enabled");
    await wait(continuationState("resumed"));
    await wait('.continuation-decision[data-action="resume"]');
    await unchanged();
    await page.navigate(link);
    await wait(continuationState("resumed"));
    await history([2]);
  });

  test("#208 a model change starts a linked retry after explicit review at 200% (" + language + ", " + theme + ")", options, async t => {
    const { page, link, select, history, text, unchanged } = await continuationDemo(t, "normal", language, theme);
    const { wait, evaluate } = page;
    const transfer = language === "en";
    const decision = '.continuation-decision[data-action="retry"][data-transfer="' + (transfer ? "yes" : "no") + '"]';
    await wait(continuationState("ready"));
    await select(".continuation-retry:enabled");
    await wait(".continuation-option:focus");
    const other = await evaluate('Array.from(document.querySelector(".continuation-option").options)' +
      '.find(option => option.text.includes("review-model")).value');
    await page.choose(".continuation-option", other);
    await wait(".continuation-preview");
    assert.match(await text(".continuation-choice"), /review-model/);
    assert.match(await text(".continuation-preview"), /Check connectivity at the end of each road segment/);
    assert.match(await text(".continuation-source"), /guides\/road-network\.md/);
    await wait(".continuation-confirm:disabled");
    assert.equal(await evaluate('document.querySelectorAll(".continuation-panel [aria-pressed=true]").length'), 0);
    await unchanged();
    await select(transfer ? ".continuation-transfer" : ".continuation-none");
    await wait(".continuation-confirm:enabled:focus");
    await select(".continuation-confirm");
    await wait(continuationState("retried"));
    await wait(decision);
    assert.match(await text(decision), /review-model/);
    await unchanged();
    await page.navigate(link);
    await wait(continuationState("retried"));
    await wait(decision);
    await history([1, 1]);
    await select(".continuation-parent");
    await wait(".continuation-session:focus");
    assert.match(await text(".continuation-session:focus"), /example-model/);
  });
}

test("#208 a lost resume acknowledgement reconciles one session with two attempts", options, async t => {
  const { page, link, select, history, unchanged } = await continuationDemo(t, "lost");
  await select(".continuation-resume:enabled");
  await page.wait(continuationState("error"));
  assert.equal(await page.evaluate('document.querySelectorAll(".continuation-resume,.continuation-retry").length'), 0);
  await unchanged();
  await select(".continuation-refresh");
  await page.wait(continuationState("resumed"));
  await page.navigate(link);
  await page.wait(continuationState("resumed"));
  await history([2]);
});

for (const [mode, reason] of [["source", "source"], ["corrupt", "checkpoint"], ["denied", "permission"]]) {
  test("#208 a changed prerequisite blocks resume and preserves the working document (" + mode + ")", options, async t => {
    const { page, unchanged } = await continuationDemo(t, mode);
    await page.wait('.continuation-reason[data-reason="' + reason + '"]');
    assert.equal(await page.evaluate('document.querySelectorAll(".continuation-resume:enabled,.continuation-decision").length'), 0);
    if (mode === "corrupt") await page.wait('.continuation-checkpoint[data-state="corrupt"]');
    else {
      assert.equal(await page.evaluate('document.querySelectorAll(".continuation-retry:enabled,.continuation-history").length'), 0);
      assert.doesNotMatch(await page.evaluate('document.querySelector(".continuation-panel").innerText'),
        /Check connectivity|road-network\.md|example-model|I inspected/);
    }
    await unchanged();
    await page.click(editor);
    await page.evaluate("document.activeElement.select()");
    await page.insertText("Continue the OFF review manually.");
    await page.saveShortcut();
    await page.wait(documentState("saved"));
    assert.equal(await page.evaluate(draftValue), "Continue the OFF review manually.");
    assert.equal(await page.evaluate(versionCount), 2);
  });
}

const experimentPanel = ".experiment-panel > summary", alternativeEditor = ".experiment-editor";
const experimentState = (state: string) => '.experiment-status[data-state="' + state + '"]';
const experimentRow = (state: string) => '.experiment-row[data-state="' + state + '"] .experiment-open';
const decisionState = (state: string) => '.experiment-decision[data-state="' + state + '"]';
const alternative = 'OFF_PRIVATE_ALT Check road signs. <i id="experiment-unsafe">Verify visibility</i>';
const privateBranches = /OFF_PRIVATE_ALT|Visibility pilot|Winter road pilot|experiment-unsafe/;
const alternativeValue = 'document.querySelector(".experiment-editor").value';

async function experimentDemo(t: TestContext, mode = "experiments", language = "en", theme = "navy", pin = false) {
  const page = await documentDemo(t, mode);
  const keyboard = theme === "light";
  const issue = mode === "revoke-experiment" ? "s/issue/7" : "r/issue/7";
  const link = await openWorkbench(page, issue, language, theme, keyboard);
  const { evaluate, wait, insertText } = page;
  const select = reviewControl(page, keyboard);
  const focus = keyboard ? page.tabTo : page.click;
  const text = (selector: string) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").textContent");
  if (pin) {
    await inspectSource(page, "off-demo/r", 4);
    await page.click(".context-pin");
    await wait(pinnedLink);
  }
  await selectParagraph(page, keyboard);
  await select(experimentPanel);
  await wait(".experiment-name:enabled");

  async function fork(name = "Visibility pilot") {
    await focus(".experiment-name");
    await insertText(name);
    await select(".experiment-fork:enabled");
    await wait(alternativeEditor + ":focus");
    assert.equal(await evaluate(alternativeValue), assistantDraft);
  }
  async function edit(value = alternative) {
    await focus(alternativeEditor);
    await evaluate("document.activeElement.select()");
    await insertText(value);
    await wait(experimentState("dirty"));
    if (mode === "revoke-experiment") return page.clickAndWaitForLoad(".experiment-save:enabled");
    await select(".experiment-save:enabled");
    await wait(experimentState("saved"));
    assert.equal(await evaluate(alternativeValue), value);
  }
  async function compare(current = assistantDraft) {
    await select(".experiment-compare:enabled");
    await wait(".experiment-alternative");
    assert.equal(await text(".experiment-base"), assistantDraft);
    assert.equal(await text(".experiment-current"), current);
    assert.equal(await text(".experiment-alternative"), alternative);
    assert.equal(await evaluate('document.querySelectorAll("#experiment-unsafe").length'), 0);
    assert.doesNotMatch(await evaluate(browserState), privateBranches);
  }
  async function unchanged() {
    assert.equal(await evaluate(draftValue), assistantDraft);
    assert.equal(await evaluate(versionCount), 1);
    assert.doesNotMatch(await evaluate(browserState), privateBranches);
  }
  return { page, link, select, text, fork, edit, compare, unchanged };
}

for (const language of ["en", "de"]) for (const theme of ["light", "navy"]) {
  test("#209 fork twice, discard independently and review promotion at 200% (" + language + ", " + theme + ")", options, async t => {
    const { page, select, text, fork, edit, compare, unchanged } = await experimentDemo(t, "experiments", language, theme);
    const { wait, evaluate } = page;
    await fork();
    await edit();
    await unchanged();
    await select(".experiment-back");
    await fork("Winter road pilot");
    await select(".experiment-discard");
    await select(".experiment-confirm:enabled");
    await wait(decisionState("discarded"));
    assert.equal(await evaluate('document.querySelectorAll(".experiment-panel ol li").length'), 2);
    await unchanged();
    await select(".experiment-back");
    await wait(experimentRow("discarded"));
    assert.match(await text(experimentRow("discarded")), /Winter road pilot/);
    assert.match(await text(experimentRow("active")), /Visibility pilot/);

    await openWorkbench(page, "r/issue/7", language, theme, theme === "light");
    await wait(documentState("saved"));
    await select(experimentPanel);
    await select(experimentRow("active"));
    await wait(alternativeEditor + ":focus");
    assert.equal(await evaluate(alternativeValue), alternative);
    await compare();
    assert.ok(await evaluate('[".experiment-panel",".workbench-grid","#work-detail"].every(s => {' +
      'const node = document.querySelector(s); return node.scrollWidth <= node.clientWidth + 1 })'));
    await select(".experiment-promote:enabled");
    await wait(".experiment-confirm:enabled");
    await unchanged();
    await select(".experiment-cancel");
    await wait(".experiment-promote:enabled");
    await unchanged();
    await select(".experiment-promote:enabled");
    await select(".experiment-confirm:enabled");
    await wait(decisionState("promoted"));
    await wait(".workbench-history li:nth-child(2)");
    assert.equal(await evaluate(draftValue), alternative);
    assert.equal(await evaluate(versionCount), 2);
    assert.match(await text(".workbench-author"), /demo-contributor/);
    assert.equal(await evaluate('document.querySelectorAll("#experiment-unsafe,.experiment-promote,.experiment-confirm").length'), 0);
    await page.reload();
    await wait(documentState("saved"));
    await select(experimentPanel);
    await wait(experimentRow("discarded"));
    await wait(experimentRow("promoted"));
    assert.equal(await evaluate('document.querySelectorAll(".experiment-row").length'), 2);
    await select(experimentRow("promoted"));
    await wait(decisionState("promoted"));
    assert.equal(await evaluate('document.querySelectorAll(".experiment-panel ol li").length'), 3);
    assert.match(await text(".experiment-panel ol li:last-child"), /@demo-contributor/);
    assert.equal(await evaluate(versionCount), 2);
    assert.equal(await evaluate(draftValue), alternative);
    assert.doesNotMatch(await evaluate(browserState), privateBranches);
  });
}

test("#209 another author sees no private branch and an intervening save requires fresh approval", options, async t => {
  const { page, link, select, text, fork, edit, compare } = await experimentDemo(t);
  await fork();
  await edit();
  await compare();
  await select(".experiment-promote:enabled");
  await page.wait(".experiment-confirm:enabled");
  assert.ok(page.otherUrl);
  const owner = await page.anotherBrowser();
  const ownerLink = link.replace(page.url, page.otherUrl);
  await owner.navigate(ownerLink);
  await owner.wait(documentState("saved"));
  assert.equal(await owner.evaluate(draftValue), assistantDraft);
  assert.equal(await owner.evaluate(versionCount), 1);
  await owner.click(experimentPanel);
  await owner.wait(".experiment-name:enabled");
  await owner.click(".context-panel > summary");
  await owner.wait(contextState("ready"));
  assert.equal(await owner.evaluate('document.querySelectorAll(".experiment-row,.context-experiment").length'), 0);
  assert.doesNotMatch(await owner.evaluate("document.body.innerHTML + " + browserState), privateBranches);

  const current = "Record the owner's findings.";
  // The open context panel can still change the grid's geometry after its
  // data arrives. Require keyboard focus on the working document itself.
  await owner.tabTo(editor);
  await owner.evaluate("document.activeElement.select()");
  await owner.insertText(current);
  await owner.wait(documentState("dirty"));
  assert.equal(await owner.evaluate(draftValue), current);
  await owner.saveShortcut();
  await owner.wait(".workbench-history li:nth-child(2)");
  await select(".experiment-confirm");
  await page.wait(experimentState("conflict"));
  await page.wait(".experiment-replace:enabled");
  await page.wait(".experiment-promote:disabled");
  assert.equal(await text(".experiment-base"), assistantDraft);
  assert.equal(await text(".experiment-current"), current);
  assert.equal(await text(".experiment-alternative"), alternative);
  await owner.reload();
  await owner.wait(documentState("saved"));
  assert.equal(await owner.evaluate(draftValue), current);
  assert.equal(await owner.evaluate(versionCount), 2);
  await select(".experiment-replace");
  await select(".experiment-promote:enabled");
  await select(".experiment-confirm:enabled");
  await page.wait(decisionState("promoted"));
  await owner.reload();
  await owner.wait(documentState("saved"));
  assert.equal(await owner.evaluate(draftValue), alternative);
  assert.equal(await owner.evaluate(versionCount), 3);
  await owner.click(experimentPanel);
  await owner.wait(".experiment-name:enabled");
  assert.equal(await owner.evaluate('document.querySelectorAll(".experiment-row").length'), 0);
  assert.doesNotMatch(await owner.evaluate("document.body.innerHTML + " + browserState), /Visibility pilot/);
});

test("#209 returning from a pinned source restores the active alternative and selection privately", options, async t => {
  const { page, fork, edit, unchanged } = await experimentDemo(t, "experiments", "en", "navy", true);
  await fork();
  const sentence = "Check road signs";
  const second = alternative.length + 1;
  const text = alternative + "\n" + sentence + " again.";
  await edit(text);
  await page.click(alternativeEditor);
  await page.evaluate('document.activeElement.setSelectionRange(' + second + ',' + (second + sentence.length) + ',"backward")');
  await page.clickAndWaitForLoad(pinnedLink);
  await page.wait(documentState("empty"));
  assert.equal(await page.evaluate('document.querySelector("#item-title").textContent'), "Validate geometry");
  assert.doesNotMatch(await page.evaluate("document.body.innerHTML + " + browserState), privateBranches);
  await page.back();
  await page.wait(documentState("saved"));
  await page.wait(".experiment-panel[open] .experiment-editor:focus");
  assert.equal(await page.evaluate(alternativeValue), text);
  assert.deepEqual(await page.evaluate('((e) => [e.selectionStart,e.selectionEnd,e.selectionDirection])(document.activeElement)'),
    [second, second + sentence.length, "backward"]);
  await unchanged();
});

test("#209 a lost promotion reply can be retried without a second document version", options, async t => {
  const { page, link, select, fork, edit, compare } = await experimentDemo(t, "lost-experiment");
  await fork();
  await edit();
  await compare();
  await select(".experiment-promote");
  await select(".experiment-confirm");
  await page.wait(experimentState("error"));
  await select(".experiment-retry:enabled");
  await page.wait(decisionState("promoted"));
  await page.wait(".workbench-history li:nth-child(2)");
  assert.equal(await page.evaluate(versionCount), 2);
  assert.equal(await page.evaluate(draftValue), alternative);
  await page.navigate(link);
  await page.wait(documentState("saved"));
  await select(experimentPanel);
  await page.wait(experimentRow("promoted"));
  assert.equal(await page.evaluate('document.querySelectorAll(".experiment-row").length'), 1);
  assert.equal(await page.evaluate(versionCount), 2);
});

test("#209 withdrawing a shared grant while an experiment edit returns clears all private state", options, async t => {
  const { page, link, fork, edit } = await experimentDemo(t, "revoke-experiment");
  await fork();
  await edit();
  await page.wait('li[data-key="off-demo/r/issue/7"]');
  const denied = /OFF_PRIVATE|Visibility pilot|Check the roads|off-demo\/s|Review topology|shared-pilot/;
  assert.doesNotMatch(await page.evaluate("document.body.innerHTML + " + browserState), denied);
  await page.navigate(link);
  await page.wait("#work-detail[open] #item-title");
  assert.equal(await page.evaluate('document.querySelectorAll(".workbench-body,.experiment-panel").length'), 0);
  assert.doesNotMatch(await page.evaluate("document.body.innerHTML + " + browserState), denied);
});
