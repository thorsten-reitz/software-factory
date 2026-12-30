// Run the shipped workspace client with an isolated document and queued HTTP replies.
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { localViewItem } from "../runner/local-view-fixture.ts";
import type { LocalCommand, LocalItem } from "../runner/local-contract.ts";
import { canonicalJSON } from "../runner/security-catalogue.ts";
import { LOCAL_JS } from "./workspace-local-view.ts";

class Element extends EventTarget {
  children: Element[] = [];
  parentElement?: Element;
  dataset: Record<string, string> = {};
  id = ""; value = ""; textContent = ""; download = ""; href = "";
  checked = false; disabled = false;
  get text(): string { return [this.textContent, ...this.children.map(c => c.text)].join(" ").trim(); }
  find(id: string): Element | undefined {
    if (id === this.id) return this;
    for (const child of this.children) {
      const match = child.find(id);
      if (match) return match;
    }
  }
  append(...nodes: Element[]) {
    for (const node of nodes) node.parentElement = this;
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: Element[]) { this.children = []; this.append(...nodes); }
  fire(name: string) { this.dispatchEvent(new Event(name)); }
  click() { if (!this.disabled) this.fire("click"); }
  focus() {}
}

function panel(lang = "en", state: unknown = null) {
  const detail = new Element(), status = new Element(), refresh = new Element(), item = new Element();
  const ids: Record<string, Element> = { detail, status, refresh, item };
  const find = (key: string) => ids[key] ?? detail.find("local-" + key);
  const get = (key: string) => { const node = find(key); assert.ok(node, "Expected " + key); return node; };
  const window = new EventTarget(), files: Element[] = [];
  const identity = { login: "owner", revision: "current" };
  const document = { documentElement: { lang }, body: { dataset: { ...identity, history: "bound" } },
    getElementById: (id: string) => find(id.slice(6)), createElement(tag: string) {
      const node = new Element();
      if (tag === "a") node.addEventListener("click", () => files.push(node));
      return node;
    } };
  const calls: { url: string; opts: RequestInit; reply: (response: Response) => void }[] = [];
  const fetch = (url: string, opts: RequestInit) => new Promise<Response>(reply => calls.push({ url, opts, reply }));
  const history = { state, replaceState(value: unknown) { this.state = value; } };
  const guard = { closed: false, restart() { this.closed = true; } };
  new Function("document", "window", "history", "sessionGuard", "fetch", LOCAL_JS)(document, window, history, guard, fetch);
  const last = () => calls.at(-1)!;
  const command = (): LocalCommand => JSON.parse(String(last().opts.body));
  async function answer(body: object, code = 200, call = last()) {
    call.reply(Response.json({ ...identity, ...body }, { status: code }));
    await new Promise(resolve => setImmediate(resolve));
  }
  const page = (entry: LocalItem, result?: object) => answer({ items: [entry], token: "csrf", result });
  function confirm(key: string, button: string) {
    assert.equal(get(button).disabled, true);
    get(key).checked = true;
    get(key).fire("change");
    assert.equal(get(button).disabled, false);
    get(button).click();
  }
  function change(key: string, value: string) {
    get(key).value = value;
    get(key).fire(key === "reference" || key === "item" ? "change" : "input");
  }
  return { calls, last, command, answer, page, find, get, change, confirm, window, history, guard, files, detail, status, refresh };
}

const offer = localViewItem(), claimed = localViewItem("claimed"), commit = "b".repeat(40), evidence = "c".repeat(64);

for (const lang of ["en", "de"]) test("#306 review the exact brief and destinations before claiming (" + lang + ")", async () => {
  const x = panel(lang);
  assert.equal(x.last().url, "/workspace/local");
  await x.page(offer);
  for (const entry of [...Object.values(offer.brief!).flat(), ...offer.route!.destinations, offer.route!.device,
      offer.route!.runtime, offer.route!.model, offer.route!.provider, offer.route!.deployment, offer.digest!])
    assert.ok(x.detail.text.includes(String(entry)), String(entry));
  assert.match(x.detail.text, lang === "de" ? /persönliches Abo.*Modelldienst.*Zugangsdaten/ : /personal subscription.*model service.*credentials/);
  assert.ok(!x.find("download") && !x.find("return"));
  x.get("claim").click();
  assert.equal(x.calls.length, 1);
  x.confirm("confirm", "claim");
  const { requestId } = x.command();
  assert.deepEqual(x.command(), { action: "claim", id: offer.id, requestId, confirmation: offer.confirmation });
  assert.equal(new Headers(x.last().opts.headers).get("x-csrf-token"), "csrf");
  await x.answer({ requestId }, 202);
  assert.equal(x.last().url, "/workspace/local?requestId=" + requestId);
  await x.page(offer, { requestId, status: "pending" });
  assert.equal(x.status.dataset.state, "pending");
  assert.equal(x.detail.text, "");
  x.refresh.click();
  await x.page(claimed, { requestId, status: "confirmed" });
  assert.equal(x.status.dataset.state, "claimed");
  assert.ok(x.find("download") && x.find("resume") && !x.find("claim"));
  assert.match(x.detail.text, lang === "de" ? /claude interaktiv/ : /claude interactively/);
  x.get("resume").click();
  assert.deepEqual(x.command(), { action: "resume", id: claimed.id, requestId: x.command().requestId,
    confirmation: claimed.confirmation, claim: claimed.claim });
  for (const {opts} of x.calls) {
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.redirect, "manual");
  }
});

test("#306 download requires a fresh read and the exact approved bytes", async () => {
  const content = canonicalJSON(claimed.brief);
  for (const valid of [true, false]) {
    const x = panel();
    await x.page(claimed);
    x.get("download").click();
    assert.equal(x.last().url, "/workspace/local?id=" + claimed.id + "&claim=" + claimed.claim);
    await x.answer({ content: content + (valid ? "" : " "), digest: claimed.digest });
    for (let i = 0; i < 100 && x.files.length === 0 && x.status.dataset.state === "loading"; i++)
      await new Promise(resolve => setTimeout(resolve, 5));
    if (valid) {
      assert.equal(x.files.length, 1);
      assert.equal(x.files[0].download, "local-brief.json");
      assert.equal(await resolveObjectURL(x.files[0].href)!.text(), content);
      await x.page(claimed);
      assert.equal(x.status.dataset.state, "downloaded");
    } else {
      assert.equal(x.files.length, 0);
      assert.equal(x.status.dataset.state, "stale");
    }
  }
});

for (const kind of ["branch", "commit", "pr"]) test("#306 review and reconcile a lost " + kind + " return", async () => {
  const x = panel();
  await x.page(claimed);
  x.change("reference", kind);
  if (kind === "pr") x.change("pr", "123");
  x.change("commit", commit);
  x.change("evidence", "forged-report");
  x.get("review").click();
  assert.ok(!x.find("return"));
  x.change("evidence", evidence);
  x.get("review").click();
  const ref = { branch: "branch:review/roads", commit: "commit:" + commit, pr: "pr:123" }[kind];
  assert.ok(x.get("comparison").text.includes(ref!));
  x.change("commit", "forged-result");
  assert.ok(!x.find("return"));
  x.change("commit", commit);
  x.get("review").click();
  x.confirm("finish", "return");
  const { requestId } = x.command();
  assert.deepEqual(x.command(), { action: "return", id: claimed.id, requestId, confirmation: claimed.confirmation,
    claim: claimed.claim, candidate: { ref, commit, evidence } });
  await x.answer({}, 503);
  assert.equal(x.status.dataset.state, "unknown");
  assert.equal(x.detail.text, "");
  assert.deepEqual(x.history.state, { scope: "bound", local: { id: claimed.id, requestId } });
  const y = panel("en", x.history.state);
  assert.equal(y.last().url, "/workspace/local?requestId=" + requestId);
  await y.page(localViewItem("returned"), { requestId, status: "confirmed" });
  assert.equal(y.status.dataset.state, "returned");
  assert.ok(y.detail.text.includes(commit));
  assert.ok(!y.find("return") && !y.find("download") && !y.find("claim"));
  assert.equal([...x.calls, ...y.calls].filter(c => c.opts.method === "POST").length, 1);
});

test("#306 conflicting return keeps only an editable in-memory draft until access changes", async () => {
  const x = panel();
  await x.page(claimed);
  x.change("commit", commit);
  x.get("review").click();
  x.confirm("finish", "return");
  const { requestId } = x.command();
  await x.answer({ requestId }, 202);
  const current = "d".repeat(40);
  await x.page(claimed, { requestId, status: "denied", reason: "candidate", expected: commit, current });
  assert.match(x.status.textContent, /Compare/);
  assert.match(x.detail.text, /Submitted commit b{40}/);
  assert.ok(x.detail.text.includes(current));
  assert.equal(x.get("commit").value, commit);
  assert.ok(!x.find("return"));
  assert.ok(!JSON.stringify(x.history.state).includes(commit));
  x.refresh.click();
  await x.answer({}, 403);
  assert.equal(x.status.dataset.state, "denied");
  assert.equal(x.detail.text, "");
  x.refresh.click();
  await x.page(claimed);
  assert.equal(x.get("commit").value, "");
});

test("#306 a changed base remains comparable after release is blocked", async () => {
  const x = panel();
  await x.page(claimed);
  x.change("commit", commit);
  x.get("review").click();
  x.confirm("finish", "return");
  const { requestId } = x.command();
  await x.answer({ requestId }, 202);
  await x.page(localViewItem("held"), { requestId, status: "denied", reason: "base",
    expected: claimed.brief!.base, current: "d".repeat(40) });
  assert.match(x.status.textContent, /request a new review/);
  assert.match(x.detail.text, /Expected base a{40} Current revision d{40}/);
  assert.doesNotMatch(x.detail.text, /approved-host|Synthetic roads/);
  assert.ok(!x.find("download") && !x.find("return"));
});

test("#306 status refresh preserves selection and draft but requires reviewing the return again", async () => {
  const x = panel("de");
  const overview = { items: [{ ...localViewItem("held"), id: "other" }, claimed] };
  await x.answer(overview);
  x.change("item", claimed.id);
  x.change("commit", commit);
  x.change("reference", "pr");
  x.change("pr", "23");
  x.get("review").click();
  assert.ok(x.find("return"));
  x.refresh.click();
  await x.answer({}, 503);
  assert.equal(x.status.dataset.state, "failed");
  x.refresh.click();
  await x.answer(overview);
  assert.equal(x.status.dataset.state, "claimed");
  assert.equal(x.get("item").value, claimed.id);
  assert.equal(x.get("commit").value, commit);
  assert.equal(x.get("reference").value, "pr");
  assert.equal(x.get("pr").value, "23");
  assert.ok(!x.find("return"));
});

test("#306 held or revoked items cannot release anything and only an existing claimant can abandon", async () => {
  const x = panel();
  const busy = { ...localViewItem("held"), reason: "busy", id: "other-item" };
  await x.answer({ items: [busy, { ...claimed, state: "revoked" }] });
  assert.match(x.status.textContent, /Another claim/);
  assert.ok(!x.find("abandon") && !x.find("claim"));
  x.change("item", claimed.id);
  assert.equal(x.status.dataset.state, "revoked");
  assert.match(x.detail.text, /cannot recall/);
  assert.doesNotMatch(x.detail.text, /approved-host|Synthetic roads/);
  assert.ok(!x.find("download") && !x.find("resume") && !x.find("review"));
  x.confirm("giveUp", "abandon");
  assert.deepEqual(x.command(), { action: "abandon", id: claimed.id, requestId: x.command().requestId,
    confirmation: claimed.confirmation, claim: claimed.claim });
  await x.answer({}, 409);
  assert.equal(x.status.dataset.state, "stale");
  assert.equal(x.detail.text, "");
  x.refresh.click();
  await x.page({ ...localViewItem("abandoned"),
    history: [{ claim: claimed.claim!, attempts: 2, state: "abandoned", at: Date.UTC(2026, 1, 1) }] });
  assert.match(x.detail.text, /Claim history.*Abandoned.*Attempts 2/);
});

test("#306 private displays vanish on interrupted access and stale replies cannot restore them", async () => {
  const x = panel();
  await x.page(claimed);
  x.refresh.click();
  const old = x.last();
  x.window.dispatchEvent(new Event("session-unavailable"));
  assert.equal(x.detail.text, "");
  x.window.dispatchEvent(new Event("session-validated"));
  await x.answer({ items: [] });
  await x.answer({ items: [claimed] }, 200, old);
  assert.equal(x.status.dataset.state, "empty");
  assert.equal(x.detail.text, "");
  x.refresh.click();
  await x.answer({ items: [claimed], login: "different" });
  assert.ok(x.guard.closed);
  assert.equal(x.detail.text, "");
});
