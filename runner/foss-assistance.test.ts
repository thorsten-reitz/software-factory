import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { historyScope } from "../admin/workspace-links.ts";
import { inspectHistory } from "./action-history.ts";
import { recordingAgent } from "./agent-calls.ts";
import { projectCalls, registerSession, requestLimit } from "./agent-limits.ts";
import { decideFossSession } from "./foss-assistance.ts";
import { assistanceFixture } from "./foss-assistance-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, ra } from "./security-adoption-fixture.ts";
import { digest } from "./security-manifest.ts";

type Fixture = ReturnType<typeof assistanceFixture>;
const item = (f: Fixture) => ({ repo: f.repo, revision: f.binding, workItem: f.workItem });
const history = (f: Fixture) => inspectHistory(f.cfg, fingerprint(f.workItem), f.now()).rows;
function prepared(f: Fixture, key = "first") {
  const operation = f.steps.get(key)!.record.operation;
  const agent = recordingAgent(f.host, [{ key, route: operation === "model" ? "model" :
    operation === "source-read" ? "source" : "read-issue" }]);
  assert.ok(agent.ready, !agent.ready ? agent.reason : "");
  return agent;
}
async function deliver(f: Fixture, key = "first") {
  const agent = prepared(f, key);
  const result = await agent.dispatch(key);
  assert.equal(result.status, "allow", JSON.stringify(result));
  assert.equal(agent.receipts().length, 1);
  assert.deepEqual(agent.reviews.provider.list("owner", f.repo), []);
  return agent.receipts()[0];
}
function held(f: Fixture, key: string, reason: string) {
  const view = f.service.inspect(key);
  assert.equal(view.status, "deny");
  assert.ok(view.reasons.includes(reason), JSON.stringify(view));
  assert.equal(view.pending, false);
  assert.equal(f.received.length, 0);
}

test("#227 three distinct prompts, dynamic file selection and issue read use FOSS with separate claims", async t => {
  const f = assistanceFixture(t, { actor: "contributor", shared: true });
  const view = f.service.project("first", [], f.labels, "owner", item(f))!;
  assert.deepEqual(view.modes, ["foss"]);
  assert.equal(view.assistance?.revision, "FOSS-ASSISTANT:1");
  assert.equal(view.assistance?.sources, 3);
  assert.equal(f.service.project("first", [], f.labels, "partial", item(f)), undefined);
  assert.equal(history(f).length, 2); // One adoption from each project. Inspection spent nothing.
  const receipts = [await deliver(f)];
  const reply = f.derive("answer", "model-output", "Check the guide.", [f.first.root]);
  const read = f.step("read", "source-read");
  receipts.push(await deliver(f, "read"));
  const second = f.step("second", "model", [reply, read.root]);
  receipts.push(await deliver(f, "second"));
  const tool = f.step("issue", "tool-read");
  receipts.push(await deliver(f, "issue"));
  const summary = f.derive("summary", "summary", "Verify the end points.", [second.root, tool.root, tool.argumentRoot!]);
  f.step("third", "model", [summary]);
  receipts.push(await deliver(f, "third"));
  assert.deepEqual(receipts.map(r => r.route), ["model", "source", "model", "read-issue", "model"]);
  assert.equal(new Set(receipts.map(r => r.digest)).size, 5);
  assert.equal(receipts[3].arguments, digest(JSON.stringify({ number: 42 })));
  const rows = history(f).filter(r => r.operation !== "control");
  assert.equal(rows.length, 15);
  for (const r of receipts) {
    const events = rows.filter(e => e.request === fingerprint(r.request));
    assert.deepEqual(events.map(e => e.kind), ["allowed", "dispatch", "observed"]);
    assert.ok(events.every(e => e.payload === r.digest && e.at === f.now() && e.policy === events[0].policy &&
      e.evidence === events[0].evidence && e.actor === fingerprint({ user: "contributor" })));
  }
  assert.doesNotMatch(JSON.stringify([rows, view]), /Inspect the synthetic|Question first|guide-file|session-42|issue-number/);
  const retry = prepared(f, "third");
  assert.deepEqual((await retry.dispatch("third")).reasons, ["claimed"]);
  assert.equal(retry.receipts().length, 0);
});

test("#227 My Work reads display current limits and access status without publishing authority or spending calls", async t => {
  const f = assistanceFixture(t);
  const read = async (path: string, status = 200) => {
    const result = await f.handle(new Request("https://factory.example.org/workspace/" + path,
      { headers: { "x-forwarded-user": "owner" } }));
    assert.equal(result.status, status);
    const text = await result.text();
    for (const secret of [f.grants.revision, f.session.session, f.file.id, f.first.root.fingerprint, "Question first"])
      assert.ok(!text.includes(secret));
    return JSON.parse(text);
  };
  const { ref } = (await read("work")).items[0].contexts[0];
  const { stamp } = (await read("work?ref=" + ref)).actions.find((entry: { kind: string }) => entry.kind === "continue");
  const url = "security?" + new URLSearchParams({ project: a, revision: f.binding, ref, stamp, scope: historyScope("owner", f.binding) });
  const active = await read(url);
  assert.equal(active.agent.status, "allow");
  assert.equal(active.agent.assistance.maxCalls, 12);
  assert.equal(active.actions.find((row: { action: string }) => row.action === "review-access").ready, true);
  await read(url + "&approved=1", 404);
  f.grants.revision = fingerprint("updated grants");
  const stale = await read(url);
  assert.equal(stale.agent.status, "deny");
  assert.ok(stale.agent.reasons.includes("access-review"));
  f.access(a, "review-again");
  assert.equal((await read(url)).agent.status, "allow");
  assert.equal(history(f).length, 1);
  assert.deepEqual(f.received, []);
});

test("#227 only the reviewed option changes routine disclosure, with no direct test dispatch or fallback", async t => {
  const f = assistanceFixture(t, { soleOwner: true });
  await deliver(f);
  const other = f.step("next", "model");
  assert.equal((await f.service.dispatch("next")).status, "deny");
  assert.equal(f.received.length, 0);
  const authority = f.host.assistance;
  delete f.host.assistance;
  held(f, "next", "assistance-scope");
  other.phase = "build";
  other.record.service = "recording-assistant";
  assert.equal(f.service.inspect("next").status, "deny"); // Existing exact review has no independent owner.
  delete f.host.review;
  assert.deepEqual(f.service.inspect("next").reasons, ["approval"]);
  assert.equal(f.service.inspect("next").status, "review");
  f.host.assistance = authority;
  assert.equal(f.service.inspect("next").status, "review");
  f.cfg.securityProfiles = { mode: "off" };
  held(f, "first", "policy");
  assert.throws(() => f.decide(a), /active FOSS/);
});

test("#227 every shared project must adopt and supply current access evidence, independent of disclosure", async t => {
  const f = assistanceFixture(t, { shared: true, adopt: false, reviewAccess: false });
  assert.throws(() => decideFossSession(f.cfg, "partial", a, f.session, "adopt", f.now()));
  assert.throws(() => decideFossSession(f.cfg, "contributor", b, f.session, "adopt", f.now()));
  f.decide(a);
  held(f, "first", "assistance-scope");
  f.decide(b);
  f.access(a);
  f.first.evidence = [{ bindingRevision: f.binding, repo: f.repo, workItem: f.workItem, project: b,
    projectRevision: "FOSS:1", kind: "manual-review", result: "passed", at: f.now(), reviewer: "owner",
    source: "access-review", measure: { id: "FOSS-ACCESS", revision: 1 },
    inputs: { resource: f.repo, grantRevision: f.grants.revision } }];
  held(f, "first", "access-review");
  assert.deepEqual(f.service.reviews(["first"]).provider.list("author", f.repo), []);
  f.access(b);
  const agent = prepared(f);
  f.clock.now++;
  f.access(b, "stop", "failed");
  assert.ok((await agent.dispatch("first")).reasons.includes("access-review"));
  assert.equal(agent.receipts().length, 0);
  f.clock.now++;
  f.access(b, "refresh");
  f.grants.revision = fingerprint("collaborator removed");
  held(f, "first", "access-review");
  f.clock.now++;
  f.access(a, "new-grants");
  f.access(b, "new-grants");
  await deliver(f);
  f.step("second", "model");
  const second = prepared(f, "second");
  f.draft.memberships = f.draft.memberships.filter(g => g.project !== b || g.login !== "owner");
  f.publish();
  assert.equal((await second.dispatch("second")).status, "deny");
  assert.equal(second.receipts().length, 0);
});

test("#227 a stricter shared project and a changed configuration on a warm host hold all operations", async t => {
  const f = assistanceFixture(t, { shared: true });
  const path = join(f.root, "config.json");
  const original = JSON.parse(readFileSync(path, "utf8"));
  const config = { ...original, securityProfiles: f.cfg.securityProfiles, policySources: {},
    allowedUsers: f.cfg.allowedUsers, agentExecution: f.cfg.agentExecution };
  writeFileSync(path, JSON.stringify(config));
  const warm = f.load();
  f.host.load = () => warm;
  const agent = prepared(f);
  writeFileSync(path, JSON.stringify({ ...config, policySources: {
    service: { ...original.policySources.service, projects: [b], allowAuthorSignoff: [b] },
  } }));
  held(f, "first", "policy");
  assert.throws(() => decideFossSession(warm, "owner", a, f.session, "adopt", f.now()), /active FOSS/);
  assert.equal((await agent.dispatch("first")).status, "deny");
  assert.equal(agent.receipts().length, 0);
});

test("#227 each receiver, repository, saved revision and argument requires the matching authority", async t => {
  const f = assistanceFixture(t, { shared: true });
  for (const [key, change] of Object.entries({ provider: "another-provider", model: "another-model",
    audience: "another-team", destination: "another-room", repo: ra, issue: 43, service: "another-service" })) {
    const facts = f.step(key, "model");
    Object.assign(facts.record, { [key]: change });
    f.screen(facts);
    held(f, key, "assistance-scope");
  }
  const tool = f.step("tool", "tool-read");
  const agent = prepared(f, "tool");
  tool.record.args = Buffer.from('{"number":43}');
  f.screen(tool);
  assert.ok((await agent.dispatch("tool")).reasons.includes("assistance-scope"));
  assert.equal(agent.receipts().length, 0);
  tool.record.operation = "tool-write";
  held(f, "tool", "assistance-scope");
  f.item.revision = fingerprint("later");
  held(f, "first", "assistance-scope");
});

test("#227 current #226 catalogue pins include the source and issue receivers even on a model step", t => {
  const f = assistanceFixture(t, { adopt: false });
  const { provider, model, destination, audience, registration, installation: target } = f.session;
  const deployment = "staging" as const;
  const catalogue = { version: 1 as const, provider, model, revision: registration, deployment, target,
    routes: { model: { destination, audience }, source: { destination: "reader", audience: "agent" },
      "read-issue": { destination: "tracker", audience: "agent" } } };
  f.cfg.agentExecution = { deployment, target, mandates: [] };
  f.cfg.workbenchAssistant = { enabled: true, deployment, target, provider,
    projects: [{ id: a, generation: f.item.generation, members: ["owner"] }] };
  f.session.deployment = deployment;
  f.session.catalogueDigest = fingerprint(catalogue);
  f.host.assistance!.catalogue = () => catalogue;
  f.decide(a);
  f.screen(f.first);
  f.step("file", "source-read");
  f.step("issue", "tool-read");
  for (const key of ["first", "file", "issue"]) assert.equal(f.service.inspect(key).status, "allow");
  catalogue.routes.source.destination = "other";
  held(f, "file", "assistance-scope");
  held(f, "first", "assistance-scope");
  catalogue.routes.source.destination = "reader";
  catalogue.routes["read-issue"].audience = "other";
  held(f, "issue", "assistance-scope");
  catalogue.routes["read-issue"].audience = "agent";
  f.cfg.workbenchAssistant = { enabled: false };
  held(f, "first", "assistance-scope");
});

test("#227 the signed-off limits and exact source pins cannot be widened or transplanted", t => {
  const f = assistanceFixture(t);
  const approved = structuredClone(f.session);
  for (const change of [{ maxBytes: 32768 }, { revision: "FOSS-ASSISTANT:2" }, { purpose: "export" },
      { actor: "author" }, { sources: [f.file] }, { operations: ["model", "tool-write"] },
      { classifications: ["customer"] }, { expiresAt: approved.expiresAt + 1 }]) {
    Object.assign(f.session, approved, change);
    f.screen(f.first);
    held(f, "first", "assistance-scope");
    assert.throws(() => f.decide(a));
  }
  Object.assign(f.session, approved);
  f.screen(f.first);
  f.host.visible = (_, ref) => ref.id !== f.file.id;
  assert.equal(f.service.project("first", [], f.labels, "owner", item(f))!.assistance, undefined);
  assert.equal(f.service.inspect("first").status, "allow");
  assert.throws(() => decideFossSession(f.cfg, "contributor", a, f.session, "revoke", f.now()));
  f.decide(a, "revoke");
  assert.throws(() => f.decide(a));
  held(f, "first", "revoked");
});

test("#227 detached customer, unclassified, new and revoked ancestors never reach a receiver", async t => {
  const f = assistanceFixture(t);
  const scope = { projects: [a], repo: ra, issue: 42 };
  const agent = prepared(f);
  for (const [id, categories] of [["customer", ["customer"]], ["unknown", []], ["unlisted", ["synthetic"]]] as const) {
    const hidden = f.docs.attach(id, "OFF_CUSTOMER_SENTINEL", { ...f.handling, categories: [...categories] }, undefined, scope);
    const summary = f.derive("summary-" + id, "summary", "Detached copy", [hidden]);
    f.step("question-" + id, "model", [summary]);
    held(f, "question-" + id, "assistance-content");
  }
  const live = f.docs.live.get(f.source.id)!;
  live.flags = { categories: ["customer"] };
  assert.ok((await agent.dispatch("first")).reasons.includes("assistance-content"));
  delete live.flags;
  live.handling.categories = [];
  f.host.lineage = () => ({ lookup: ref => f.docs.registry.get(ref.id), current: row => f.docs.live.get(row.id),
    review: input => ({ binding: input.binding, handling: f.handling }) });
  held(f, "first", "assistance-content");
  live.access = false;
  assert.ok((await agent.dispatch("first")).reasons.includes("source-access"));
  assert.deepEqual(agent.receipts(), []);
  assert.doesNotMatch(JSON.stringify(history(f)), /OFF_CUSTOMER_SENTINEL|Detached copy/);
});

test("#227 no approval can replace a missing or failed machine check or release changed bytes", async t => {
  const f = assistanceFixture(t);
  const agent = prepared(f);
  f.checks.clear();
  f.rule.require = "exact";
  held(f, "first", "verification");
  delete f.rule.require;
  f.screen(f.first);
  const r = f.first.record;
  f.first.evidence.push({ bindingRevision: f.binding, repo: f.repo, workItem: f.workItem, project: a,
    projectRevision: "FOSS:1", kind: "manual-review", result: "failed", at: f.now(), reviewer: "author",
    source: "disclosure-review", measure: { id: "FOSS-DISCLOSURE", revision: 1 },
    inputs: { sourceRevision: r.sourceRevision, payloadDigest: digest(r.payload), destination: r.destination!, audience: r.audience! } });
  held(f, "first", "verification");
  f.first.evidence = [];
  r.payload = Buffer.from("OFF_SECRET_SENTINEL");
  const denied = await agent.dispatch("first");
  assert.ok(denied.reasons.includes("source-changed") && denied.reasons.includes("verification"));
  assert.deepEqual(agent.receipts(), []);
  assert.doesNotMatch(JSON.stringify(history(f)), /OFF_SECRET_SENTINEL/);
});

test("#227 new audience requires exact independent My Work review from every project, usable once", async t => {
  const f = assistanceFixture(t, { shared: true });
  f.first.target!.newAudience = true;
  f.screen(f.first);
  const agent = prepared(f), { provider, process } = agent.reviews;
  assert.equal((await agent.dispatch("first")).status, "review");
  assert.equal(agent.receipts().length, 0);
  assert.deepEqual(provider.list("owner", f.repo), []);
  assert.deepEqual(provider.list("partial", f.repo), []);
  const tasks = provider.list("author", f.repo);
  assert.deepEqual(tasks.map(r => r.project).sort(), [a, b]);
  for (const task of tasks) {
    assert.equal(agent.inspect("first").status, "review");
    const review = provider.detail("author", f.repo, 42, task.id)!;
    assert.equal(review.kind, "exact");
    assert.equal(review.digest, digest(f.first.record.payload));
    assert.ok(provider.submit("author", f.repo, 42, task.id, review.reference!, "approve"));
    process();
  }
  assert.equal((await agent.dispatch("first")).status, "allow");
  assert.equal((await agent.dispatch("first")).status, "deny");
  assert.equal(agent.receipts().length, 1);
});

test("#227 a sole owner can ask routine questions but cannot approve a designated disclosure or publication", async t => {
  const f = assistanceFixture(t, { soleOwner: true });
  await deliver(f);
  const next = f.step("other", "model");
  f.rule.require = "exact";
  held(f, "other", "independent-owner");
  delete f.rule.require;
  next.target!.publication = true;
  f.screen(next);
  held(f, "other", "independent-owner");
  assert.deepEqual(f.service.reviews(["other"]).provider.list("owner", f.repo), []);
});

test("#227 revocation, expiry and pending limits apply to descendants, never to a fresh authorised root", async t => {
  for (const cause of ["revoked", "expired", "session-limit", "budget"]) {
    const f = assistanceFixture(t, { maxCalls: cause === "budget" ? 1 : 5 });
    const root = f.session.session;
    const register = (session: string, parent?: string) =>
      registerSession(f.cfg, { session, parent, repo: f.repo, issue: 42, owner: "owner" });
    register("child", root);
    register("grandchild", "child");
    const child = f.step("later", "model");
    child.record.session = "grandchild";
    f.screen(child);
    const agent = prepared(f, "later");
    await deliver(f);
    if (cause === "revoked") f.decide(a, "revoke");
    if (cause === "expired") f.clock.now = f.session.expiresAt;
    if (cause === "session-limit") {
      const calls = projectCalls(f.host, "owner", item(f), f.labels)!;
      const cut = calls[0].options.find(o => o.field === "provider")!;
      assert.ok(requestLimit(f.cfg, "owner", f.binding, f.repo, 42, cut.review, f.now));
    }
    assert.ok((await agent.dispatch("later")).reasons.includes(cause), cause);
    assert.equal(agent.receipts().length, 0);
    if (cause === "expired") continue;
    register("fresh");
    f.session.session = "fresh";
    f.step("again", "model");
    held(f, "again", "assistance-scope");
    f.decide(a);
    await deliver(f, "again");
  }
});

test("#227 losing access between the claim and final check records stopped with zero delivery", async t => {
  const f = assistanceFixture(t);
  const agent = prepared(f);
  const lookup = f.host.lookup;
  f.host.lookup = key => {
    if (history(f).some(r => r.kind === "dispatch")) f.docs.live.get(f.source.id)!.access = false;
    return lookup(key);
  };
  assert.deepEqual((await agent.dispatch("first")).reasons, ["changed"]);
  assert.deepEqual(agent.receipts(), []);
  assert.deepEqual(history(f).slice(-3).map(r => r.kind), ["allowed", "dispatch", "stopped"]);
});
