// Run with the Linux CI image's installed Chrome. Only this fresh child
// accepts test commands, over inherited stdio. No debug port or user profile.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { TestContext } from "node:test";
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
      input.write(JSON.stringify({ id, sessionId:method.startsWith("Target.") ? undefined : sessionId, method, params }) + "\0");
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
  async function attach(targetId:string) {
    sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    await send("Page.enable");
    await send("Page.bringToFront");
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  }
  await attach((await send("Target.createTarget", { url: "about:blank" })).targetId);
  // The demo only opens a synthetic loopback preview. Stay on the same
  // isolated child pipe and attach exclusively to that newly created page.
  async function withPreview(open:()=>Promise<void>,inspect:()=>Promise<void>) {
    type Target = { targetId:string; type:string; url:string };
    const pages = async ():Promise<Target[]> => (await send("Target.getTargets")).targetInfos;
    const workspace = sessionId, before = new Set((await pages()).map(p => p.targetId));
    await open();
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const page = (await pages()).find(p => !before.has(p.targetId) && p.type === "page" &&
        /^http:\/\/127\.0\.0\.1:\d+\/$/.test(p.url));
      if (page) {
        try {
          await attach(page.targetId);
          await inspect();
        } finally {
          sessionId = workspace;
          await send("Target.closeTarget",{ targetId:page.targetId });
          await send("Page.bringToFront");
        }
        return;
      }
      await new Promise(resolve => setTimeout(resolve,50));
    }
    assert.fail("The loopback preview did not open");
  }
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
  async function clickAndWaitForLoad(selector: string, keyboard = false) {
    const loaded = once(events, "load");
    await (keyboard ? enter : click)(selector);
    await loaded;
  }
  async function back() {
    const { currentIndex, entries } = await send("Page.getNavigationHistory");
    const loaded = once(events, "load");
    await send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    await loaded;
    // Keyboard traversal can leave focus in the browser chrome. Activate
    // the restored tab without selecting a control inside its document.
    await send("Page.bringToFront");
  }
  return { navigate, reload, evaluate, wait, click, enter, key, tabTo, choose, insertText, saveShortcut, clickAndWaitForLoad, back, withPreview };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}

export const options = { skip: process.platform !== "linux" || !chrome, timeout: 90_000 };

function browserPool(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "sf-security-browser-"));
  const children: ChildProcess[] = [];
  t.after(async () => {
    for (const child of children.reverse()) await stop(child);
    rmSync(home, { force: true, recursive: true, maxRetries: 3 });
  });
  return { home, children };
}

// Use the same isolated browser for an in-process loopback server.
export async function localBrowser(t: TestContext) {
  if (options.skip) return;
  const { home, children } = browserPool(t);
  return browser(chrome!, home, children);
}

export async function walkthrough(t: TestContext, source: string, ...args: string[]) {
  const { home, children } = browserPool(t);
  const script = fileURLToPath(new URL("../scripts/" + source, import.meta.url));
  const demo = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, TMPDIR: home } });
  children.push(demo);
  const [line] = await once(demo.stdout, "data");
  const [url, otherUrl] = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/workspace/g) ?? [];
  assert.ok(url);
  const anotherBrowser = () => browser(chrome!, mkdtempSync(join(home, "second-")), children);
  return { url, otherUrl, anotherBrowser, ...await browser(chrome!, home, children) };
}

type BrowserPage = Awaited<ReturnType<typeof browser>>;
export type WorkbenchPage = BrowserPage & { url: string };

export const editor = "#workbench-editor";
export const documentState = (state: string) => '.workbench-state[data-state="' + state + '"]';
export const browserState = "location.href + JSON.stringify(history.state) + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)";
export const draftValue = 'document.querySelector("#workbench-editor").value';

export async function openWorkbench(page: WorkbenchPage, issue = "r/issue/7",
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

export const pendingHunk = '.assistant-hunk[data-state="pending"]';
export const acceptedHunk = '.assistant-hunk[data-state="accepted"]';
export const rejectedHunk = '.assistant-hunk[data-state="rejected"]';
export const versionCount = 'document.querySelectorAll(".workbench-version").length';

// Use the same focus requirements for both ways of requesting a diff.
export function reviewControl(page: BrowserPage, keyboard: boolean) {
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

export async function askInWorkbench(page: WorkbenchPage, language: string, theme: string) {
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

export async function reviewRoadCriteria(page: WorkbenchPage, question: Awaited<ReturnType<typeof askInWorkbench>>) {
  const { wait, evaluate, insertText } = page;
  const { keyboard, focus, select, draft } = question;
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
}
