import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { adminSecret } from "../admin/main.ts";
import { historyScope, workLinks } from "../admin/workspace-links.ts";
import { decideFossSession } from "./foss-assistance.ts";
import { answerWindow } from "./workbench-conversation.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import { endpoint, coverage } from "./workbench-sources-fixture.ts";

test("#231 verified answer windows preserve Unicode boundaries", () => {
  const text = "x".repeat(511) + "🛣️" + "y".repeat(100);
  const first = answerWindow(text, 0);
  assert.equal(first.text, "x".repeat(511));
  assert.deepEqual(answerWindow(text, first.cursor), { text });
});

async function setup(t: TestContext) {
  const x = conversationFixture(t);
  const { f, handler, row, worker } = x;
  const { cfg, binding: revision, item: { project, generation } } = f;
  const { repo, type, number, sourceId, repoId, sourceRevision } = row;
  const { ref } = workLinks(() => adminSecret(cfg)).linksFor([project], repo, type, number, sourceId, { generation, repoId })[0];
  const origin = "https://" + cfg.admin!.domain;
  const call = async (path: string, body?: object, token = "", status = 200, login = "owner") => {
    const params = new URLSearchParams({ ref, revision, scope: historyScope(login, revision) });
    const response = await handler()(new Request(origin + "/workspace/" + path + "?" + params, {
      method: body ? "POST" : "GET", headers: { origin, "content-type": "application/json",
        "x-forwarded-user": login, "x-csrf-token": token }, body: JSON.stringify(body),
    }));
    const page = await response.json();
    assert.equal(response.status, status, JSON.stringify(page).slice(0, 400));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return page;
  };
  const save = async (text: string) => {
    const { token, document } = await call("document");
    return call("document", { sourceRevision, repin: false, requestId: randomUUID(), base: document.version, text }, token);
  };
  const page = () => call("assistant");
  const message = (p: any, prompt = "What is checked?", action = "ask") => ({
    base: p.base, version: p.version, prompt, action, start: 0, end: roadDraft.length, selection: roadDraft,
    lang: "en", requestId: randomUUID(),
  });
  const submit = (p: any, body = message(p), status = 200) => call("conversation", body, p.live.token, status);
  const collect = (p: any, status = 200) => call("conversation",
    { action: "collect", requestId: p.live.pending.requestId }, p.live.token, status);
  const decide = (p: any, body: object, status = 200) => call("assistant",
    { base: p.base, version: p.version, requestId: randomUUID(), ...body }, p.token, status);
  await worker.tick();
  const original = roadDraft + "\nPRIVATE_EXPERIMENT";
  await save(original);
  return { ...x, original, call, save, page, message, submit, collect, decide };
}

test("#231 OFF question, verified citations, explicit decision, review across browsers and undo", async t => {
  const { page, original, call, submit, collect, decide, message, worker, sends, reads, f, sessions } = await setup(t);
  const before = await page();
  assert.equal(before.live.mode, "test", JSON.stringify(before.live));
  assert.equal(before.live.model, f.session.model);
  assert.ok(before.live.sources[0].includes("checks/endpoints.md"));
  assert.deepEqual(before.live.excluded, ["customer", "experiments"]);
  const ask = message(before);
  const queued = await submit(before, ask);
  assert.equal(queued.live.pending.status, "running");
  await submit(before, ask);
  assert.deepEqual(sends, []);
  assert.deepEqual(reads, []);
  await worker.tick();
  await worker.tick();
  const ready = await page();
  assert.equal(ready.live.pending.status, "ready", JSON.stringify(ready.live.pending));
  assert.match(ready.live.pending.text, /disconnected road loops/);
  assert.equal(sends.length, 2);
  assert.equal(reads.length, 3);
  const answer = await collect(ready);
  const first = answer.turns[0];
  assert.equal(first.live.citations[0].text, endpoint);
  assert.equal(first.live.citations[1].text, coverage);
  assert.match(first.live.question, /Measure connected/);
  assert.equal(first.live.authority, undefined);
  assert.equal(first.live.session, undefined);
  assert.deepEqual((await call("assistant", undefined, "", 200, "contributor")).turns, []);
  assert.equal(answer.version, 1);
  const recorded = await decide(answer, { action: "answer", answer: "Measure components", turn: first.id });
  assert.equal(recorded.live.decision, "Measure components");
  assert.equal(recorded.turns[0].live.decision.author, "owner");
  await submit(recorded, message(recorded, "Draft two criteria", "edit"));
  await worker.tick();
  const proposed = await collect(await page());
  assert.equal((await call("document")).document.text, original);
  const turn = proposed.turns[1].id;
  assert.ok(sends.at(-1)!.includes("Measure components"));
  assert.ok(sends.every(s => !s.includes("PRIVATE_EXPERIMENT")));
  const accepted = await decide(proposed, { action: "accept", turn, hunk: 0 });
  await decide(proposed, { action: "accept", turn, hunk: 1 }, 412);
  await decide(accepted, { action: "reject", turn, hunk: 1 });
  const reopened = await page();
  assert.equal(reopened.turns[0].live.decision.answer, "Measure components");
  assert.deepEqual(reopened.turns[1].hunks.map((h: any) => h.state), ["accepted", "rejected"]);
  assert.equal((await call("document")).document.text, original.replace("endpoints.", "endpoints within one metre."));
  await decide(reopened, { action: "undo", turn, hunk: 0 });
  const restored = await call("document");
  assert.equal(restored.document.text, original);
  assert.equal(restored.history.length, 3);
  assert.equal(sends.length, 4);
  const objective = [...sessions.values()][0].session();
  decideFossSession(f.cfg, "owner", f.item.project, objective, "revoke", f.now());
  assert.doesNotMatch(JSON.stringify(await page()), /disconnected road loops|What is checked/);
  assert.deepEqual(f.received, []);
});

test("#231 a refusal keeps the draft local and permits an independent question without an override", async t => {
  const { page, message, submit, worker, sends, original, call, f, handler } = await setup(t);
  const initial = await page();
  await submit(initial, { ...message(initial), provider: "other" }, 400);
  await submit(initial, { ...message(initial), experiment: "my private branch" }, 400);
  await submit(initial, { ...message(initial), selection: "X" + roadDraft.slice(1) }, 412);
  await call("conversation", message(initial), initial.token, 412);
  for (const [prompt, reason] of [["Inspect this customer excerpt", "excluded"],
      ["Check an extra repository", "scope"], ["Try the other provider", "scope"]]) {
    const request = message(initial, prompt);
    await submit(initial, request);
    await worker.tick();
    const p = await page();
    assert.equal(p.live.pending.reason, reason);
    assert.equal(p.live.pending.status, "refused");
    assert.ok(!JSON.stringify(p).includes(prompt));
    await submit(p, { ...message(p), override: true }, 400);
  }
  assert.equal((await call("document")).document.text, original);
  assert.deepEqual(sends, []);
  f.rule.require = "exact";
  await submit(await page());
  await worker.tick();
  const review = await page();
  assert.equal(review.live.pending.status, "review", JSON.stringify(review.live));
  assert.deepEqual(sends, []);
  assert.deepEqual(worker.reviews.list("owner", f.repo), []);
  assert.deepEqual(worker.reviews.list("contributor", f.repo), []);
  const [row] = worker.reviews.list("author", f.repo);
  const detail = worker.reviews.detail("author", f.repo, 42, row.id)!;
  assert.equal(detail.kind, "exact");
  assert.equal(detail.provider, f.session.provider);
  assert.equal(detail.principal, "owner");
  assert.equal(detail.status, "pending");
  assert.deepEqual(detail.projects, [f.item.project]);
  assert.equal(detail.audience, f.session.audience);
  const queue = await handler()(new Request("https://" + f.cfg.admin!.domain + "/workspace/work", {
    headers: { "x-forwarded-user": "author" },
  }));
  const response = await queue.json();
  assert.ok(response.items.some((r: any) => r.reason === "approval" && r.group === "decisions" && r.number === 42));
  assert.ok(worker.reviews.submit("author", f.repo, 42, row.id, detail.reference!, "refuse"));
  await worker.processReview();
  assert.equal((await page()).live.pending.status, "refused");
  assert.deepEqual(sends, []);
});

test("#231 pending work loses access when a source changes, provider is disabled or the document advances", async t => {
  const { page, submit, worker, call, f, save, example, sends, message, decide } = await setup(t);
  const before = await page();
  const request = message(before);
  await submit(before, request);
  const pin = example.live.get("coverage")!;
  example.live.delete(pin.id);
  assert.equal((await page()).live.mode, "unavailable");
  await submit(before, request, 403);
  await worker.tick();
  example.live.set(pin.id, pin);
  assert.equal((await call("assistant", undefined, "", 200, "contributor")).live.mode, "unavailable");
  await call("assistant", undefined, "", 403, "outsider");
  const { cfg } = f;
  const prior = cfg.workbenchAssistant;
  cfg.workbenchAssistant = { enabled: false };
  const disabled = await page();
  assert.equal(disabled.live.mode, "unavailable");
  assert.equal(disabled.live.pending, undefined);
  assert.equal(disabled.editable, true);
  await submit(before, request, 403);
  await worker.tick();
  const local = message(disabled);
  const preview = await call("assistant", local, disabled.token);
  assert.equal(preview.turns[0].live, undefined);
  await save("New draft");
  cfg.workbenchAssistant = prior;
  await worker.tick();
  await submit(before, request, 412);
  await decide(preview, { action: "answer", answer: "No", turn: preview.turns[0].id }, 412);
  assert.deepEqual(sends, []);
});

test("#231 a lost client observes proposed work and cannot retransmit or claim success", async t => {
  const { page, submit, message, worker, respond, sends, f, handler } = await setup(t);
  const before = await page(), input = message(before);
  await submit(before, input);
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  respond.next = async () => {
    started.resolve();
    await release.promise;
    throw new Error("Transport lost");
  };
  const run = worker.tick();
  try {
    await Promise.race([started.promise, run]);
    const p = await page();
    assert.deepEqual(p.live.pending.steps, [{ operation: "model" }]);
    await submit(before, input);
    await worker.tick();
    assert.equal(sends.length, 1);
    f.draft.memberships = f.draft.memberships.filter(m => m.login !== "owner");
    f.publish();
    const response = await handler()(new Request("https://" + f.cfg.admin!.domain + "/workspace/assistant?revision=" +
      f.binding + "&ref=" + before.ref + "&scope=" + historyScope("owner", f.binding),
      { headers: { "x-forwarded-user": "owner" } }));
    assert.ok([403, 404, 409].includes(response.status));
    assert.doesNotMatch(await response.text(), /pending|Match endpoints|checked/);
  } finally { release.resolve(); }
  await run;
  assert.equal(sends.length, 1);
});
