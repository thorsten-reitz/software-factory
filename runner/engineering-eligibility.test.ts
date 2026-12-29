import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { legacyGate } from "./agent-gate.ts";
import { checkoutAuthority, recordingModel, type CheckoutProfile } from "./checkout-scope.ts";
import type { DeploymentProfile } from "./deployment-facts.ts";
import { syntheticFacts, syntheticService } from "./deployment-facts-fixture.ts";
import { engineeringEligibility, engineeringTarget } from "./engineering-eligibility.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, repo } from "./security-adoption-fixture.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { runCheckout } from "./supervised-checkout.ts";
import { checkoutFixture, model } from "./supervised-checkout-fixture.ts";
import { confirmHandover, previewHandover } from "./supervised-handover.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";
import { claimPickup, signalPickup, supervisedDispatch } from "./supervised-pickup.ts";
import { pickupFixture } from "./supervised-pickup-fixture.ts";

const eu = "strict-eu/v1", self = "self-hosted/v1";
type Host = ReturnType<typeof handoverFixture>;
function setup(f: Host) {
  const { registration, cfg, operator, issue } = f;
  registration.coding = {
    recording: { provider: "off-example", model: "engineer", destination: "off-recording",
      audience: "off-engineers", revision: "local-v1" },
    account: "recording-only", accountRevision: fingerprint("synthetic-engineering-account"),
  };
  const now = Date.now(), facts = syntheticFacts(engineeringTarget(registration)!, now);
  const dependency = syntheticService("external-log", "dependency", now);
  facts.services.find(s => s.kind === "runtime")!.onward.value.logs.push(dependency.id);
  facts.services.push(dependency);
  const file = join(f.root, "coding.json");
  cfg.deploymentEligibility = { version: 1, file };
  function save(profiles: DeploymentProfile[] = [eu, self], level = "project", id = a) {
    const rule = { level, id, profiles, ...(profiles.includes(self) && { selfOperator: facts.selfOperator }) };
    writeFileSync(file, JSON.stringify({ version: 1, rules: [rule], facts: [facts] }), { mode: 0o600 });
  }
  save();
  assert.equal(confirmSupervision(operator, previewSupervision(operator, repo, "enabled")?.confirmation), "confirmed");
  const { map, revision } = activeWorkspace(cfg);
  const scope = issueScope(map, revision, repo, issue.number);
  const review = (profile?: CheckoutProfile) => engineeringEligibility(cfg, scope, registration,
    profile?.files.map(f => f.source)).revision;
  return { facts, dependency, save, review };
}

test("#302 AC-1/4 #242 checks the coding runtime's external dependencies independently and together", t => {
  const f = handoverFixture(t, undefined, undefined, undefined, false);
  const { dependency, save } = setup(f);
  const routes = () => [[eu], [self], [eu, self]].map(profiles => {
    save(profiles as DeploymentProfile[]);
    const preview = previewHandover(f.host);
    assert.doesNotMatch(JSON.stringify(preview), /off-engine|off-east|factory-ops|external-log|off-recording/);
    return preview.route;
  });
  assert.deepEqual(routes(), ["supervised", "supervised", "supervised"]);
  dependency.processing.value = ["CH"];
  assert.deepEqual(routes(), ["held", "supervised", "held"]);
  dependency.processing.value = ["DE"];
  dependency.operator.value.country = "US";
  assert.deepEqual(routes(), ["held", "supervised", "held"]);
  dependency.operator.value.country = "DE";
  dependency.hosting.value = "hosted";
  assert.deepEqual(routes(), ["supervised", "held", "held"]);
  dependency.access.approved = false;
  assert.deepEqual(routes(), ["held", "held", "held"]);
  assert.equal(f.received.length, 0);
});

test("#302 AC-2/3 #242 protects derived sources, blocks Legacy and rechecks after reservation", async t => {
  const f = handoverFixture(t, undefined, undefined, undefined, false);
  const { facts, dependency, save } = setup(f);
  assert.deepEqual(legacyGate(f.cfg, repo), { allowed: false, reason: "policy" });
  const saveRule = () => save([eu], "work-item", policyWorkItem(repo, "file", f.example.id));
  dependency.storage.value = ["US"];
  saveRule();
  assert.equal(previewHandover(f.host).reason, "policy");
  dependency.storage.value = ["DE"];
  saveRule();
  const preview = previewHandover(f.host);
  assert.ok(preview.confirmation);
  f.producer.existing = () => { ++dependency.operator.revision; saveRule(); return []; };
  assert.equal(await confirmHandover(f.host, preview.confirmation), "stale");
  facts.services.find(s => s.id === "github-issues")!.processing.approved = false;
  save();
  assert.equal(previewHandover(f.host).reason, "policy");
  assert.equal(f.received.length, 0);
});

test("#302 AC-2 a Workbench approval and a missing coding registration both hold the handover", t => {
  const f = handoverFixture(t, undefined, undefined, undefined, false);
  const { facts, save } = setup(f);
  facts.target.operation = "ask";
  save();
  assert.equal(previewHandover(f.host).reason, "policy");
  facts.target.operation = "engineering";
  save();
  delete f.registration.coding;
  assert.equal(previewHandover(f.host).reason, "policy");
  assert.equal(f.received.length, 0);
});

test("#302 AC-2/5 the derived handover inherits live source restrictions and FOSS classification", t => {
  const f = handoverFixture(t, undefined, undefined, undefined, false);
  const { dependency, save } = setup(f);
  const original = f.host.sources.provenance;
  let internal = false;
  f.host.sources.provenance = scope => {
    const lineage = original(scope);
    return { ...lineage, current: row => {
      const source = lineage.current(row);
      if (!source || row.id !== f.example.id) return source;
      return { ...source, handling: { ...source.handling, deploymentRules: ["private-rule"],
        categories: internal ? ["internal"] : ["synthetic"] } };
    } };
  };
  assert.equal(previewHandover(f.host).reason, "policy");
  dependency.processing.value = ["CH"];
  save([eu], "source", "private-rule");
  assert.equal(previewHandover(f.host).reason, "policy");
  save([self], "source", "private-rule");
  assert.equal(previewHandover(f.host).route, "supervised");
  internal = true;
  assert.equal(previewHandover(f.host).reason, "source");
});

test("#302 AC-3 the issue's own decision expires across queue and restart even when the spec is unrestricted", async t => {
  let state: ReturnType<typeof setup>;
  const configure = (f: Host) => {
    state = setup(f);
    state.save([self], "work-item", policyWorkItem(repo, "issue", f.issue.number));
    return state.review();
  };
  const f = await pickupFixture(t, undefined, undefined, undefined, undefined, configure);
  assert.equal(signalPickup(f.pickup, "poll"), "requested");
  state!.dependency.retentionDays.revision++;
  state!.save([self], "work-item", policyWorkItem(repo, "issue", f.issue.number));
  assert.equal(signalPickup(f.pickup, "restart"), "policy");
  assert.equal(claimPickup(f.pickup, 1), undefined);
  assert.equal(f.starts.length, 0);
});

async function checkout(t: TestContext, mutate?: (profile: CheckoutProfile) => void) {
  let state: ReturnType<typeof setup>;
  const f = await checkoutFixture(t, "check", profile => {
    mutate?.(profile);
    profile.eligibility = state.review(profile);
    assert.ok(profile.eligibility);
  }, undefined, undefined, undefined, host => {
    state = setup(host);
    return state.review();
  });
  return { ...f, ...state! };
}

test("#302 AC-3 #245 records only a reviewed target and holds changed evidence before dispatch", async t => {
  const f = await checkout(t);
  assert.ok(checkoutAuthority(f.checkout, f.lease, false));
  const result = await runCheckout(f.checkout, f.lease, previous => {
    if (!previous) return model;
    ++f.dependency.operator.revision;
    f.save();
    return model;
  });
  assert.equal(result.status, "held");
  assert.equal(f.receiver.receipts().length, 1);
  assert.equal(supervisedDispatch(f.pickup), false);
});

test("#302 AC-2/3 #245 a new file restriction cannot be hidden behind a reviewed issue", async t => {
  const f = await checkout(t);
  assert.ok(checkoutAuthority(f.checkout, f.lease, false));
  const selected = f.profile.files[1].source.id;
  const previous = f.checkout.current;
  f.checkout.current = row => {
    const source = previous(row);
    if (!source || row.id !== selected) return source;
    return { ...source, handling: { ...source.handling, deploymentRules: ["unreviewed"] } };
  };
  assert.deepEqual(await runCheckout(f.checkout, f.lease, () => model), { status: "held" });
  assert.equal(f.receiver.receipts().length, 0);
});

test("#302 AC-3/5 checkout binds the actual receiver and never widens FOSS input authority", async t => {
  const f = await checkout(t, p => { p.model!.registration.revision = "different"; });
  const receiver = recordingModel(f.profile.model!.registration, "unreviewed version");
  f.checkout.resolve = () => ({ profile: f.profile, repository: f.repository, receiver });
  assert.equal(checkoutAuthority(f.checkout, f.lease, false), undefined);
  assert.equal(receiver.receipts().length, 0);
  const g = await checkout(t, p => { p.files[0].source.handling.categories = ["customer"]; });
  assert.equal(checkoutAuthority(g.checkout, g.lease, false), undefined);
  assert.equal(g.receiver.receipts().length, 0);
});
