import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { loadRun, runKey, workbenchRequests } from "../runner/execution-scope.ts";
import { workbenchExecution } from "../runner/workbench-execution.ts";
import { recordingPlan, reviewTool, workbenchHandler } from "../runner/workbench-recording.ts";
import { adminSecret } from "./main.ts";
import { historyScope, workLinks } from "./workspace-links.ts";

const selection = "Check the roads";
const initial = "Check the roads first.\n\n" + selection;
const origin = "https://factory.example.org";

async function fixture(t: TestContext, setup?: (f: Awaited<ReturnType<typeof recordingPlan>>) => void) {
  const f = await recordingPlan(t);
  setup?.(f);
  const broker = workbenchExecution(f.host, f.key, f.target);
  const { revision, source, cfg } = f;
  const { project } = f.facts.record;
  function link(id = project) {
    return workLinks(() => adminSecret(cfg)).linksFor([id], source.repo, source.type, source.number, source.sourceId,
      { generation: f.target.generation, repoId: source.repoId })[0].ref;
  }
  const ref = link();
  async function call(path = "run", status = 200, options: {
    body?: unknown; token?: string; login?: string; ref?: string; host?: string; params?: string;
    broker?: typeof broker; method?: string;
  } = {}) {
    const who = options.login ?? "owner";
    const query = new URLSearchParams({ ref: options.ref ?? ref, revision, scope: historyScope(who, revision) });
    const response = await workbenchHandler(f, options.broker ?? broker)(new Request(
      origin + "/workspace/" + path + "?" + query + (options.params ?? ""), {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers: { origin: options.host ?? origin, "x-forwarded-user": who, "content-type": "application/json",
          "x-csrf-token": options.token ?? "" }, body: JSON.stringify(options.body),
      }));
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result).slice(-600));
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (status >= 400 && status !== 412) assert.deepEqual(Object.keys(result), ["error"]);
    return result;
  }
  const post = (page: any, body: unknown, status = 200) => call("run", status, { token: page.token, body });
  const save = async (text: string) => {
    const doc = await call("document");
    return call("document", 200, { token: doc.token, body: { requestId: randomUUID(), text,
      sourceRevision: doc.sourceRevision, base: doc.document.version, repin: false } });
  };
  const doc = await save(initial);
  assert.equal(doc.run, true);
  const page = await call();
  const start = { action: "start", version: 1, base: page.base, selection, lang: "en",
    start: initial.lastIndexOf(selection), end: initial.length };
  const request = () => post(page, start);
  const approve = () => reviewTool(f, broker.runner);
  return { ...f, broker, call, post, link, save, start, page, request, approve, doc };
}

test("#207 request once, inspect the permitted file, review the tool and import only a pending diff", async t => {
  const f = await fixture(t);
  const { page, request, broker, call, post, approve, claims } = f;
  assert.equal(page.status, "ready");
  assert.deepEqual(page.steps, ["read", "tool", "proposal"]);
  assert.equal(page.review, true);
  assert.equal(page.file, undefined);
  assert.equal((await request()).status, "requested");
  assert.equal((await request()).status, "requested");
  assert.equal(loadRun(f.cfg, runKey(f.key)), undefined);
  assert.equal(claims.length, 0);
  await broker.tick();
  const inspected = await call();
  assert.equal(inspected.completed, 1, JSON.stringify(inspected));
  assert.equal(inspected.file.name, f.target.file);
  assert.equal(inspected.file.preview, f.target.preview);
  assert.equal(inspected.reason, "approval");
  assert.equal(inspected.last.operation, "source-read");
  await broker.tick();
  await broker.tick();
  assert.equal(claims.length, 1);
  assert.ok(approve());
  await broker.tick();
  assert.equal((await call()).completed, 2);
  await broker.tick();
  const done = await call();
  assert.equal(done.status, "confirmed", JSON.stringify(done));
  assert.equal(done.last.operation, "model");
  assert.ok(done.canPropose);
  const propose = { action: "propose", base: done.base };
  assert.equal((await post(done, propose)).proposed, true);
  assert.equal((await post(done, propose)).proposed, true);
  assert.deepEqual((await call("document")).document.text, initial);
  const thread = await call("assistant");
  assert.equal(thread.turns.length, 1);
  const [turn] = thread.turns;
  assert.equal(turn.start, initial.lastIndexOf(selection));
  assert.equal(turn.hunks.length, 2);
  assert.equal(turn.hunks[0].state, "pending");
  await call("assistant", 200, { token: thread.token, body: { action: "accept", requestId: randomUUID(),
    version: thread.version, base: thread.base, turn: turn.id, hunk: 0 } });
  assert.equal((await call("document")).document.text, "Check the roads first.\n\n**Check** the roads");
  assert.equal((await call()).proposed, true);
  assert.equal(claims.length, 3);
});

test("#207 direct requests cannot select an operation, grant access or replay a different scope", async t => {
  const f = await fixture(t);
  const { start, page, call, post, doc } = f;
  await call("run", 403, { body: start, token: doc.token });
  await call("run", 403, { body: start, token: page.token, host: "https://another.example.org" });
  await call("run", 404, { ref: f.link("other-project") });
  await call("run", 400, { params: "&project=other" });
  for (const extra of [{ tool: "read-issue" }, { approval: true }, { path: "../other" }, { action: "retry" }])
    await post(page, { ...start, ...extra }, 400);
  await post(page, { ...start, selection: selection.toUpperCase() }, 412);
  await post(page, { action: "propose", base: page.base }, 412);
  const author = await call("run", 200, { login: "author" });
  assert.equal(author.status, "unsupported");
  assert.equal(author.token, undefined);
  await call("run", 403, { body: start, token: page.token, login: "author" });
  assert.equal(workbenchRequests(f.cfg, runKey(f.key)).read(), undefined);
  assert.deepEqual(f.claims, []);
});

test("#207 a refused file cannot appear on a plan or be requested with an old base", async t => {
  const f = await fixture(t);
  f.records[0].resourceAccess = false;
  const blocked = await f.call();
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.reason, "permission");
  assert.equal(blocked.token, undefined);
  assert.equal(blocked.file, undefined);
  await f.post(f.page, f.start, 412);
  await f.broker.tick();
  assert.deepEqual(f.claims, []);
});

test("#207 the saved request contains no document or command and can be withdrawn before pickup", async t => {
  const f = await fixture(t);
  const page = await f.request();
  const intent = workbenchRequests(f.cfg, runKey(f.key)).read();
  assert.doesNotMatch(JSON.stringify([intent, page]), /Check the roads|read-current-issue|session-42|attempt-1|roads-42|road-guide/);
  const stop = { action: "stop", stop: page.stop };
  assert.equal((await f.post(page, stop)).status, "stopped");
  await f.post(page, stop, 412);
  const restarted = workbenchExecution(f.host, f.key, f.target);
  await restarted.tick();
  assert.equal((await f.request()).status, "stopped");
  assert.deepEqual(f.claims, []);
  assert.equal((await f.call("document")).document.text, initial);
});

test("#207 a withdrawal racing host pickup still stops the registered run", async t => {
  const f = await fixture(t);
  const pending = await f.request();
  await f.broker.tick();
  assert.ok(workbenchRequests(f.cfg, runKey(f.key)).withdraw(pending.stop, "owner"));
  await f.broker.tick();
  const result = await f.call();
  assert.equal(result.status, "stopped");
  assert.equal(result.last.operation, "source-read");
  assert.equal(f.claims.length, 1);
});

test("#207 a saved edit after exact review blocks the next step across a host restart", async t => {
  const f = await fixture(t);
  await f.request();
  await f.broker.tick();
  await f.broker.tick();
  assert.ok(f.approve());
  const text = initial + " Added during the review.";
  await f.save(text);
  const restarted = workbenchExecution(f.host, f.key, f.target);
  await restarted.tick();
  const result = await f.call("run", 200, { broker: restarted });
  assert.equal(result.status, "blocked");
  assert.equal(result.last.operation, "source-read");
  assert.equal(result.canPropose, false);
  assert.equal((await f.call("document")).document.text, text);
  assert.equal(f.claims.length, 1);
});

test("#207 a completed recording cannot apply to a newer draft or reveal a withdrawn file", async t => {
  const f = await fixture(t);
  await f.request();
  await f.broker.tick();
  await f.broker.tick();
  assert.ok(f.approve());
  await f.broker.tick();
  await f.broker.tick();
  const result = await f.call();
  assert.equal(result.canPropose, true);
  await f.save(initial + " (newer)");
  const stale = await f.post(result, { action: "propose", base: result.base }, 412);
  assert.equal(stale.canPropose, false);
  assert.equal(stale.reason, "stale");
  f.records[0].resourceAccess = false;
  const row = await f.call();
  assert.equal(row.last.operation, "model");
  assert.equal(row.file, undefined);
  assert.equal((await f.call("assistant")).turns.length, 0);
});

test("#207 after a lost reply a stop remains unresolved until the destination confirms the tool", async t => {
  const entered = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>();
  const f = await fixture(t, f => {
    f.host.recorded = async (claim, signal) => {
      f.claims.push(claim);
      if (f.claims.length !== 2) return;
      entered.resolve(signal);
      await finish.promise;
      throw Error("reply lost");
    };
  });
  const requested = await f.request();
  await f.broker.tick();
  await f.post(requested, { action: "stop", stop: requested.stop }, 412);
  await f.broker.tick();
  assert.ok(f.approve());
  const pending = f.broker.tick();
  const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("Tool unavailable"))]);
  try {
    const active = await f.call();
    assert.equal(active.status, "in-flight");
    const stopping = await f.post(active, { action: "stop", stop: active.stop });
    assert.ok(signal.aborted);
    assert.equal(stopping.stopRequested, true);
    assert.equal(stopping.status, "in-flight");
  } finally { finish.resolve(); }
  await pending;
  const unknown = await f.call();
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.last.operation, "source-read");
  assert.equal(unknown.canPropose, false);
  assert.doesNotMatch(JSON.stringify(unknown), /reply lost|read-current-issue|session-42|attempt-1|roads-42|road-guide/);
  f.host.observe = async ({ effect, attempt, binding }) => ({
    effect, attempt, binding, at: f.now(), final: true, result: "observed", evidence: "a".repeat(64),
  });
  const restarted = workbenchExecution(f.host, f.key, f.target);
  await restarted.tick();
  await restarted.runner.investigate(f.key);
  const after = await f.call("run", 200, { broker: restarted });
  assert.equal(after.last.operation, "tool-read");
  assert.equal(after.status, "stopped");
  assert.equal((await f.call("document")).document.text, initial);
  assert.equal(f.claims.length, 2);
});

for (const when of ["before", "during"]) {
  test("#207 losing access to a previously read file " + when + " the reviewed call blocks further steps", async t => {
    const entered = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>();
    const f = await fixture(t, f => {
      f.host.recorded = async (claim, signal) => {
        f.claims.push(claim);
        if (f.claims.length === 2 && when === "during") {
          entered.resolve(signal);
          await finish.promise;
          throw Error("unresolved");
        }
      };
    });
    await f.request();
    await f.broker.tick();
    await f.broker.tick();
    assert.ok(f.approve());
    if (when === "before") f.records[0].resourceAccess = false;
    const pending = f.broker.tick();
    if (when === "during") {
      const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("Tool unavailable"))]);
      try {
        f.records[0].resourceAccess = false;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("The host did not interrupt the call")), 8000);
          signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      } finally { finish.resolve(); }
    }
    await pending;
    await f.broker.tick();
    const row = await f.call();
    assert.equal(row.status, when === "before" ? "blocked" : "unknown");
    assert.equal(row.file, undefined);
    assert.equal(row.last.operation, "source-read");
    assert.equal(row.canPropose, false);
    assert.equal(f.claims.length, when === "before" ? 1 : 2);
  });
}
