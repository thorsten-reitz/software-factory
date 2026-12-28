import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { adminSecret } from "../admin/main.ts";
import { notebookFixture } from "../admin/workspace-notebook-fixture.ts";
import { lineChanges } from "../admin/workspace-notebook-diff.ts";
import { tickProposals } from "./context-proposal.ts";
import type { NotebookDocument } from "./context-notebook.ts";
import { watchHost } from "./context-watch-access.ts";
import { tickWatches } from "./context-watch-worker.ts";

function setup(t: TestContext) {
  const f = notebookFixture(t);
  const { cfg, handler } = f, origin = "https://" + cfg.admin!.domain;
  async function session(actor = "owner") {
    const headers = { "x-forwarded-user": actor, origin, "content-type": "application/json" };
    const endpoint = origin + "/workspace/notebook";
    const response = await handler(new Request(endpoint, { headers }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const view = await response.json();
    const request = async (body: object, expected = 200, token = view.token) => {
      const res = await handler(new Request(endpoint, {
        method: "POST", headers: { ...headers, "x-csrf-token": token },
        body: JSON.stringify({ revision: view.revision, ...body }),
      }));
      const data = await res.json();
      assert.equal(res.status, expected, JSON.stringify(data).slice(0,250));
      return data;
    };
    const find = (path: string) => view.graph.documents.find((d: NotebookDocument) => d.reference.path === path)?.reference;
    return { view, request, find };
  }
  return { ...f, session };
}

test("#135 permission-filtered search, two-way links and a follow-up survive reload with no cross-scope disclosure", async t => {
  const { session, blocked, handler } = setup(t);
  const projects = await handler(new Request("https://factory.example.org/workspace?view=projects", {
    headers: { "x-forwarded-user": "owner" },
  }));
  const html = await projects.text();
  for (const offering of ["off", "roads"]) {
    assert.ok(html.includes('href="/workspace?view=context&amp;project=off-engine#offering-' + offering + '"'));
  }
  assert.ok(html.includes("Independent example"));
  const { request, find } = await session();
  const reference = find("decisions/approved.md"), other = find("decisions/draft.md");
  assert.ok(reference && other);
  const hit = (await request({ action: "search", query: "endpoints" })).graph.documents.filter((d: NotebookDocument) => d.match);
  assert.equal(hit.length, 1);
  assert.deepEqual(hit[0].reference, reference);
  const open = { action: "open", reference, other };
  const { left, right } = await request(open);
  assert.equal(left.state, "approved");
  assert.equal(right.state, "draft");
  assert.equal(left.scope, "off");
  assert.equal(left.text.includes("components"), false);
  await request(open, 403, "");
  await request({ ...open, reference: { ...reference, path: "other.md" } }, 404);
  await request({ ...open, actor: "author" }, 400);
  const flag = { ...open, action: "flag", assignee: "partial" };
  await request({ ...flag, other: find("roads.md") }, 404);
  await request(flag);
  await request(flag);
  const partial = await session("partial");
  assert.equal(partial.view.flags.length, 1);
  assert.equal(partial.view.flags[0].assignee, "partial");
  assert.doesNotMatch(JSON.stringify(partial.view), /Isolated requirement|roads\.md|off-demo\/shared/);
  await partial.request({ action: "open", reference: find("roads.md") }, 404);
  await partial.request({ action: "save", reference, version: "0", text: "Edit", reason: "" }, 404);
  assert.equal((await session("author")).view.flags.length, 0);
  blocked.add("off-demo/context");
  await partial.request(open, 404);
  assert.equal((await session("partial")).view.flags.length, 0);
});

test("#135 private corrections are versioned and discardable, changed input invalidates approval", async t => {
  const { session, adapter } = setup(t);
  const { request, find } = await session();
  const reference = find("decisions/approved.md");
  const open = { action: "open", reference };
  const { left, edit } = await request(open);
  const save = { action: "save", reference, version: edit.version,
    text: left.text.replace("internal","restricted") + "\n[Missing](missing.md)\n", reason: "Review scope" };
  await request({ ...save, reason: "token=synthetic-example" }, 400);
  const { version } = (await request(save)).edit;
  assert.equal((await request(save)).edit.version, version);
  await request({ ...save, text: "Conflict" }, 412);
  const { request: reload } = await session();
  assert.equal((await reload(open)).edit.draft.text, save.text);
  const preview = await reload({ action: "preview", reference, version });
  assert.equal(preview.changes.length, 2);
  assert.equal(preview.impact.before, "internal");
  assert.equal(preview.impact.after, "restricted");
  assert.deepEqual(preview.impact.unresolved, ["missing.md"]);
  assert.ok(preview.impact.affected.some((d: NotebookDocument) => d.reference.path === "checks.md"));
  assert.ok(preview.confirmation);
  const confirm = { action: "confirm", reference, version, confirmation: preview.confirmation };
  await request({ ...confirm, confirmation: "" }, 400);
  await request({ ...confirm, confirmation: "fabricated" }, 412);
  const observe = adapter.observe;
  adapter.observe = async () => ({ status: "ok", commit: "b".repeat(40) });
  await request(confirm, 412);
  adapter.observe = observe;
  await request({ action: "discard", reference, version });
  await request(confirm, 412);
  const discarded = await request(open);
  assert.equal(discarded.proposal, undefined);
  assert.equal(discarded.edit.draft, undefined);
  assert.equal(discarded.left.text, left.text);
});

test("#135 one confirmed request, PR status, later canonical observation, explicit refresh and reproducible original", async t => {
  const { cfg, adapter, session, blocked } = setup(t);
  const { request, find } = await session();
  const reference = find("decisions/approved.md");
  const open = { action: "open", reference };
  const { left } = await request(open), text = left.text + "\nCount components.\n";
  const { version } = (await request({ action: "save", reference, version: "0", text, reason: "Measure connectivity" })).edit;
  const { confirmation } = await request({ action: "preview", reference, version });
  const confirm = { action: "confirm", reference, version, confirmation };
  const first = await request(confirm, 202);
  assert.equal(first.proposal.status, "requested");
  assert.deepEqual((await request(confirm, 202)).proposal, first.proposal);
  const secret = adminSecret(cfg);
  let jobs = 0;
  await tickProposals(cfg, adapter, secret, async () => { jobs++; return { status: "created", number: 17 }; });
  assert.equal(jobs, 1);
  const created = await request(open);
  assert.equal(created.proposal.status, "created");
  assert.equal(created.proposal.url, "https://github.com/off-demo/context/pull/17");
  await tickProposals(cfg, adapter, secret, async () => ({ status: "merged", number: 17 }), Date.now() + 301000);
  assert.equal((await request(open)).proposal.status, "merged");
  assert.equal((await session()).find(reference.path).commit, reference.commit);
  const newer = "b".repeat(40);
  const read = adapter.document;
  adapter.document = async (s, target, sha, path) => sha === newer && path === reference.path ? text : read(s,target,sha,path);
  adapter.observe = async () => ({ status: "ok", commit: newer });
  await tickWatches(cfg, watchHost(cfg,adapter), Date.now() + 302000);
  const next = await session();
  const other = next.find(reference.path);
  assert.equal(other.commit, newer);
  assert.deepEqual(next.view.pins, [reference]);
  const diff = await next.request({ ...open, other });
  assert.equal(diff.left.text, left.text);
  assert.equal(diff.right.text, text);
  assert.equal(diff.changes[0].added, "\nCount components.\n");
  await next.request({ action: "preview", reference, version }, 412);
  await next.request({ action: "pin", reference: other });
  assert.deepEqual((await session()).view.pins, [other,reference]);
  blocked.add(left.repo);
  await next.request(open, 404);
  assert.equal((await session()).view.pins.length, 0);
});

test("#135 comparison preserves line endings and bounds large changes", () => {
  assert.deepEqual(lineChanges("", ""), []);
  assert.deepEqual(lineChanges("a\r\nb\nc", "a\nb\nd"), [
    { from: 1, to: 1, removed: "a\r\n", added: "a\n" },
    { from: 3, to: 3, removed: "c", added: "d" },
  ]);
  assert.equal(lineChanges("a\n".repeat(5000), "b\n".repeat(5000)).length, 1);
});
