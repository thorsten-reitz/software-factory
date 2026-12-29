import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleFacts, type DeploymentProfile, type DeploymentService, type DeploymentTarget } from "./deployment-facts.ts";
import { syntheticFacts, syntheticService } from "./deployment-facts-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";

const now = 1000;
const target: DeploymentTarget = {
  deploymentId: "offline", registration: fingerprint("registration"), provider: "demo", model: "example",
  runtime: "direct", account: "payer", accountRevision: fingerprint("version"), destination: "model-server",
  audience: "team", operation: "ask", tools: ["read", "search"],
};
const eu: DeploymentProfile = "strict-eu/v1", self: DeploymentProfile = "self-hosted/v1";
const both = [eu, self];
const hosted = (s: DeploymentService) => { s.hosting.value = "hosted"; s.operator.value.id = "external"; };
const swiss = (s: DeploymentService) => {
  s.processing.value = ["CH"];
  s.storage.value = ["CH"];
  s.operator.value.country = "CH";
  s.jurisdiction.value = ["CH"];
  s.access.value = ["CH"];
};

test("#302 profile matrix applies independently to inference and coding dependencies", () => {
  const cases: [string, (s: DeploymentService) => void, boolean, boolean][] = [
    ["hosted German endpoint operated in Germany", hosted, true, false],
    ["EU processing under a US operator", s => { hosted(s); s.operator.value.country = "US"; }, false, false],
    ["German operator processing in the US", s => { hosted(s); s.processing.value = ["US"]; }, false, false],
    ["Swiss self-operated endpoint", swiss, false, true],
    ["approved German self-operated endpoint", () => {}, true, true],
    ["unrecognised processing country", s => { s.processing.value = ["ZZ"]; }, false, false],
    ["unidentified operator", s => { s.operator.value.id = "unknown"; }, false, false],
    ["non-EU secondary processing region", s => { s.processing.value = ["DE", "GB"]; }, false, true],
    ["storage outside the EU", s => { s.storage.value = ["CH"]; }, false, true],
    ["non-EU operational access", s => { s.access.value = ["IE", "US"]; }, false, true],
    ["operator subject to an additional jurisdiction", s => { s.jurisdiction.value.push("US"); }, false, true],
    ["another operator claims self-hosting", s => { s.operator.value.id = "other"; }, true, false],
    ["unapproved external destination", s => { s.operator.approved = false; }, false, false],
  ];
  for (const [label, change, strict, own] of cases) for (const operation of ["ask", "edit", "engineering"] as const) {
    const facts = syntheticFacts({ ...target, operation }, now);
    const receiver = operation === "engineering" ? syntheticService("external-tool", "dependency", now) : facts.services[0];
    if (operation === "engineering") {
      const proxy = syntheticService("tool-proxy", "dependency", now);
      facts.services[2].onward.value.services.push(proxy.id);
      proxy.onward.value.subprocessors.push(receiver.id);
      facts.services.push(proxy, receiver);
    }
    change(receiver);
    assert.deepEqual([[eu], [self], both].map(p => eligibleFacts(facts, p, now)),
      [strict, own, strict && own], operation + " / " + label);
  }
});

test("#302 every service needs separate complete, approved, current evidence for each field", () => {
  const facts = syntheticFacts(target, now);
  for (const service of facts.services) {
    for (const field of ["processing", "storage", "operator", "jurisdiction", "access", "hosting", "retentionDays", "onward"] as const) {
      const review = service[field];
      for (const patch of [
        { approved: false }, { approved: 1 }, { evidence: "" }, { reviewer: "" }, { revision: 0 },
        { reviewedAt: now + 1 }, { expiresAt: now }, { expiresAt: NaN }, { extra: true },
      ]) {
        Object.assign(service, { [field]: { ...review, ...patch } });
        assert.equal(eligibleFacts(facts, [], now), false, field + " / " + Object.keys(patch)[0]);
      }
      Reflect.deleteProperty(service, field);
      assert.equal(eligibleFacts(facts, both, now), false);
      Object.assign(service, { [field]: review });
    }
  }
  assert.ok(eligibleFacts(facts, both, now));
  assert.equal(eligibleFacts(facts, both, now + 3600000), false);
  assert.equal(eligibleFacts(facts, ["strict-eu/v2" as DeploymentProfile], now), false);
  const service = facts.services[1];
  service.storage.value = [];
  service.retentionDays.value = 0;
  service.access.value = [];
  assert.ok(eligibleFacts(facts, both, now), "an explicit review can attest to no storage or access");
  service.jurisdiction.evidence = service.processing.evidence;
  assert.equal(eligibleFacts(facts, both, now), false);
});

test("#302 named tools, onward services, logs, telemetry and subprocessors all require reachable facts", () => {
  for (const kind of ["services", "subprocessors", "logs", "telemetry"] as const) {
    const facts = syntheticFacts(target, now);
    const [model, runtime, tool] = facts.services;
    const onward = syntheticService("downstream", "dependency", now);
    runtime.onward.value[kind].push(onward.id);
    assert.equal(eligibleFacts(facts, both, now), false);
    facts.services.push(onward);
    model.onward.value[kind].push(onward.id);
    assert.ok(eligibleFacts(facts, both, now), "a common dependency can be reviewed once");
    onward.hosting.approved = false;
    assert.equal(eligibleFacts(facts, [eu], now), false);
    onward.hosting.approved = true;
    onward.onward.value.logs.push(onward.id);
    assert.equal(eligibleFacts(facts, both, now), false, "cycle");
    onward.onward.value.logs = [];
    Reflect.deleteProperty(tool.onward.value, kind);
    assert.equal(eligibleFacts(facts, both, now), false);
  }
  const facts = syntheticFacts(target, now);
  for (const services of [
    facts.services.slice(1), facts.services.slice(0, -1), [...facts.services, facts.services[0]],
    [...facts.services, syntheticService("unreferenced", "dependency", now)],
  ]) assert.equal(eligibleFacts({ ...facts, services }, both, now), false);
  facts.services[2].kind = "dependency";
  assert.equal(eligibleFacts(facts, both, now), false, "the role is part of the binding");
});

test("#302 invalid targets and conflicting preset declarations fail even with affirmative evidence", () => {
  const facts = syntheticFacts({ ...target, operator: "factory-ops", locations: ["DE", "FI"] }, now);
  assert.ok(eligibleFacts(facts, both, now));
  for (const patch of [
    { locations: ["DE"] }, { locations: ["DE", "US"] }, { locations: ["unspecified"] },
    { operator: "other" }, { locations: undefined }, { operator: undefined }, { operation: "unknown" },
    { runtime: target.destination }, { tools: ["search", "search"] }, { accountRevision: "" },
    { registration: "changed" }, { url: "https://example.invalid" }, { account: "sk-ant-" + "X".repeat(24) },
  ]) {
    const candidate = { ...facts, target: { ...facts.target, ...patch } as DeploymentTarget };
    assert.equal(eligibleFacts(candidate, [], now), false);
  }
});
