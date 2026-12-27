import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { actionFixture } from "./security-action-fixture.ts";
import { adoptionFixture, a, ra } from "./security-adoption-fixture.ts";
import { reviewFixture } from "./action-review-fixture.ts";
import { actionService, type ActionHost } from "./security-actions.ts";
import { executionRunner, type ExecutionSpec } from "./execution-runner.ts";
import { recordingAgent } from "./agent-calls.ts";
import type { AgentRoute } from "./agent-routes.ts";
import { registerSession } from "./agent-limits.ts";
import { actionJournal, fingerprint } from "./security-action-events.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { inspectHistory } from "./action-history.ts";
import { derivativeRecord, sourceRef } from "./security-provenance.ts";
import { digest } from "./security-manifest.ts";
import type { ReviewProvider, ReviewRule } from "./action-reviews.ts";
import type { Config } from "./config.ts";

function confirm(desk: { provider: ReviewProvider; process: () => void }, choice: "approve" | "refuse" = "approve") {
  const { provider, process } = desk;
  const pending = provider.list("owner", ra).filter(r => r.status === "pending");
  assert.equal(pending.length, 1);
  const { id } = pending[0];
  const read = () => provider.detail("owner", ra, 42, id)!;
  const view = read();
  assert.ok(view.reference);
  assert.ok(provider.submit("owner", ra, 42, id, view.reference, choice));
  assert.equal(read().status, "submitted");
  process();
  process();
  assert.equal(read().status, choice === "approve" ? "approved" : "refused");
  return { view, read };
}

async function example(t: TestContext) {
  const f = await actionFixture(t), bare = adoptionFixture(t);
  const cfg: Config = { ...bare.cfg, allowedUsers: ["contributor"], policySources: {},
    securityProfiles: { mode: "off" }, agentExecution: { deployment: "test", target: "off-east", mandates: [] } };
  const { facts, documents } = f;
  const r = facts.record;
  Object.assign(r, { binding: bare.revision, initiator: { user: "contributor" } });
  facts.target!.visibility = "private";
  facts.evidence = [];
  const rule: ReviewRule = {
    revision: "assistant-1", expiresAt: f.now() + 60_000, exclusions: ["transcripts"], require: "session",
  };
  const host: ActionHost = { ...f.host, lookup: () => structuredClone(facts), load: () => cfg,
    review: { rule: () => rule, inspect: () => true } };
  const registration = { repo: ra, issue: 42, owner: "contributor" };
  registerSession(cfg, { ...registration, session: r.session });
  const first = documents.registry.get("road-guide")!;
  const handling = { ...first.handling, audiences: ["engine-team", "second-team"] };
  const source = documents.attach("guide", "Synthetic OFF guide.", handling);
  function prompt(n: number, inputs = [source]) {
    const content = "OFF example prompt " + n;
    const row = derivativeRecord({ kind: "prompt", inputs, content, revision: String(n),
      id: "prompt", authority: "workbench", scope: first.scope, handling });
    documents.registry.set(row.id, row);
    documents.live.set(row.id, { ...row, access: true });
    facts.root = sourceRef(row);
    r.payload = Buffer.from(content);
    r.request = "call-" + n;
    r.correlation = "assistant-" + n;
    r.attempt = "attempt-" + n;
  }
  prompt(1);
  const start = (route: AgentRoute = "model") => {
    const agent = recordingAgent(host, [{ key: "current", route }]);
    assert.ok(agent.ready, JSON.stringify(agent));
    return agent;
  };
  return { ...f, host, r, rule, cfg, prompt, start, registration, handling, source };
}

test("#181 one bounded session covers distinct OFF prompts, each with its own claim and outcome", async t => {
  const f = await example(t);
  const first = f.start();
  assert.equal((await first.dispatch("current")).status, "review");
  f.prompt(2);
  const second = f.start();
  assert.equal((await second.dispatch("current")).status, "review");
  const { view } = confirm(second.reviews);
  assert.equal(view.kind, "session");
  assert.deepEqual(view.sources, [{ id: "guide", revision: "1" }]);
  assert.equal(view.payload, undefined);
  assert.equal(view.model, "example-model");
  assert.equal(view.audience, "engine-team");
  assert.equal(view.expiresAt, f.rule.expiresAt);
  for (const n of [2, 3, 4]) {
    f.prompt(n);
    const agent = f.start();
    assert.equal((await agent.dispatch("current")).status, "allow");
    assert.deepEqual((await agent.dispatch("current")).reasons, ["claimed"]);
    assert.deepEqual(agent.receipts().map(r => r.digest), [digest(f.r.payload)]);
  }
  const events = actionJournal(f.cfg, f.now).records(fingerprint(policyWorkItem(ra, "issue", 42)));
  const effects = events.filter(e => e.type === "outcome");
  assert.equal(effects.length, 3);
  assert.equal(new Set(effects.map(e => e.grant)).size, 1);
  assert.equal(new Set(effects.map(e => e.descriptor)).size, 3);
  assert.equal(new Set(effects.map(e => e.request)).size, 3);
  // The old prepared call is stale. Only a fresh preflight for the new prompt can reuse the scope.
  assert.equal(second.inspect("current").status, "deny");
  const rows = f.start().reviews.provider.list("owner", ra);
  assert.deepEqual(rows.map(row => row.status), ["approved"]);
  const files = join(f.cfg.dataDir, "action-reviews");
  for (const dir of readdirSync(files)) for (const name of readdirSync(join(files, dir)))
    assert.doesNotMatch(readFileSync(join(files, dir, name), "utf8"), /example-model|example-review-space|OFF example prompt|engine-team/);
});

test("#181 changing one session boundary at a time never reuses permission", async t => {
  const f = await example(t), first = f.start();
  await first.dispatch("current");
  confirm(first.reviews);
  const { r, facts, host } = f;
  f.prompt(2);
  const inspect = () => {
    const agent = recordingAgent(host, [{ key: "current", route: "model" }]);
    return agent.ready ? agent.inspect("current").status : "deny";
  };
  assert.equal(inspect(), "allow");
  for (const patch of [{ model: "review-model" }, { audience: "second-team" }, { service: "another-service" },
      { provider: "unknown" }, { sourceRevision: "later" }, { tool: "write-note" }, { operation: "transfer" },
      { destination: "elsewhere" }, { session: "new" }]) {
    const save = structuredClone(r);
    const audience = facts.target!.audience;
    if (patch.audience) facts.target!.audience = patch.audience;
    if (patch.session) registerSession(f.cfg, { ...f.registration, session: patch.session });
    Object.assign(r, patch);
    assert.notEqual(inspect(), "allow", JSON.stringify(patch));
    for (const k of Object.keys(patch)) if (!Object.hasOwn(save, k)) Reflect.deleteProperty(r, k);
    Object.assign(r, save);
    facts.target!.audience = audience;
  }
  f.prompt(3, [f.source, f.documents.attach("extra", "Additional input", f.handling)]);
  assert.equal(inspect(), "review");
  f.prompt(4);
  assert.equal(inspect(), "allow");
  facts.limits.push({ operations: [], models: [], tools: [], audiences: [], destinations: [] });
  assert.equal(inspect(), "deny");
  facts.limits.pop();
  f.documents.live.get("guide")!.revision = "2";
  assert.equal(inspect(), "deny");
  f.documents.live.get("guide")!.revision = "1";
  f.clock.now = f.rule.expiresAt;
  assert.equal(inspect(), "deny");
  assert.deepEqual(first.receipts(), []);
});

test("#181 exact approval does not survive one changed byte or a public target, even after claiming", async t => {
  for (const change of ["byte", "visibility", "revoke", "expiry", "policy", "during-claim"]) {
    const f = await reviewFixture(t);
    const { view } = confirm(f);
    assert.equal(view.digest, digest(f.facts.record.payload));
    assert.equal(view.kind, "exact");
    if (change === "byte") f.facts.record.payload[1] ^= 1;
    if (change === "visibility") f.facts.target!.visibility = "public";
    if (change === "revoke") f.host.review!.inspect = () => false;
    if (change === "expiry") f.clock.now = f.rule.expiresAt;
    if (change === "policy") f.rule.revision = "updated";
    if (change === "during-claim") {
      const lookup = f.host.lookup;
      let count = 0;
      f.host.lookup = key => {
        if (++count === 2) f.facts.record.payload[1] ^= 1;
        return lookup(key);
      };
    }
    assert.notEqual((await f.agent.dispatch(f.key)).status, "allow", change);
    assert.deepEqual(f.agent.receipts(), []);
  }
});

test("#181 exact claims cover duplicates, unknown replies stay unconfirmed, refusal needs genuine resubmission", async t => {
  const f = await reviewFixture(t);
  confirm(f, "refuse");
  assert.deepEqual((await f.agent.dispatch(f.key)).reasons, ["refused"]);
  assert.equal(f.provider.list("owner", ra).some(r => r.status === "pending"), false);
  f.rule.resubmission = "owner-revision-2";
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  const fresh = recordingAgent(f.host, [{ key: f.key, route: "report" }]);
  assert.ok(fresh.ready);
  assert.equal((await fresh.dispatch(f.key)).status, "review");
  const { read } = confirm(fresh.reviews);
  const result = await Promise.all([fresh.dispatch(f.key), fresh.dispatch(f.key)]);
  assert.deepEqual(result.map(r => r.status).sort(), ["allow", "deny"]);
  assert.equal(fresh.receipts().length, 1);
  assert.equal(read().status, "confirmed");

  const g = await example(t);
  g.rule.require = "exact";
  let calls = 0;
  g.host.receive = async () => { calls++; throw Error("lost response"); };
  const s = actionService(g.host);
  await s.dispatch("run");
  const uncertain = confirm(s.reviews(["run"]));
  assert.deepEqual((await s.dispatch("run")).reasons, ["unknown"]);
  assert.equal(uncertain.read().status, "unknown");
  g.r.request = "duplicate";
  assert.deepEqual((await s.dispatch("run")).reasons, ["claimed"]);
  assert.equal(calls, 1);
});

test("#181 public progress with verified content is automatic, a new audience or an export needs exact review", async t => {
  const f = await example(t);
  const { r, rule, facts, cfg } = f;
  delete rule.require;
  delete r.provider;
  delete r.model;
  r.operation = "transfer";
  r.audience = "all-readers";
  facts.target = { publication: false, routine: true, visibility: "public", audience: r.audience };
  cfg.securityProfiles = { mode: "foss", publicDestinations: [r.destination!] };
  const content = "Progress on issue 42";
  const workItem = policyWorkItem(ra, "issue", 42);
  r.payload = Buffer.from(content);
  facts.root = f.documents.attach("comment", content, { ...f.handling, categories: ["public"], audiences: [r.audience] });
  facts.evidence = [{
    project: a, projectRevision: "FOSS:1", workItem, repo: ra, bindingRevision: r.binding, source: "public-content-check",
    kind: "machine-check", measure: { id: "FOSS-PUBLIC", revision: 1 }, result: "passed", at: f.now(),
    inputs: { sourceRevision: r.sourceRevision, destination: r.destination!, payloadDigest: digest(content), audience: r.audience },
  }];
  const agent = f.start("report");
  assert.equal((await agent.dispatch("current")).status, "allow");
  assert.deepEqual(agent.reviews.provider.list("owner", ra), []);
  const service = actionService(f.host);
  const desk = service.reviews(["current"]);
  r.request = "changed-readers";
  facts.target.newAudience = true;
  assert.equal((await service.dispatch("current")).status, "review");
  assert.equal(desk.provider.list("owner", ra)[0].kind, "exact");
  facts.target.newAudience = false;
  r.operation = "export";
  rule.require = "session";
  assert.equal((await service.dispatch("current")).status, "review");
  assert.equal(desk.provider.list("owner", ra).find(v => v.status === "pending")!.kind, "exact");
  delete rule.require;
  r.operation = "transfer";
  // Even the very same progress text and passing content check cannot
  // clear the restrictions of a contributing customer excerpt.
  const forbidden = derivativeRecord({ id: "private-comment", kind: "note", revision: "1",
    authority: "workbench", scope: { repo: ra, issue: 42, projects: [a] },
    inputs: [f.documents.connected[1]], content, handling: { ...f.handling, audiences: [r.audience] } });
  f.documents.registry.set(forbidden.id, forbidden);
  f.documents.live.set(forbidden.id, { ...forbidden, access: true });
  facts.root = sourceRef(forbidden);
  const result = await service.dispatch("current");
  assert.equal(result.status, "deny");
  assert.ok(result.reasons.includes("source-audience"));
  assert.equal(desk.provider.list("owner", ra).some(v => v.status === "pending"), false);
  assert.equal(f.received.length, 0);
});

test("#181 disclosure measures force exact review, missing verification remains blocked", async t => {
  const f = await reviewFixture(t);
  f.rule.require = "session";
  f.facts.target!.publication = false;
  const s = actionService(f.host);
  const desk = s.reviews(["result"]);
  assert.equal((await s.dispatch("result")).status, "review");
  assert.equal(confirm(desk).view.kind, "exact");
  const r = f.facts.record;
  r.operation = "tool-write";
  r.tool = "write-note";
  r.args = Buffer.from('{"number":42}');
  f.facts.argumentRoot = f.documents.attach("args", '{"number":42}', f.documents.live.get("road-guide")!.handling);
  f.facts.inventory.tools.push("write-note");
  assert.ok((await s.dispatch("result")).reasons.includes("verification"));
  assert.ok(!desk.provider.list("owner", ra).some(v => v.status === "pending"));
  assert.equal(f.received.length, 0);
});

test("#181 the final clock and review adapter cannot go stale during authorisation", async t => {
  const f = await reviewFixture(t);
  confirm(f);
  const review = f.host.review!;
  delete f.host.review;
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  f.host.review = review;
  const inspect = review.inspect;
  let reads = 0;
  const lookup = f.host.lookup;
  f.host.lookup = key => { reads++; return lookup(key); };
  review.inspect = (reader, r) => {
    if (reads >= 2) f.clock.now = f.rule.expiresAt;
    return inspect(reader, r);
  };
  assert.equal((await f.agent.dispatch(f.key)).status, "deny");
  assert.deepEqual(f.agent.receipts(), []);
});

for (const mode of ["resume", "retry"] as const) test("#182 bounded consent on " + mode, async t => {
  const f = await example(t);
  const spec: ExecutionSpec = {
    mode: "initial", runtime: "recording", role: "builder", model: f.r.model!,
    task: "roads", head: "head-1", checkpoint: "checkpoint-1", verified: true,
    steps: [{ key: "current", route: "model", step: "analysis" }],
  };
  const runner = executionRunner({ ...f.host, work: () => spec, queued: () => ["original"] });
  assert.ok(runner.queue("original"));
  assert.equal((await runner.dispatch("original")).reason, "approval");
  confirm(runner.reviews("original")!);
  const correlation = f.r.correlation;
  f.prompt(2);
  if (mode === "retry") {
    f.r.session = "fresh-session";
    registerSession(f.cfg, { ...f.registration, session: f.r.session });
  }
  spec.mode = mode;
  spec.previous = "original";
  assert.equal(runner.queue("next"), false);
  f.r.correlation = correlation;
  assert.ok(runner.queue("next"));
  const view = await runner.dispatch("next");
  if (mode === "retry") {
    assert.equal(view.reason, "approval");
    confirm(runner.reviews("next")!);
    assert.equal((await runner.dispatch("next")).status, "confirmed");
  } else assert.equal(view.status, "confirmed");
  assert.equal(f.received.length, 0);
});

for (const route of ["model", "read-issue"] as const) test("#183 a session approval is distinct from each recorded " + route + " call", async t => {
  const f = await example(t);
  if (route === "read-issue") {
    const { r, facts } = f;
    delete r.provider;
    delete r.model;
    delete r.destination;
    delete r.audience;
    delete facts.target;
    r.tool = route;
    r.operation = "tool-read";
    r.args = Buffer.from('{"number":42}');
    facts.argumentRoot = f.documents.attach("args", '{"number":42}', f.handling);
    facts.inventory.tools.push(route);
  }
  const history = () => inspectHistory(f.cfg, fingerprint(policyWorkItem(ra, "issue", 42)), f.now());
  const agent = f.start(route);
  assert.equal((await agent.dispatch("current")).status, "review");
  assert.equal(confirm(agent.reviews).view.kind, "session");
  assert.deepEqual(agent.receipts(), []);
  const approval = history().rows;
  assert.deepEqual(approval.map(e => e.kind), ["pending", "review", "approved"]);
  assert.ok(approval[2].reviewer && approval[2].rule);
  assert.notEqual(approval[2].reviewer, approval[2].actor);
  assert.equal((await agent.dispatch("current")).status, "allow");
  f.r.request = "call-2";
  f.r.attempt = "attempt-2";
  if (route === "model") f.prompt(2);
  const next = f.start(route);
  assert.equal((await next.dispatch("current")).status, "allow");
  assert.equal(agent.receipts().length + next.receipts().length, 2);
  const { status, rows } = history();
  assert.equal(status, "verified");
  assert.deepEqual(rows.slice(approval.length).map(e => e.kind),
    ["allowed", "dispatch", "observed", "allowed", "dispatch", "observed"]);
  const [first, second] = rows.filter(e => e.kind === "observed");
  assert.ok(first.grant && first.session);
  assert.equal(first.grant, second.grant);
  assert.equal(first.session, second.session);
  assert.notEqual(first.request, second.request);
  assert.notEqual(first.attempt, second.attempt);
  assert.doesNotMatch(JSON.stringify(rows), /OFF example prompt|Synthetic OFF guide|number|contributor|owner|engine-team|session-42/);
});

test("#183 a host-only continuation and an exact export retain separate authority", async t => {
  const f = await example(t);
  const { r, rule } = f;
  delete rule.require;
  const service = actionService(f.host);
  r.operation = "continue";
  assert.equal((await service.dispatch("current")).status, "allow");
  r.request = "private-export";
  r.operation = "export";
  delete r.model;
  delete r.provider;
  assert.equal((await service.dispatch("current")).status, "review");
  assert.equal(confirm(service.reviews(["current"])).view.kind, "exact");
  assert.equal(f.received.length, 1);
  assert.equal((await service.dispatch("current")).status, "allow");
  assert.equal((await service.dispatch("current")).status, "deny");
  assert.deepEqual(f.received.map(e => e.operation), ["continue", "export"]);
  const { status, rows } = inspectHistory(f.cfg, fingerprint(policyWorkItem(ra, "issue", 42)), f.now());
  assert.equal(status, "verified");
  const observed = rows.filter(e => e.kind === "observed");
  assert.deepEqual(observed.map(e => e.operation), ["continue", "export"]);
  assert.equal(observed[0].grant, undefined);
  assert.ok(observed[1].grant);
  assert.equal(rows.filter(e => e.kind === "dispatch").length, 2);
  assert.equal(rows.filter(e => e.kind === "approved").length, 1);
});
