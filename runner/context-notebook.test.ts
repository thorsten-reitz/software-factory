import assert from "node:assert/strict";
import { test } from "node:test";
import { approved, commit, notebookFixture } from "../admin/workspace-notebook-fixture.ts";
import { notebookImpact, parseNotebookDocument, readNotebook } from "./context-notebook.ts";
import { watchedPassage } from "./context-watch-passage.ts";

test("#135 scoped tree, explicit KR, shared project, search and passage open use the same pinned decision", async t => {
  const { cfg, adapter, secret, browse } = notebookFixture(t);
  const book = await browse("owner", "ENDPOINTS");
  assert.equal(book.partial, false);
  assert.deepEqual(book.scopes.map(s => s.id), ["example", "off", "roads"]);
  assert.deepEqual(book.projects.find(p => p.id === "off-engine")?.offerings, ["off", "roads"]);
  assert.deepEqual(book.projects.find(p => p.id === "unrelated")?.offerings, []);
  const [result] = book.documents.filter(d => d.match);
  const doc = (path: string) => book.documents.find(d => d.reference.path === path)!;
  assert.equal(result.title, "Link–node geometry");
  assert.equal(result.owner, "Jules");
  assert.equal(result.changed, "2026-09-23");
  assert.equal(result.propose, true);
  assert.equal(doc("roads.md").root, "guides");
  assert.equal(doc("roads.md").propose, false);
  assert.deepEqual(doc("okr.md").offerings, ["off"]);
  assert.deepEqual(doc("okr.md").links, [doc("checks.md").key, doc("roads.md").key]);
  assert.deepEqual(result.links, [doc("checks.md").key]);
  assert.deepEqual(doc("checks.md").links, [result.key]);
  assert.equal(result.reference.commit, commit);
  assert.equal((await watchedPassage(cfg, adapter, secret, "owner", result.reference))?.text, approved);
  assert.doesNotMatch(JSON.stringify(book), /Check endpoints|Count components|appId|keyRef|outside/);
});

test("#135 declarations never overwrite approved decisions, impact includes affected links and changed handling", async t => {
  const { browse } = notebookFixture(t);
  const book = await browse();
  const [prior, draft, checks] = book.documents;
  assert.deepEqual(draft.supersedes, [prior.key]);
  assert.equal(draft.state, "draft");
  assert.equal(prior.state, "approved");
  const impact = notebookImpact(book, prior.reference, approved.replace("internal", "public") +
    "[Secret](context:unknown/restricted.md) [Bad](../../checks.md) [No](offering:unavailable)");
  assert.deepEqual(impact, {
    affected: [draft.key, checks.key],
    unresolved: ["context:unknown/restricted.md", "../../checks.md", "offering:unavailable"],
    before: "internal", after: "public", partial: false,
  });
  assert.throws(() => notebookImpact(book, { ...prior.reference, commit: "b".repeat(40) }, approved));
  assert.equal(parseNotebookDocument("---\nstate: draft\nstate: approved\n---\n# State").state, "unknown");
  assert.equal(parseNotebookDocument("~~~\n# Example\n~~~\n# Real").title, "Real");
  const code = "~~~\n[Not a declaration](offering:private)\n~~~\n\x60[a](missing.md)\x60\n![image](map.png)";
  assert.deepEqual(notebookImpact(book, prior.reference, code).unresolved, []);
});

test("#135 shared source requires every project, and cached titles and pins confer no access", async t => {
  const { browse, calls, blocked, cfg, adapter, secret } = notebookFixture(t);
  const limited = await browse("partial", "isolated");
  assert.ok(!limited.documents.some(d => d.match));
  assert.doesNotMatch(JSON.stringify(limited), /Isolated requirement|manuals|roads\.md|off-demo\/shared/);
  assert.ok(!calls.some(c => c.includes("off-demo/shared")));
  assert.deepEqual(limited.projects.map(p => p.id), ["off-engine"]);
  assert.deepEqual(limited.documents.find(d => d.kind === "okr")?.links,
    [limited.documents.find(d => d.kind === "evidence")!.key]);
  const [prior] = (await browse()).documents;
  blocked.add(prior.repo);
  assert.equal(await watchedPassage(cfg, adapter, secret, "owner", prior.reference), undefined);
  const after = await browse();
  assert.ok(after.scopes.some(s => s.id === "off"));
  assert.ok(!after.documents.some(d => d.scope === "off"));
  assert.doesNotMatch(JSON.stringify(after), /Link–node geometry|handbook|Connected roads/);
  assert.deepEqual((await browse("reader")).scopes, []);
});

test("#135 changing membership or withdrawing access mid-search discards all earlier results", async t => {
  const { browse, blocked, adapter, draft, publish } = notebookFixture(t);
  const list = adapter.list!;
  adapter.list = async (...args) => {
    if (args[0].repoId === 7002) blocked.add("off-demo/context");
    return list(...args);
  };
  await assert.rejects(browse(), /Context changed/);
  blocked.clear();
  adapter.list = async (...args) => {
    draft.memberships = draft.memberships.filter(m => m.login !== "owner");
    publish();
    return list(...args);
  };
  await assert.rejects(browse(), /Context changed/);
});

test("#135 list, search and impact budgets return partial coverage and reject unsafe paths", async t => {
  const { files, browse, calls } = notebookFixture(t);
  const pages = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + ".md", "# Document " + i]));
  files.set(7001, { "../outside.md": "denied", "notes.txt": "unsupported", ...pages });
  const book = await browse("reader");
  assert.equal(book.partial, true);
  assert.equal(book.documents.length, 14);
  assert.equal(book.projects.length, 0);
  assert.deepEqual(book.scopes.map(s => s.id), ["off"]);
  assert.ok(calls.every(c => !c.includes("outside") && !c.includes(".txt")));
  await assert.rejects(browse("reader", "a".repeat(129)));
  assert.equal(notebookImpact(book, book.documents[0].reference, "Draft").partial, true);
});

test("#135 old pins are visible only while their binding remains healthy and authorised", async t => {
  const { cfg, adapter, secret, browse, blocked, files } = notebookFixture(t);
  const [prior] = (await browse()).documents;
  files.set(7001, {});
  const bindings = new Set<string>();
  const book = await readNotebook(cfg, adapter, secret, "owner", "", bindings);
  assert.ok(!book.documents.some(d => d.key === prior.key));
  assert.ok(bindings.has(prior.reference.binding));
  blocked.add(prior.repo);
  const remaining = new Set<string>();
  await readNotebook(cfg, adapter, secret, "owner", "", remaining);
  assert.ok(!remaining.has(prior.reference.binding));
});
