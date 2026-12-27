import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { legacyGate, manualImprovementAllowed } from "./agent-gate.ts";
import { projectCalls, requestLimit } from "./agent-limits.ts";
import { loadConfig } from "./config.ts";
import { executionFixture } from "./execution-fixture.ts";
import { getState, setState } from "./issues.ts";
import { a, b, c, ra, rb, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { policyWorkItem } from "./security-work-item.ts";
import {
  assistantPlan, assistanceStatus, engineeringStatus, itemEngineering, matchAssistantRequest,
  type AssistantCatalogue, type AssistantHost, type AssistantItem,
} from "./workbench-routing.ts";

const installation = { deployment: "staging", target: "off-east", provider: "private-provider" } as const;
const catalogue = () => ({
  ...installation, version: 1 as const, revision: "pilot-v1", model: "private-model",
  routes: {
    model: { destination: "private-destination", audience: "private-audience" },
    source: { destination: "source-reader", audience: "assistant" },
    "read-issue": { destination: "issue-reader", audience: "assistant" },
  },
});
const settings = (generation: string) => ({
  ...installation, enabled: true,
  projects: [a, c].map(id => ({ id, generation, members: ["owner", "partial", "auditor", "author"] })),
});

function pilot(t: TestContext) {
  const f = adoptionFixture(t);
  // No policy source, project facts or access evidence are needed to inspect
  // transport capabilities. The working draft's project has no repository.
  f.draft.projects.find(p => p.id === c)!.repositories = [];
  const binding = f.publish();
  const generation = f.revision;
  const cfg = { ...f.cfg, policySources: {}, securityProfiles: { mode: "foss" as const },
    workbenchAssistant: settings(generation) };
  const issue = { type: "issue" as const, project: a, generation, repo, repoId: "OFF", sourceId: "ROAD-42",
    number: 42, sourceRevision: "2026-11-09T09:00:00.000Z", revision: fingerprint(["saved", 1]) };
  const draft = { type: "draft" as const, project: c, generation, owner: "owner", id: randomUUID(),
    revision: fingerprint(["private draft", 1]) };
  const host: AssistantHost = { load: () => cfg, catalogue, project: a, binding, actor: "owner", resolve: () => issue };
  return { ...f, generation, binding, cfg, host, issue, draftItem: draft };
}

test("#226 upgrade, opt-in and rollback leave queued and running Legacy work alone without a map", t => {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-routing-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const file = join(dataDir, "config.json");
  const save = (workbenchAssistant?: unknown) => writeFileSync(file, JSON.stringify({
    dataDir, repos: [ra, rb], factoryRepo: ra, securityProfiles: { mode: "foss" }, workbenchAssistant,
  }));
  save();
  const cfg = loadConfig(file);
  const active = { sessionId: randomUUID(), attempt: randomUUID(), revision: "original" };
  setState(cfg, ra, 42, { ready: { phase: "build", mode: "new", at: "2026-11-01T00:00:00Z" } });
  setState(cfg, rb, 7, { active });
  const snapshot = () => readdirSync(dataDir, { recursive: true, encoding: "utf8" }).sort().map(name =>
    name.endsWith(".json") && name !== "config.json" ? [name, readFileSync(join(dataDir, name), "utf8")] : name);
  const before = snapshot(), opt = settings(randomUUID());
  for (const [value, reason] of [[undefined, "off"], [opt, "provider"], [{ ...opt, enabled: "true" }, "invalid"],
    [{ ...opt, fallback: "claude-code" }, "invalid"], [null, "invalid"], [{ enabled: false }, "off"], [undefined, "off"]]) {
    save(value);
    assert.equal(assistanceStatus(cfg).reason, reason);
    assert.equal(manualImprovementAllowed(cfg), true);
    assert.equal(engineeringStatus(cfg, ra).mode, "legacy");
    assert.equal(legacyGate(cfg, rb, getState(cfg, rb, 7).active!.sessionId).reason, "legacy");
    assert.equal(assistantPlan({ load: () => cfg, actor: "owner", project: a, binding: "old", catalogue,
      resolve: () => assert.fail("No map") }, "model").request, undefined);
    assert.deepEqual(snapshot(), before);
  }
});

test("#226 an exact live request binds the verified issue, actor, operation, audience and installation", t => {
  const { host, issue, binding, cfg } = pilot(t);
  const plan = assistantPlan(host, "model");
  assert.ok(plan.request && plan.scope);
  assert.deepEqual(plan.scope.item, issue);
  assert.equal(plan.scope.binding, binding);
  assert.equal(plan.scope.service, "workbench-assistant");
  assert.deepEqual(matchAssistantRequest(host, "model", plan.request), plan.scope);
  assert.deepEqual(Object.keys(plan.request).sort(), ["binding", "version"]);
  for (const route of ["source", "read-issue"] as const) {
    assert.equal(matchAssistantRequest(host, route, plan.request), undefined);
    const read = assistantPlan(host, route);
    assert.equal(matchAssistantRequest(host, route, read.request)?.operation, route === "source" ? "source-read" : "tool-read");
  }
  for (const field of ["actor", "service", "installation", "provider", "audience", "destination", "operation", "authority"])
    assert.equal(matchAssistantRequest(host, "model", { ...plan.request, [field]: "other" }), undefined);
  for (const actor of ["author", "partial", "auditor", "contributor"])
    assert.equal(matchAssistantRequest({ ...host, actor }, "model", plan.request), undefined);
  for (const patch of [{ number: 43 }, { sourceId: "different" }, { repoId: "other" }, { project: b },
    { generation: randomUUID() }, { revision: fingerprint(["saved", 2]) }, { sourceRevision: "2026-11-10T09:00:00.000Z" }])
    assert.equal(matchAssistantRequest({ ...host, resolve: () => ({ ...issue, ...patch }) }, "model", plan.request), undefined);
  for (const patch of [{ target: "west" }, { model: "other" }, { provider: "other" }, { revision: "v2" },
    { routes: { model: { destination: "other", audience: "private-audience" } } },
    { routes: { model: { destination: "private-destination", audience: "other" } } }])
    assert.equal(matchAssistantRequest({ ...host, catalogue: () => ({ ...catalogue(), ...patch }) }, "model", plan.request), undefined);
});

test("#226 a warm host rechecks opt-in while two unrelated jobs keep their original state", t => {
  const { root, cfg, host } = pilot(t);
  const file = join(root, "config.json"), { workbenchAssistant, ...old } = cfg;
  const configure = (opt?: unknown) => writeFileSync(file, JSON.stringify({ ...old, workbenchAssistant: opt }));
  configure();
  const snapshot = loadConfig(file);
  host.load = () => snapshot;
  const ready = { phase: "build" as const, mode: "new", at: "2026-11-01T00:00:00Z" };
  const active = { sessionId: randomUUID(), attempt: randomUUID(), revision: "original" };
  setState(cfg, ra, 8, { ready });
  setState(cfg, rb, 9, { active });
  const files = readdirSync(root, { recursive: true }).sort();
  assert.equal(assistantPlan(host, "model").assistance.reason, "off");
  configure(workbenchAssistant);
  const { request } = assistantPlan(host, "model");
  assert.ok(matchAssistantRequest(host, "model", request));
  for (const next of [workbenchAssistant, { ...workbenchAssistant, enabled: false }, undefined]) {
    configure(next);
    if (next !== workbenchAssistant) assert.equal(matchAssistantRequest(host, "model", request), undefined);
    assert.equal(engineeringStatus(snapshot, ra).mode, "legacy");
    assert.equal(engineeringStatus(snapshot, rb, active.sessionId).mode, "legacy");
    assert.deepEqual(getState(cfg, ra, 8), { ready });
    assert.deepEqual(getState(cfg, rb, 9), { active });
    assert.deepEqual(readdirSync(root, { recursive: true }).sort(), files);
  }
});

test("#226 private pre-issue drafts are bound to one project lifetime without a job or invented issue", t => {
  const f = pilot(t);
  const draft = f.draftItem, host = { ...f.host, project: c, resolve: () => draft };
  const { request, scope } = assistantPlan(host, "model");
  assert.ok(request && scope);
  assert.equal("repo" in scope.item || "number" in scope.item, false);
  assert.ok(matchAssistantRequest(host, "model", request));
  assert.equal(assistantPlan(host, "read-issue").request, undefined);
  for (const patch of [{ id: randomUUID() }, { owner: "author" }, { revision: fingerprint("changed") }, { number: 0 }]) {
    const resolve = (): AssistantItem => ({ ...draft, ...patch });
    assert.equal(matchAssistantRequest({ ...host, resolve }, "model", request), undefined);
  }
  const old = structuredClone(f.draft);
  f.draft.projects = f.draft.projects.filter(p => p.id !== c);
  f.draft.memberships = f.draft.memberships.filter(m => m.project !== c);
  f.publish();
  assert.equal(matchAssistantRequest(host, "model", request), undefined);
  Object.assign(f.draft, old);
  host.binding = f.publish();
  assert.equal(assistantPlan(host, "model").assistance.reason, "stale");
  assert.deepEqual(f.draft.projects.find(p => p.id === c)!.repositories, []);
});

test("#226 unavailable or unsupported live paths never select a recording or a different receiver", t => {
  const { cfg, host } = pilot(t);
  const noModel: AssistantCatalogue = () => ({ ...catalogue(), routes: { source: catalogue().routes.source } });
  for (const broken of [undefined, noModel, () => { throw Error("private-canary"); }]) {
    const plan = assistantPlan({ ...host, catalogue: broken }, "model");
    assert.equal(plan.assistance.mode, "unavailable");
    assert.equal(plan.request, undefined);
    assert.doesNotMatch(JSON.stringify(plan), /private/);
  }
  for (const route of ["write-note", "handover", "report", "improvement", "toString", ["model"]])
    assert.equal(assistantPlan(host, route as "model").request, undefined);
  const other = { ...cfg, agentExecution: { deployment: "staging" as const, target: "other", mandates: [] } };
  assert.equal(assistanceStatus(other, catalogue).reason, "invalid");
  const testOnly = { ...cfg, agentExecution: { deployment: "test" as const, target: "off-east", mandates: [] } };
  let probes = 0;
  const probe = () => { probes++; return catalogue(); };
  assert.equal(assistanceStatus(testOnly, probe).mode, "recording");
  assert.equal(assistantPlan({ ...host, load: () => testOnly, catalogue: probe }, "model").request, undefined);
  assert.equal(engineeringStatus(testOnly, ra).reason, "recording-only");
  assert.equal(probes, 0);
});

test("#226 project projection filters shared repositories and keeps mandatory engineering holds", async t => {
  const { cfg, host } = pilot(t);
  const handle = createHandler(host.load, undefined, async () => [], { assistance: catalogue });
  const projects = async (login: string) => {
    const res = await handle(new Request("https://factory.example.org/workspace/projects",
      { headers: { "x-forwarded-user": login } }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.doesNotMatch(JSON.stringify(body), /private-|off-east/);
    return body.projects;
  };
  const [partial] = await projects("partial");
  assert.deepEqual(partial.repositories.map(r => r.repo), [ra]);
  assert.equal(assistantPlan({ ...host, actor: "partial" }, "model").assistance.reason, "access");
  assert.equal((await projects("auditor"))[0].assistance.mode, "held");
  const first = (await projects("owner"))[0];
  assert.equal(first.assistance.mode, "live");
  assert.ok(first.repositories.every(r => r.engineering.mode === "legacy"));
  cfg.securityProfiles = { mode: "foss", requiredSources: { "off-demo": "required" } };
  const held = (await projects("owner"))[0];
  assert.ok(held.repositories.every(r => r.engineering.mode === "held" && r.engineering.reason === "policy"));
  assert.equal(legacyGate(cfg, ra).allowed, false);
  assert.equal(engineeringStatus({ ...cfg, enforcePolicies: false }, ra).reason, "observed");
});

test("#226 enabling assistance cannot move an existing supervised attempt to Legacy", async t => {
  const f = await executionFixture(t, false);
  assert.ok(f.runner.queue(f.key));
  const cfg = { ...f.cfg, agentExecution: undefined, enforcePolicies: false, workbenchAssistant: settings(f.revision) };
  const item = { type: "issue" as const, number: 42, project: a, generation: f.revision,
    repo: ra, repoId: "OFF", sourceId: "ROAD-42" };
  const active = { sessionId: f.facts.record.session, attempt: "attempt-1", revision: "original" };
  setState(cfg, ra, 42, { active });
  assert.equal(assistanceStatus(cfg, catalogue).mode, "live");
  assert.equal(engineeringStatus(cfg, ra).mode, "legacy");
  assert.deepEqual(itemEngineering(cfg, ra, item, [a, b]), { mode: "held", reason: "supervised" });
  assert.deepEqual(itemEngineering(cfg, ra, item, [b]), { mode: "held", reason: "unavailable" });
  assert.equal(legacyGate(cfg, ra, active.sessionId, "retry").allowed, false);
  assert.deepEqual(f.received, []);
});

test("#226 the pending limit on a recorded session stays effective with assistance enabled", async t => {
  // Seed an existing restriction using the test-only recording receiver.
  const f = await executionFixture(t, false);
  assert.equal((await f.service.dispatch("example-model")).status, "allow");
  const calls = projectCalls(f.host, "owner", { repo: ra, workItem: policyWorkItem(ra, "issue", 42), revision: f.revision },
    new Map(["example-assistant", "example-model"].map(id => [id, id])));
  const option = calls!.flatMap(c => c.options).find(o => o.field === "model")!;
  assert.ok(requestLimit(f.cfg, "owner", f.revision, ra, 42, option.review));
  const cfg = { ...f.cfg, agentExecution: undefined, enforcePolicies: false, workbenchAssistant: settings(f.revision) };
  assert.equal(assistanceStatus(cfg, catalogue).mode, "live");
  assert.equal(engineeringStatus(cfg, ra).mode, "legacy");
  assert.deepEqual(engineeringStatus(cfg, ra, f.facts.record.session), { mode: "held", reason: "session-limit" });
  assert.equal(f.received.length, 1);
});
