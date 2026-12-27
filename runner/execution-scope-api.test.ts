import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { historyScope } from "../admin/workspace-links.ts";
import { executionFixture } from "./execution-fixture.ts";
import { a, b, ra } from "./security-adoption-fixture.ts";

const origin = "https://factory.example.org";

async function example(t: TestContext) {
  const f = await executionFixture(t);
  async function panel(login = "owner") {
    const headers = { "x-forwarded-user": login };
    async function get(path: string) {
      const res = await f.handle(new Request(origin + path, { headers }));
      assert.equal(res.status, 200);
      return res.json();
    }
    const { ref } = (await get("/workspace/work")).items[0].contexts[0];
    const detail = await get("/workspace/work?ref=" + ref);
    const { stamp } = detail.actions.find((action: { kind: string }) => action.kind === "continue");
    const scope = historyScope(login, f.revision);
    const base = { scope, project: a, revision: f.revision };
    const query = new URLSearchParams({ ...base, ref, stamp });
    const read = () => get("/workspace/security?" + query);
    const post = (choice: { stop: string; token: string }, patch = {}, extra = {}, params = query) =>
      f.handle(new Request(origin + "/workspace/stop?" + params, {
        method: "POST", headers: { ...headers, "content-type": "application/json", origin, "x-csrf-token": choice.token, ...patch },
        body: JSON.stringify({ stop: choice.stop, ...extra }),
      }));
    return { detail, get, read, post, query, overview: new URLSearchParams({ ...base, repo: ra }) };
  }
  return { ...f, panel };
}

test("#182 only the current item's owner can request a stop, with a scoped, fresh confirmation", async t => {
  const f = await example(t);
  const { detail, get, read, post, query, overview } = await f.panel();
  const { executions } = await read();
  assert.equal(executions.length, 1);
  const [queued] = executions;
  assert.equal(queued.status, "queued");
  assert.equal(queued.reason, "waiting");
  assert.ok(Number.isFinite(queued.at));
  assert.ok(queued.correlation);
  assert.equal(queued.last.operation, "model");
  assert.equal(queued.last.result, "observed");
  assert.ok(Number.isFinite(queued.last.at));
  assert.match(queued.stop, /^[0-9a-f]{64}$/);
  assert.match(queued.token, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(executions), /session-42|roads-42|request-1|attempt-1|OFF_CUSTOMER_SENTINEL|road-guide|argumentDigest|fingerprint/);
  assert.equal(detail.executions, undefined);
  assert.equal((await get("/workspace/security?" + overview)).executions, undefined);
  assert.equal((await get("/workspace/security?" + query + "&preview=1")).executions, undefined);
  for (const login of ["partial", "contributor", "auditor"]) {
    const other = await f.panel(login);
    const { executions: rows } = await other.read();
    for (const row of rows ?? []) {
      assert.equal(row.stop, undefined);
      assert.equal(row.token, undefined);
    }
    assert.equal((await other.post(queued)).status, 403);
  }
  for (const headers of [{ origin: "https://other.example" }, { "x-csrf-token": "" }, { "content-type": "text/plain" }])
    assert.equal((await post(queued, headers)).status, 403);
  for (const extra of [{ session: "child" }, { outcome: "confirmed" }, { action: "observe" }, { stop: "a".repeat(64) }])
    assert.equal((await post(queued, {}, extra)).status, 403);
  for (const [name, value] of [["preview", "1"], ["project", b], ["scope", historyScope("partial", f.revision)], ["model", "example-model"]]) {
    const altered = new URLSearchParams(query);
    altered.set(name, value);
    assert.ok([403, 404, 409, 412].includes((await post(queued, {}, {}, altered)).status));
  }
  assert.equal((await read()).executions[0].status, "queued");
  const accepted = await post(queued);
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { status: "requested" });
  const [stopped] = (await read()).executions;
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.reason, "cancelled");
  assert.deepEqual(stopped.last, queued.last);
  assert.equal(stopped.correlation, queued.correlation);
  assert.equal(stopped.stop, undefined);
  assert.equal(stopped.token, undefined);
  assert.equal((await post(queued)).status, 412);
});

test("#182 changing the owner's scope invalidates an already-open stop confirmation", async t => {
  const f = await example(t);
  const { read, post } = await f.panel();
  const [queued] = (await read()).executions;
  f.draft.memberships = f.draft.memberships.filter(m => m.login !== "owner" || m.project !== a);
  f.publish();
  const refused = await post(queued);
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "scope-changed" });
});

test("#182 a stop during dispatch preserves uncertainty and exposes no retry or recovery controls", async t => {
  const f = await example(t);
  const { read, post } = await f.panel();
  const [queued] = (await read()).executions;
  const sent = Promise.withResolvers<AbortSignal>(), reply = Promise.withResolvers<void>();
  f.host.recorded = async (_claim, signal) => {
    sent.resolve(signal);
    await reply.promise;
    throw Error("Lost destination response");
  };
  const pending = f.runner.dispatch(f.key);
  try {
    const signal = await Promise.race([sent.promise, pending.then(() => assert.fail("expected a recorded call"))]);
    const [running] = (await read()).executions;
    assert.equal(running.status, "in-flight");
    assert.equal((await post(queued)).status, 412);
    assert.equal(signal.aborted, false);
    assert.equal((await post(running)).status, 202);
    assert.ok(signal.aborted);
    const [held] = (await read()).executions;
    assert.equal(held.status, "in-flight");
    assert.equal(held.stopRequested, true);
    assert.equal(held.stop, undefined);
  } finally {
    reply.resolve();
    await pending;
  }
  const [unknown] = (await read()).executions;
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.reason, "uncertain");
  assert.deepEqual(unknown.last, queued.last);
  assert.equal(unknown.stopRequested, true);
  assert.deepEqual(Object.keys(unknown).sort(), ["at", "correlation", "last", "reason", "status", "stopRequested"]);
});
