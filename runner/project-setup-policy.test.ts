import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { recordFossAccess } from "./foss-access.ts";
import { projectSetupPolicy } from "./project-setup-policy.ts";
import { adoption } from "./security-adoption.ts";
import { a, b, c, ra, rb, rc, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { engineeringStatus } from "./workbench-routing.ts";

test("#136 a first offering cannot lift a previous hold on an unlinked job", t => {
  const f = adoptionFixture(t);
  const dataDir = mkdtempSync(join(tmpdir(), "sf-first-policy-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cfg = { ...f.cfg, dataDir };
  const bindings = { revision: "proposed", map: { ...f.draft, projects: [], memberships: [] } };
  assert.equal(engineeringStatus(cfg, rc).mode, "unavailable");
  assert.deepEqual(projectSetupPolicy(cfg, bindings, "", "lead").mappingBlockers, ["engineering-change"]);
  assert.deepEqual(projectSetupPolicy({ ...cfg, policySources: {} }, bindings, "", "lead").mappingBlockers, []);
});

test("#136 registration starts paused, while existing active and paused jobs keep their routes", t => {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, policySources: {}, securityProfiles: { mode: "foss" as const }, paused: { [ra]: { by: "operator" } } };
  const proposed = { revision: "proposed", map: f.draft };
  const added = "off-demo/new";
  f.draft.projects.find(p => p.id === a)!.repositories.push(added);
  const view = projectSetupPolicy(cfg, proposed, a, "owner");
  const routes = (name: string) => view.repositories.find(r => r.repo === name)!;
  assert.deepEqual(view.blockers, []);
  assert.deepEqual(routes(added).current, { mode: "held", reason: "detached" });
  assert.deepEqual(routes(added).proposed, { mode: "held", reason: "paused" });
  assert.deepEqual(routes(ra).proposed, routes(ra).current);
  assert.equal(routes(ra).proposed.reason, "paused");
  assert.equal(routes(repo).proposed.mode, "legacy");
  assert.ok(!cfg.repos.includes(added));
  assert.deepEqual(cfg.paused, { [ra]: { by: "operator" } });
});

test("#136 implicit eligibility changes behind a pause or outside the selected project are blocked privately", t => {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, policySources: {}, securityProfiles: { mode: "foss" as const }, paused: { [rc]: {} } };
  const proposed = { revision: "proposed", map: f.draft };
  const affected = f.draft.projects.find(p => p.id === c)!;
  const read = (id: string) => projectSetupPolicy(cfg, proposed, id, "owner");
  affected.policyFacts = {
    kind: "standard", data: "customer", production: true, customerObligations: true, requiresProfile: true,
  };
  const direct = read(c);
  assert.equal(direct.repositories[0].current.reason, "paused");
  assert.equal(direct.repositories[0].proposed.reason, "policy");
  assert.deepEqual(direct.mappingBlockers, ["engineering-change"]);
  assert.deepEqual(read(a).mappingBlockers, ["engineering-change"]);
  assert.ok(!JSON.stringify(read(a)).includes(rc));
  f.publish();
  affected.repositories = [];
  assert.deepEqual(read(c).mappingBlockers, ["engineering-change"]);
  assert.deepEqual(read("").mappingBlockers, ["engineering-change"]);
  assert.equal(engineeringStatus(cfg, rc).reason, "policy");
});

test("#136 the exact FOSS review applies only to the active map, independently of assistance and Legacy", t => {
  const f = adoptionFixture(t);
  const installation = { deployment: "staging", target: "off-east", provider: "private-provider" } as const;
  const cfg = { ...f.cfg, policySources: {}, securityProfiles: { mode: "foss" as const },
    workbenchAssistant: { ...installation, enabled: true, projects: [{ id: a, generation: f.revision, members: ["owner"] }] } };
  const grant = "a".repeat(64);
  const options = {
    catalogue: () => ({ ...installation, version: 1 as const, model: "private-model", revision: "v1",
      routes: { model: { destination: "private-endpoint", audience: "private-audience" } } }),
    now: f.now(), grantRevision: () => grant,
  };
  const active = activeWorkspace(cfg);
  const read = (bindings = active) => projectSetupPolicy(cfg, bindings, a, "owner", options);
  const access = (bindings = active) => read(bindings).repositories.find(r => r.repo === repo)!.checks
    .find(check => check.id === "FOSS-ACCESS")!;
  const before = read();
  assert.equal(before.revision, "FOSS:1");
  assert.deepEqual(before.blockers, []);
  assert.equal(before.assistance.mode, "live");
  assert.equal(projectSetupPolicy(cfg, active, a, "auditor", options).assistance.mode, "held");
  assert.ok(before.repositories.every(r => r.proposed.mode === "legacy" && r.current.mode === "legacy"));
  assert.deepEqual(access().inherited, ["project", "shared"]);
  assert.equal(access().verified, false);
  for (const project of [a, b]) {
    recordFossAccess(cfg, "owner", { project, generation: f.revision, repo, bindingRevision: f.revision,
      grantRevision: grant, reference: "private-reference", result: "passed" }, options.now);
    assert.equal(access().verified, project === b);
  }
  const changed = access({ ...active, revision: "proposed" });
  assert.equal(changed.currentVerified, true);
  assert.equal(changed.verified, false);
  assert.doesNotMatch(JSON.stringify(read()), /private-|off-portal|grantRevision|author|auditor/);
});

test("#136 preview and actual host gates agree on implicit effects, including shared owner mappings and observation", t => {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, policySources: {} };
  const proposed = { revision: "proposed", map: f.draft };
  const project = f.draft.projects.find(p => p.id === c)!;
  const view = () => projectSetupPolicy(cfg, proposed, c, "owner");
  const status = () => view().repositories.find(r => r.repo === rc)!;
  assert.equal(status().current.mode, "legacy");
  project.repositories.push(repo);
  assert.equal(status().proposed.mode, "held");
  assert.ok(status().overrides.includes("owner-mapping"));
  assert.ok(view().mappingBlockers.includes("engineering-change"));
  assert.equal(engineeringStatus(cfg, rc).mode, "legacy");
  const observed = projectSetupPolicy({ ...cfg, enforcePolicies: false }, proposed, c, "owner");
  assert.equal(observed.repositories.find(r => r.repo === rc)!.proposed.reason, "observed");
  assert.deepEqual(observed.mappingBlockers, []);
  assert.ok(observed.blockers.includes("owner-required"));
  const held = status().proposed;
  f.publish();
  assert.deepEqual(engineeringStatus(cfg, rc), held);
  project.repositories = [rc];
  assert.ok(view().mappingBlockers.includes("engineering-change"));
  project.policyFacts = {
    kind: "experiment", data: "public", customerObligations: true, production: false, requiresProfile: false,
  };
  assert.equal(status().proposed.mode, "held");
  assert.ok(status().overrides.includes("customer-obligations"));
  assert.deepEqual(view().mappingBlockers, []);
  assert.deepEqual(view().blockers, ["owner-required"]);
});

test("#136 two experiments use one organisation baseline, including before the first repository", async t => {
  const f = adoptionFixture(t, { experiments: true });
  const host = adoption(f.load, { now: f.now });
  const project = f.draft.projects.find(p => p.id === c)!;
  f.draft.projects = f.draft.projects.filter(p => p.id !== c);
  f.draft.memberships = f.draft.memberships.filter(m => m.project !== c);
  f.publish();
  const release = await f.stage({ automatic: true, restricted: true });
  project.repositories = [];
  f.draft.projects.push(project);
  f.draft.memberships.push({ project: c, role: "owner", login: "owner" });
  const proposed = { revision: "proposed", map: f.draft };
  const read = (id: string, bindings = activeWorkspace(f.cfg)) =>
    projectSetupPolicy(f.cfg, bindings, id, "owner", { now: f.now() });
  const setup = read(c, proposed);
  assert.equal(setup.status, "automatic-pending");
  assert.equal(setup.reason, "organisation-rule");
  assert.equal(setup.revision, release.commit);
  assert.equal(setup.baselineRevision, 1);
  assert.deepEqual(setup.mappingBlockers, []);
  assert.deepEqual(setup.repositories, []);
  assert.ok(setup.checks.some(c => c.inherited.includes("organisation")));
  assert.deepEqual(host.history(c), []);
  f.publish();
  assert.equal(host.apply().activated, 2);
  for (const id of [a, c]) {
    assert.equal(read(id).status, "automatic");
    assert.deepEqual(host.history(id).map(e => e.outcome), ["automatic"]);
  }
  assert.deepEqual(read(c).blockers, []);
  const experiment = read(a);
  const exclusive = experiment.repositories.find(r => r.repo === ra)!;
  assert.ok(exclusive.overrides.includes("offering"));
  assert.ok(exclusive.constraints.includes("maxApprovalMinutes=30"));
  assert.ok(exclusive.checks.some(c => c.inherited.includes("organisation") && c.inherited.includes("offering")));
  assert.ok(experiment.repositories.find(r => r.repo === repo)!.reasons.includes("missing-revision"));
  assert.ok(experiment.blockers.includes("policy-conflict"));
  assert.doesNotMatch(JSON.stringify(experiment), /private-purpose|PRIVATE-ROAD|person-1|off-portal/);
  f.clock.now = release.bundle!.expiresAt;
  assert.equal(read(c).status, "automatic-blocked");
  assert.ok(read(c).blockers.includes("automatic-blocked"));
});

test("#136 an already adopted experiment can add an isolated paused resource under the same approved rule", async t => {
  const f = adoptionFixture(t, { experiments: true });
  const host = adoption(f.load, { now: f.now });
  f.draft.projects.find(p => p.id === c)!.repositories = [];
  f.publish();
  const release = await f.stage({ automatic: true });
  const add = (login = "owner") => {
    const { map } = activeWorkspace(f.cfg);
    map.projects.find(p => p.id === c)!.repositories.push("public-demo/new");
    map.memberships.find(m => m.project === c)!.login = login;
    return projectSetupPolicy(f.cfg, { map, revision: "proposed" }, c, login, { now: f.now() });
  };
  assert.ok(add().blockers.includes("automatic-pending"));
  host.apply();
  const view = add();
  assert.equal(view.revision, release.commit);
  assert.equal(view.status, "automatic-pending"); // The new binding still needs reconciliation.
  assert.deepEqual(view.blockers, []);
  assert.equal(view.repositories[0].proposed.mode, "held");
  assert.ok(add("someone").blockers.includes("automatic-pending"));
  await f.stage({ automatic: true, baselineRevision: 2 });
  assert.ok(add().blockers.includes("automatic-pending"));
});

test("#136 a strict project needs a real owner approval, and every map edit must preserve existing v1 decisions", async t => {
  const f = adoptionFixture(t, { experiments: true });
  const host = adoption(f.load, { now: f.now });
  const strict = f.draft.projects.find(p => p.id === b)!;
  strict.name = "Eligible experiment";
  strict.policyFacts = f.draft.projects.find(p => p.id === a)!.policyFacts;
  const revision = f.publish();
  await f.stage({ automatic: true });
  const signed = await f.stage({ projects: [b], restricted: true });
  assert.equal(host.apply().activated, 2);
  const read = (id: string, bindings = activeWorkspace(f.cfg)) =>
    projectSetupPolicy(f.cfg, bindings, id, "owner", { now: f.now() });
  assert.equal(read(b).status, "owner-required");
  assert.equal(read(b).revision, signed.commit);
  assert.ok(read(b).blockers.includes("owner-required"));
  assert.equal(read(b).repositories.find(r => r.repo === rb)?.proposed.mode, "held");
  const decision = host.review("owner", b, revision);
  host.decide("owner", b, revision, decision.review!, "approve");
  assert.ok(read("", { revision: "proposed", map: f.draft }).mappingBlockers.includes("rebind-required"));
  assert.equal(host.apply().activated, 1);
  assert.equal(read(b).status, "active");
  assert.deepEqual(read(b).blockers, []);
  const shared = read(a).repositories.find(r => r.repo === repo)!;
  assert.ok(shared.constraints.includes("maxApprovalMinutes=30"));
  assert.ok(shared.checks.some(c => c.inherited.includes("shared")));
  const changed = { revision: "proposed", map: f.draft };
  strict.name = "Experiment";
  assert.equal(read(b, changed).status, "owner-required");
  assert.equal(read(b, changed).revision, null);
  for (const id of [b, c, ""]) assert.ok(read(id, changed).mappingBlockers.includes("rebind-required"));
  assert.ok(read(b, { ...changed, revision }).mappingBlockers.includes("policy-unavailable"));
});
