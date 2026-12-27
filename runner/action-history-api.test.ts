import assert from "node:assert/strict";
import { readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyScope } from "../admin/workspace-links.ts";
import { appendReceipt, inspectHistory, pruneHistory } from "./action-history.ts";
import { actionJournal } from "./security-action-events.ts";
import { loadRun, projectExecutions, runKey, saveRun } from "./execution-scope.ts";
import { executionFixture } from "./execution-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, ra } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";

const origin = "https://factory.example.org";
const item = fingerprint(policyWorkItem(ra, "issue", 42));
const privateData = /session-42|roads-42|attempt-1|model-1|example-assistant|OFF_CUSTOMER|road-guide|engine-team|example-review-space|action-events|action-witness|\.json/;

async function fixture(t: TestContext) {
  const f = await executionFixture(t);
  const request = (login: string, path: string, method = "GET") =>
    f.handle(new Request(origin + path, { method, headers: { "x-forwarded-user": login } }));
  async function get(login: string, path: string, status = 200) {
    const result = await request(login, path);
    assert.equal(result.status, status);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const raw = await result.text();
    if (path.startsWith("/workspace/history?")) assert.doesNotMatch(raw, privateData);
    return JSON.parse(raw);
  }
  async function panel(login: string, revision = f.revision) {
    const { ref } = (await get(login, "/workspace/work")).items[0].contexts[0];
    const work = await get(login, "/workspace/work?ref=" + ref);
    assert.equal(work.history, undefined);
    const { stamp } = work.actions.find((row: { kind: string }) => row.kind === "continue");
    const query = new URLSearchParams({ project: a, scope: historyScope(login, revision), revision, ref, stamp });
    const path = "/workspace/history?" + query;
    return {
      query, path, read: async () => (await get(login, "/workspace/security?" + query)).history,
      timeline: (status?: number) => get(login, path, status),
      receipt: (id: string, status?: number) => get(login, path + "&receipt=" + id, status),
    };
  }
  return { ...f, panel, get, request };
}

test("#183 the item summary, timeline and receipt have separate fresh read checks", async t => {
  const f = await fixture(t);
  const member = await f.panel("contributor");
  assert.deepEqual(await member.read(), { status: "verified", details: false,
    last: { kind: "observed", reason: "observed" } });
  await member.timeline(403);
  for (const login of ["owner", "auditor"]) {
    const p = await f.panel(login);
    assert.ok((await p.read()).details);
    const timeline = await p.timeline();
    assert.deepEqual(timeline.entries.map((e: { kind: string }) => e.kind), ["observed", "dispatch", "allowed"]);
    const [latest] = timeline.entries;
    assert.deepEqual(Object.keys(latest).sort(), ["at", "id", "kind", "operation", "reason", "request"]);
    const { receipt } = await p.receipt(latest.id);
    assert.equal(receipt.id, latest.id);
    assert.equal(receipt.operation, "model");
    assert.equal(receipt.refs.request.slice(0, 16), latest.request);
    for (const key of ["actor", "service", "attempt", "policy", "correlation", "source", "payload", "result",
      "request", "audience", "evidence", "run", "effect"]) assert.match(receipt.refs[key], /^[a-f0-9]{64}$/, key);
    assert.ok(Object.values(receipt.refs).every(hash => /^[a-f0-9]{64}$/.test(String(hash))));
    assert.equal((await p.receipt(timeline.entries[2].id)).receipt.refs.request, receipt.refs.request);
    await member.receipt(latest.id, 403);
    await f.get("operator", p.path + "&receipt=" + latest.id, 403);
    await f.get("contributor", p.path, 404);
    assert.equal((await f.get(login, "/workspace/security?" + p.query + "&preview=1")).history, undefined);
  }
});

test("#183 reject stale, cross-project and caller-supplied history selectors", async t => {
  const f = await fixture(t);
  const { query, path, timeline, receipt } = await f.panel("owner");
  const [{ id }] = (await timeline()).entries;
  assert.equal((await f.request("owner", path, "POST")).status, 403);
  for (const extra of ["scope=x", "project=" + b, "actor=auditor", "now=0", "model=example-model", "issue=42",
    "receipt=", "receipt=invalid", "receipt=" + id + "&before=" + id, "receipt=" + id + "&receipt=" + id,
    "before=1", "repo=" + ra, "evidence=" + id, "preview=1"]) await f.get("owner", path + "&" + extra, 404);
  for (const [name, value, status] of [["project", b, 404], ["stamp", "stale", 412], ["revision", "old", 409]] as const) {
    const altered = new URLSearchParams(query);
    altered.set(name, value);
    await f.get("owner", "/workspace/history?" + altered + "&receipt=" + id, status);
  }
  await receipt("f".repeat(64), 412);
  f.draft.memberships.find(g => g.login === "owner" && g.project === a)!.role = "contributor";
  const revision = f.publish();
  await receipt(id, 409);
  await (await f.panel("owner", revision)).receipt(id, 403);
});

test("#183 a split or newly shared repository requires every affected project's review role", async t => {
  const f = await fixture(t);
  const p = await f.panel("partial");
  const [{ id }] = (await p.timeline()).entries;
  const { sequence, ...entry } = inspectHistory(f.cfg, item).rows[0];
  appendReceipt(f.cfg, { ...entry, kind: "expired", reason: "expired", projects: [] });
  assert.equal((await p.timeline()).entries.length, 3);
  appendReceipt(f.cfg, { ...entry, projects: [fingerprint(a), fingerprint(b)] });
  // The principal owns the current project but cannot read the historical one.
  assert.deepEqual(await p.read(), { status: "empty" });
  await p.receipt(id, 403);
  const audit = await f.panel("auditor");
  assert.equal((await audit.timeline()).entries.length, 4);
  f.draft.projects.find(project => project.id === b)!.repositories.push(ra);
  f.draft.memberships.find(g => g.login === "auditor" && g.project === b)!.role = "contributor";
  const revision = f.publish();
  await audit.receipt(id, 409);
  await (await f.panel("auditor", revision)).receipt(id, 403);
  assert.equal((await (await f.panel("owner", revision)).receipt(id)).receipt.id, id);
});

test("#183 pagination and expiry never serve an old receipt from a previous read", async t => {
  const f = await fixture(t);
  const { sequence, ...entry } = inspectHistory(f.cfg, item).rows[0];
  for (let n = 0; n < 18; n++) appendReceipt(f.cfg, { ...entry, request: fingerprint(n) });
  const p = await f.panel("owner");
  const page = await p.timeline();
  assert.equal(page.entries.length, 20);
  const earlier = await f.get("owner", p.path + "&before=" + page.before);
  assert.equal(earlier.entries.length, 1);
  assert.equal(earlier.before, undefined);
  const [{ id }] = earlier.entries;
  await p.receipt(id);
  f.cfg.actionHistoryDays = 1;
  assert.ok((await p.receipt(id)).refreshIn > 0);
  pruneHistory(f.cfg, f.now() + 86_400_000);
  await p.receipt(id, 412);
  assert.deepEqual(await p.read(), { status: "empty" });
});

test("#183 integrity failure withholds receipts and global ranges from the item and direct API", async t => {
  const f = await fixture(t);
  const p = await f.panel("owner");
  const [{ id }] = (await p.timeline()).entries;
  const dir = join(f.cfg.dataDir, "action-events");
  renameSync(join(dir, readdirSync(dir)[0]), join(f.cfg.dataDir, "missing"));
  assert.deepEqual(await p.read(), { status: "damaged" });
  assert.deepEqual(await p.receipt(id, 503), { error: "unavailable" });
});

test("#183 earlier activity views also withhold calls from a former shared project", async t => {
  const f = await fixture(t);
  const journal = actionJournal(f.cfg, f.now);
  const [event] = journal.records(item);
  assert.equal(event.type, "decision");
  // The old audience included a second project. Today's repository map
  // alone would let the partial owner see its labels and activity counts.
  journal.append({ ...event, decision: "ec9cace5-7cee-489f-827c-ec4b56c96eae",
    request: fingerprint("shared"), status: "deny", reasons: ["authority"],
    detail: { ...event.detail, projects: [fingerprint(a), fingerprint(b)] } });
  const data = async (login: string) => {
    const panel = await f.panel(login);
    return f.get(login, "/workspace/security?" + panel.query);
  };
  const scoped = await data("partial");
  assert.equal(scoped.history.status, "empty");
  assert.equal(scoped.agent.calls, undefined);
  assert.equal(scoped.agent.observed, undefined);
  const full = await data("auditor");
  assert.equal(full.agent.calls.length, 2);
  assert.equal(full.agent.observed, 1);

  // A queue restore must enforce the original membership on recovery
  // summaries and owner controls as well as on the receipt timeline.
  const run = loadRun(f.cfg, runKey(f.key))!;
  run.authority!.projects.push(fingerprint(b));
  const restored = await executionFixture(t, false);
  saveRun(restored.cfg, run);
  assert.deepEqual(projectExecutions(restored.cfg, "partial", restored.revision, ra, 42), []);
  assert.equal(projectExecutions(restored.cfg, "auditor", restored.revision, ra, 42).length, 1);
});
