import assert from "node:assert/strict";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inspectHistory, pruneHistory, witnessPath } from "./action-history.ts";
import { handoverHeld, handoverSpecHeld } from "./handover-store.ts";
import { a, b, ra, repo } from "./security-adoption-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { confirmHandover, handoverRecords, previewHandover, reconcileHandover } from "./supervised-handover.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";

test("#242 preview explains scoped approvals and prerequisites without exposing the private brief", async t => {
  const { cfg, host, plan, received, access } = handoverFixture(t);
  const view = previewHandover(host);
  assert.equal(view.route, "supervised");
  assert.equal(view.producer, "recording");
  assert.match(view.scope!, /^[a-f0-9]{64}$/);
  assert.match(view.policyRevision!, /^[a-f0-9]{64}$/);
  assert.deepEqual(view.approvals.map(r => [r.measure, r.verified]), [["FOSS-DISCLOSURE", true], ["FOSS-ACCESS", true]]);
  assert.deepEqual(Object.keys(view.confirmation!).sort(), ["format", "request"]);
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE|off-demo|owner|ISSUE|components/);
  for (const actor of ["partial", "auditor", "operator", "stranger"])
    assert.equal(previewHandover({ ...host, actor }).reason, "access");
  plan.pending = ["dependency", "clarification"];
  assert.deepEqual(previewHandover(host).pending, plan.pending);
  assert.equal(previewHandover(host).confirmation, undefined);
  plan.pending = [];
  access.source = false;
  assert.equal(previewHandover(host).reason, "source");
  access.source = true;
  plan.evidence = plan.evidence.filter(r => r.project !== b);
  const missing = previewHandover(host);
  assert.equal(missing.reason, "approval");
  assert.ok(missing.approvals.every(r => !r.verified));
  assert.equal(await confirmHandover(host, view.confirmation!), "stale");
  assert.deepEqual(received, []);
  assert.ok(!handoverHeld(cfg, repo, 43));
});

test("#242 cancellation, an unavailable producer or a caller-selected route cannot create an issue", async t => {
  const { cfg, host, plan, received } = handoverFixture(t);
  const ref = previewHandover(host).confirmation!;
  assert.equal(await confirmHandover(host, null), "cancelled");
  const spoof = { ...ref, route: "legacy" };
  assert.equal(await confirmHandover(host, spoof), "stale");
  const unavailable = { ...host, producer: undefined };
  assert.equal(previewHandover(unavailable).route, "held");
  assert.equal(await confirmHandover(unavailable, ref), "stale");
  plan.mode = "legacy";
  assert.equal(previewHandover(host).route, "legacy");
  assert.equal(await confirmHandover(host, ref), "stale");
  plan.mode = "supervised";
  cfg.agentExecution.target = "wrong-installation";
  assert.equal(previewHandover(host).route, "held");
  assert.equal(await confirmHandover(host, ref), "stale");
  assert.deepEqual(received, []);
  assert.ok(!handoverSpecHeld(cfg, repo, plan.ref.path));
});

test("#242 revalidate every pinned input and shared grant at confirmation", async t => {
  const f = handoverFixture(t);
  const { cfg, host, plan, producer, access } = f;
  const ref = previewHandover(host).confirmation!;
  const stale = async () => assert.equal(await confirmHandover(host, ref), "stale");
  for (const change of [{ head: "b".repeat(40) }, { contentDigest: "d".repeat(64) }, { defaultBranch: "other" },
    { title: "PRIVATE_TITLE" }, { body: plan.body + "\nPRIVATE_CONTEXT" }, { delivery: undefined },
    { grantRevision: "expired" }, { audience: "other" }, { pending: ["dependency"] },
    { ref: { ...plan.ref, repoId: "moved" } }, { ref: { ...plan.ref, generation: "retired" } }]) {
    const changed = { ...plan, ...change } as typeof plan;
    assert.equal(await confirmHandover({ ...host, resolve: () => changed }, ref), "stale");
  }
  access.source = false;
  await stale();
  access.source = true;
  producer.revision = "another-registration";
  await stale();
  producer.revision = "recorder-1";
  const before = cfg.securityProfiles;
  Object.assign(cfg, { securityProfiles: { mode: "managed" } });
  await stale();
  cfg.securityProfiles = before;
  assert.equal(previewHandover(host).confirmation?.request, ref.request);
  f.draft.memberships = f.draft.memberships.filter(m => m.project !== b || m.login !== "owner");
  f.publish();
  await stale();
  assert.equal(previewHandover(host).reason, "access");
  assert.deepEqual(f.received, []);
  assert.deepEqual(handoverRecords(cfg, plan.ref), []);
});

test("#242 losing runner trust before the call releases only a definitely unsent reservation", async t => {
  const { cfg, host, producer, plan, received } = handoverFixture(t);
  const confirm = previewHandover(host).confirmation!;
  const existing = producer.existing;
  producer.existing = () => {
    cfg.allowedUsers = [];
    return existing();
  };
  assert.equal(await confirmHandover(host, confirm), "stale");
  assert.equal(previewHandover(host).reason, "access");
  assert.deepEqual(received, []);
  assert.ok(!handoverHeld(cfg, repo, 43));
  assert.ok(!handoverSpecHeld(cfg, repo, plan.ref.path));
  producer.existing = existing;
  cfg.allowedUsers = ["owner"];
  assert.equal(await confirmHandover(host, previewHandover(host).confirmation!), "confirmed");
  assert.equal(received.length, 1);
});

test("#242 a pruned intent from an unsent attempt cannot justify a later dispatch", async t => {
  const { cfg, host, producer, received } = handoverFixture(t);
  cfg.actionHistoryDays = 1;
  const confirm = previewHandover(host).confirmation!;
  const existing = producer.existing;
  producer.existing = () => {
    cfg.allowedUsers = [];
    return existing();
  };
  assert.equal(await confirmHandover(host, confirm), "stale");
  producer.existing = existing;
  cfg.allowedUsers = ["owner"];
  // Advance retention independently of the short-lived disclosure review.
  assert.ok(pruneHistory(cfg, Date.now() + 86400001) > 0);
  assert.equal(await confirmHandover(host, confirm), "held");
  assert.deepEqual(received, []);
  assert.ok(!handoverHeld(cfg, repo, 43));
});

test("#242 a recording with no delivery can confirm, but production has no recording route", async t => {
  const { cfg, host, plan, links, issue } = handoverFixture(t);
  delete plan.delivery;
  const confirm = previewHandover(host).confirmation!;
  const production = { ...cfg, agentExecution: { ...cfg.agentExecution, deployment: "production" as const } };
  assert.equal(previewHandover({ ...host, load: () => production }).route, "held");
  assert.equal(await confirmHandover(host, confirm), "confirmed");
  assert.deepEqual(links()[0].issue, issue);
});

test("#242 a damaged witness blocks reservation before any issue or label is sent", async t => {
  const { cfg, host, received } = handoverFixture(t);
  const confirm = previewHandover(host).confirmation!;
  unlinkSync(join(witnessPath(cfg), "origin"));
  assert.equal(previewHandover(host).reason, "unavailable");
  assert.equal(await confirmHandover(host, confirm), "held");
  assert.deepEqual(received, []);
  assert.ok(handoverHeld(cfg, repo, 43));
});

test("#242 only the original receiver can reconcile after head and grant changes, without a second send", async t => {
  const { cfg, host, producer, plan, links, received, issue } = handoverFixture(t);
  const confirm = previewHandover(host).confirmation!;
  const create = producer.create;
  producer.create = async (...args) => {
    await create(...args);
    plan.head = "b".repeat(40);
    cfg.allowedUsers = [];
    throw Error("No acknowledgement");
  };
  assert.equal(await confirmHandover(host, confirm), "pending");
  assert.equal(await confirmHandover(host, confirm), "stale");
  assert.equal(reconcileHandover(cfg, plan.ref, { ...producer, revision: "replacement" }), "held");
  assert.equal(links()[0].issue, undefined);
  assert.ok(handoverHeld(cfg, repo, issue.number));
  assert.equal(reconcileHandover(cfg, plan.ref, producer), "confirmed");
  assert.deepEqual(links()[0].issue, issue);
  assert.ok(handoverHeld(cfg, repo, issue.number));
  assert.equal(received.length, 1);
});

test("#242 fence creation and visible label, restart and reconcile a lost reply through #195 exactly once", async t => {
  const f = handoverFixture(t);
  const { cfg, host, plan, producer, events, issue, links } = f;
  const confirm = previewHandover(host).confirmation!;
  const create = producer.create;
  const pause = Promise.withResolvers<void>();
  const visible = Promise.withResolvers<void>();
  producer.create = async (...args) => {
    await create(...args);
    visible.resolve();
    await pause.promise;
    throw Error("Lost creation response");
  };
  const observe = producer.observe;
  producer.observe = () => [];
  const first = confirmHandover(host, confirm);
  await visible.promise;
  const reopened = { ...host, load: () => ({ ...cfg }) };
  assert.equal(previewHandover(reopened).reason, "pending");
  assert.equal(previewHandover(reopened).confirmation, undefined);
  assert.equal(previewHandover({ ...host, resolve: () => ({ ...plan, mode: "legacy" }) }).reason, "conflict");
  assert.equal(previewHandover({ ...host, resolve: () => ({ ...plan, defaultBranch: "other" }) }).reason, "conflict");
  assert.equal(await confirmHandover(reopened, confirm), "pending");
  assert.deepEqual(f.received, [f.publication]);
  assert.equal(links()[0].issue, undefined);
  assert.ok(handoverHeld({ ...cfg }, repo, issue.number));
  assert.ok(handoverHeld(cfg, repo, 44));
  assert.ok(!handoverHeld(cfg, repo, 8));
  assert.ok(!handoverHeld(cfg, ra, issue.number));
  assert.ok(handoverSpecHeld(cfg, repo, plan.ref.path));
  pause.resolve();
  assert.equal(await first, "pending");
  assert.equal(links()[0].issue, undefined);
  events.push(structuredClone(events[0]));
  producer.observe = observe;
  for (const result of await Promise.all([confirmHandover(reopened, confirm), confirmHandover(host, confirm)]))
    assert.equal(result, "confirmed");
  assert.deepEqual(links().map(r => r.issue), [issue]);
  assert.equal(previewHandover(host).reason, "confirmed");
  assert.ok(handoverHeld({ ...cfg }, repo.toUpperCase(), issue.number));
  assert.ok(!handoverHeld(cfg, repo, 44));
  assert.ok(!handoverHeld(cfg, ra, issue.number));
  f.access.history = false;
  assert.equal(links()[0].issue, undefined);
  f.access.history = true;
  assert.deepEqual(links()[0].issue, issue);
  const rows = inspectHistory(cfg, fingerprint(policyWorkItem(repo, "specification", plan.ref.work))).rows;
  assert.deepEqual(rows.map(r => r.kind), ["pending", "observed"]);
  assert.ok(rows.every(r => r.request === confirm.request && r.projects.includes(fingerprint(a))));
  assert.doesNotMatch(JSON.stringify([rows, f.received]), /PRIVATE|disjoint|access-1|recorder-1/);
  assert.equal(f.received.length, 1);
});

test("#242 a conflicting delayed observation cannot replace a bound issue or free it for Legacy", async t => {
  const { cfg, host, links, received, events, issue } = handoverFixture(t);
  const confirm = previewHandover(host).confirmation!;
  assert.equal(await confirmHandover(host, confirm), "confirmed");
  events[0].issue.number = 44;
  assert.equal(await confirmHandover(host, confirm), "conflict");
  assert.equal(previewHandover(host).reason, "conflict");
  assert.equal(links()[0].issue, undefined);
  assert.ok(handoverHeld(cfg, repo, issue.number) && handoverHeld(cfg, repo, 44));
  assert.ok(!handoverHeld(cfg, repo, 8));
  assert.equal(received.length, 1);
});

test("#242 reject a different repository, PR, existing issue or uncorrelated observation", async t => {
  for (const change of [{ repo: ra }, { repoId: "OTHER" }, { type: "pr" }, { number: 42 },
    { number: 0 }, { sourceId: "" }, { title: "PRIVATE" }, { payload: "mismatched" }, { request: "unknown" }]) {
    const { cfg, host, producer, events, links, received } = handoverFixture(t);
    producer.observe = () => {
      const row = structuredClone(events[0]);
      Object.assign("payload" in change || "request" in change ? row : row.issue, change);
      return [row];
    };
    const request = previewHandover(host).confirmation!;
    assert.equal(await confirmHandover(host, request), "conflict");
    assert.equal(await confirmHandover(host, request), "conflict");
    assert.equal(links()[0].issue, undefined);
    assert.ok(handoverHeld(cfg, repo, 43));
    assert.equal(received.length, 1);
  }
});

test("#242 a missing journal suffix cannot clear the hold, grant a link or repeat publication", async t => {
  const { cfg, host, received, issue, links } = handoverFixture(t);
  const c = previewHandover(host).confirmation!;
  assert.equal(await confirmHandover(host, c), "confirmed");
  const root = join(cfg.dataDir, "workbench-sessions");
  const folder = join(root, readdirSync(root).find(dir => readdirSync(join(root, dir)).includes("2.json"))!);
  const file = join(folder, "2.json");
  assert.doesNotMatch(readFileSync(file, "utf8"), /PRIVATE|disjoint|access-1|recorder-1/);
  unlinkSync(file);
  assert.ok(handoverHeld(cfg, repo, issue.number));
  assert.equal(links()[0].issue, undefined);
  assert.equal(await confirmHandover(host, c), "held");
  assert.equal(received.length, 1);
});
