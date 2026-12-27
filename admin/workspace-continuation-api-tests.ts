import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { continuationSlots } from "../runner/execution-scope.ts";
import { workbenchContinuation, type ContinuationAdapter } from "../runner/workbench-continuation.ts";
import { continuationRecording } from "../runner/workbench-continuation-recording.ts";
import { workbenchHandler } from "../runner/workbench-recording.ts";
import { recordingClient } from "./workspace-recording-client.ts";

const text = "Road network review. PRIVATE_WORKING_TEXT";
const forbidden = /OFF_PRIVATE|PRIVATE_WORKING_TEXT|off-native|off-first|inspect-guide|\.jsonl|\.factory-current/;
const path = "continuation";
async function fixture(t: TestContext, decorate: (adapter: ContinuationAdapter) => ContinuationAdapter = a => a) {
  const f = await continuationRecording(t);
  const restart = (adapter = decorate(f.adapter)) => workbenchContinuation(f.host, f.key, f.target, adapter);
  const broker = restart();
  const client = recordingClient(f, path, broker, b => workbenchHandler(f, undefined, b.catalogue));
  const doc = await client.save(text);
  assert.equal(doc.continuation, true);
  const page = await client.call();
  assert.equal(page.status, "ready", JSON.stringify(page));
  const resume = { action: "resume", base: page.base };
  const retry = { action: "retry", base: page.base, option: page.options[1].id, transfer: true };
  const request = (body = resume, status = 200) => client.post(page, body, status);
  const { project, repoId, sourceId } = { ...f.target, project: f.facts.record.project };
  const row = broker.catalogue(f.cfg, "owner", f.revision, { project, repoId, sourceId, generation: f.target.generation,
    repo: f.source.repo, type: "issue", number: f.source.number });
  assert.ok(row);
  const slots = continuationSlots(f.cfg, row.id);
  return { ...f, ...client, broker, restart, page, resume, retry, request, doc, slots };
}

test("#208 a resume request survives reload and appends exactly one attempt to the original session", async t => {
  const f = await fixture(t);
  const { page, request, call, broker, slots } = f;
  assert.equal(page.checkpoint.state, "current");
  assert.ok(page.statement && page.outstanding && page.observed.head);
  assert.equal(page.observed.last, "source-read");
  assert.equal(page.sessions.length, 1);
  assert.equal(page.sessions[0].attempts[0].outcome, "interrupted");
  assert.doesNotMatch(JSON.stringify(page), forbidden);
  assert.equal(JSON.stringify(page).includes(f.original.sessionId), false);
  assert.equal((await request()).status, "requested");
  assert.equal((await request()).status, "requested");
  const saved = slots.read();
  assert.equal(saved?.action, "resume");
  assert.equal(saved?.transfer, undefined);
  assert.doesNotMatch(JSON.stringify(saved), forbidden);
  assert.equal(slots.claimed(), false);
  await request(f.retry, 412);
  assert.equal((await call()).sessions[0].attempts.length, 1);
  const reopened = f.restart();
  await Promise.all([reopened.tick(), broker.tick()]);
  await reopened.tick();
  const finished = await call(path, 200, { broker: reopened });
  assert.equal(finished.status, "resumed", JSON.stringify(finished));
  assert.equal(finished.sessions.length, 1);
  assert.equal(finished.sessions[0].id, page.sessions[0].id);
  assert.deepEqual(finished.sessions[0].attempts.map((x: any) => x.outcome), ["interrupted", "completed"]);
  assert.deepEqual(finished.decision.settings, page.settings);
  assert.equal(finished.observed.last, "model");
  assert.equal((await request()).status, "resumed");
  assert.equal(f.claims.length, 2);
  assert.equal((await call("document")).document.text, text);
});

for (const transfer of [true, false]) {
  test("#208 retry changes model and links a fresh session with transfer = " + transfer, async t => {
    let received: string | undefined;
    const f = await fixture(t, a => ({ ...a, async apply(choice, id, material, verify) {
      received = material;
      return a.apply(choice, id, material, verify);
    } }));
    const { page, request, retry, call, slots, broker } = f;
    assert.ok(page.handover.sourceRevision);
    assert.match(page.handover.preview, /Check connectivity/);
    const choice = { ...retry, transfer };
    assert.equal((await request(choice)).status, "requested");
    const intent = slots.read()!;
    assert.equal(!!intent.material, transfer);
    assert.ok(intent.policy && intent.source && intent.actor);
    assert.doesNotMatch(JSON.stringify(intent), /Check connectivity|PRIVATE/);
    await broker.tick();
    const result = await request(choice);
    assert.equal(result.status, "retried", JSON.stringify(result));
    assert.equal(result.decision.transfer, transfer);
    assert.equal(received, transfer ? page.handover.preview : undefined);
    assert.equal(result.sessions.length, 2);
    const [before, after] = result.sessions;
    assert.equal(before.attempts.length, 1);
    assert.equal(after.attempts.length, 1);
    assert.equal(after.retryOf, before.id);
    assert.notEqual(after.id, before.id);
    assert.equal(before.settings.model, "example-model");
    assert.equal(after.settings.model, "review-model");
    assert.doesNotMatch(JSON.stringify(result), forbidden);
    assert.equal((await call("document")).document.version, 1);
    assert.equal((await call("document")).document.text, text);
    assert.equal((await call("assistant")).turns.length, 0);
    await request(f.resume, 412);
  });
}

test("#208 scope, origin, CSRF and exact command shape guard the direct continuation endpoint", async t => {
  const f = await fixture(t);
  const { page, call, post, resume, retry } = f;
  await call(path, 404, { ref: f.link("other-project") });
  await call(path, 400, { params: "&session=" + f.original.sessionId });
  await call(path, 403, { host: "https://elsewhere.example.org", token: page.token, body: resume });
  await call(path, 403, { token: f.doc.token, body: retry });
  const assistant = await call("assistant");
  await call(path, 403, { token: assistant.token, body: resume });
  const other = await call(path, 200, { login: "author" });
  assert.equal(other.status, "unsupported");
  assert.equal(other.sessions, undefined);
  await call(path, 403, { login: "author", token: page.token, body: resume });
  for (const extra of [{ session: f.original.sessionId }, { driver: "other" }, { model: "review-model" },
    { effort: "high" }, { provider: "outside" }, { handover: "extra" }, { transfer: true }])
    await post(page, { ...resume, ...extra }, 400);
  await post(page, { ...retry, option: "a".repeat(64) }, 403);
  await post(page, { ...retry, preview: "override" }, 400);
  await post(page, { ...retry, transfer: undefined }, 400);
  await post(page, { ...retry, transfer: "yes" }, 400);
  assert.equal(f.slots.read(), undefined);
  assert.equal(f.claims.length, 1);
});

for (const state of ["missing", "stale", "corrupt"]) {
  test("#208 " + state + " checkpoint cannot authorise resume, including from an earlier tab", async t => {
    const f = await fixture(t);
    if (state === "missing") unlinkSync(f.checkpoint);
    else writeFileSync(f.checkpoint, state === "corrupt" ? "{" : "{}");
    const conflict = await f.request(f.resume, 412);
    assert.equal(conflict.checkpoint.state, state);
    assert.equal(conflict.statement, undefined);
    assert.equal(conflict.canResume, false);
    assert.equal(conflict.canRetry, true);
    await f.post(conflict, { action: "resume", base: conflict.base }, 403);
    assert.equal(f.slots.read(), undefined);
  });
}

test("#208 a different release invalidates both the selected option and explicit handover approval", async t => {
  let release = "";
  const f = await fixture(t, a => ({ ...a, inspect() {
    const row = a.inspect();
    return release ? { ...row, handover: release } : row;
  } }));
  release = "Another guide";
  const changed = await f.request(f.retry, 412);
  assert.equal(changed.handover.preview, release);
  await f.post(changed, { ...f.retry, base: changed.base }, 403);
  assert.equal(f.slots.read(), undefined);
  await f.post(changed, { ...f.retry, base: changed.base, option: changed.options[1].id });
  release = "Different after approval";
  await f.broker.tick();
  assert.equal((await f.call()).status, "blocked");
  assert.equal(f.claims.length, 1);
});

for (const change of ["source", "permission", "worktree", "settings", "document"]) {
  test("#208 a change to " + change + " before pickup holds the attempt across restart", async t => {
    const f = await fixture(t);
    await f.request(change === "permission" ? f.retry : f.resume);
    if (change === "source") f.source.sourceRevision = "2026-12-11T15:00:00.000Z";
    if (change === "permission") f.records[0].resourceAccess = false;
    if (change === "worktree") writeFileSync(f.worktree, "changed");
    if (change === "settings") f.spec.model = "review-model";
    if (change === "document") await f.save(text + " updated");
    await f.restart().tick();
    const held = await f.call();
    assert.equal(held.status, "blocked");
    assert.equal(held.canResume, false);
    assert.equal(held.canRetry, false);
    if (change === "document") assert.ok(held.reasons.includes("stale"));
    if (change === "source" || change === "permission") {
      assert.ok(held.reasons.includes(change));
      assert.deepEqual(held.sessions, []);
      assert.equal(held.statement, undefined);
      assert.equal(held.decision, undefined);
      assert.equal(held.handover, undefined);
    }
    if (change === "permission") f.records[0].resourceAccess = true;
    await f.broker.tick();
    assert.equal(f.claims.length, 1);
    assert.equal(f.store.load(f.original.sessionId).attempts.length, 1);
    assert.equal((await f.call("document")).document.text, text + (change === "document" ? " updated" : ""));
  });
}

test("#208 a lost host acknowledgement is unknown until a matching result exists, never a second dispatch", async t => {
  let calls = 0;
  const f = await fixture(t, a => ({ ...a, result: () => false, async apply(...args) {
    calls++;
    await a.apply(...args);
    throw Error("Ambiguous result");
  } }));
  await f.request(f.retry);
  await f.broker.tick();
  const unknown = await f.call();
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.token, undefined);
  assert.doesNotMatch(JSON.stringify(unknown), /Ambiguous result/);
  assert.equal((await f.request(f.retry)).status, "unknown");
  await f.restart().tick();
  assert.equal(calls, 1);
  const recovered = f.restart(f.adapter);
  await recovered.tick();
  const finished = await f.call(path, 200, { broker: recovered });
  assert.equal(finished.status, "retried");
  assert.equal(finished.sessions.length, 2);
  assert.equal(f.claims.length, 2);
});

for (const change of ["closed issue", "withdrawn reader access"]) {
  test("#208 " + change + " invalidates an approved transfer even while the service retains access", async t => {
    const f = await fixture(t);
    await f.request(f.retry);
    if (change === "closed issue") f.source.terminal = true;
    else f.host.visible = () => false;
    assert.ok(f.records[0].resourceAccess);
    const pending = await f.call();
    assert.equal(pending.sessions.length, 0);
    assert.equal(pending.decision, undefined);
    assert.equal(pending.statement, undefined);
    assert.equal(pending.handover, undefined);
    await f.broker.tick();
    const after = await f.call();
    assert.equal(after.status, "blocked");
    assert.ok(after.reasons.includes(change === "closed issue" ? "source" : "permission"));
    assert.equal(f.store.list().sessions.length, 1);
    assert.equal(f.claims.length, 1);
  });
}

test("#208 a withdrawn preview is hidden and a stale tab cannot submit the previously visible guide", async t => {
  const f = await fixture(t);
  assert.ok(f.page.handover);
  const visible = f.host.visible;
  f.host.visible = (reader, ref) => ref.id !== "road-guide" && visible(reader, ref);
  const denied = await f.call();
  assert.equal(denied.status, "blocked");
  assert.equal(denied.handover, undefined);
  assert.equal(denied.canRetry, false);
  assert.equal(denied.token, undefined);
  assert.deepEqual(denied.sessions, []);
  const stale = await f.request(f.retry, 412);
  assert.equal(stale.handover, undefined);
  await f.broker.tick();
  assert.equal(f.slots.read(), undefined);
  assert.equal(f.claims.length, 1);
});
