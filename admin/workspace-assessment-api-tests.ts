import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { createHandler } from "./main.ts";
import { assessmentFixture, recordingAssessments } from "./workspace-assessment-fixture.ts";
import { assessmentStore } from "./workspace-assessment-store.ts";
import { contributionStore } from "./workspace-contribution-store.ts";
import { deliveryStore, type Detail } from "./workspace-delivery-store.ts";
import type { WorkspaceMap } from "./workspace-map.ts";
import { activateWorkspace, previewWorkspace, projectGenerations } from "./workspace-store.ts";

const origin = "https://factory.example.org", project = "roads", r = "off/r", s = "off/s";
function example(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-assess-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos: [r, s],
    admin: { domain: "factory.example.org", users: ["operator"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const draft: WorkspaceMap = {
    organisation: { id: "off", name: "OFF", defaults: { language: "en", theme: "light" } }, offerings: [],
    projects: [{ id: project, name: "Roads", offerings: [], repositories: [r, s] },
      { id: "shared", name: "Shared", offerings: [], repositories: [s] }],
    memberships: [project, "shared"].flatMap(id => [
      { login: "owner", project: id, role: "owner" as const },
      { login: "named", project: id, role: "contributor" as const },
      { login: "writer", project: id, role: "contributor" as const },
      { login: "audit", project: id, role: "auditor" as const },
      { login: "mixed", project: id, role: id === project ? "owner" as const : "auditor" as const },
    ]).concat([{ login: "narrow", project, role: "owner" }, { login: "other", project: "shared", role: "owner" }]),
  };
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "OFF-197", "host").revision;
  const revision = publish(), generation = projectGenerations(cfg, revision).get(project)!;
  const plans = deliveryStore(cfg.dataDir, project, generation);
  const { release, goal, training } = assessmentFixture(plans, revision, "named");
  const issue = (repo: string, number: number) => ({
    repo, number, type: "issue" as const, repoId: "repo-" + repo.slice(-1), sourceId: repo.slice(-1) + number,
    sourceRevision: new Date().toISOString(), title: "OFF roads",
  });
  const sources = [issue(r, 4), issue(r, 7), issue(s, 7)];
  const link = (base: number) => contributionStore(cfg.dataDir, project, generation).save("owner", revision,
    release.id, sources[1], { requestId: randomUUID(), base, action: base % 2 ? "unlink" : "link",
      sourceRevision: sources[1].sourceRevision, planRevision: 1 }, () => 1);
  link(0);
  const recording = recordingAssessments(cfg.dataDir, project, generation, release, goal, training, sources);
  const calls: string[] = [];
  const serve = (enabled: boolean) => createHandler(() => cfg, undefined, async () => assert.fail("overview read"), {
    assessments: enabled ? recording.provider : undefined,
    observeSessionRead: () => assert.fail("session read"),
    contributions: async (_, repo, numbers) => {
      calls.push(repo);
      return { sources: sources.filter(i => i.repo === repo && numbers?.includes(i.number)), incomplete: false };
    },
  });
  const handle = serve(true);
  async function call(login: string, path: string, status = 200, body?: object, token = "", host = origin, handler = handle) {
    const response = await handler(new Request(origin + "/workspace/" + path, {
      method: body ? "POST" : "GET", headers: { "x-forwarded-user": login, "x-csrf-token": token,
        origin: host, "content-type": "application/json" }, body: body && JSON.stringify(body),
    }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return data;
  }
  const list = "deliveries?revision=" + revision;
  const url = (plan = goal, rev = revision) => "delivery-assessment?revision=" + rev + "&project=" + project + "&delivery=" + plan.id;
  const get = (plan = goal, login = "owner") => call(login, url(plan));
  const post = (page: any, input: object, status = 200, login = page.login) =>
    call(login, url(), status, input, page.token);
  const ledger = assessmentStore(cfg.dataDir, project, generation, goal.id, true);
  return { ...recording, get, post, call, url, cfg, ledger, link, list, serve, calls, plans, sources,
    release, goal, training, draft, publish, revision };
}

function choice(page: any, action = "accept") {
  const c = page.criteria.at(-1);
  return { criterion: c.id, requestId: randomUUID(), stamp: c.stamp, choice: action };
}
const change = ({ id, name, target, criteria, kind, revision, owner }: Detail, reopen = false) =>
  ({ id, name, kind, target, criteria, owner, requestId: randomUUID(), base: revision, reopen });

test("#197 list stays cheap and private, exact publication, pending goal and no-release outcome are independent", async t => {
  const { release, goal, training, get, call, list, reads, calls, batches, cfg } = example(t);
  const before = await call("audit", list);
  assert.deepEqual([reads, calls], [[], []]);
  const published = await get(release), open = await get(), workshop = await get(training, "audit");
  assert.deepEqual(reads, [release.id, goal.id, training.id]);
  assert.deepEqual(calls, [r]);
  assert.deepEqual([published.synthetic, published.complete, published.progress, published.release,
    published.deployment, published.outcome], [true, true, "confirmed", "confirmed", "confirmed", "na"]);
  assert.deepEqual([open.release, open.complete, ...open.criteria.map(c => c.state)], ["confirmed", false, "confirmed", "pending"]);
  const origin = open.criteria[0].checks[0];
  assert.equal(origin.delivery, release.id);
  assert.equal(origin.record, published.criteria[0].checks.find(c => c.kind === "release").record);
  assert.match(published.criteria[0].checks[0].ref, /^[\w-]+$/);
  assert.deepEqual([workshop.release, workshop.deployment, workshop.outcome, workshop.complete], ["na", "na", "confirmed", true]);
  assert.deepEqual(await call("audit", list), before);
  const privateData = JSON.stringify([published, open, workshop]);
  assert.doesNotMatch(privateData, /off-preparer|off-initiator|off-service|repo-r|repo-s|receipt|OFF_PRIVATE|descriptor|artifact|policy/);
  for (const batch of batches.values()) for (const f of batch.facts) {
    assert.ok(!privateData.includes(f.evidence) && !privateData.includes(f.record));
    assert.ok(f.observedAt <= Date.parse(published.observedAt));
  }
  assert.ok(!existsSync(join(cfg.dataDir, "workspace-synthetic-assessments")));
});

test("#197 no provider, wrong host, partial inventory and a new issue at the old number cannot confirm", async t => {
  const { serve, call, get, url, reads, calls, provider, cfg, release, batches, sources, link } = example(t);
  const empty = await call("owner", url(release), 200, undefined, "", origin, serve(false));
  assert.deepEqual([empty.synthetic, empty.complete, empty.release, empty.observedAt, empty.token], [false, false, "unknown", undefined, undefined]);
  provider.dataDir = "other";
  assert.equal((await get(release)).complete, false);
  provider.dataDir = cfg.dataDir;
  assert.deepEqual([reads, calls], [[], []]);
  const batch = batches.get(release.id)!;
  batch.synthetic = false;
  assert.equal((await get(release)).complete, false);
  batch.synthetic = true;
  const last = batch.requirements.pop()!;
  assert.equal((await get(release)).complete, false);
  batch.requirements.push(last);
  const source = sources[1];
  source.sourceId = "replacement";
  assert.equal((await get(release)).complete, false);
  source.sourceId = "r7";
  assert.equal((await get(release)).complete, true);
  link(1);
  assert.equal((await get(release)).complete, false);
});

test("#197 missing, conflicting and explicit failed checks differ from publication and deployment", async t => {
  const { release, get, batches, controls } = example(t);
  const batch = batches.get(release.id)!;
  const gate = batch.facts.splice(batch.facts.findIndex(f => f.requirement === "topology"), 1)[0];
  const missing = await get(release);
  assert.deepEqual([missing.complete, missing.release, missing.deployment, missing.criteria[0].state],
    [false, "confirmed", "confirmed", "unknown"]);
  batch.facts.push({ ...gate, result: "failed" });
  assert.equal((await get(release)).criteria[0].state, "failed");
  batch.facts.push(gate);
  assert.equal((await get(release)).criteria[0].state, "unknown");
  batch.facts.splice(-2, 1);
  batch.facts.find(f => f.requirement === "staging")!.subject.environment = "production";
  const wrong = await get(release);
  assert.deepEqual([wrong.release, wrong.deployment, wrong.complete], ["confirmed", "unknown", false]);
  batch.facts.find(f => f.requirement === "publish")!.result = "draft";
  assert.equal((await get()).criteria[0].state, "unknown");
  controls.unavailable = true;
  const unavailable = await get(release);
  assert.equal(unavailable.complete, false);
  assert.doesNotMatch(JSON.stringify(unavailable), /OFF_PRIVATE|Topology|staging|Validation service/);
});

test("#197 same-origin decisions, reconciliation, withdrawal and refusal do not change the plan or grant publication", async t => {
  const { call, get, url, post, ledger, plans, goal, reads } = example(t);
  const pending = await get(goal, "named"), input = choice(pending);
  await call("named", url(), 403, input, "");
  await call("named", url(), 403, input, pending.token, "https://other.invalid");
  for (const extra of [{ state: "confirmed" }, { choice: "approve" }, { actor: "owner" }, { evidence: "pass" }])
    await post(pending, { ...input, ...extra }, 400);
  await post(pending, input, 403, "writer");
  reads.length = 0;
  const accepted = await post(pending, input);
  assert.deepEqual(reads, [goal.id]);
  assert.equal(accepted.complete, true);
  const replay = await post(pending, input);
  assert.ok(replay.replayed && replay.complete);
  await post(pending, { ...input, choice: "refuse" }, 422);
  assert.equal(ledger.read().decisions.length, 1);
  const audit = await get(goal, "audit");
  assert.equal(audit.complete, true);
  assert.equal(audit.token, undefined);
  assert.equal(audit.criteria[1].history[0].actor, "named");
  assert.deepEqual(Object.keys(audit.criteria[1].history[0]).sort(), ["actor", "at", "choice"]);
  assert.equal((await get(goal, "owner")).token, undefined);
  const withdrawn = await post(accepted, choice(accepted, "withdraw"));
  assert.equal(withdrawn.criteria[1].state, "pending");
  assert.equal((await post(pending, input)).complete, false);
  await post(pending, choice(pending), 412);
  const refused = await post(withdrawn, choice(withdrawn, "refuse"));
  assert.equal(refused.criteria[1].state, "failed");
  assert.equal(ledger.read().decisions.length, 3);
  assert.deepEqual(plans.detail(goal.id), goal);
});

test("#197 require current owner, role across shared projects, separation, actor and criterion policy even after acceptance", async t => {
  const { get, post, goal, training, url, call, batches, controls, ledger } = example(t);
  for (const login of ["mixed", "audit", "writer"]) assert.equal((await get(goal, login)).token, undefined);
  for (const login of ["owner", "named"]) assert.ok((await get(goal, login)).token);
  await call("operator", url(), 403);
  await call("other", url(), 404);
  const batch = batches.get(goal.id)!, rule = batch.rules[1];
  for (const field of ["service", "preparer", "initiator"] as const) {
    const prior = rule[field];
    rule[field] = "OWNER";
    assert.equal((await get()).token, undefined);
    rule[field] = prior!;
  }
  const pending = await get();
  controls.access = () => "read";
  await post(pending, choice(pending), 403);
  controls.access = () => "decide";
  await post(pending, choice(pending));
  const decision = ledger.read().decisions[0];
  assert.equal(decision.policy, rule.policy);
  for (const field of ["binding", "scope", "evidence"] as const) assert.match(decision[field], /^[a-f0-9]{64}$/);
  controls.access = (_, __, ___, reader) => reader === "owner" ? "deny" : "read";
  const now = await get(goal, "audit");
  assert.equal(now.complete, false);
  assert.deepEqual(now.criteria[1].history, []);
  controls.access = () => "decide";
  rule.policy = fingerprint("updated-policy");
  assert.equal((await get()).complete, false);
  batches.get(training.id)!.rules[0].human = true;
  assert.equal((await get(training)).criteria[0].state, "pending");
});

test("#197 stale evidence, competing actions, under-lock revocation and invalidated bindings cannot supply acceptance", async t => {
  const { get, post, batches, controls, goal, ledger, cfg, plans, revision } = example(t);
  const batch = batches.get(goal.id)!, fact = batch.facts[1];
  const first = await get();
  fact.evidence = fingerprint("different");
  await post(first, choice(first), 412);
  const second = await get();
  controls.access = () => existsSync(join(cfg.dataDir, ".workspace-activating")) ? "deny" : "decide";
  await post(second, choice(second), 412);
  assert.equal(ledger.read().decisions.length, 0);
  controls.access = () => "decide";
  const competing = choice(second);
  assert.equal((await post(second, choice(second))).complete, true);
  await post(second, competing, 412);
  const expiry = fact.expiresAt;
  fact.expiresAt = Date.now();
  assert.equal((await get()).complete, false);
  fact.expiresAt = expiry;
  fact.current = false;
  assert.equal((await get()).complete, false);
  fact.current = true;
  const edited = change(goal);
  edited.criteria = edited.criteria.map(c => ({ ...c, text: "A different goal" }));
  plans.save("owner", revision, edited, () => {});
  const changed = await get();
  assert.deepEqual([changed.assessment, changed.complete, changed.token], [2, false, undefined]);
});

test("#197 inaccessible sources, delayed grants and narrower direct reads remove decisions, counts and identities", async t => {
  const { get, post, call, url, controls, draft, publish, goal, release, list, reads } = example(t);
  const page = await get(goal, "named");
  await post(page, choice(page));
  const narrow = await get(goal, "narrow");
  assert.deepEqual([narrow.complete, narrow.criteria[1].checks, narrow.criteria[1].history], [false, [], []]);
  assert.doesNotMatch(JSON.stringify(narrow), /off\/s|Publishing exercise|named|decisionCount/);
  controls.after = () => { controls.access = () => "deny"; };
  const hidden = await get(goal, "audit");
  assert.equal(hidden.complete, false);
  assert.doesNotMatch(JSON.stringify(hidden), /off\/s|off\/r|named|Publishing exercise|observedAt|record/);
  controls.access = () => "decide";
  let active = "";
  controls.after = () => {
    controls.after = () => {};
    draft.memberships = draft.memberships.filter(g => g.login !== "owner" || g.project !== "shared");
    active = publish();
  };
  await call("owner", url(release), 409);
  const fresh = await call("owner", url(release, active));
  assert.equal(fresh.complete, false);
  assert.doesNotMatch(JSON.stringify(fresh), /off\/s|Topology|shared/);
  reads.length = 0;
  const catalogue = await call("owner", "deliveries?revision=" + active);
  assert.doesNotMatch(JSON.stringify(catalogue), /assessedAt|completed|Topology/);
  assert.deepEqual(reads, []);
  await call("owner", list, 409);
});

test("#197 recheck the assessment to reopen, retain one authorised snapshot and invalidate old evidence", async t => {
  const { call, post, get, goal, list, ledger, reads, controls } = example(t);
  const pending = await get(), input = choice(pending);
  const { token } = (await call("owner", list)).projects.find(p => p.project === project);
  const reopen = change(goal, true), endpoint = list + "&project=" + project;
  await call("owner", endpoint, 412, reopen, token);
  await post(pending, input);
  reads.length = 0;
  const opened = await call("owner", endpoint, 200, reopen, token);
  assert.deepEqual(reads, [goal.id]);
  assert.equal(opened.delivery.assessment, 2);
  assert.equal((await call("owner", endpoint, 200, reopen, token)).replayed, true);
  const view = await get();
  assert.deepEqual([view.complete, view.previous.length, view.previous[0].complete], [false, 1, true]);
  assert.equal(view.criteria[1].history.length, 0);
  assert.deepEqual((await get(goal, "narrow")).previous, []);
  controls.access = () => "deny";
  assert.deepEqual((await get()).previous, []);
  const { previous, decisions } = ledger.read();
  assert.deepEqual([previous.length, decisions.length], [1, 1]);
});
