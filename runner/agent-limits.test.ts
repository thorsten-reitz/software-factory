import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { historyScope } from "../admin/workspace-links.ts";
import { recordingAgent } from "./agent-calls.ts";
import { processLimits, registerSession, registeredSession, sessionLimited } from "./agent-limits.ts";
import { actionFixture } from "./security-action-fixture.ts";
import { a, ra } from "./security-adoption-fixture.ts";

const origin = "https://factory.example.org";
const key = "example-model";
type Choice = { review: string; token: string; field: string; state?: string };

async function example(t: TestContext) {
  const f = await actionFixture(t);
  f.cfg.agentExecution = { deployment: "test", target: "off-east", mandates: [] };
  const headers = (login: string) => ({ "x-forwarded-user": login });
  async function panel(login = "owner") {
    const get = async (path: string) => {
      const res = await f.handle(new Request(origin + path, { headers: headers(login) }));
      assert.equal(res.status, 200);
      return res.json();
    };
    const { ref } = (await get("/workspace/work")).items[0].contexts[0];
    const detail = await get("/workspace/work?ref=" + ref);
    const { stamp } = detail.actions.find((a: { kind: string }) => a.kind === "continue");
    const query = new URLSearchParams({ ref, stamp, scope: historyScope(login, f.revision), project: a, revision: f.revision });
    const data = await get("/workspace/security?" + query);
    const calls = data.agent.calls;
    const choices: Choice[] = calls.flatMap((row: { options: Choice[] }) => row.options);
    const post = (choice: Choice, patch = {}, extra = {}) => f.handle(new Request(origin + "/workspace/limits?" + query, {
      method: "POST", body: JSON.stringify({ review: choice.review, ...extra }),
      headers: { ...headers(login), "content-type": "application/json", origin, "x-csrf-token": choice.token, ...patch },
    }));
    return { calls, choices, post, data };
  }
  return { ...f, panel };
}

test("#180 only the current trusted item owner can confirm a narrow limit from a confirmed call", async t => {
  const f = await example(t);
  assert.equal((await f.service.dispatch(key)).status, "allow");
  assert.equal((await f.service.dispatch("review-model")).status, "review");
  assert.equal((await f.service.dispatch("other-model")).status, "deny");
  const { calls, choices, post } = await f.panel();
  assert.deepEqual(calls.map((c: { group: string }) => c.group).sort(), ["held", "refusals", "sends"]);
  const send = calls.find((c: { group: string }) => c.group === "sends");
  assert.equal(send.purpose, "build");
  assert.equal(send.operation, "model");
  assert.equal(send.target, "example-review-space");
  assert.equal(send.at, f.now());
  assert.equal(send.reason, "allowed");
  assert.deepEqual(choices.map(o => o.field), ["source", "provider", "model", "destination"]);
  assert.doesNotMatch(JSON.stringify(calls), /session-42|road-guide|OFF_CUSTOMER_SENTINEL|argumentDigest|fingerprint/);
  for (const login of ["partial", "auditor", "contributor"]) {
    const other = await f.panel(login);
    assert.equal(other.calls.length, 3);
    assert.deepEqual(other.choices, []);
    assert.equal((await other.post(choices[0])).status, 403);
  }
  assert.equal((await post(choices[0], { origin: "https://other.example" })).status, 403);
  assert.equal((await post(choices[0], { "x-csrf-token": choices[1].token })).status, 403);
  assert.equal((await post(choices[0], {}, { owner: "owner", session: "child" })).status, 403);
  assert.equal(sessionLimited(f.cfg, "session-42"), false);
  f.host.visible = () => false;
  assert.equal((await post(choices[0])).status, 412);
  assert.ok(!(await f.panel()).choices.some(o => o.field === "source"));
  f.host.visible = () => true;
  assert.equal((await post(choices[0])).status, 202);
  assert.equal((await f.panel()).choices[0].state, "pending");
  assert.equal(sessionLimited(f.cfg, "session-42"), true);
  assert.equal((await post(choices[0])).status, 412);
  f.cfg.allowedUsers = [];
  processLimits(f.cfg);
  assert.equal(sessionLimited(f.cfg, "session-42"), false);
  f.cfg.allowedUsers.push("owner");
  assert.equal((await f.panel()).choices[0].state, "refused");
  assert.equal(f.received.length, 1);
});

test("#180 a mid-session tool restriction holds prepared calls, resume and descendants but not a fresh session", async t => {
  const f = await example(t);
  const facts = structuredClone(f.facts);
  const r = facts.record;
  delete r.model;
  delete r.provider;
  r.tool = "write-note";
  r.operation = "tool-write";
  r.args = Buffer.from('{"number":42}');
  facts.argumentRoot = f.documents.attach("args", '{"number":42}', f.documents.live.get("road-guide")!.handling);
  facts.inventory.tools.push(r.tool);
  const disclosure = facts.evidence[0];
  delete disclosure.inputs.provider;
  delete disclosure.inputs.model;
  facts.evidence.push({ ...disclosure, source: "example:ci-results", kind: "machine-check",
    measure: { id: "TOM-CHANGE", revision: 1 }, inputs: { sourceRevision: r.sourceRevision, artefactDigest: facts.root.fingerprint } });
  const lookup = f.host.lookup;
  f.host.lookup = k => k === "write" ? structuredClone(facts) : lookup(k);
  const start = () => recordingAgent(f.host, [{ key: "write", route: "write-note" }]);
  const first = start();
  assert.ok(first.ready);
  assert.equal((await first.dispatch("write")).status, "allow");
  assert.equal(first.receipts().length, 1);
  r.request = "request-2";
  const prepared = start();
  assert.ok(prepared.ready);
  const registration = { repo: ra, issue: 42, owner: "owner" };
  registerSession(f.cfg, { ...registration, session: "child", parent: r.session });
  assert.throws(() => registerSession(f.cfg, { ...registration, session: "child", owner: "partial" }));
  assert.throws(() => registerSession(f.cfg, { ...registration, session: "orphan", parent: "missing" }));
  const { calls, choices, post } = await f.panel();
  assert.equal(calls[0].group, "changes");
  const tool = choices.find(o => o.field === "tool");
  assert.ok(tool);
  assert.equal((await post(tool)).status, 202);
  assert.deepEqual((await prepared.dispatch("write")).reasons, ["session-limit"]);
  assert.deepEqual(prepared.receipts(), []);
  processLimits(f.cfg);
  processLimits(f.cfg);
  assert.equal((await f.panel()).choices.find(o => o.field === "tool")?.state, "active");
  registerSession(f.cfg, { ...registration, session: "grandchild", parent: "child" });
  for (const session of ["session-42", "child", "grandchild"]) {
    r.session = session;
    assert.equal(registeredSession(f.cfg, session, ra, 42), true);
    assert.equal(registeredSession(f.cfg, session, ra, 43), false);
    assert.equal(sessionLimited(f.cfg, session), true);
    assert.deepEqual(start(), { ready: false, reason: "session-limit" });
  }
  assert.equal(f.service.inspect(key).status, "allow"); // Other uses of this session stay scoped.
  r.session = "fresh";
  r.request = "request-3";
  registerSession(f.cfg, { ...registration, session: r.session });
  assert.equal(sessionLimited(f.cfg, r.session), false);
  const fresh = start();
  assert.ok(fresh.ready);
  assert.equal((await fresh.dispatch("write")).status, "allow");
  assert.equal(fresh.receipts().length, 1);
});

test("#180 model, provider, source and destination limits hold actual calls and keep previous observations", async t => {
  for (const field of ["model", "provider", "source", "destination"]) {
    const f = await example(t);
    assert.equal((await f.service.dispatch(key)).status, "allow");
    const { choices, post } = await f.panel();
    const choice = choices.find(o => o.field === field)!;
    assert.equal((await post(choice)).status, 202);
    processLimits(f.cfg);
    f.facts.record.request = "new-call";
    assert.deepEqual((await f.service.dispatch(key)).reasons, ["session-limit"]);
    assert.equal(f.received.length, 1);
    const { data, calls } = await f.panel();
    assert.equal(data.agent.observed, 1);
    assert.equal(calls.find((c: { group: string }) => c.group === "refusals").reason, "session-limit");
  }
});
