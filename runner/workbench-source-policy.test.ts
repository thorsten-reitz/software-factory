import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { recordFossAccess } from "./foss-access.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, adoptionFixture, b, repo as shared } from "./security-adoption-fixture.ts";
import type { Evidence } from "./security-evidence.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { sourcePolicy, type SourceHost, type SourcePin, type SourcePlan } from "./workbench-source-policy.ts";

const context = "off-context/roads", denied = { message: "Source unavailable" };

function fixture(t: TestContext, actor = "contributor", watched = true) {
  const f = adoptionFixture(t), binding = f.revision;
  f.clock.now = Date.UTC(2026, 11, 20, 12);
  const provider = "example-assistant", model = "example-model", destination = "gateway", audience = "roads-team";
  const installation = { deployment: "staging" as const, target: "off-east", provider };
  const catalogue = {
    ...installation, version: 1 as const, revision: "pilot-v1", model,
    routes: { model: { destination, audience }, source: { destination: "reader", audience: "assistant" } },
  };
  const cfg: Config = {
    ...f.cfg, policySources: {}, securityProfiles: { mode: "foss" },
    workbenchAssistant: { enabled: true, ...installation, projects: [{ id: a, generation: binding, members: [actor] }] },
  };
  const item = { type: "draft" as const, project: a, generation: binding, owner: actor, id: randomUUID(),
    revision: fingerprint(["OFF", 1]) };
  const pin: SourcePin = {
    id: "guide", repo: watched ? context : shared, repoId: "OFF", sourceId: "endpoints", kind: "file",
    revision: "a".repeat(40), root: "checks", path: "checks/roads.md", mode: "100644",
    digest: digest("Check road endpoints."), project: watched ? b : a, generation: binding,
    handling: { categories: ["public"], obligations: [], destinations: [destination], audiences: [audience] },
    uses: ["search", "read", "model", "cite"], ...(watched && { watch: { id: "roads-watch", offering: "roads" } }),
  };
  const plan: SourcePlan = {
    version: 1, actor, session: "roads", binding, service: "workbench-assistant", deployment: installation.deployment,
    installation: installation.target, catalogueDigest: fingerprint(catalogue), provider, model, destination, audience,
    item, resources: [pin], complete: true, expiresAt: f.now() + 3600000,
  };
  const reviewed = structuredClone(plan), current = structuredClone(pin);
  const grantRevision = fingerprint([pin.repo, "grants", 1]);
  const record: Evidence = {
    kind: "manual-review", result: "passed", source: "access-review", measure: { id: "FOSS-ACCESS", revision: 1 },
    bindingRevision: binding, repo: pin.repo, project: b, projectRevision: "FOSS:1", reviewer: "owner", at: f.now(),
    workItem: policyWorkItem(context, "file", pin.sourceId), inputs: { resource: context, grantRevision },
  };
  const host: SourceHost = {
    target: { actor, binding, project: a, load: () => cfg, catalogue: () => catalogue, resolve: () => item },
    now: f.now, reviewed: () => reviewed, grantRevision: name => name === pin.repo ? grantRevision : undefined,
    current: (id, user, service) => id === pin.id && user === actor && service === "workbench-assistant" ? current : undefined,
    watchEvidence: (resource, scope) => {
      assert.equal(resource.watch?.id, "roads-watch");
      assert.deepEqual(scope.projects.map(p => p.id), [b]);
      assert.equal(scope.workItem, record.workItem);
      return [structuredClone(record)];
    },
    load: () => assert.fail("Policy inspection must not fetch content"), saved: () => undefined, release: () => undefined,
  };
  const review = (project: string) => recordFossAccess(cfg, "owner", { project, generation: binding,
    bindingRevision: binding, repo: shared, grantRevision, reference: "grants", result: "passed" }, f.now());
  return { cfg, host, pin, plan, record, current, catalogue, review, check: () => sourcePolicy(host, plan, pin) };
}

test("#228 a separately watched OFF guide contributes to a project draft without a job or issue", t => {
  const { cfg, host, pin, plan, check } = fixture(t);
  const before = activeWorkspace(cfg);
  assert.equal(cfg.agentExecution, undefined);
  assert.ok(!cfg.repos.includes(context) && before.map.projects.every(p => !p.repositories.includes(context)));
  const result = check();
  assert.deepEqual(result.scope, { draft: fingerprint(plan.item), projects: [a] });
  assert.deepEqual(result.projects, [a, b]);
  assert.notEqual(result.evidence, sourcePolicy(host, plan).evidence);
  for (const use of ["search", "model", "cite"] as const)
    assert.equal(sourcePolicy(host, plan, pin, use).evidence, result.evidence);
  assert.throws(() => sourcePolicy(host, plan, pin, "handover"), denied);
  assert.deepEqual(activeWorkspace(cfg), before);
  assert.ok(!cfg.repos.includes(context));
});

test("#228 current watch, actor and repository grant must each match the reviewed source", t => {
  const { host, check, current, record } = fixture(t);
  const initial = check();
  current.watch!.id = "changed";
  assert.throws(check, denied);
  current.watch!.id = "roads-watch";
  current.revision = "b".repeat(40);
  assert.throws(check, denied);
  current.revision = "a".repeat(40);
  const latest = fingerprint([context, "grants", 2]);
  host.grantRevision = () => latest;
  assert.throws(check, denied);
  record.inputs.grantRevision = latest;
  assert.notEqual(check().evidence, initial.evidence);
  host.current = () => undefined;
  assert.throws(check, denied);
  assert.throws(fixture(t, "partial").check, denied);
});

test("#228 a context watch requires current owner evidence for the precise resource and project", t => {
  const { host, record, check } = fixture(t);
  for (const change of [{ repo: shared }, { project: a }, { reviewer: "contributor" }, { result: "failed" as const },
      { workItem: policyWorkItem(context, "file", "other") }, { at: record.at - 90 * 86400000 }]) {
    host.watchEvidence = () => [{ ...record, ...change }];
    assert.throws(check, denied);
  }
  delete host.watchEvidence;
  assert.throws(check, denied);
});

test("#228 an absent or unrelated offering watch cannot substitute for a repository grant", t => {
  const { plan, host, current, pin, check } = fixture(t);
  // Even matching host snapshots cannot attach a watch to an unrelated offering.
  host.reviewed = () => structuredClone(plan);
  pin.watch!.offering = current.watch!.offering = "other";
  assert.throws(check, denied);
  delete pin.watch;
  delete current.watch;
  assert.throws(check, denied);
  assert.throws(fixture(t, "auditor").check, denied);
});

test("#228 changed #226 routes and stricter policies on either side stop a watched read", t => {
  const { cfg, catalogue, check } = fixture(t);
  check();
  catalogue.routes.source.destination = "other";
  assert.throws(check, denied);
  catalogue.routes.source.destination = "reader";
  catalogue.routes.model.audience = "other";
  assert.throws(check, denied);
  catalogue.routes.model.audience = "roads-team";
  check();
  for (const owner of ["off-context", "off-demo"]) {
    cfg.securityProfiles = { mode: "foss", requiredSources: { [owner]: "service" } };
    assert.throws(check, denied);
  }
  cfg.securityProfiles = { mode: "managed" };
  assert.throws(check, denied);
});

test("#228 ordinary shared repository reads require every linked project grant and role", t => {
  for (const actor of ["contributor", "partial"]) {
    const { review, check } = fixture(t, actor, false);
    review(a);
    assert.throws(check, denied);
    review(b);
    if (actor === "partial") assert.throws(check, denied);
    else assert.deepEqual(check().projects, [a, b]);
  }
});
