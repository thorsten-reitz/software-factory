import assert from "node:assert/strict";
import { test } from "node:test";
import { usageStatement } from "../runner/usage-view-fixture.ts";
import { usageTotals } from "../runner/usage-accounting.ts";
import { USAGE_JS } from "./workspace-usage-view.ts";

class Element extends EventTarget {
  children: Element[] = [];
  dataset: Record<string, string> = {};
  textContent = "";
  value = "";
  open = false;
  tag: string;
  constructor(tag: string) { super(); this.tag = tag; }
  get text(): string { return [this.textContent, ...this.children.map(c => c.text)].join(" "); }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) {
    this.children = nodes;
    if (this.tag === "select") this.value = nodes[0].value;
  }
  checkValidity() { return !!this.value; }
  fire(name: string) { this.dispatchEvent(new Event(name)); }
}

function panel(lang = "en", state: unknown = null) {
  const selector = new Element("select"), month = new Element("input"), form = new Element("form");
  const status = new Element("p"), result = new Element("div"), window = new EventTarget();
  const ids: Record<string, Element> = { scope: selector, month, form, status, result };
  const identity = { login: "owner", revision: "current" };
  const document = { documentElement: { lang }, body: { dataset: { ...identity, history: "bound" } },
    getElementById: (id: string) => ids[id.slice(6)], createElement: (tag: string) => new Element(tag) };
  const calls: { url: string; opts: RequestInit; reply: (response: Response) => void }[] = [];
  const fetch = (url: string, opts: RequestInit) => new Promise<Response>(reply => calls.push({ url, opts, reply }));
  const history = { state, replaceState(value: unknown) { this.state = value; } };
  const guard = { closed: false, restart() { this.closed = true; } };
  new Function("document", "window", "history", "sessionGuard", "fetch", USAGE_JS)(document, window, history, guard, fetch);
  async function answer(body: object, code = 200, call = calls.at(-1)!) {
    call.reply(Response.json({ ...identity, ...body }, { status: code }));
    await new Promise(resolve => setImmediate(resolve));
  }
  const choose = (value: string) => { selector.value = value; selector.fire("change"); };
  const refresh = () => form.fire("submit");
  return { selector, month, choose, refresh, calls, window, guard, history, result, answer, status };
}

for (const lang of ["en", "de"]) test("#305 usage distinguishes evidence, costs, estimates and grants (" + lang + ")", async () => {
  const x = panel(lang);
  assert.equal(x.calls[0].url, "/workspace/usage");
  assert.equal(x.status.dataset.state, "loading");
  await x.answer(usageStatement());
  assert.equal(x.status.dataset.state, "incomplete");
  assert.match(x.result.text, lang === "de" ? /Schätzung · Tarif pilot.v2 EUR 0,012345/ : /Estimate · Tariff pilot.v2 EUR 0\.012345/);
  assert.match(x.result.text, lang === "de" ? /Cache-Lesezugriffe \(Token\) 10/ : /Cache reads \(tokens\) 10/);
  assert.match(x.result.text, lang === "de" ? /Suchen 8/ : /Searches 8/);
  assert.match(x.result.text, lang === "de" ? /Abo.*Außerhalb der API-Kosten/ : /Subscription.*Outside API costs/);
  assert.match(x.result.text, /north, south/);
  assert.doesNotMatch(x.result.text, /EUR 0[.,]00/);
  const sessions = () => x.result.children.filter(child => child.tag === "details");
  assert.equal(sessions().length, 2);
  assert.equal(sessions()[0].children.filter(child => child.tag === "article").length, 2);
  sessions()[0].open = true;
  x.refresh();
  assert.equal(x.result.text, "");
  await x.answer(usageStatement());
  assert.equal(sessions()[0].open, true);
  x.choose("project:catalogue");
  assert.equal(x.calls.at(-1)!.url, "/workspace/usage?scope=project&id=catalogue&month=2026-01");
  assert.equal(x.result.text, "");
  const project = usageStatement({ scope: "project", id: "catalogue", month: "2026-01" });
  // Even a malformed aggregate reply cannot add personal disclosures.
  await x.answer({ ...project, details: usageStatement().details });
  assert.equal(sessions().length, 0);
  assert.doesNotMatch(x.result.text, /example|pilot-1|owner|a{64}/);
  assert.match(x.result.text, lang === "de" ? /Nach Gutschriften USD 0,006/ : /After credits USD 0\.006/);
  assert.doesNotMatch(JSON.stringify(x.history.state), /example|pilot-1|EUR|USD|owner|a{64}/);
  assert.equal(panel(lang, x.history.state).calls[0].url, x.calls.at(-1)!.url);
  assert.equal(panel(lang, { ...x.history.state as object, scope: "other" }).calls[0].url, "/workspace/usage");
  for (const {opts} of x.calls) {
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.method, undefined);
  }
});

test("#305 stale, denied and failed reads remove detail until the selected scope is freshly authorised", async () => {
  const x = panel();
  await x.answer(usageStatement());
  x.refresh();
  const stale = x.calls.at(-1)!;
  x.choose("offering:north");
  const offering = usageStatement({ scope: "offering", id: "north", month: "2026-01" });
  await x.answer(offering);
  await x.answer(usageStatement(), 200, stale);
  assert.doesNotMatch(x.result.text, /example|pilot-1/);
  x.refresh();
  await x.answer({ error: "private" }, 403);
  assert.equal(x.status.dataset.state, "denied");
  assert.equal(x.selector.value, "mine");
  assert.doesNotMatch(x.selector.text + x.status.text, /Catalogue|private|North/);
  x.month.value = "2025-09";
  x.month.fire("input");
  x.refresh();
  assert.equal(x.calls.at(-1)!.url, "/workspace/usage?scope=mine&month=2025-09");
  await x.answer({ error: "private" }, 503);
  assert.equal(x.status.dataset.state, "failed");
  assert.equal(x.result.text, "");
  x.refresh();
  await x.answer(usageStatement());
  assert.equal(x.status.dataset.state, "failed"); // Wrong month
  x.refresh();
  await x.answer({ ...usageStatement(), month:"2025-09", totals: usageTotals([]), details: [], incomplete:false });
  assert.equal(x.status.dataset.state, "empty");
  x.window.dispatchEvent(new Event("session-unavailable"));
  assert.equal(x.result.text, "");
  x.window.dispatchEvent(new Event("session-validated"));
  await x.answer({ ...usageStatement(), month: "2025-09", login: "different" });
  assert.ok(x.guard.closed);
  assert.equal(x.result.text, "");
});

test("#305 unknown measurements do not look free and a confirmed zero remains explicit", async () => {
  const x = panel();
  const mine = usageStatement();
  const rows = [{ ...mine.details![0], units: undefined, charge: undefined }];
  await x.answer({ ...mine, details: rows, totals: usageTotals(rows) });
  assert.match(x.result.text, /Direct cost Unavailable/);
  assert.doesNotMatch(x.result.text, /Input tokens|Output tokens|USD/);
  x.refresh();
  const free = [{ ...rows[0], charge: { kind: "confirmed" as const, currency: "USD", micros: 0 } }];
  await x.answer({ ...mine, details: free, totals: usageTotals(free) });
  assert.match(x.result.text, /Provider charges USD 0\.00/);
});
