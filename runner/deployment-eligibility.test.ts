import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { deploymentEligibility, unrestrictedRepository } from "./deployment-eligibility.ts";
import type { DeploymentTarget } from "./deployment-facts.ts";
import { syntheticFacts } from "./deployment-facts-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { adoption } from "./security-adoption.ts";
import { a, b, ra, rb, repo, adoptionFixture } from "./security-adoption-fixture.ts";
import { resolvePolicy } from "./security-policy.ts";
import { derivativeRecord, resolveProvenance, sourceRecord, sourceRef, type Handling } from "./security-provenance.ts";
import { issueScope } from "./security-work-item.ts";

const target: DeploymentTarget = {
  deploymentId: "candidate", registration: fingerprint("reviewed"), provider: "example-assistant", model: "example",
  runtime: "direct", account: "team", accountRevision: fingerprint("account"), destination: "example-review-space",
  audience: "private", operation: "ask", tools: ["search"],
};
const eu = { profiles: ["strict-eu/v1"] };
const self = { profiles: ["self-hosted/v1"], selfOperator: "factory-ops" };
const org = { level: "organisation", id: "example", ...eu };
const hold = { allowed: false, reason: "eligibility" };

function setup(t: TestContext, managed = false) {
  const host = adoptionFixture(t, { allowedModels: [target.provider + "/" + target.model] });
  const file = join(host.root, "deployment.json");
  const cfg: Config = { ...host.cfg, deploymentEligibility: { version: 1, file } };
  if (!managed) {
    cfg.policySources = {};
    cfg.securityProfiles = { mode: "foss" };
  }
  const { map, revision } = activeWorkspace(cfg);
  const scope = (name = repo, issue = 302) => issueScope(map, revision, name, issue);
  const now = host.now();
  const record = syntheticFacts(target, now);
  const save = (rules: object[], facts = [record]) =>
    writeFileSync(file, JSON.stringify({ version: 1, rules, facts }), { mode: 0o600 });
  const check = (sources: string[] = [], scopes = [scope()], candidate = target) =>
    deploymentEligibility(cfg, scopes, candidate, now, sources);
  return { host, cfg, now, scope, record, save, check };
}

test("#302 AC-2 every applicable level narrows the same candidate, including peer projects and secondary offerings", t => {
  const { scope, save, check, cfg, now } = setup(t);
  const rules = [org, ...["off", "roads"].map(id => ({ level: "offering", id, ...eu })),
    ...[a, b].map(id => ({ level: "project", id, ...self })),
    { level: "work-item", id: scope().workItem, ...eu }, { level: "source", id: "private", ...self }];
  save(rules);
  const allowed = check(["private"]);
  assert.equal(allowed.allowed, true);
  assert.match(allowed.revision!, /^[0-9a-f]{64}$/);
  assert.equal(resolvePolicy(scope(), "send", { now }, cfg.securityProfiles).ready, false, "FOSS disclosure still required");
  for (const rule of rules) {
    save(rules.map(r => r === rule ? { ...r, allowedOperations: ["edit"] } : r));
    assert.deepEqual(check(["private"]), hold, rule.level + " " + rule.id);
  }
  assert.ok(check().allowed, "unrelated source rule");
  for (const restriction of [
    { allowedAccounts: ["other"] }, { allowedDeployments: [] }, { allowedRuntimes: ["other"] },
    { allowedOperations: ["engineering"] }, { ...self, selfOperator: "other" },
  ]) {
    save([{ ...org, ...restriction }]);
    assert.deepEqual(check(), hold);
  }
  save([{ level: "work-item", id: scope().workItem, ...eu, allowedAccounts: [] }]);
  assert.ok(check([], [scope(repo, 303)]).allowed);
  assert.deepEqual(check([], [scope(repo, 303), scope()]), hold);
  assert.equal(unrestrictedRepository(cfg, repo), false);
});

test("#302 AC-2 project requirements combine across shared repositories and contributing scopes", t => {
  const { scope, save, check, record } = setup(t);
  const rules = [{ level: "project", id: a, ...eu }, { level: "project", id: b, ...self }];
  for (const [hosting, country, single] of [["hosted", "DE", ra], ["self", "CH", rb]] as const) {
    record.services[0].hosting.value = hosting;
    record.services[0].processing.value = [country];
    save(rules);
    assert.ok(check([], [scope(single)]).allowed);
    assert.deepEqual(check(), hold);
    assert.deepEqual(check([], [scope(ra), scope(rb)]), hold);
  }
});

test("#302 an unavailable directory holds protected work and account-only rules still require reviewed facts", t => {
  const { cfg, now, scope, save, check } = setup(t);
  const without = { ...cfg, deploymentEligibility: undefined };
  assert.deepEqual(deploymentEligibility(without, [scope()], undefined, now), { allowed: true });
  assert.ok(unrestrictedRepository(without, repo));
  assert.deepEqual(check(), hold);
  assert.equal(unrestrictedRepository(cfg, repo), false);
  const rule = { level: "project", id: a, profiles: [], allowedAccounts: [target.account] };
  save([rule], []);
  assert.deepEqual(check(), hold);
  save([rule]);
  assert.ok(check().allowed);
  assert.equal(unrestrictedRepository(cfg, repo), false);
  assert.ok(unrestrictedRepository(cfg, rb));
});

test("#302 AC-2 eligibility requires complete current bindings, one exact receiver and fresh reviews", t => {
  const { cfg, scope, now, save, check, record } = setup(t);
  const item = scope();
  save([{ level: "work-item", id: item.workItem, ...eu }]);
  assert.deepEqual(deploymentEligibility(cfg, [item], undefined, now), hold);
  assert.deepEqual(check([], []), hold);
  for (const patch of [
    { workItem: undefined }, { workItem: "309" }, { organisation: "other" }, { revision: "old" }, { repo: ra },
    { projects: item.projects.slice(0, 1) }, { projects: item.projects.map(p => ({ ...p, offerings: ["off"] })) },
  ]) assert.deepEqual(check([], [{ ...item, ...patch }]), hold, Object.keys(patch)[0]);
  for (const patch of [
    { deploymentId: "other" }, { registration: fingerprint("new") }, { provider: "other" }, { model: "other" },
    { account: "other" }, { accountRevision: fingerprint("new") }, { runtime: "other" }, { destination: "other" },
    { audience: "other" }, { operation: "edit" as const }, { tools: [] }, { eligible: true },
  ]) assert.deepEqual(check([], [item], { ...target, ...patch }), hold, Object.keys(patch)[0]);
  for (const facts of [[], [record, record]]) {
    save([org], facts);
    assert.deepEqual(check(), hold);
  }
  save([org]);
  const before = check();
  assert.ok(before.allowed);
  assert.deepEqual(deploymentEligibility(cfg, [item], target, now + 3600000), hold);
  record.services[0].processing.revision++;
  save([org]);
  const after = check();
  assert.ok(after.allowed);
  assert.notEqual(after.revision, before.revision);
  for (const rule of [{ ...org, profiles: ["strict-eu/v2"] }, { ...org, relaxed: true }, { ...org, ...self, selfOperator: "" },
    { ...org, id: "typo" }, { ...org, level: "project", id: "unknown" }, { ...org, level: "offering", id: "unknown" }]) {
    save([rule]);
    assert.deepEqual(check(), hold);
  }
});

test("#302 AC-2 private source restrictions survive excerpts, summaries, reviewed redactions and prior answers", t => {
  const { cfg, now, scope, save, check } = setup(t);
  const handling: Handling = { categories: ["internal"], obligations: [], audiences: ["private"], destinations: [target.destination] };
  const sourceScope = { repo, issue: 302, projects: [a, b] };
  const base = { scope: sourceScope, revision: "v1", authority: "host", handling, content: "derived" };
  const parentContent = "private text";
  const source = sourceRecord({ ...base, id: "doc", content: parentContent, handling: { ...handling, deploymentRules: ["origin"] } });
  const excerpt = derivativeRecord({ ...base, id: "quote", kind: "excerpt", inputs: [sourceRef(source)],
    parentContent, selection: { start: 0, end: 7 }, content: "private" });
  const summary = derivativeRecord({ ...base, id: "digest", kind: "summary", inputs: [sourceRef(excerpt)] });
  const redacted = derivativeRecord({ ...base, id: "clean", kind: "redaction", inputs: [sourceRef(summary)] });
  const answer = derivativeRecord({ ...base, id: "reply", kind: "model-output", inputs: [sourceRef(redacted)],
    handling: { ...handling, deploymentRules: ["prior"] } });
  const prompt = derivativeRecord({ ...base, id: "request", kind: "prompt", inputs: [sourceRef(answer)] });
  const records = [source, excerpt, summary, redacted, answer, prompt];
  const resolved = resolveProvenance({
    scope: sourceScope, refs: [sourceRef(prompt)], lookup: ref => records.find(r => r.id === ref.id),
    current: r => ({ ...r, access: true, handling, ...(r === source && { flags: { deploymentRules: ["flag"] } }) }),
    review: ({ binding }) => ({ binding, handling: { ...handling, deploymentRules: ["review"] } }),
  });
  assert.equal(resolved.status, "allow");
  const ids = resolved.handling.deploymentRules!;
  assert.deepEqual(ids, ["flag", "origin", "prior", "review"]);
  assert.doesNotMatch(JSON.stringify(resolved.view), /deploymentRules|flag|origin|prior|review/);
  const rules = ids.map(id => ({ level: "source", id, ...self }));
  save(rules);
  assert.ok(check(ids).allowed);
  assert.equal(unrestrictedRepository(cfg, repo), false);
  assert.deepEqual(deploymentEligibility({ ...cfg, deploymentEligibility: undefined }, [scope()], target, now, ids), hold);
  save(rules.slice(1));
  assert.deepEqual(check(ids), hold);
  save(rules.map(r => r.id === "origin" ? { ...r, allowedDeployments: [] } : r));
  assert.deepEqual(check(ids), hold);
});

test("#302 signed send policy can exclude an otherwise eligible model, provider or destination", async t => {
  const { host, save, check, scope, now } = setup(t, true);
  const candidates = [target, { ...target, provider: "other" }, { ...target, model: "other" },
    { ...target, destination: "example-public-forum" }];
  save([org], candidates.map(candidate => syntheticFacts(candidate, now)));
  await host.stage({ restricted: true, workItem: scope().workItem });
  const service = adoption(host.load, { now: host.now, samples: () => [] });
  for (const project of [a, b]) {
    assert.deepEqual(check(), hold, "both owners must adopt");
    const review = service.review("owner", project, host.revision);
    assert.ok(review.review);
    service.decide("owner", project, host.revision, review.review, "approve");
    assert.equal(service.apply().activated, 1);
  }
  assert.ok(check().allowed);
  for (const candidate of candidates.slice(1)) assert.deepEqual(check([], [scope()], candidate), hold);
});
