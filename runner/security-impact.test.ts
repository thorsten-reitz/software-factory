import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { a, b, c, repo, ra, rb, adoptionFixture, disclosure } from "./security-adoption-fixture.ts";
import { compareImpact, projectImpact, replayImpact, type ImpactSample } from "./security-impact.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy, type PolicyScope } from "./security-policy.ts";

async function scenario(t: TestContext, allowedModels?: string[]) {
  const { cfg, stage, now } = adoptionFixture(t, { allowedModels });
  const bindings = activeWorkspace(cfg);
  const settings = cfg.securityProfiles;
  const scope: PolicyScope = {
    repo, revision: bindings.revision, organisation: bindings.map.organisation.id,
    projects: bindings.map.projects.filter(p => p.repositories.includes(repo))
      .map(p => ({ ...p, owners: ["author", "owner"] })),
  };
  const snapshot = () => {
    const data = localPolicy(cfg, { now })(scope, "send", true);
    const revisions = data.revisions!.map(row => ({ ...row, active: true, ownerApproved: true }));
    assert.equal(revisions.length, 2);
    return { ...data, revisions };
  };
  const first = await stage();
  const before = snapshot();
  await stage({ restricted: true });
  const proposed = snapshot();
  const sample = disclosure(first);
  const compare = (targets = [a, b], samples: ImpactSample[] = [sample]) =>
    compareImpact(bindings, settings, before, proposed, targets, samples);
  return { scope, bindings, settings, before, proposed, sample, compare };
}

test("#167 compare every linked project and non-primary offering against the same OFF input and evidence", async t => {
  const { scope, bindings, before, proposed, sample, settings, compare } = await scenario(t);
  const report = compare();
  assert.ok(report.complete);
  assert.deepEqual(report.affected, [a, b]);
  assert.deepEqual(report.unchanged, [c]);
  assert.equal(report.rows.length, 3 * 5);
  const shared = report.rows.find(row => row.repo === repo && row.action === "send")!;
  assert.deepEqual(shared.projects, [a, b]);
  assert.equal(shared.change, "blocked");
  assert.ok(shared.requirementsChanged && shared.revisionChanged && shared.recheck);
  assert.ok(shared.before.ready && !shared.proposed.ready);
  assert.equal(shared.before.constraints.maxApprovalMinutes, 60);
  assert.equal(shared.proposed.constraints.maxApprovalMinutes, 30);
  assert.ok(shared.proposed.checks[0].origins.some(o => o.level === "offering"));
  assert.ok(shared.proposed.reasons.includes("excluded-destination"));
  assert.deepEqual(shared.proposed.checks[0].unverified, [a, b]);
  for (const [data, view] of [[before, shared.before], [proposed, shared.proposed]] as const) {
    const active = resolvePolicy(scope, "send", { ...data, ...sample }, settings);
    const preview = resolvePolicy(scope, "send", { ...data, ...sample }, settings, true);
    assert.equal(view.ready, active.ready);
    assert.equal(view.policyRevision, preview.policyRevision);
    assert.deepEqual(view.constraints, preview.constraints);
    assert.deepEqual(view.reasons, active.reasons);
  }
  const pinOnly = report.rows.find(row => row.action === "review-access")!;
  assert.ok(pinOnly.revisionChanged && !pinOnly.requirementsChanged);
  const reverse = compareImpact(bindings, settings, proposed, before, [a, b], [sample]);
  assert.equal(reverse.rows.find(row => row.queued)?.change, "permitted");
});

test("#167 scoped reviews hide all shared details without turning hidden impact into no change", async t => {
  const { compare } = await scenario(t);
  const report = compare();
  const onlyA = projectImpact(report, a, [ra, rb]);
  assert.ok(onlyA.hidden && onlyA.complete);
  const generic = onlyA.rows.filter(row => row.repo === "");
  assert.equal(generic.length, 5);
  assert.ok(generic.every(row => !row.proposed.ready && !row.recheck && !row.workItem));
  assert.ok(onlyA.rows.some(row => row.repo === ra));
  assert.ok(!JSON.stringify(onlyA).includes(repo));
  assert.ok(!JSON.stringify(onlyA).includes(rb));
  assert.ok(!JSON.stringify(onlyA).includes(b));
  const both = projectImpact(report, a, [ra, rb, repo]);
  assert.ok(!both.hidden && both.rows.some(row => row.recheck));
  assert.ok(!both.rows.some(row => row.repo === rb));
  for (const text of ["private-purpose", "private-audience", "private-queue-reference", "PRIVATE-ROAD-RULE", "example:disclosure-decisions"]) {
    assert.ok(!JSON.stringify(both).includes(text));
    assert.ok(!JSON.stringify(report.replay).includes(text));
  }
});

test("#167 bind original results to input, map, decision time, effective revisions and record expiry", async t => {
  const { bindings, settings, before, proposed, sample, compare } = await scenario(t);
  const first = compare();
  const stored = JSON.parse(JSON.stringify(first.replay));
  before.now = proposed.now += 500;
  proposed.revisions.reverse();
  sample.evidence!.reverse();
  assert.equal(compare([b, a]).digest, first.digest);
  before.now = proposed.now += 60 * 60_000;
  const later = compare();
  assert.notEqual(later.digest, first.digest);
  assert.ok(!later.rows.find(row => row.queued)!.before.ready);
  const replay = () => replayImpact(stored, bindings, settings, before, proposed, [sample]);
  assert.equal(replay().evaluatedAt, first.evaluatedAt);
  assert.ok(replay().rows.find(row => row.queued)!.before.ready);
  assert.deepEqual(stored, JSON.parse(JSON.stringify(first.replay)));
  sample.inputs.audience = "other";
  assert.throws(replay);
  sample.inputs.audience = "private-audience";
  bindings.revision = "changed";
  assert.throws(replay);
});

test("#167 include item assignments and a linked non-target, reject incomplete material", async t => {
  const { before, proposed, sample, compare } = await scenario(t);
  proposed.revisions[1] = structuredClone(before.revisions[1]);
  const workItem = "issue:private-item";
  for (const data of [before, proposed]) {
    for (const row of data.revisions) {
      const project = row.plan.projects.find(p => p.id === row.project)!;
      project.workItems.push({ id: workItem, profiles: [] });
    }
  }
  const changed = proposed.revisions[0].plan;
  changed.offerings.find(o => o.id === "roads")!.profiles = [];
  changed.projects.find(p => p.id === a)!.workItems[0].profiles = [{ id: "PRIVATE-ROAD-RULE", revision: 1 }];
  sample.workItem = workItem;
  const report = compare([a]);
  assert.deepEqual(report.affected, [a, b]);
  assert.ok(report.complete);
  assert.ok(report.rows.find(row => row.queued)?.requirementsChanged);
  assert.ok(!report.rows.find(row => !row.workItem && row.repo === repo && row.action === "send")?.requirementsChanged);
  assert.ok(!JSON.stringify(report.replay).includes(workItem));
  assert.ok(!JSON.stringify(projectImpact(report, a, [repo])).includes(workItem));
  sample.inputs.audience = "";
  assert.ok(!compare([a]).complete);
  sample.inputs.audience = "private-audience";
  changed.projects.find(p => p.id === a)!.workItems = [];
  assert.ok(!compare([a]).complete);
  proposed.revisions.shift();
  assert.ok(!compare([a]).complete);
});

test("#167 hide unlocated assignments on a project with inaccessible shared resources", async t => {
  const { before, proposed, compare } = await scenario(t);
  const ambiguous = "issue:hidden", located = "issue:visible";
  for (const data of [before, proposed]) {
    for (const row of data.revisions) {
      const project = row.plan.projects.find(p => p.id === row.project)!;
      project.workItems.push({ id: ambiguous, profiles: [] });
      if (row.project === a) project.workItems.push({ id: located, profiles: [] });
    }
  }
  const items: ImpactSample[] = [
    { repo: ra, action: "verify-change", workItem: located, inputs: { sourceRevision: "source", artefactDigest: "build" } },
  ];
  const report = compare([a, b], items);
  assert.ok(report.complete);
  const scoped = projectImpact(report, a, [ra]);
  assert.ok(scoped.hidden);
  const visible = scoped.rows.filter(row => row.workItem);
  assert.equal(visible.length, 5);
  assert.ok(visible.every(row => row.itemNumber === 1 && row.repo === ra));
  assert.equal(projectImpact(report, a, [ra, rb, repo]).rows.filter(row => row.workItem).length, 15);
  for (const key of [repo, rb, ambiguous, located, "possibleRepos"]) assert.ok(!JSON.stringify(scoped).includes(key));
  assert.throws(() => compare([a, b], [...items, { ...items[0], repo }]));
});

test("#167 missing concrete action inputs fail closed, while an entirely unchanged comparison has no affected projects", async t => {
  const { bindings, settings, before, proposed, sample, compare } = await scenario(t, ["example-assistant/road-review"]);
  sample.inputs.model = "road-review";
  const unchanged = compareImpact(bindings, settings, before, structuredClone(before), [a, b], [sample]);
  assert.ok(unchanged.complete);
  assert.deepEqual(unchanged.affected, []);
  assert.deepEqual(unchanged.unchanged, [a, b, c]);
  assert.ok(unchanged.rows.every(row => row.change === "unchanged" && !row.recheck));
  for (const key of ["destination", "provider", "model", "payloadDigest", "sourceRevision", "audience"]) {
    const incomplete = { ...sample, inputs: { ...sample.inputs } };
    delete incomplete.inputs[key];
    assert.ok(!compare([a, b], [incomplete]).complete, key);
  }
  assert.ok(!compareImpact(bindings, settings, before, proposed, ["unknown"]).complete);
  assert.throws(() => compareImpact(bindings, settings, before, { ...proposed, now: proposed.now + 1 }, [a]));
});
