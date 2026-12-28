import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { adminSecret, createHandler } from "../admin/main.ts";
import { notebookDecision } from "../admin/workspace-notebook-ask.ts";
import { NOTEBOOK_ASK_JS } from "../admin/workspace-notebook-ask-view.ts";
import type { QueueSources } from "../admin/workspace-queue.ts";
import type { WatchReader } from "./context-watch.ts";
import { watchScope } from "./context-watch-access.ts";
import { watchedPassage } from "./context-watch-passage.ts";
import { watchStore } from "./context-watch-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a as project } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import type { SourcePin } from "./workbench-source-policy.ts";
import { sourceFixture, endpoint, coverage } from "./workbench-sources-fixture.ts";

const url = "https://factory.example.org", actor = "owner";
const question = "Which road connectivity checks already exist?";
const sentence = "Check whether the link endpoint matches a node.";
const text = "# Straßen\r\n" + sentence + "\r\nUnrelated paragraph.";
const notes = { question, decision: "Report components.", example: "Two loops, then a bridge. Expect two, then one." };

async function fixture(t: TestContext, draft = true) {
  const session = draft ? undefined : conversationFixture(t);
  const example = session?.example ?? sourceFixture(t, true), { f, host, reviewed, grants, live, bodies } = example;
  const { cfg, revision } = f;
  const id = "guide", repo = "synthetic/context";
  cfg.contextSources = { guide: {
    organisation: "example", offering: "off", repo, repoId: 7001,
    branches: ["main"], maintainers: ["owner"], readers: ["owner", "reader", "author", "auditor"], proposers: [],
    app: { appId: 120, installationId: 121, slug: "context-reader", keyRef: "demo" },
  } };
  const instance = "fixture", target = { branch: "main", root: "" }, at = f.now();
  const binding = watchScope(cfg, id, actor)!.binding(target, instance), commit = "c".repeat(40);
  const state = { sourceId: id, instance, version: 1, binding, target, commit, health: "current" as const,
    attemptedAt: at, history: [], paused: false, removed: false };
  const store = watchStore(cfg, id);
  store.settle(undefined, undefined, state, { id: instance, actor, action: "add", revision, binding,
    at, status: "applied", digest: fingerprint(state) });
  let enabled = true;
  const reader: WatchReader = {
    async permission() { return enabled ? "read" : "denied"; },
    async document() { return text; }, async observe() { return { status: "ok", commit }; },
  };
  const key = adminSecret(cfg);
  const original = (await watchedPassage(cfg, reader, key, actor, { id, binding, commit, path: "guide.md" }))!;
  const references = [original.reference], scope = { actor, generation: revision, project, references };
  const resource: SourcePin = { ...original.source!, kind: "file", id, mode: "100644", project, generation: revision,
    handling: f.handling, uses: ["read", "cite", "handover", "search", "model"] };
  grants.set(repo, fingerprint(["guide", repo]));
  host.watchEvidence = () => [{
    kind: "manual-review", result: "passed", source: "access-review", measure: { id: "FOSS-ACCESS", revision: 1 },
    bindingRevision: revision, repo, project, projectRevision: "FOSS:1", reviewer: actor, at,
    workItem: policyWorkItem(repo, "file", resource.sourceId), inputs: { resource: repo, grantRevision: grants.get(repo)! },
  }];
  reviewed.resources.push(resource);
  live.set(id, structuredClone(resource));
  bodies.set(id, text);
  let consultations = 0;
  const queue: QueueSources = { notebook() { consultations++; return host; } };
  const handler = createHandler(() => cfg, undefined, undefined, queue, undefined, undefined, reader);
  async function as(login: string) {
    const headers = { "x-forwarded-user": login, "content-type": "application/json", origin: url };
    const path = url + "/workspace/notebook-ask";
    const { token } = await (await handler(new Request(path, { headers }))).json();
    return async (action: string, input: object = {}, expected = 200, auth = token) => {
      const response = await handler(new Request(path, { method: "POST", headers: { ...headers, "x-csrf-token": auth },
        body: JSON.stringify({ action, revision, project, references, ...input }) }));
      const row = await response.json();
      assert.equal(response.status, expected, action + " " + JSON.stringify(row).slice(0, 220));
      assert.equal(response.headers.get("cache-control"), "no-store");
      return row;
    };
  }
  return { ...example, session, queue, resource, references, as, revoke: () => { enabled = false; }, calls: () => consultations,
    client: await as(actor), resolve: (version: number) => notebookDecision(cfg, reader, key, queue, scope, revision, version) };
}

test("#135 local evidence before setup is quoted exactly, scoped and revoked on reopen", async t => {
  const f = await fixture(t), guest = await f.as("reader");
  const local = { project: "", question };
  assert.deepEqual((await guest("open", local)).projects, []);
  const { citations } = await guest("ask", local);
  assert.deepEqual(citations.map((c: any) => c.text), [sentence]);
  const [quote] = citations;
  assert.equal(quote.revision, "c".repeat(40));
  assert.equal(Buffer.from(text).subarray(quote.start, quote.end).toString(), sentence);
  assert.equal(f.calls(), 0);
  assert.deepEqual(f.f.received, []);
  await guest("ask", { question }, 404);
  await guest("save", { ...notes, project: "" }, 404);
  await (await f.as("auditor"))("open", {}, 404);
  await f.client("open", { project: "unrelated" }, 404);
  await f.client("open", {}, 403, "bad");
  await f.client("open", { references: [{ ...f.references[0], path: "secret.md" }] }, 404);
  assert.deepEqual((await guest("ask", { project: "", question: "What about speed limits?" })).citations, []);
  f.revoke();
  assert.deepEqual(await guest("ask", local, 404), { error: "not-found" });
  new Function(NOTEBOOK_ASK_JS);
});

test("#135 compare inspected OFF implementation with requirements, save one decision and gate #137", async t => {
  const x = await fixture(t), { client, f, host } = x;
  const initial = await client("open");
  assert.equal(initial.version, 0);
  assert.equal(initial.link, undefined);
  const { proof, citations } = await client("ask", { question });
  assert.deepEqual(citations.map((c: any) => c.text), [sentence, endpoint, coverage]);
  assert.deepEqual(citations.map((c: any) => c.revision), ["c", "a", "b"].map(c => c.repeat(40)));
  const save = { ...notes, proof, base: 0 };
  await client("save", { ...save, question: "Other question" }, 412);
  assert.equal((await client("save", save)).version, 1);
  assert.equal((await client("save", save)).version, 1);
  await client("save", { ...save, example: "Other example" }, 412);
  assert.deepEqual((await client("open")).draft, notes);
  assert.equal((await (await x.as("author"))("open")).draft, undefined);
  assert.equal(await x.resolve(1), undefined);
  await client("prepare", { base: 1 }, 403);
  assert.deepEqual((await client("open")).draft, notes);
  let released: string | undefined;
  host.release = binding => {
    released ??= binding;
    return binding === released ? { binding, handling: f.handling, expiresAt: f.session.expiresAt } : undefined;
  };
  const ready = await x.resolve(1);
  assert.equal(ready?.note.example, notes.example);
  assert.equal(ready?.note.decision, notes.decision);
  assert.deepEqual(ready?.note.references, JSON.parse(JSON.stringify(x.references)));
  assert.equal((await client("prepare", { base: 1 })).binding, ready!.binding);
  const change = { ...save, example: "Another example", base: 1 };
  await client("save", change);
  assert.equal(await x.resolve(1), undefined);
  assert.equal(await x.resolve(2), undefined);
  // Even an exact release cannot move a customer excerpt into this plan.
  host.release = binding => ({ binding, expiresAt: f.session.expiresAt,
    handling: { ...f.handling, categories: ["customer"] } });
  await client("prepare", { base: 2 }, 403);
  const retained = await client("open");
  assert.equal(retained.version, 2);
  assert.deepEqual(retained.draft, { ...notes, example: change.example });
  assert.equal(x.bodies.get("guide"), text);
  assert.deepEqual(f.received, []);
  assert.ok(!f.cfg.repos.includes(x.resource.repo));
  x.live.delete("coverage");
  assert.deepEqual(await client("open", {}, 404), { error: "not-found" });
  x.revoke();
  assert.equal(await x.resolve(2), undefined);
});

test("#135 no inaccessible titles or claims of completeness, even when an old proof exists", async t => {
  const x = await fixture(t), { client } = x;
  const { proof } = await client("ask", { question });
  x.live.delete("coverage");
  const partial = await client("ask", { question });
  assert.doesNotMatch(JSON.stringify(partial), /coverage|network-wide|portal/i);
  assert.deepEqual(partial.citations.map((c: any) => c.text), [sentence, endpoint]);
  await client("save", { ...notes, base: 0, proof }, 412);
  assert.equal((await client("open")).version, 0);
});

test("#135 linked Workbench needs an exact current model-authorised watch and registered conversation", async t => {
  const x = await fixture(t, false), { client, queue } = x;
  queue.conversation = x.session!.worker.catalogue;
  assert.equal((await client("open")).link, undefined);
  await conversationClient(x.session!).save(roadDraft);
  assert.equal((await client("open")).link.mode, "test");
  x.live.delete("guide");
  assert.equal((await client("open")).link, undefined);
  assert.deepEqual(x.f.received, []);
});
