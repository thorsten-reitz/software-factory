import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { historyStatus } from "./action-history.ts";
import { legacyGate, legacyIssueGate } from "./agent-gate.ts";
import { getState, setState } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, ra, rc, repo } from "./security-adoption-fixture.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";
import { confirmHandover, previewHandover } from "./supervised-handover.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";
import { pickupFixture } from "./supervised-pickup-fixture.ts";
import {
  claimPickup, completePickup, pickupView, runningPickup, schedulePickups, signalPickup, startPickup,
} from "./supervised-pickup.ts";
import { queue, type Mode } from "./supervised-queue.ts";
import { assistanceStatus } from "./workbench-routing.ts";

const disabled = (t: TestContext) => handoverFixture(t, undefined, undefined, undefined, false);

test("#251 only a current operator review enables the exact OFF installation and all shared projects", async t => {
  const { host, operator, cfg, registration, draft, publish, received } = disabled(t);
  const preview = () => previewSupervision(operator, repo, "enabled")!;
  assert.equal(previewHandover(host).route, "held");
  assert.equal(preview().current, "disabled");
  assert.equal(previewSupervision({ ...operator, actor: "owner" }, repo, "enabled"), undefined);
  assert.equal(previewSupervision(operator, ra, "enabled")?.blocked, "eligibility");
  const before = historyStatus(cfg), view = preview();
  assert.equal(view.legacy.mode, "legacy");
  assert.equal(view.assistance.mode, "unavailable");
  assert.equal(view.sessions, "preserve");
  assert.deepEqual(view.projects?.map(p => p.id), [a, b]);
  assert.equal(view.policies?.length, 3);
  assert.equal(view.images?.job.digest, registration.images.installed.job.digest);
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_|owner|access-1|acl-1|recorder-1/);
  const review = view.confirmation!;
  assert.ok(review);
  assert.deepEqual(historyStatus(cfg), before);
  assert.equal(confirmSupervision({ ...operator, actor: "author" }, review), "held");
  assert.equal(confirmSupervision(operator, { ...review, repo: ra }), "held");
  const observed = structuredClone(registration);
  for (const change of [
    { target: "off-west" }, { deployment: "test" as const }, { repoId: "OTHER" },
    { projects: [observed.projects[0]] }, { projects: observed.projects.map(p => ({ ...p, generation: randomUUID() })) },
    { capabilities: { ...observed.capabilities, ci: "" } },
    { credentials: { ...observed.credentials, expiresAt: Date.now() } },
    { credentials: { ...observed.credentials, repoId: "OTHER" } }, { images: imageFixture("v0.6.0") },
  ]) {
    Object.assign(registration, change);
    assert.equal(preview().blocked, "eligibility");
    assert.equal(confirmSupervision(operator, review), "held");
    Object.assign(registration, structuredClone(observed));
  }
  registration.images.installed.admin.digest = "sha256:" + "5".repeat(64);
  assert.equal(preview().blocked, "eligibility");
  registration.images = imageFixture();
  registration.credentials.version = "rotated";
  assert.equal(confirmSupervision(operator, review), "held");
  registration.credentials.version = observed.credentials.version;
  registration.capabilities.reports = "replacement";
  assert.equal(confirmSupervision(operator, review), "held");
  registration.capabilities.reports = observed.capabilities.reports;
  const policy = cfg.securityProfiles;
  Object.assign(cfg, { securityProfiles: { mode: "managed" } });
  assert.equal(confirmSupervision(operator, review), "held");
  cfg.securityProfiles = policy;
  draft.memberships = draft.memberships.filter(m => m.login !== "owner" || m.project !== b);
  publish();
  assert.equal(confirmSupervision(operator, review), "held");
  assert.equal(queue(cfg).routes.length, 0);
  assert.deepEqual(received, []);
});

test("#251 review accounts for existing work without adopting sessions or changing assistance or Legacy", async t => {
  const { cfg, operator, host, received } = disabled(t);
  const preview = () => previewSupervision(operator, repo, "enabled")!;
  const old = preview().confirmation!;
  setState(cfg, repo, 8, { ready: { phase: "build" } });
  setState(cfg, repo, 9, { resume: { sessionId: randomUUID(), phase: "build", revision: "old",
    count: 1, at: new Date().toISOString() } });
  setState(cfg, repo, 10, { active: { sessionId: randomUUID(), attempt: "prior", revision: "old" } });
  setState(cfg, rc, 8, { ready: { phase: "check" } });
  const existing = () => [getState(cfg, repo, 8), getState(cfg, repo, 9), getState(cfg, repo, 10), getState(cfg, rc, 8)];
  const original = existing(), assistance = assistanceStatus(cfg);
  assert.equal(confirmSupervision(operator, old), "held");
  const view = preview();
  assert.deepEqual(view.existing, { queued: 1, paused: 1, running: 1, held: 0 });
  assert.equal(confirmSupervision(operator, view.confirmation), "confirmed");
  assert.equal(confirmSupervision(operator, view.confirmation), "held");
  assert.deepEqual(queue(cfg).routes.map(r => r.repo), [repo]);
  assert.deepEqual(assistanceStatus(cfg), assistance);
  assert.equal(legacyIssueGate(cfg, rc, 8).allowed, true);
  assert.equal(legacyIssueGate(cfg, repo, 8).allowed, true);
  assert.equal(legacyGate({ ...cfg, enforcePolicies: [rc], securityProfiles: { mode: "managed" } }, rc).allowed, false);
  const offer = previewHandover(host).confirmation!;
  assert.ok(offer);
  for (const mode of ["draining", "disabled", "enabled"] as const)
    assert.equal(confirmSupervision(operator, previewSupervision(operator, repo, mode)?.confirmation), "confirmed");
  assert.equal(await confirmHandover(host, offer), "stale");
  assert.equal(received.length, 0);
  assert.equal(await confirmHandover(host, previewHandover(host).confirmation!), "confirmed");
  assert.equal(received.length, 1);
  assert.deepEqual(existing(), original);
});

test("#251 draining fences stale owners, preserves the queued identity and still allows a confirmed result", async t => {
  const f = await pickupFixture(t);
  const { operator, pickup, cfg, registration, issue, starts } = f;
  const plan = (mode: Mode) => previewSupervision(operator, repo, mode)!;
  const change = (mode: Mode) => assert.equal(confirmSupervision(operator, plan(mode).confirmation), "confirmed");
  const first = plan("draining").confirmation;
  assert.equal(signalPickup(pickup, "poll"), "requested");
  assert.equal(confirmSupervision(operator, first), "held");
  const queued = pickupView(pickup, "owner")!;
  const stale = claimPickup(pickup, 1)!;
  assert.equal(plan("draining").work.claimed, 1);
  change("draining");
  assert.equal(pickupView(pickup, "owner")?.reason, "paused");
  assert.equal(startPickup(pickup, stale), false);
  change("disabled");
  assert.equal(signalPickup(pickup, "restart"), "paused");
  assert.equal(claimPickup(pickup, 1), undefined);
  assert.equal(legacyIssueGate(cfg, repo, issue.number).allowed, false);
  assert.equal(legacyIssueGate(cfg, rc, 43).allowed, true);
  change("enabled");
  assert.equal(startPickup(pickup, stale), false);
  const attempt = queue(cfg).jobs[0];
  assert.equal(attempt.execution.session, queued.session);
  assert.equal(attempt.execution.attempt, queued.attempt);
  const missing = { ...pickup, handover: { ...pickup.handover, registry: () => undefined } };
  assert.equal(claimPickup(missing, 1), undefined);
  assert.equal(pickupView(missing, "owner")?.reason, "runtime");
  assert.equal(legacyIssueGate(cfg, repo, issue.number).allowed, false);
  registration.images.installed.runner.digest = "sha256:" + "8".repeat(64);
  schedulePickups(cfg, { free: 1, held: false, stopped: new Set() }, [pickup]);
  assert.equal(starts.length, 0);
  registration.images = imageFixture();
  const lease = claimPickup(pickup, 1)!;
  assert.ok(startPickup(pickup, lease));
  const registrationBefore = structuredClone(registration);
  registration.credentials.version = "revoked";
  assert.equal(runningPickup(pickup, lease), undefined);
  assert.equal(completePickup(pickup, lease, "passed", fingerprint("done")), false);
  assert.equal(legacyIssueGate(cfg, repo, issue.number, lease.execution.session, "retry").allowed, false);
  assert.equal(plan("draining").work.running, 1);
  change("draining");
  assert.equal(plan("disabled").blocked, "drain");
  Object.assign(registration, registrationBefore);
  assert.ok(runningPickup(pickup, lease));
  assert.ok(completePickup(pickup, lease, "passed", fingerprint("done")));
  change("disabled");
  assert.equal(plan("enabled").work.confirmed, 1);
  assert.equal(pickupView(pickup, "owner")?.last?.attempt, queued.attempt);
  assert.equal(starts.length, 1);
  assert.equal(queue(cfg).jobs.length, 1);
});
