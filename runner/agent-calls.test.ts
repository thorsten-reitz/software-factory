import assert from "node:assert/strict";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyScope } from "../admin/workspace-links.ts";
import { recordingAgent } from "./agent-calls.ts";
import { processLimits, projectCalls, registerSession, requestLimit } from "./agent-limits.ts";
import { executionRunner, type ExecutionHost, type ExecutionSpec } from "./execution-runner.ts";
import type { EffectClaim } from "./execution-effects.ts";
import { fingerprint } from "./security-action-events.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { inspectHistory } from "./action-history.ts";
import { resolveMandate, validExecution, type AgentJob, type AgentMandate } from "./agent-mandates.ts";
import { agentRoutes, routeStatus, type AgentRoute } from "./agent-routes.ts";
import { actionFixture } from "./security-action-fixture.ts";
import { a, b, ra } from "./security-adoption-fixture.ts";
import { guide } from "./security-source-fixture.ts";
import { digest } from "./security-manifest.ts";
import { derivativeRecord, sourceRef } from "./security-provenance.ts";
import type { ActionFacts } from "./security-actions.ts";

const installation = { deployment: "test" as const, target: "off-east" };
const model = "example-model";
const service = "recording-assistant";
const job: AgentJob = { ...installation, job: "triage", trigger: "dependency-update", service,
  repo: ra, projects: [a], session: "session-42" };
const improve: AgentJob = { ...job, job: "improvement", trigger: "schedule" };
function grant(job: AgentJob, now: number): AgentMandate {
  return {
    ...job, revision: "1", review: "SEC-42", validFrom: now, expiresAt: now + 5000,
    reads: ["road-guide"], operations: ["source-read", "model", "transfer"], tools: [],
    models: ["example-assistant/example-model"], destinations: ["example-review-space"], audiences: ["engine-team"],
  };
}

test("#180 unique job and deployment match, all linked projects, narrower repository and session bounds", () => {
  const m = grant(job, 1000);
  assert.deepEqual(resolveMandate([m], job, 1000), m);
  assert.equal(resolveMandate([], job, 1000), undefined);
  assert.equal(resolveMandate([m, { ...m, revision: "2" }], job, 1000), undefined);
  for (const patch of [
    { service: "operator" }, { job: "improvement" }, { trigger: "schedule" }, { deployment: "production" },
    { target: "off-west" }, { repo: "off-demo/portal" }, { session: "session-43" }, { projects: [a, b] },
  ]) assert.equal(resolveMandate([m], { ...job, ...patch } as AgentJob, 1000), undefined);
  for (const patch of [
    { validFrom: 1001 }, { expiresAt: 1000 }, { revoked: true }, { review: "" },
    { operations: ["merge"] }, { operations: ["deploy"] }, { models: ["*"] }, { tools: ["shell"] },
    { reads: ["*"] }, { projects: [a, a] }, { unexpected: true }, { audiences: undefined },
  ]) assert.equal(resolveMandate([{ ...m, ...patch }] as AgentMandate[], job, 1000), undefined);
  const { repo, session, ...project } = m;
  assert.deepEqual(resolveMandate([project], { ...job, session: "new" }, 1000), project);
  assert.equal(validExecution({ ...installation, mandates: [m], credentials: true }), false);
  assert.equal(validExecution({ ...installation, mandates: [m, grant(improve, 1000)] }), true);
});

async function example(t: TestContext, independent?: AgentJob) {
  const f = await actionFixture(t);
  const mandate = grant(independent ?? job, f.now());
  f.cfg.agentExecution = { ...installation, mandates: independent ? [mandate] : [] };
  const steps: { key: string; route: AgentRoute }[] = [];
  const records = new Map<string, ActionFacts>();
  const lookup = f.host.lookup;
  f.host.lookup = key => records.get(key) ?? lookup(key);
  const handling = f.documents.live.get("road-guide")!.handling;
  function derive(facts: ActionFacts, kind: "summary" | "model-output", id: string, content: string) {
    const source = f.documents.registry.get("road-guide")!;
    const row = derivativeRecord({ id, kind, inputs: [facts.root], content, revision: "1",
      authority: source.authority, scope: source.scope, handling });
    f.documents.registry.set(id, row);
    f.documents.live.set(id, { ...row, access: true });
    facts.record.payload = Buffer.from(content);
    facts.root = sourceRef(row);
    facts.evidence[0].inputs.payloadDigest = row.fingerprint;
  }
  function add(route: AgentRoute, key: string = route) {
    const facts = structuredClone(f.facts);
    const r = facts.record;
    if (independent) r.initiator = { job: independent.job };
    r.operation = agentRoutes[route];
    r.request = "request-" + key;
    const disclosure = facts.evidence[0];
    if (route !== "model") {
      delete r.model;
      delete r.provider;
      delete disclosure.inputs.model;
      delete disclosure.inputs.provider;
    }
    if (route === "source" || route === "read-issue") {
      delete r.audience;
      delete r.destination;
      delete facts.target;
    }
    if (route === "read-issue" || route === "write-note") {
      r.tool = route;
      facts.inventory.tools.push(route);
      const text = JSON.stringify({ number: r.issue });
      r.args = Buffer.from(text);
      facts.argumentRoot = f.documents.attach("argument", text, handling);
    }
    facts.evidence.push({
      ...disclosure, source: "example:access-reviews", measure: { id: "TOM-ACCESS-REVIEW", revision: 1 },
      inputs: { resource: ra, grantRevision: r.binding },
    }, {
      ...disclosure, source: "example:ci-results", kind: "machine-check", measure: { id: "TOM-CHANGE", revision: 1 },
      inputs: { sourceRevision: r.sourceRevision, artefactDigest: digest(r.payload) },
    });
    steps.push({ route, key });
    records.set(key, facts);
    return facts;
  }
  function start() {
    const agent = recordingAgent(f.host, steps, independent);
    assert.ok(agent.ready, JSON.stringify(agent));
    return agent;
  }
  return { ...f, steps, add, start, mandate, derive };
}

test("#180 a lost host session record blocks a prepared call and a fresh preflight", async t => {
  const f = await example(t);
  f.add("model");
  const agent = f.start();
  renameSync(join(f.cfg.dataDir, "agent-limits"), join(f.cfg.dataDir, "held-limits"));
  assert.equal((await agent.dispatch("model")).status, "deny");
  assert.equal(agent.receipts().length, 0);
  assert.equal(recordingAgent(f.host, f.steps).ready, false);
});

test("#180 the controlled OFF receiver matches the UI and API, with a separate claim per observed effect", async t => {
  const f = await example(t);
  const cases: AgentRoute[] = ["source", "model", "read-issue", "write-note", "report", "handover"];
  for (const route of cases) f.add(route);
  const held = f.add("handover", "exact");
  held.target!.publication = true;
  const agent = f.start();
  assert.equal(agent.inspect("model").status, f.service.inspect(model).status);
  const panel = async () => {
    const query = new URLSearchParams({
      revision: f.revision, scope: historyScope("owner", f.revision), repo: ra, project: a, model,
    });
    const res = await f.handle(new Request("https://factory.example.org/workspace/security?" + query,
      { headers: { "x-forwarded-user": "owner" } }));
    assert.equal(res.status, 200);
    return (await res.json()).agent;
  };
  assert.equal((await panel()).status, "allow");
  for (const key of cases) {
    const result = await agent.dispatch(key);
    assert.equal(result.status, "allow", key + ": " + JSON.stringify(result));
    assert.equal("pending" in result && result.pending, false);
  }
  assert.deepEqual((await agent.dispatch("exact")).reasons, ["publication"]);
  assert.equal(agent.receipts().length, cases.length);
  assert.ok(agent.receipts().every(r => r.bytes === Buffer.byteLength(guide) && r.digest === digest(guide)));
  assert.ok(agent.receipts().some(r => r.route === "read-issue" && r.arguments));
  assert.equal(f.received.length, 0); // No passthrough to any caller-supplied transport.
  const ui = await panel();
  assert.equal(ui.observed, cases.length);
  assert.equal(ui.changes, 3);
  assert.deepEqual(ui.calls.map((c: { group: string }) => c.group).sort(),
    ["changes", "changes", "changes", "held", "reads", "reads", "sends"]);
  assert.deepEqual((await agent.dispatch("report")).reasons, ["claimed"]);
  assert.equal(agent.receipts().length, cases.length);
});

test("#180 no fallback to a shell, alternate tool, provider, audience, unreviewed report or action request", async t => {
  const f = await example(t);
  const facts = f.add("model");
  const report = f.add("report");
  const tool = f.add("read-issue");
  const agent = f.start();
  for (const key of ["subprocess", "deploy", "hook", "constructor", "continue", "export", "approve", "merge", "shell"]) {
    assert.equal((await agent.dispatch(key)).status, "deny");
    assert.equal(recordingAgent(f.host, [{ key: "model", route: key as AgentRoute }]).ready, false);
  }
  for (const patch of [{ model: "review-model" }, { provider: "unknown" }, { destination: "elsewhere" },
    { audience: "public" }, { operation: "continue" }, { service: "operator" }]) {
    const saved = facts.record;
    facts.record = { ...saved, ...patch } as typeof saved;
    assert.equal((await agent.dispatch("model")).status, "deny");
    facts.record = saved;
  }
  tool.record.args = Buffer.from('{"number":42,"hook":"extra"}');
  assert.equal((await agent.dispatch("read-issue")).status, "deny");
  report.target!.audience = report.record.audience = "public";
  assert.equal((await agent.dispatch("report")).status, "deny");
  assert.equal(agent.receipts().length, 0);
  assert.equal(f.received.length, 0);
  const stopped = f.add("write-note");
  stopped.phase = "check";
  assert.equal(recordingAgent(f.host, [{ key: "write-note", route: "write-note" }]).ready, false);
});

test("#180 a dependency job rechecks its own mandate at every step, including after claiming a publication", async t => {
  const f = await example(t, job);
  f.add("model");
  f.derive(f.add("triage"), "model-output", "recommendation", "Review the new dependency.");
  f.mandate.reads.push("recommendation");
  const agent = f.start();
  assert.equal((await agent.dispatch("model")).status, "allow");
  const cfg = f.cfg.agentExecution!;
  cfg.mandates = [grant(improve, f.now())];
  assert.deepEqual((await agent.dispatch("triage")).reasons, ["mandate"]);
  cfg.mandates = [{ ...f.mandate, reads: ["unrelated"] }];
  assert.equal((await agent.dispatch("triage")).status, "deny");
  cfg.mandates = [f.mandate];
  const lookup = f.host.lookup;
  let n = 0;
  f.host.lookup = key => {
    if (++n === 2) f.mandate.revoked = true;
    return lookup(key);
  };
  assert.deepEqual((await agent.dispatch("triage")).reasons, ["changed"]);
  assert.deepEqual(agent.receipts().map(r => r.route), ["model"]);
  assert.equal(f.received.length, 0);
});

test("#180 triage can recommend, improvement requires approved summaries, neither has a general-purpose write", async t => {
  for (const task of [job, improve]) {
    const f = await example(t, task);
    const facts = f.add(task.job);
    assert.equal(recordingAgent(f.host, f.steps, task === job ? improve : job).ready, false);
    assert.equal(recordingAgent(f.host, f.steps, task).ready, false); // raw guide
    if (task === improve) f.derive(facts, "summary", "approved-summary", "Checked connectivity.");
    f.derive(facts, "model-output", "proposal", "Review the proposed update.");
    f.mandate.reads.push("proposal");
    if (task === improve) {
      assert.equal(recordingAgent(f.host, f.steps, task).ready, false); // unapproved summary
      f.mandate.reads.push("approved-summary");
    }
    const agent = f.start();
    assert.equal((await agent.dispatch(task.job)).status, "allow");
    assert.deepEqual(agent.receipts().map(r => r.route), [task.job]);
    f.add("report");
    assert.equal(recordingAgent(f.host, f.steps, task).ready, false);
    f.cfg.agentExecution!.deployment = "production";
    assert.equal(recordingAgent(f.host, f.steps, task).ready, false);
  }
});

test("#180 every supported route is a test recording, never an unmediated or live deployment", () => {
  assert.deepEqual(Object.keys(agentRoutes).sort(), [
    "handover", "improvement", "model", "read-issue", "report", "source", "triage", "write-note",
  ]);
  for (const route of Object.keys(agentRoutes)) {
    assert.equal(routeStatus("recording", "test", route), "recording");
    for (const env of ["test", "staging", "production"] as const)
      assert.equal(routeStatus("claude-code", env, route), "unsupported");
    assert.equal(routeStatus("recording", "staging", route), "unsupported");
    assert.equal(routeStatus("recording", "production", route), "unsupported");
  }
});

function execution(f: Awaited<ReturnType<typeof example>>) {
  const plans = new Map<string, ExecutionSpec>();
  const host: ExecutionHost = { ...f.host, queued: () => [...plans.keys()], work: key => plans.get(key)! };
  function plan(key: string, patch: Partial<ExecutionSpec> = {}) {
    plans.set(key, {
      mode: "initial", runtime: "recording", role: "builder", model, verified: true,
      task: "roads", head: "head-1", checkpoint: "checkpoint-1",
      steps: f.steps.map(s => ({ ...s, step: s.key })), ...patch,
    });
  }
  return { host, plan };
}

for (const lost of ["report", "handover"]) test("#182 reconcile a lost " + lost + " reply after restart without repeating either write", async t => {
  const f = await example(t);
  const report = f.add("report"), handover = f.add("handover");
  const { host, plan } = execution(f);
  plan("publish");
  const destination: EffectClaim[] = [];
  host.recorded = async claim => {
    destination.push(claim);
    if (claim.request === fingerprint("request-" + lost)) throw Error("Lost acknowledgement");
  };
  const runner = executionRunner(host);
  assert.ok(runner.queue("publish"));
  if (lost === "handover") assert.equal((await runner.dispatch("publish")).status, "queued");
  const uncertain = await runner.dispatch("publish");
  assert.equal(uncertain.status, "unknown");
  assert.equal(uncertain.last?.operation, lost === "handover" ? "transfer" : undefined);
  const restarted = executionRunner(host);
  assert.equal((await restarted.dispatch("publish")).status, "unknown");
  assert.equal((await restarted.investigate("publish")).status, "unknown");
  host.observe = async query => {
    const receipt = destination.find(d => d.effect === query.effect);
    if (!receipt) return;
    const { effect, attempt, binding } = receipt;
    return { effect, attempt, binding, at: f.now(), evidence: fingerprint(receipt), final: true, result: "changed" };
  };
  const resolved = await restarted.investigate("publish");
  assert.equal(resolved.status, lost === "report" ? "queued" : "confirmed");
  const done = await restarted.dispatch("publish");
  assert.equal(done.status, "confirmed");
  assert.equal(done.last?.operation, "handover");
  const calls = projectCalls(host, "owner", { repo: ra, workItem: policyWorkItem(ra, "issue", 42),
    revision: f.revision }, new Map());
  assert.deepEqual(calls?.map(c => c.group), ["changes", "changes"]);
  assert.equal((await executionRunner(host).dispatch("publish")).status, "confirmed");
  assert.deepEqual(destination.map(d => d.request), [report, handover].map(r => fingerprint(r.record.request)));
  assert.equal(f.received.length, 0);
});

test("#182 revoking triage after analysis holds the recommendation while a separate improvement mandate still works", async t => {
  const f = await example(t, job);
  const { host, plan } = execution(f);
  const analysis = f.add("model");
  f.derive(f.add("triage"), "model-output", "recommendation", "Review the dependency.");
  f.mandate.reads.push("recommendation");
  plan("dependency", { job });

  const other = { ...improve, session: "improvement-42" };
  registerSession(f.cfg, { session: other.session!, repo: ra, issue: 42, owner: "owner" });
  const proposal = f.add("improvement");
  proposal.record = { ...proposal.record, session: other.session, attempt: "attempt-2", correlation: "proposal-42",
    initiator: { job: other.job } };
  f.derive(proposal, "summary", "approved-summary", "Checked connectivity.");
  f.derive(proposal, "model-output", "proposal", "Review the proposal.");
  const permission = grant(other, f.now());
  permission.reads.push("approved-summary", "proposal");
  f.cfg.agentExecution!.mandates.push(permission);
  plan("improve", { job: other, steps: [{ key: "improvement", route: "improvement", step: "propose" }] });

  const calls: string[] = [];
  host.recorded = async claim => { calls.push(claim.request); };
  const runner = executionRunner(host);
  assert.ok(runner.queue("dependency"));
  assert.ok(runner.queue("improve"));
  assert.equal((await runner.dispatch("dependency")).status, "queued");
  f.mandate.revoked = true;
  runner.recheck();
  assert.equal(runner.status("dependency").reason, "revoked");
  assert.equal((await runner.dispatch("dependency")).status, "blocked");
  assert.equal((await runner.dispatch("improve")).status, "confirmed");
  assert.deepEqual(calls, [analysis, proposal].map(r => fingerprint(r.record.request)));
});

test("#182 an owner tool restriction during cooldown prevents the resumed call, including before request processing", async t => {
  const f = await example(t);
  const { host, plan } = execution(f);
  const first = f.add("write-note", "first"), next = f.add("write-note", "next");
  plan("initial");
  const calls: string[] = [];
  host.recorded = async claim => { calls.push(claim.effect); };
  const runner = executionRunner(host);
  assert.ok(runner.queue("initial"));
  assert.equal((await runner.dispatch("initial")).status, "queued");
  for (const facts of [first, next]) {
    facts.record.attempt = "attempt-2";
    facts.record.request += "-resume";
  }
  plan("resume", { mode: "resume", previous: "initial", notBefore: f.now() + 60_000 });
  assert.ok(runner.queue("resume"));
  assert.equal((await runner.dispatch("resume")).status, "queued");
  const item = { repo: ra, workItem: policyWorkItem(ra, "issue", 42), revision: f.revision };
  const history = projectCalls(host, "owner", item, new Map([["write-note", "OFF note"]]));
  const tool = history?.flatMap(c => c.options).find(o => o.field === "tool");
  assert.ok(tool && requestLimit(f.cfg, "owner", f.revision, ra, 42, tool.review));
  runner.recheck();
  assert.equal(runner.status("resume").reason, "permission");
  processLimits(f.cfg);
  f.clock.now += 60_000;
  const held = await executionRunner(host).dispatch("resume");
  assert.equal(held.status, "blocked");
  assert.equal(held.last?.operation, "tool-write");
  assert.equal(calls.length, 1);
});

test("#182 a replacement mandate cannot acquire an existing job on resume", async t => {
  const f = await example(t, job);
  const analysis = f.add("model");
  const { host, plan } = execution(f);
  plan("dependency", { job });
  const runner = executionRunner(host);
  assert.ok(runner.queue("dependency"));
  analysis.record.attempt = "attempt-2";
  analysis.record.request = "new-model-request";
  plan("resume", { job, mode: "resume", previous: "dependency" });
  f.cfg.agentExecution!.mandates = [{ ...f.mandate, revision: "replacement" }];
  assert.equal(runner.queue("resume"), false);
  f.cfg.agentExecution!.mandates = [f.mandate];
  assert.ok(runner.queue("resume"));
  assert.equal((await runner.dispatch("resume")).status, "confirmed");
});

const coverage: { task?: AgentJob; routes: AgentRoute[] }[] = [
  { routes: ["source", "model", "read-issue", "write-note", "report", "handover"] },
  { task: job, routes: ["source", "model", "read-issue", "triage"] },
  { task: improve, routes: ["source", "model", "improvement"] },
];

test("#183 the tested history matrix includes every recording route", () => {
  assert.deepEqual([...new Set(coverage.flatMap(c => c.routes))].sort(), Object.keys(agentRoutes).sort());
});

for (const { task, routes } of coverage) test("#183 denied and received calls for " + (task?.job ?? "delegated work"), async t => {
  const f = await example(t, task);
  if (task === job) {
    f.mandate.tools.push("read-issue");
    f.mandate.operations.push("tool-read");
    f.mandate.reads.push("argument");
  }
  if (task === improve) f.mandate.reads.push("approved-summary");
  if (task) f.mandate.reads.push("proposal");
  const steps = routes.map(route => {
    const facts = f.add(route);
    if (task === improve) f.derive(facts, "summary", "approved-summary", "OFF_SUMMARY_SENTINEL");
    if (route === task?.job) f.derive(facts, "model-output", "proposal", "OFF_PROPOSAL_SENTINEL");
    return { route, facts };
  });
  const agent = f.start();
  for (const route of Object.keys(agentRoutes) as AgentRoute[]) {
    if (routes.includes(route)) continue;
    f.add(route);
    assert.equal(recordingAgent(f.host, [{ key: route, route }], task).ready, false, route);
  }
  const history = () => inspectHistory(f.cfg, fingerprint(policyWorkItem(ra, "issue", 42)), f.now());
  assert.deepEqual(history().rows, []);
  for (const { route, facts } of steps) {
    // Remove the resource grant after preflight. Even a matching mandate
    // cannot make an inaccessible input usable for this route.
    facts.resourceAccess = false;
    assert.equal((await agent.dispatch(route)).status, "deny", route);
    facts.resourceAccess = true;
  }
  assert.deepEqual(agent.receipts(), []);
  assert.deepEqual(history().rows.map(e => e.kind), routes.map(() => "blocked"));
  for (const route of routes) assert.equal((await agent.dispatch(route)).status, "allow", route);
  const received = agent.receipts(), { status, rows } = history();
  assert.equal(status, "verified");
  assert.deepEqual(received.map(r => r.route), routes);
  assert.equal(f.received.length, 0);
  for (const [index, receipt] of received.entries()) {
    const { record } = steps[index].facts;
    const events = rows.filter(e => e.request === fingerprint(receipt.request));
    const operation = agentRoutes[receipt.route];
    const result = ["source-read", "tool-read", "model"].includes(operation) ? "observed" : "changed";
    assert.deepEqual(events.map(e => e.kind), ["blocked", "allowed", "dispatch", result], receipt.route);
    const [denial, decision, dispatch, outcome] = events;
    assert.equal(denial.reason, "authority");
    assert.equal(outcome.operation, operation);
    assert.equal(outcome.actor, fingerprint(record.initiator));
    assert.equal(outcome.correlation, fingerprint(record.correlation));
    assert.equal(outcome.attempt, fingerprint(record.attempt));
    assert.equal(outcome.payload, receipt.digest);
    assert.equal(receipt.bytes, record.payload.length);
    assert.deepEqual(outcome.projects, [fingerprint(a)]);
    assert.equal(outcome.service, fingerprint(service));
    assert.equal(outcome.mandate, task ? fingerprint(f.mandate) : undefined);
    assert.equal(outcome.descriptor, decision.descriptor);
    assert.equal(outcome.descriptor, dispatch.descriptor);
    for (const field of [outcome.policy, outcome.evidence, outcome.source, outcome.result])
      assert.match(field!, /^[a-f0-9]{64}$/);
    if (!["source-read", "tool-read"].includes(operation)) {
      assert.ok(outcome.audience && outcome.target);
    }
  }
  assert.doesNotMatch(JSON.stringify(rows),
    /OFF_(SUMMARY|PROPOSAL)_SENTINEL|road-network guide|road-guide|session-42|engine-team|SEC-42|example-model|example-review-space|number/);
});
