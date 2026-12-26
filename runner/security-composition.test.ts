import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateCatalogue, type Catalogue, type Parameters, type Pin, type RevisionLookup } from "./security-catalogue.ts";
import { composeProfiles, CompositionError } from "./security-composition.ts";

const target = { project: "demo" };
const example = (): Catalogue => JSON.parse(readFileSync(
  new URL("./security-catalogue/open-source.example.json", import.meta.url), "utf8"));
const pin = (id: string, revision = 1) => ({ id, revision });
const profile = (id: string, requires: Pin[], measures: (Pin & { narrow?: Parameters })[] = []) => ({
  ...pin(id), name: id, description: "Synthetic graph test", requires, measures,
});

function diamond() {
  return {
    profiles: [
      profile("BASE", [], [pin("TOM-TRANSFER")]),
      profile("LEFT", [pin("OPEN-SOURCE")]),
      profile("RIGHT", [pin("OPEN-SOURCE")]),
      profile("TOP", [pin("LEFT"), pin("RIGHT")], [pin("TOM-TRANSFER"), pin("TOM-CHANGE")]),
    ],
    organisation: { id: "org", profiles: [pin("BASE")] },
    offerings: [],
    projects: [{ id: "demo", ownerRef: "project.owner", offerings: [], profiles: [pin("TOP")], workItems: [] }],
  };
}

test("#163 preserve each direct and transitive origin and the original catalogue revisions", () => {
  const doc = example();
  const { digests } = validateCatalogue(doc);
  const result = composeProfiles([doc], diamond(), target);
  assert.equal(result.profiles.find(p => p.id === "OPEN-SOURCE")?.digest, digests.profile);
  assert.equal(result.measures.length, doc.measures.length);
  for (const [i, original] of doc.measures.entries()) {
    const entry = result.measures.find(m => m.measure.id === original.id);
    assert.ok(entry);
    assert.deepEqual(entry.measure, original);
    assert.equal(entry.digest, digests.measures[i]);
    const paths = entry.origins.map(o => o.path);
    const expected = [
      [pin("TOP"), pin("LEFT"), pin("OPEN-SOURCE")],
      [pin("TOP"), pin("RIGHT"), pin("OPEN-SOURCE")],
    ];
    if (["TOM-TRANSFER", "TOM-CHANGE"].includes(original.id)) expected.push([pin("TOP")]);
    if (original.id === "TOM-TRANSFER") expected.push([pin("BASE")]);
    assert.equal(paths.length, expected.length);
    assert.deepEqual(new Set(paths), new Set(expected));
  }
});

test("#163 canonical output ignores profile order and repeated identical edges", () => {
  const doc = example(), plan = diamond();
  const original = composeProfiles([doc], plan, target);
  const top = plan.profiles[3];
  top.requires.reverse().push(pin("RIGHT"));
  top.measures.reverse().push(pin("TOM-TRANSFER"));
  plan.projects[0].profiles.push(pin("TOP"));
  plan.profiles.reverse();
  doc.measures.reverse();
  assert.equal(JSON.stringify(composeProfiles([doc], plan, target)), JSON.stringify(original));
  const reverseKeys = (value: unknown) => JSON.parse(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v));
  assert.equal(JSON.stringify(composeProfiles([reverseKeys(doc)], reverseKeys(plan), target)), JSON.stringify(original));
});

test("#163 reject unknown pins, cycles and conflicting definitions", () => {
  const doc = example();
  const invalid = (mutate: (plan: ReturnType<typeof diamond>) => void) => {
    const plan = diamond();
    mutate(plan);
    assert.throws(() => composeProfiles([doc], plan, target), CompositionError);
  };
  invalid(p => p.profiles[1].requires.push(pin("MISSING")));
  invalid(p => p.profiles[1].requires = [pin("OPEN-SOURCE", 2)]);
  invalid(p => p.profiles[1].requires = [{ id: "OPEN-SOURCE" } as Pin]);
  invalid(p => p.profiles[1].measures.push(pin("TOM-MISSING")));
  invalid(p => p.profiles[1].measures.push(pin("TOM-TRANSFER", 2)));
  invalid(p => p.profiles[1].requires.push(pin("LEFT")));
  invalid(p => p.profiles[1].requires.push(pin("TOP")));
  invalid(p => p.profiles.push({ ...p.profiles[1], name: "Different definition" }));

  const other = example();
  other.profile.id = "OTHER";
  other.measures[0].purpose = "Different content under the original pin";
  assert.throws(() => composeProfiles([doc, other], diamond(), target), CompositionError);
});

test("#163 incompatible mandatory versions fail even when both versions exist", () => {
  const doc = example(), next = example(), plan = diamond();
  next.profile.revision = 2;
  plan.projects[0].profiles.push(pin("OPEN-SOURCE", 2));
  assert.throws(() => composeProfiles([doc, next], plan, target), CompositionError);

  plan.projects[0].profiles = [pin("TOP")];
  plan.profiles.push(profile("UNUSED", [pin("OPEN-SOURCE"), pin("OPEN-SOURCE", 2)]));
  assert.throws(() => composeProfiles([doc, next], plan, target), /Incompatible profile revisions/);
  plan.profiles.pop();
  next.profile.id = "OTHER";
  next.measures[0].revision = next.profile.measures[0].revision = 2;
  plan.projects[0].profiles = [pin("TOP"), pin("OTHER", 2)];
  assert.throws(() => composeProfiles([doc, next], plan, target), CompositionError);
});

test("#163 a changed dependency or additional check requires a new composition profile revision", () => {
  const doc = example(), plan = diamond();
  const extra = profile("EXTRA", [pin("BASE")]);
  plan.profiles = [plan.profiles[0], extra];
  plan.projects[0].profiles = [pin("EXTRA")];
  const before = composeProfiles([doc], plan, target);
  const known: RevisionLookup = (kind, id, revision) => kind === "profile"
    ? before.profiles.find(p => p.id === id && p.revision === revision)?.digest : undefined;

  extra.requires.push(pin("OPEN-SOURCE"));
  assert.throws(() => composeProfiles([doc], plan, target, known), (error: unknown) => {
    assert.ok(error instanceof CompositionError);
    assert.deepEqual(error.reviewerTrace().path, [pin("EXTRA")]);
    return true;
  });
  extra.requires.pop();
  extra.measures.push(pin("TOM-CHANGE"));
  assert.throws(() => composeProfiles([doc], plan, target, known), CompositionError);
  extra.revision++;
  plan.projects[0].profiles = [pin("EXTRA", 2)];
  const after = composeProfiles([doc], plan, target, known);
  assert.deepEqual(after.measures.map(m => m.measure.id).sort(), ["TOM-CHANGE", "TOM-TRANSFER"]);
  assert.equal(before.measures.length, 1);
});

function scopedPlan() {
  const base = profile("BASE", [], [pin("TOM-TRANSFER")]);
  const restricted = (id: string, narrow: Parameters) =>
    profile(id, [], [{ ...pin("TOM-TRANSFER"), narrow }]);
  return {
    profiles: [
      base,
      restricted("PROJECT-LIMIT", { maxApprovalMinutes: 30 }),
      restricted("CUSTOMER", { allowedDestinations: ["example-review-space"] }),
    ],
    organisation: { id: "org", profiles: [pin("BASE")] },
    offerings: [{ id: "second", profiles: [pin("BASE")] }, { id: "first", profiles: [pin("BASE")] }],
    projects: [{
      id: "demo", ownerRef: "project.owner", offerings: ["second", "first"],
      profiles: [pin("OPEN-SOURCE"), pin("PROJECT-LIMIT")],
      workItems: [{ id: "one", profiles: [pin("CUSTOMER")] }, { id: "two", profiles: [] }],
    }],
  };
}

function automaticPlan() {
  const plan = scopedPlan();
  const project = { ...plan.projects[0], profiles: [] as Pin[], automaticBaseline: pin("BASE") };
  const projects = [project, { ...plan.projects[0], id: "strict", profiles: [pin("PROJECT-LIMIT")] }];
  return { ...plan, projects };
}

test("#174 inherit organisation-only measures once while retaining offering and work-item requirements", () => {
  const doc = example(), plan = automaticPlan();
  doc.measures.find(m => m.id === "TOM-ACCESS-REVIEW")!.applicability.levels = ["organisation"];
  plan.profiles.push(profile("REVIEW", [], [pin("TOM-ACCESS-REVIEW")]));
  plan.organisation.profiles = [pin("REVIEW")];
  Object.assign(plan.projects[0], { automaticBaseline: pin("REVIEW") });
  const result = composeProfiles([doc], plan, { ...target, workItem: "one" });
  assert.equal(result.ownerRef, "project.owner");
  assert.deepEqual(result.measures.find(m => m.measure.id === "TOM-ACCESS-REVIEW")!.origins, [
    { level: "organisation", id: "org", path: [pin("REVIEW")] },
  ]);
  const transfer = result.measures.find(m => m.measure.id === "TOM-TRANSFER")!;
  assert.deepEqual(transfer.origins.map(o => o.id), ["first", "second", "one"]);
  assert.deepEqual(transfer.origins.at(-1)?.narrow, { allowedDestinations: ["example-review-space"] });
  const strict = composeProfiles([doc], plan, { project: "strict" });
  assert.ok(strict.profiles.some(p => p.id === "PROJECT-LIMIT"));
  assert.ok(!result.profiles.some(p => p.id === "PROJECT-LIMIT"));
});

test("#174 require an exact organisation baseline pin and an unambiguous project assignment", () => {
  const reject = (mutate: (plan: ReturnType<typeof automaticPlan>) => void) => {
    const plan = automaticPlan();
    mutate(plan);
    // Reject even when the caller selects another project in the same plan.
    assert.throws(() => composeProfiles([example()], plan, { project: "strict" }), CompositionError);
  };
  reject(p => p.organisation.profiles = []);
  reject(p => p.organisation.profiles.push(pin("BASE")));
  reject(p => Reflect.deleteProperty(p.projects[0], "automaticBaseline"));
  reject(p => Reflect.deleteProperty(p.projects[0], "profiles"));
  reject(p => Reflect.deleteProperty(p.projects[0], "ownerRef"));
  reject(p => p.projects[0].profiles.push(pin("PROJECT-LIMIT")));
  for (const automaticBaseline of [true, null, { id: "BASE" }, pin("BASE", 2), pin("CUSTOMER")])
    reject(p => Object.assign(p.projects[0], { automaticBaseline }));
});

test("#163 keep review and private destination contributions on one unchanged TOM", () => {
  const doc = example();
  // In this test the example review space is a private repository.
  const privateRepository = "example-review-space";
  const overlay = profile("PRIVATE", [], [{
    ...pin("TOM-TRANSFER"), narrow: { allowedDestinations: [privateRepository] },
  }]);
  const plan = {
    profiles: [overlay], organisation: { id: "org", profiles: [pin("PRIVATE")] }, offerings: [],
    projects: [{ id: "demo", ownerRef: "project.owner", offerings: [],
      profiles: [pin("OPEN-SOURCE")], workItems: [] }],
  };
  const result = composeProfiles([doc], plan, target);
  assert.equal(result.profiles.length, 2);
  assert.equal(result.measures.length, 4);
  const transfer = result.measures.find(m => m.measure.id === "TOM-TRANSFER")!;
  assert.deepEqual(transfer.measure, doc.measures[0]);
  assert.deepEqual(transfer.origins, [
    { level: "organisation", id: "org", path: [pin("PRIVATE")], narrow: { allowedDestinations: [privateRepository] } },
    { level: "project", id: "demo", path: [pin("OPEN-SOURCE")] },
  ]);
  assert.equal(transfer.measure.rule.type, "manual-review");
  assert.equal(transfer.measure.rule.reviewerRole, "owner");
  assert.equal(result.usage, "example-only");
  assert(!("approved" in result || "allowed" in result));
  doc.measures[0].rule = { type: "machine-check", check: "Later edit" };
  assert.equal(transfer.measure.rule.type, "manual-review");
});

test("#163 apply all offerings and project rules, isolate customer restrictions by work item", () => {
  const plan = scopedPlan();
  const origins = (workItem: string) => composeProfiles([example()], plan, { ...target, workItem })
    .measures.find(m => m.measure.id === "TOM-TRANSFER")!.origins;
  const first = origins("one");
  const other = origins("two");
  assert.deepEqual(first.map(o => o.id), ["org", "first", "second", "demo", "demo", "one"]);
  assert.deepEqual(other, first.slice(0, -1));
  assert.deepEqual(other.at(-1)?.narrow, { maxApprovalMinutes: 30 });
  assert.deepEqual(first.at(-1)?.narrow, { allowedDestinations: ["example-review-space"] });
  plan.offerings.reverse();
  plan.projects[0].profiles.reverse();
  plan.projects[0].workItems.reverse();
  plan.projects[0].offerings.reverse();
  assert.deepEqual(origins("one"), first);
  assert.deepEqual(origins("two"), other);
});

test("#163 fail closed for incomplete, unknown, duplicate or inapplicable assignments", () => {
  const reject = (edit: (p: ReturnType<typeof scopedPlan>) => void) => {
    const plan = scopedPlan();
    edit(plan);
    assert.throws(() => composeProfiles([example()], plan, target), CompositionError);
  };
  const withoutBaseline = scopedPlan();
  withoutBaseline.organisation.profiles = [];
  assert.doesNotThrow(() => composeProfiles([example()], withoutBaseline, target));
  reject(p => Reflect.deleteProperty(p.organisation, "profiles"));
  reject(p => p.projects[0].profiles = []);
  reject(p => p.projects[0].ownerRef = "other");
  reject(p => p.projects[0].offerings.push("unknown"));
  reject(p => p.projects[0].profiles.push(pin("UNKNOWN")));
  reject(p => p.projects.push(p.projects[0]));
  reject(p => p.projects[0].workItems.push(p.projects[0].workItems[0]));
  reject(p => p.projects[0].workItems[1].profiles.push(pin("UNKNOWN")));
  reject(p => p.offerings[0].profiles.push(pin("OPEN-SOURCE")));
  reject(p => p.profiles[0].requires.push(pin("OPEN-SOURCE")));
  for (const request of [{ project: "absent" }, { ...target, workItem: "absent" }, { ...target, offerings: [] }])
    assert.throws(() => composeProfiles([example()], scopedPlan(), request), CompositionError);
});

test("#163 narrow existing bounds only and preserve independent conflicting contributions", () => {
  const plan = scopedPlan();
  const [base, project, customer] = plan.profiles;
  const run = () => composeProfiles([example()], plan, { ...target, workItem: "one" });
  const restriction = project.measures[0];
  for (const narrow of [
    { allowedProviders: ["another"] }, { allowedDestinations: ["example-review-space", "another"] },
    { maxApprovalMinutes: 61 }, { maxApprovalMinutes: 0 }, { maxApprovalMinutes: "5" },
    { allow: true }, { waiveReview: true }, { remove: [] }, { exceptionGranted: true }, {},
  ]) {
    Object.assign(restriction, { narrow });
    assert.throws(run, CompositionError);
  }
  restriction.narrow = { allowedTools: ["example"], maxApprovalMinutes: 30 };
  restriction.id = "TOM-ACCESS-REVIEW";
  assert.throws(run, /Unsupported action restriction/);
  restriction.id = "TOM-TRANSFER";
  base.measures[0].narrow = { maxApprovalMinutes: 20, allowedTools: ["example"] };
  project.requires = [pin("BASE")];
  assert.throws(run, /increases approval lifetime/);
  restriction.narrow.maxApprovalMinutes = 10;
  restriction.narrow.allowedTools = ["other"];
  assert.throws(run, /broadens allowedTools/);
  restriction.narrow.allowedTools = [];
  customer.measures[0].narrow = { allowedTools: ["unrelated"], allowedProviders: [] };
  const origins = run().measures.find(m => m.measure.id === "TOM-TRANSFER")!.origins;
  assert.deepEqual(origins.find(o => o.path[0].id === "PROJECT-LIMIT")?.narrow?.allowedTools, []);
  assert.deepEqual(origins.at(-1)?.narrow?.allowedProviders, []);
  assert.equal(origins[0].narrow?.allowedProviders, undefined);
  // Sibling restrictions may disagree. Their intersection belongs to #164.
  project.requires = [];
  restriction.narrow = { allowedDestinations: ["example-public-forum"] };
  customer.measures[0].narrow = { allowedDestinations: ["example-review-space"] };
  assert.doesNotThrow(run);
});

test("#163 unknown operations cannot waive even an exception-eligible review", () => {
  for (const field of ["remove", "waive", "exceptionGranted", "override", "skipReview"]) {
    const plan = scopedPlan();
    plan.profiles[1].measures = [{ ...pin("TOM-ACCESS-REVIEW"), [field]: true }];
    assert.throws(() => composeProfiles([example()], plan, target), CompositionError);
  }
});

test("#163 keep a stable private dependency trace separate from log-safe errors", () => {
  const plan = diamond();
  const secret = "private-" + randomUUID();
  plan.profiles[1].requires = [pin(secret)];
  const run = () => {
    try {
      composeProfiles([example()], plan, target);
    } catch (err) {
      assert.ok(err instanceof CompositionError);
      assert(![String(err), JSON.stringify(err), inspect(err)].some(s => s.includes(secret)), "private diagnostic");
      assert.deepEqual(err.reviewerTrace().path, [pin("LEFT"), pin(secret)]);
      return err.message;
    }
    assert.fail("expected a missing dependency");
  };
  const before = run();
  plan.profiles.reverse();
  assert.equal(run(), before);
});

test("#163 bounded expansion fails instead of returning incomplete origins", () => {
  const plan = diamond();
  for (let i = 0; i < 20; i++) {
    const prev = i ? [pin("A" + (i - 1)), pin("B" + (i - 1))] : [pin("BASE")];
    for (const side of ["A", "B"]) plan.profiles.push(profile(side + i, prev));
  }
  plan.projects[0].profiles = [pin("A19")];
  assert.throws(() => composeProfiles([example()], plan, target), /expansion limit exceeded/);
});

test("#163 the same work-item ID in another project cannot inherit customer restrictions", () => {
  const plan = scopedPlan();
  plan.projects.push({
    ...plan.projects[0], id: "other", profiles: [pin("OPEN-SOURCE")],
    workItems: [{ id: "one", profiles: [] }],
  });
  const result = composeProfiles([example()], plan, { project: "other", workItem: "one" });
  assert(!result.profiles.some(p => p.id === "CUSTOMER" || p.id === "PROJECT-LIMIT"));
  assert(result.measures.every(m => m.origins.every(o => !o.narrow)));
});

test("#163 revision history binds restrictions and prevents mixing examples with proposals", () => {
  const doc = example(), plan = scopedPlan();
  const ref = plan.profiles[1].measures[0];
  ref.narrow = { allowedTools: ["tool-b", "tool-a"], maxApprovalMinutes: 30 };
  const before = composeProfiles([doc], plan, target);
  const prior: RevisionLookup = (kind, id, revision) => kind === "profile"
    ? before.profiles.find(p => p.id === id && p.revision === revision)?.digest : undefined;
  ref.narrow.allowedTools!.reverse();
  assert.deepEqual(composeProfiles([doc, example()], plan, target, prior), before);
  ref.narrow.maxApprovalMinutes = 20;
  assert.throws(() => composeProfiles([doc], plan, target, prior), /known profile revision changed/);
  assert.throws(() => composeProfiles([doc, { ...doc, usage: "proposal" }], plan, target), /Mixed catalogue usage/);
  assert.throws(() => composeProfiles([], plan, target), /Missing catalogue/);
});
