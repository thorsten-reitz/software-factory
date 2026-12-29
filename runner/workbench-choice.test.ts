// Separate Admin, assistant and runner processes. Only the synthetic
// Messages receiver in the installation fixture can receive test payloads.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { projectSelection } from "../admin/workspace-model-default.ts";
import { readProjectChoices } from "./workbench-bridge.ts";
import { installation } from "./workbench-service-fixture.ts";

async function setup(t: TestContext) {
  const x = await installation(t);
  const { project, actor, request, chat, page } = x;
  function command(view: any, choice: string | null) {
    const { expected } = view.projectChoice.owner;
    return { project, expected, choice, requestId: randomUUID() };
  }
  const save = (view: any, change: ReturnType<typeof command>, expected = 202, login = actor) =>
    request("model-default", change, view.projectChoice.owner.token, undefined, expected, login);
  const result = (requestId: string, login = actor) =>
    request("model-default", undefined, "", undefined, 200, login, requestId).then(row => row.result);
  async function apply(view: any, index: number | null) {
    const set = command(view, index === null ? null : view.projectChoice.owner.options[index].id);
    await save(view, set);
    await chat().call();
    assert.equal((await result(set.requestId)).status, index === null ? "cleared" : "saved");
    return page();
  }
  const selected = (view: any) => view.live.offers?.find((o: any) => o.id === view.projectChoice.selected);
  return { ...x, command, save, apply, result, selected };
}

test("#303 AC-1/2/3 owner decisions cross the request-only boundary and never grant another actor an offer", { timeout: 120000 }, async t => {
  const { page, command, request, save, apply, result, chat, sends, restartAdmin, setModels, primary, other,
    project, path, selected } = await setup(t);
  const first = await page();
  const { owner, state } = first.projectChoice;
  assert.equal(state, "none");
  assert.equal(selected(first), undefined);
  assert.equal(owner.options.length, 2);
  assert.ok(owner.options[1].label.includes(other.accountLabel));
  assert.ok(!JSON.stringify(first).includes("credentialVersion"));
  assert.ok(!JSON.stringify(first).includes("workbench-api-key"));
  const change = command(first, owner.options[1].id);
  await save(first, { ...change, project: "another-project" }, 400);
  await save(first, { ...change, choice: first.live.offers[1].id }, 412);
  await request("model-default", change, first.live.token, undefined, 403);
  await request("model-default", { ...change, actor: "author" }, owner.token, undefined, 400);
  await save(first, change, 403, "contributor");
  assert.equal((await page("contributor")).projectChoice?.owner, undefined);
  assert.equal(await readProjectChoices({ kind: "project-choice", actor: "stranger", project }, path), undefined);

  await save(first, change);
  assert.equal(await result(change.requestId), undefined);
  assert.equal((await page()).projectChoice.state, "none");
  await chat().call();
  await restartAdmin();
  assert.deepEqual(await result(change.requestId), { requestId: change.requestId, status: "saved" });
  assert.equal(await result(change.requestId, "author"), undefined);
  await save(first, command(first, null), 412);
  const second = await page();
  assert.equal(second.projectChoice.state, "available");
  const choice = selected(second);
  assert.equal(choice.deployment, other.deploymentId);
  assert.equal(choice.operator, "anthropic");
  assert.deepEqual(choice.locations, ["unspecified"]);
  assert.equal(choice.account, other.accountLabel);
  assert.equal(choice.model, other.model);
  assert.ok(choice.limits.tokens);
  const third = await apply(second, 0);
  assert.equal(selected(third).deployment, primary.deploymentId);
  setModels(other);
  const stale = await page();
  assert.equal(stale.projectChoice.state, "unavailable");
  assert.equal(stale.live.offers.length, 1);
  assert.equal(stale.projectChoice.selected, undefined);
  assert.equal(stale.projectChoice.owner.selected, undefined);
  assert.ok(!JSON.stringify(stale.projectChoice).includes(primary.model));
  const cleared = await apply(stale, null);
  assert.equal(cleared.projectChoice.state, "none");
  assert.equal(selected(cleared).deployment, other.deploymentId);
  assert.equal(sends.length, 0);
});

test("#303 AC-3/4 two tabs and a reload never move a queued override to a new default", { timeout: 120000 }, async t => {
  const { page, command, save, apply, chat, sends, ask, selected, control, restartAdmin, primary, other, request, text } = await setup(t);
  const old = await page();
  const first = await apply(old, 0);
  await ask(old, "Stale projection", 0, 412);
  const otherTab = await page();
  assert.equal(selected(first).id, selected(otherTab).id);
  await restartAdmin();
  assert.equal(selected(await page()).id, selected(first).id);
  const queued = await ask(first, "One session on the second deployment", 1);
  assert.equal(queued.live.account, other.accountLabel);
  await ask(otherTab, "Do not replace active work", 0, 412);
  await restartAdmin();
  const pending = await page();
  assert.equal(pending.live.account, other.accountLabel);
  assert.equal(pending.live.offers, undefined);
  assert.equal(sends.length, 0);
  await chat().call();
  const ready = await page();
  assert.equal(ready.live.pending.status, "ready");
  const fresh = await control(ready, "collect");
  assert.equal(selected(fresh).deployment, primary.deploymentId);
  assert.equal(sends.length, 2);
  assert.ok(sends.every(b => JSON.parse(b.toString()).model === other.model));

  // The preference change is consumed before the queued model request.
  // The session keeps the original actor-authorised registration.
  await save(fresh, command(fresh, fresh.projectChoice.owner.options[1].id));
  await ask(fresh, "Use the displayed project default", 0);
  await chat().call();
  const current = await page();
  assert.equal(current.live.account, primary.accountLabel);
  assert.equal(current.live.pending.status, "ready");
  assert.equal(sends.length, 4);
  assert.ok(sends.slice(2).every(b => JSON.parse(b.toString()).model === primary.model));
  assert.equal(selected(await control(current, "collect")).deployment, other.deploymentId);
  assert.equal((await request("document")).document.text, text);
});

test("#303 AC-2/4 withdrawal between display and pickup blocks sends and preserves the draft", { timeout: 120000 }, async t => {
  const { apply, ask, page, setModels, chat, primary, other, sends, text, request } = await setup(t);
  const view = await apply(await page(), 1);
  await ask(view, "Forged deployment", 0, 412, view.projectChoice.owner.options[0].id);
  await ask(view, "Revoked after admission", 1);
  setModels(primary);
  await chat().call();
  assert.equal((await page()).projectChoice.state, "unavailable");
  setModels(primary, other);
  await chat().call();
  assert.equal(sends.length, 0);
  setModels();
  const empty = await page();
  assert.equal(empty.live.mode, "unavailable");
  assert.equal(empty.live.offers, undefined);
  assert.equal(empty.projectChoice.state, "unavailable");
  assert.equal(empty.projectChoice.owner.options.length, 0);
  assert.equal((await apply(empty, null)).projectChoice.state, "none");
  assert.equal((await request("document")).document.text, text);
});

test("#303 AC-3 the same deployment on a personal payer is never a project or sole preselection", () => {
  const personal = { id: "one", activation: "a", offer: { billing: { ownerType: "personal" } } };
  const shared = { id: "two", activation: "b", offer: {} };
  const choice = (options: (typeof personal | typeof shared)[], choice?: string) =>
    projectSelection({ project: "a", expected: "version", choice }, options, "Project A", "actor", "", "", false);
  assert.equal(choice([personal]).selected, undefined);
  assert.equal(choice([personal], "a").selected, undefined);
  assert.equal(choice([shared, personal]).selected, undefined);
  assert.equal(choice([shared, personal], "b").selected, "two");
  assert.equal(choice([shared], "withdrawn").selected, undefined);
  assert.equal(choice([shared], "withdrawn").state, "unavailable");
});
