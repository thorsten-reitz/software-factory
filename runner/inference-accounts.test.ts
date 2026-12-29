import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentJob, AgentMandate } from "./agent-mandates.ts";
import { loadConfig, type Config } from "./config.ts";
import { accountOffer, accountSubmission, readAccounts, resolveAccount,
  type AccountPolicy, type AccountScope, type InferenceAccount } from "./inference-accounts.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, adoptionFixture, b, ra, repo } from "./security-adoption-fixture.ts";

function accounts(t: TestContext) {
  const workspace = adoptionFixture(t);
  const { revision: binding } = workspace, now = workspace.now();
  const target = { deploymentId: "engine", registration: fingerprint("registration"), deployment: "staging" as const,
    target: "factory-a", provider: "anthropic", model: "claude-haiku-5-5", destination: "anthropic-messages",
    audience: "engine-team" };
  const members = ["contributor", "owner", "partial", "auditor"];
  const cfg: Config = { ...workspace.cfg, admin: { ...workspace.cfg.admin!, inferenceCredentials: true },
    workbenchAssistant: { enabled: true, deployment: target.deployment, target: target.target,
      provider: target.provider, projects: [a, b].map(id => ({ id, generation: binding, members })) } };
  const scope: AccountScope = { ...target, binding, actor: "contributor", project: a, repo, issue: 42,
    itemRevision: fingerprint("issue-42"), expiresAt: now + 5000,
    limits: { turns: 4, tools: 8, bytes: 524288, durationMs: 240000, tokens: 100000 } };
  const personal: InferenceAccount = { ...target, id: "private", label: "My key",
    owner: { kind: "personal", id: scope.actor }, version: fingerprint("credential A"), repo, projects: [a, b],
    members: [scope.actor], mandates: [], validFrom: now, expiresAt: now + 4000, revoked: false, exhausted: false };
  const shared: InferenceAccount = { ...personal, id: "team", label: "Team",
    owner: { kind: "project", id: a }, version: fingerprint("credential B"), members };
  const policy: AccountPolicy = { version: 1, personalKeysAllowed: [a, b], accounts: [personal, shared] };
  const offer = accountOffer(cfg, policy, scope, personal.id, now)!;
  const submission = accountSubmission(offer.revision, "session-1", fingerprint("task-1"), true);
  return { cfg, workspace, now, scope, policy, personal, shared, submission, offer };
}

test("one personal opt-in pins the exact approved work and actor across calls and restarts", t => {
  const { cfg, workspace, policy, scope, personal, shared, submission, now, offer } = accounts(t);
  const file = join(workspace.root, "accounts.json");
  writeFileSync(file, JSON.stringify(policy), { mode: 0o600 });
  const resolve = (s = scope, decision = submission, id = personal.id) =>
    resolveAccount(cfg, readAccounts(file), s, id, decision, now + 1);
  const pin = resolve()!;
  assert.equal(offer.expiresAt, personal.expiresAt);
  assert.equal(pin.version, personal.version);
  assert.deepEqual(resolve(), pin);
  assert.equal(resolve(scope, accountSubmission(offer.revision, submission.session, submission.request, false)), undefined);
  assert.equal(resolve(scope, submission, shared.id), undefined);
  for (const change of [{ actor: "owner" }, { project: b }, { repo: ra }, { actor: "" }, { issue: 43 },
    { itemRevision: fingerprint("later") }, { deploymentId: "another" }, { registration: fingerprint("new") },
    { target: "factory-b" }, { provider: "other" }, { model: "bigger" }, { destination: "different" },
    { audience: "public" }, { limits: { ...scope.limits, turns: 8 } }, { expiresAt: scope.expiresAt + 1 },
    { trigger: "label" }, { assignee: "contributor" }]) assert.equal(resolve({ ...scope, ...change }), undefined);
  for (const change of [{ request: fingerprint("later") }, { session: "session-2" }, { consent: false }])
    assert.equal(resolve(scope, { ...submission, ...change }), undefined);
  const fresh = accountSubmission(offer.revision, "session-2", fingerprint("later"), true);
  assert.notEqual(resolve(scope, fresh)!.reference, pin.reference);
  for (const change of [{ revoked: true }, { exhausted: true }, { version: fingerprint("rotated") },
    { validFrom: now + 2 }, { projects: [a] }, { owner: { kind: "personal", id: "owner" }, members: ["owner"] }]) {
    writeFileSync(file, JSON.stringify({ ...policy, accounts: [{ ...personal, ...change }, shared] }));
    assert.equal(resolve(), undefined);
  }
  writeFileSync(file, JSON.stringify({ ...policy, accounts: [shared] }));
  assert.equal(resolve(), undefined);
  assert.equal(resolveAccount(cfg, policy, scope, personal.id, submission, offer.expiresAt), undefined);
});

test("all linked projects opt in independently, and paying never grants workspace or installation access", t => {
  const { cfg, workspace, now, scope, policy, personal, shared, submission } = accounts(t);
  policy.personalKeysAllowed = [a];
  assert.equal(accountOffer(cfg, policy, scope, personal.id, now), undefined);
  const team = accountOffer(cfg, policy, scope, shared.id, now)!;
  const approval = accountSubmission(team.revision, submission.session, submission.request, false);
  assert.equal(resolveAccount(cfg, policy, scope, shared.id, approval, now)?.version, shared.version);
  for (const actor of ["partial", "auditor", "author", "operator"])
    assert.equal(accountOffer(cfg, policy, { ...scope, actor }, shared.id, now), undefined);
  for (const other of [{ admin: { ...cfg.admin!, inferenceCredentials: false } }, { workbenchAssistant: undefined },
    { agentExecution: { deployment: "test" as const, target: scope.target, mandates: [] } }])
    assert.equal(accountOffer({ ...cfg, ...other }, policy, scope, shared.id, now), undefined);
  policy.personalKeysAllowed.push(b);
  workspace.draft.memberships = workspace.draft.memberships.filter(m => m.login !== scope.actor || m.project !== b);
  const binding = workspace.publish();
  assert.equal(resolveAccount(cfg, policy, scope, personal.id, submission, now + 1), undefined);
  assert.equal(accountOffer(cfg, policy, { ...scope, binding }, personal.id, now + 1), undefined);
  assert.equal(resolveAccount(cfg, policy, { ...scope, actor: "owner", binding }, shared.id, approval, now + 1), undefined);
});

test("a queued call reopens the installation and cannot reuse a withdrawn operator opt-in", t => {
  const { cfg, workspace, scope, personal, submission, policy, now } = accounts(t);
  const file = join(workspace.root, "installation.json");
  writeFileSync(file, JSON.stringify(cfg));
  const snapshot = loadConfig(file);
  const recheck = () => resolveAccount(snapshot, policy, scope, personal.id, submission, now + 1);
  assert.ok(recheck());
  writeFileSync(file, JSON.stringify({ ...cfg, admin: { ...cfg.admin, inferenceCredentials: false } }));
  assert.equal(recheck(), undefined);
  writeFileSync(file, JSON.stringify({ ...cfg, workbenchAssistant: { enabled: false } }));
  assert.equal(recheck(), undefined);
  writeFileSync(file, "{");
  assert.equal(recheck(), undefined);
});

test("a scheduled service needs its own current mandate and an independent shared payer approval", t => {
  const { cfg, policy, scope, personal, shared, now, submission } = accounts(t);
  const { deployment, target, model, provider, destination, audience } = scope;
  const job: AgentJob = { service: "factory-improvement", job: "improvement", trigger: "schedule",
    session: submission.session, repo, deployment, target, projects: [a, b] };
  const mandate: AgentMandate = { ...job, revision: "one", review: "approved-1", validFrom: now,
    expiresAt: now + 3000, operations: ["model"], reads: ["issue"], tools: [],
    models: [provider + "/" + model], destinations: [destination], audiences: [audience] };
  cfg.agentExecution = { deployment, target, mandates: [mandate] };
  const observed = { ...scope, actor: job.service, job };
  const offer = (id = shared.id) => accountOffer(cfg, policy, observed, id, now);
  assert.equal(offer(personal.id), undefined);
  assert.equal(offer(), undefined);
  shared.owner = { kind: "organisation", id: "example" };
  shared.mandates = [fingerprint(mandate)];
  const accepted = offer()!;
  assert.equal(accepted.expiresAt, mandate.expiresAt);
  const approval = accountSubmission(accepted.revision, submission.session, submission.request, false);
  const resolve = (at: number) => resolveAccount(cfg, policy, observed, shared.id, approval, at);
  assert.ok(resolve(now));
  assert.equal(resolve(mandate.expiresAt), undefined);
  assert.equal(resolveAccount(cfg, policy, observed, shared.id, { ...approval, session: "retry" }, now), undefined);
  for (const mandates of [[], [mandate, mandate], [{ ...mandate, revoked: true }],
    [{ ...mandate, review: "edited" }], [{ ...mandate, projects: [a] }]]) {
    cfg.agentExecution.mandates = mandates;
    assert.equal(resolve(now + 1), undefined);
  }
  for (const change of [{ audiences: [] }, { destinations: [] }, { models: [] }, { operations: [] }]) {
    const restricted = { ...mandate, ...change };
    cfg.agentExecution.mandates = [restricted];
    shared.mandates = [fingerprint(restricted)];
    assert.equal(offer(), undefined);
  }
});

test("malformed or ambiguous policy cannot name credentials, inject a path or leak parser details", t => {
  const { workspace, policy, personal } = accounts(t);
  const file = join(workspace.root, "accounts.json");
  const marker = "sk-ant-secret-marker-8765";
  for (const input of [marker, JSON.stringify({ ...policy, secretPath: "/personal" }),
    ...[{ ...personal, label: marker }, { ...personal, destination: "legacy" }, { ...personal, members: ["owner"] },
      { ...personal, mandates: [fingerprint("job")] }, { ...personal, owner: { kind: "project", id: "../path" } },
      { ...personal, version: "" }].map(entry => JSON.stringify({ ...policy, accounts: [entry] })),
    JSON.stringify({ ...policy, accounts: [personal, personal] })]) {
    writeFileSync(file, input, { mode: 0o600 });
    assert.throws(() => readAccounts(file), { message: "Inference accounts unavailable" });
  }
  assert.throws(() => readAccounts("relative/path"), { message: "Inference accounts unavailable" });
});
