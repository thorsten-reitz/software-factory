import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { historyScope } from "../admin/workspace-links.ts";
import { a, b, c, ra, rc, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { actionFixture } from "./security-action-fixture.ts";
import { actionService, type ActionRecord } from "./security-actions.ts";
import { recordingAgent } from "./agent-calls.ts";
import type { AgentJob, AgentMandate } from "./agent-mandates.ts";
import { fossPolicy } from "./security-foss.ts";
import { guide } from "./security-source-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";

type Fixture = Awaited<ReturnType<typeof actionFixture>>;
const key = "example-model";
const dir = (f: Fixture) => join(f.root, "action-events");
const events = (f: Fixture) => readdirSync(dir(f)).map(file => JSON.parse(readFileSync(join(dir(f), file), "utf8")));
async function panel(f: Fixture, model: string, login = "owner", extra = "") {
  const params = new URLSearchParams({
    revision: f.revision, scope: historyScope(login, f.revision), repo: ra, project: a, model,
  });
  const res = await f.handle(new Request("https://factory.example.org/workspace/security?" + params + extra,
    { headers: { "x-forwarded-user": login } }));
  return { status: res.status, data: await res.json() };
}

test("#302 AC-3 a generic receiver cannot bypass a protected checkout through the action service", async t => {
  const f = await actionFixture(t);
  assert.equal(f.service.inspect(key).status, "allow");
  const file = join(f.root, "eligibility.json");
  f.cfg.deploymentEligibility = { version: 1, file };
  writeFileSync(file, JSON.stringify({ version: 1, rules: [
    { level: "project", id: a, profiles: ["strict-eu/v1"] },
  ], facts: [] }), { mode: 0o600 });
  assert.equal(f.service.inspect(key).status, "deny");
  assert.equal((await f.service.dispatch(key)).status, "deny");
  assert.equal(f.received.length, 0);
});

test("#178 active panel, scoped API and runner agree without logging reads or queuing routine reviews", async t => {
  const f = await actionFixture(t);
  const cases = [[key, "allow", "allowed"], ["review-model", "review", "approval"],
    ["other-model", "deny", "excluded-model"]];
  for (const [model, status, reason] of cases) {
    const { status: code, data } = await panel(f, model, "auditor");
    assert.equal(code, 200);
    const view = data.agent;
    assert.equal(view.status, status);
    assert.deepEqual(view.reasons, [reason]);
    assert.deepEqual(view.models, [key]);
    assert.equal(view.observed, undefined);
    assert.deepEqual(view.inherited, ["organisation"]);
    assert.doesNotMatch(JSON.stringify(view), /TOM-TRANSFER/);
    assert.equal(view.validUntil, new Date(f.facts.expiresAt).toISOString());
    const direct = f.service.inspect(model);
    assert.equal(direct.status, status);
    assert.deepEqual(view.reasons, direct.reasons);
    assert.doesNotMatch(JSON.stringify(data), /private-purpose|PRIVATE-ROAD-RULE|example:disclosure|session-42/);
  }
  assert.equal((await panel(f, key, "operator")).status, 403);
  for (const extra of ["&preview=1", "&model=other-model", "&provider=X", "&login=owner", "&evidence=passed"])
    assert.equal((await panel(f, key, "owner", extra)).status, 404);
  assert.equal((await panel(f, "not-a-choice")).status, 404);
  assert.equal(existsSync(dir(f)), false);
  assert.equal((await f.service.dispatch(key)).status, "allow");
  assert.equal(f.received.length, 1);
  assert.equal(events(f).length, 3);
  const { agent } = (await panel(f, key)).data;
  assert.equal(agent.observed, 1);
  assert.equal(agent.changes, 0);
  for (const [model, status] of cases.slice(1)) assert.equal((await f.service.dispatch(model)).status, status);
  assert.equal(f.received.length, 1);
  const log = events(f);
  assert.equal(log.filter(e => e.type === "review").length, 1);
  assert.equal(log.filter(e => e.type === "attempt").length, 1);
  assert.ok(log.every(e => e.format === "factory-action-event/v1" && e.actor && e.scope && e.policy && e.evidence));
  assert.doesNotMatch(JSON.stringify(log), /owner|session-42|example-model|segment|example:disclosure|off-demo/);
});

test("#178 background work retains the user, runner trust, resource grants and all linked projects", async t => {
  const f = await actionFixture(t);
  const { facts, service } = f;
  assert.equal(service.inspect(key).status, "allow");
  facts.resourceAccess = false;
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  facts.resourceAccess = true;
  facts.workflow = false;
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  facts.workflow = true;
  f.cfg.allowedUsers = ["partial", "auditor"];
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  facts.record.initiator = { user: "auditor" };
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  facts.record.initiator = { user: "partial" };
  assert.equal(service.inspect(key).status, "allow");
  facts.record.repo = repo;
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  facts.record.repo = ra;
  f.draft.memberships = f.draft.memberships.filter(g => g.login !== "partial");
  facts.record.binding = f.publish();
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  assert.equal(f.received.length, 0);
});

test("#178 a rebind or withdrawal after preview prevents dispatch, even before cached evidence expires", async t => {
  const f = await actionFixture(t);
  assert.equal(f.service.inspect(key).status, "allow");
  const due = f.now() + 50;
  await f.stage({ automatic: true, noticeOnly: true, notices: [
    { type: "withdraw", revision: f.pin.commit, project: "*", action: "send", effectiveAt: due },
  ] });
  assert.equal(f.service.inspect(key).validUntil, new Date(due).toISOString());
  f.clock.now = due;
  assert.equal((await f.service.dispatch(key)).status, "deny");
  f.draft.projects.find(p => p.id === b)!.repositories.push(ra);
  f.publish();
  assert.deepEqual((await f.service.dispatch(key)).reasons, ["authority"]);
  assert.equal(f.received.length, 0);
});

test("#178 service mandates bind independent jobs, resources, operations and expiry on every use", async t => {
  const f = await actionFixture(t);
  const { facts, service } = f;
  facts.record.initiator = { job: "triage" };
  assert.deepEqual((await service.dispatch(key)).reasons, ["mandate"]);
  const job: AgentJob = { service: facts.record.service, job: "triage", trigger: "dependency-update",
    deployment: "test", target: "factory-east", session: facts.record.session, repo: ra, projects: [a] };
  const mandate: AgentMandate = {
    ...job, ...facts.inventory, review: "SEC-42", revision: "1", reads: [facts.root.id],
    operations: ["model"], audiences: ["engine-team"], validFrom: f.now(), expiresAt: f.now() + 1,
  };
  // An inline mandate on the action can no longer grant service authority.
  Object.assign(facts, { mandate: { ...mandate, reviewed: true } });
  assert.deepEqual(service.inspect(key).reasons, ["mandate"]);
  f.cfg.agentExecution = { deployment: "test", target: job.target, mandates: [mandate] };
  const agent = recordingAgent(f.host, [{ key, route: "model" }], job);
  assert.ok(agent.ready);
  assert.equal(agent.inspect(key).status, "allow");
  facts.limits.push({ ...mandate, models: [] });
  assert.deepEqual((await agent.dispatch(key)).reasons, ["session-limit"]);
  facts.limits = [];
  f.clock.now++;
  assert.deepEqual((await agent.dispatch(key)).reasons, ["mandate"]);
  assert.equal(agent.receipts().length, 0);
  assert.equal(f.received.length, 0);
});

test("#178 FOSS requires matching evidence. Off still enforces inventory, scope, exact audience and grants", async t => {
  const { service, host, facts, received, documents } = await actionFixture(t);
  const bare = adoptionFixture(t);
  const cfg = { ...bare.cfg, allowedUsers: ["owner"] };
  host.load = () => cfg;
  const r = facts.record;
  Object.assign(r, { repo: rc, project: c, binding: bare.revision });
  const scope = { repo: rc, projects: [c], issue: 42 };
  const handling = { ...documents.live.get("road-guide")!.handling, categories: ["public" as const] };
  facts.root = documents.attach("published", guide, handling, undefined, scope);
  const workItem = policyWorkItem(rc, "issue", 42);
  cfg.securityProfiles = { mode: "foss", publicDestinations: [r.destination!] };
  const { revision } = fossPolicy("example", c, [], workItem);
  assert.deepEqual(service.inspect(key).reasons, ["approval"]);
  facts.evidence = [{
    ...facts.evidence[0], workItem, repo: rc, project: c, bindingRevision: bare.revision,
    projectRevision: revision, source: "public-content-check", kind: "machine-check",
    measure: { id: "FOSS-PUBLIC", revision: 1 },
  }];
  assert.equal(service.inspect(key).status, "allow");
  r.payload = Buffer.from("changed content");
  facts.root = documents.attach("changed", "changed content", handling, undefined, scope);
  assert.deepEqual((await service.dispatch(key)).reasons, ["approval"]);
  cfg.securityProfiles = { mode: "off" };
  assert.deepEqual(service.inspect(key).modes, ["off"]);
  assert.equal(service.inspect(key).status, "allow");
  facts.target!.audience = "all-readers";
  assert.deepEqual((await service.dispatch(key)).reasons, ["audience"]);
  facts.target!.audience = r.audience!;
  facts.target!.routine = false;
  assert.deepEqual(service.inspect(key).reasons, ["publication"]);
  facts.target!.routine = true;
  facts.inventory.destinations = [];
  assert.deepEqual((await service.dispatch(key)).reasons, ["inventory"]);
  facts.inventory.destinations = [r.destination!];
  facts.resourceAccess = false;
  assert.deepEqual((await service.dispatch(key)).reasons, ["authority"]);
  assert.equal(received.length, 0);
});

test("#178 require real operations and exact bindings, leave independent local editing available", async t => {
  const f = await actionFixture(t);
  const { record, inventory } = f.facts;
  const load = f.host.lookup;
  f.host.lookup = () => structuredClone(f.facts);
  for (const change of [{ operation: "merge" }, { operation: "production" }, { operation: "accept" },
    { operation: "constructor" }, { operation: ["model"] }, { tool: "shell" }, { model: undefined },
    { model: "a/b" }, { destination: undefined }, { provider: undefined }, { sourceRevision: "" }]) {
    f.host.lookup = () => ({ ...f.facts, record: { ...record, ...change } as ActionRecord });
    assert.equal((await f.service.dispatch(key)).status, "deny");
  }
  f.host.lookup = load;
  f.documents.live.get("road-guide")!.handling.destinations = [];
  assert.deepEqual((await f.service.dispatch(key)).reasons, ["source-destination"]);
  f.host.lookup = () => structuredClone(f.facts);
  delete record.model;
  delete record.provider;
  delete record.destination;
  delete record.audience;
  delete f.facts.target;
  record.operation = "edit-offline";
  assert.equal(f.service.inspect(key).status, "allow");
  record.operation = "source-read";
  assert.deepEqual(f.service.inspect(key).reasons, ["approval"]);
  record.operation = "tool-read";
  record.tool = "read-issue";
  record.args = Buffer.from('{"number":42}');
  f.facts.argumentRoot = f.documents.attach("read-args", '{"number":42}', f.documents.live.get("road-guide")!.handling);
  assert.ok(f.service.inspect(key).reasons.includes("inventory"));
  inventory.tools.push(record.tool);
  assert.equal(f.service.inspect(key).status, "review");
  record.operation = "tool-write";
  assert.equal(f.service.inspect(key).status, "deny");
  assert.equal(f.received.length, 0);
});

test("#178 one durable claim across workers. Ambiguous results are never replayed or counted as success", async t => {
  const f = await actionFixture(t);
  let count = 0;
  f.host.receive = async () => {
    count++;
    const log = events(f);
    assert.deepEqual(log.map(e => e.type).sort(), ["attempt", "decision"]);
    throw Error("private transport error");
  };
  const runs = await Promise.all([f.service.dispatch(key), actionService(f.host).dispatch(key)]);
  assert.deepEqual(runs.map(r => r.reasons), [["unknown"], ["claimed"]]);
  assert.equal(count, 1);
  assert.equal((await panel(f, key)).data.agent.observed, undefined);
  assert.ok(events(f).some(e => e.result === "unknown"));
  assert.doesNotMatch(JSON.stringify(events(f)), /private transport/);
  f.facts.record.attempt = "another-attempt";
  assert.deepEqual((await actionService(f.host).dispatch(key)).reasons, ["claimed"]);
  assert.equal(count, 1);
});

test("#178 recheck after the claim and refuse on storage/check failure", async t => {
  const f = await actionFixture(t);
  const lookup = f.host.lookup;
  let n = 0;
  f.host.lookup = k => {
    const data = lookup(k);
    if (++n > 1) data.record.payload = Buffer.from("replacement");
    return data;
  };
  assert.deepEqual((await f.service.dispatch(key)).reasons, ["changed"]);
  assert.ok(events(f).some(e => e.result === "stopped"));
  assert.equal(f.received.length, 0);
  f.host.lookup = () => { throw Error("private"); };
  assert.deepEqual(f.service.inspect(key).reasons, ["unavailable"]);
  const g = await actionFixture(t);
  writeFileSync(dir(g), "blocked");
  assert.deepEqual((await g.service.dispatch(key)).reasons, ["unavailable"]);
  assert.equal(g.received.length, 0);
});

test("#178 transfer, handover, export, tool writes and continuation retain their own checks", async t => {
  const f = await actionFixture(t);
  const { facts, service } = f;
  f.host.lookup = () => structuredClone(facts);
  const r = facts.record;
  r.operation = "continue";
  assert.deepEqual(service.inspect(key).reasons, ["approval"]);
  delete r.provider;
  delete r.model;
  // The model-specific decision cannot approve a different operation.
  r.operation = "transfer";
  assert.deepEqual(service.inspect(key).reasons, ["approval"]);
  delete facts.evidence[0].inputs.model;
  delete facts.evidence[0].inputs.provider;
  r.operation = "export";
  assert.deepEqual(service.inspect(key).reasons, ["publication"]);
  r.operation = "handover";
  assert.deepEqual(service.inspect(key).reasons, ["approval"]);
  r.operation = "transfer";
  assert.equal(service.inspect(key).status, "allow");
  r.operation = "tool-write";
  r.tool = "post";
  r.args = Buffer.from("draft=true");
  facts.argumentRoot = f.documents.attach("draft-args", "draft=true", f.documents.live.get("road-guide")!.handling);
  facts.inventory.tools = [r.tool];
  facts.target!.audience = "all-readers";
  assert.ok(service.inspect(key).reasons.includes("audience"));
  facts.target!.audience = r.audience!;
  assert.deepEqual((await service.dispatch(key)).reasons, ["verification"]);
  const disclosure = facts.evidence[0];
  facts.evidence.push({
    ...disclosure, kind: "machine-check", measure: { id: "TOM-CHANGE", revision: 1 },
    source: "example:ci-results", inputs: { ...disclosure.inputs, artefactDigest: disclosure.inputs.payloadDigest },
  });
  assert.equal(service.inspect(key).status, "allow");
  const approvedArgs = facts.argumentRoot;
  delete facts.argumentRoot;
  assert.ok((await service.dispatch(key)).reasons.includes("source-unavailable"));
  const restricted = f.documents.samples.get("combined")!;
  r.args = restricted.payload;
  facts.argumentRoot = restricted.root;
  assert.deepEqual((await service.dispatch(key)).reasons, ["source-destination"]);
  facts.argumentRoot = approvedArgs;
  assert.deepEqual((await service.dispatch(key)).reasons, ["source-changed"]);
  assert.equal(f.received.length, 0);
  r.args = Buffer.from("draft=true");
  f.host.receive = async () => "changed";
  assert.equal((await service.dispatch(key)).status, "allow");
  assert.equal((await panel(f, key)).data.agent.changes, 1);
  facts.target!.publication = true;
  assert.equal(service.inspect(key).status, "review");
});

test("#179 scoped attachment choices cannot clear lineage, grant access or disclose the excerpt", async t => {
  const f = await actionFixture(t);
  const sentinel = /OFF_CUSTOMER_SENTINEL|private-room|customer-terms|no-sharing|fragment|annex|recordDigest/;
  const { documents, service } = f;
  assert.equal((await panel(f, key, "owner", "&scenario=combined&scenario=guide")).status, 404);
  assert.equal((await panel(f, key, "owner", "&scenario=unrecognised")).status, 404);
  assert.equal((await panel(f, key, "owner", "&scenario=combined&classification=public")).status, 404);
  assert.equal((await panel(f, key, "owner", "&scenario=guide&inputs=guide")).status, 404);

  for (const scenario of ["combined", "branch", "export", "unknown"]) {
    if (scenario === "branch") documents.connected.pop();
    const { status, data } = await panel(f, key, "owner", "&scenario=" + scenario);
    assert.equal(status, 200);
    const { agent } = data;
    const locator = key + ":" + scenario;
    assert.deepEqual(agent.reasons, service.inspect(locator).reasons);
    assert.doesNotMatch(JSON.stringify(data), sentinel);
    assert.deepEqual(agent.models, []);
    if (scenario === "unknown") {
      assert.equal(agent.status, "review");
      assert.equal(agent.provenance.unresolved, true);
    } else {
      assert.deepEqual(agent.classification, ["customer", "internal", "sensitive"]);
      assert.ok(agent.provenance.sources.some((s: { kind: string }) => s.kind === "excerpt"));
      assert.deepEqual(agent.reasons, ["source-destination"]);
    }
    assert.equal((await service.dispatch(locator)).status, agent.status);
  }
  assert.equal(f.received.length, 0);
  const log = events(f);
  assert.equal(log.filter(row => row.type === "attempt").length, 0);
  assert.ok(log.some(row => row.sources.length === 8));
  assert.doesNotMatch(JSON.stringify(log), sentinel);

  const branch = key + ":branch";
  f.host.visible = (reader, ref) => reader !== "auditor" || ref.id !== "annex";
  const { agent } = (await panel(f, key, "auditor", "&scenario=branch")).data;
  assert.equal(agent.status, "deny");
  assert.equal(agent.provenance, undefined);
  assert.deepEqual(agent.classification, []);
  assert.deepEqual(agent.sources, []);
  const parent = documents.live.get("annex")!;
  parent.revision = "updated";
  assert.deepEqual((await service.dispatch(branch)).reasons, ["source-changed"]);
  parent.access = false;
  assert.deepEqual((await service.dispatch(branch)).reasons, ["source-access"]);
  documents.live.delete("annex");
  assert.deepEqual((await service.dispatch(branch)).reasons, ["source-unavailable"]);
  assert.equal(f.received.length, 0);
  assert.doesNotMatch(JSON.stringify(events(f)), sentinel);
  assert.equal((await service.dispatch(key)).status, "allow");
  assert.deepEqual(f.received.map(r => Buffer.from(r.payload).toString()), [guide]);
});

test("#179 a source or scope change invalidates a previously usable plan, including under a claim", async t => {
  const f = await actionFixture(t);
  const live = f.documents.live.get("road-guide")!;
  assert.equal((await panel(f, key)).data.agent.status, "allow");
  live.flags = { audiences: [] };
  assert.deepEqual((await f.service.dispatch(key)).reasons, ["source-audience"]);
  delete live.flags;
  f.facts.record.payload = Buffer.from("Untracked replacement");
  assert.deepEqual((await f.service.dispatch(key)).reasons, ["source-changed"]);
  f.facts.record.payload = Buffer.from(guide);
  f.facts.record.issue++;
  assert.equal((await panel(f, key)).status, 404);
  assert.ok((await f.service.dispatch(key)).reasons.includes("source-access"));
  f.facts.record.issue--;
  const before = f.host.lineage;
  let calls = 0;
  f.host.lineage = r => {
    if (++calls === 2) live.access = false;
    return before(r);
  };
  assert.deepEqual((await f.service.dispatch(key)).reasons, ["changed"]);
  assert.equal(f.received.length, 0);
  assert.equal((await panel(f, key)).data.agent.provenance, undefined);
});

test("#179 the item API withholds exact content bindings from a reader without source access", async t => {
  const f = await actionFixture(t);
  const get = async (path: string) => {
    const response = await f.handle(new Request("https://factory.example.org" + path,
      { headers: { "x-forwarded-user": "auditor" } }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const { ref } = (await get("/workspace/work")).items[0].contexts[0];
  const detail = await get("/workspace/work?ref=" + ref);
  const { stamp } = detail.actions.find((a: { kind: string }) => a.kind === "continue");
  const params = new URLSearchParams({
    ref, stamp, project: a, revision: f.revision, scope: historyScope("auditor", f.revision),
  });
  const url = "/workspace/security?" + params;
  const first = await get(url);
  assert.equal(first.agent.status, "allow");
  assert.equal(first.actions[0].bindings.payloadDigest, f.facts.root.fingerprint);
  f.host.visible = () => false;
  const hidden = await get(url);
  assert.equal(hidden.agent.provenance, undefined);
  assert.equal(hidden.agent.status, "allow"); // The actor still has access.
  assert.ok(!JSON.stringify(hidden).includes(f.facts.root.fingerprint));
  const blocked = await get(url + "&scenario=combined");
  assert.equal(blocked.agent.status, "deny");
  assert.ok(!JSON.stringify(blocked).includes(f.documents.samples.get("combined")!.root.fingerprint));
  assert.equal(f.received.length, 0);
});
