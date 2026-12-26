import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Catalogue } from "./security-catalogue.ts";
import type { Plan } from "./security-catalogue/composition.ts";
import { checkPayload, type Bindings, type Coverage } from "./security-payload.ts";

const pin = (id: string, revision = 1) => ({ id, revision });
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const invalid = { message: "Invalid policy payload" };

function fixture() {
  const catalogue: Catalogue = JSON.parse(readFileSync(
    new URL("./security-catalogue/open-source.example.json", import.meta.url), "utf8"));
  catalogue.usage = "proposal";
  const plan: Plan = {
    profiles: [
      { ...pin("BASE"), name: "Base", description: "Test", requires: [], measures: [pin("TOM-TRANSFER")] },
      { ...pin("SPARE"), name: "Unused", description: "Test", requires: [pin("BASE")], measures: [] },
    ],
    organisation: { id: "org", profiles: [pin("BASE")] },
    offerings: [{ id: "north", profiles: [] }, { id: "south", profiles: [pin("BASE")] }],
    projects: [
      { id: "a", ownerRef: "project.owner", offerings: ["north", "south"], profiles: [pin("OPEN-SOURCE")], workItems: [] },
      { id: "b", ownerRef: "project.owner", offerings: ["south"], profiles: [pin("BASE")],
        workItems: [{ id: "issue:1", profiles: [pin("BASE")] }] },
    ],
  };
  const bindings: Bindings = { revision: "map-v1", map: {
    organisation: { id: "org", name: "Test", defaults: { language: "en", theme: "light" } },
    offerings: [{ id: "north", name: "North" }, { id: "south", name: "South" }],
    projects: [
      { id: "a", name: "A", offerings: ["north", "south"], primary: "north", repositories: ["test/engine", "test/app"] },
      { id: "b", name: "B", offerings: ["south"], repositories: ["test/engine"] },
      { id: "c", name: "C", offerings: [], repositories: ["test/other"] },
    ],
    memberships: [],
  } };
  const coverage: Coverage = {
    bindingRevision: bindings.revision, compatibility: "shared-v1", mandatoryBaseline: pin("BASE"),
    targets: [
      { project: "b", offerings: ["south"], repositories: ["test/engine"] },
      { project: "a", offerings: ["south", "north"], repositories: ["test/app", "TEST/engine"] },
    ],
  };
  const payload = { format: "factory-policy/v1", catalogues: [catalogue], plan };
  return { payload, catalogue, plan, bindings, coverage };
}

test("#165 scoped import matches complete bindings regardless of order and GitHub case", () => {
  const { payload, coverage, bindings, plan, catalogue } = fixture();
  const known = new Map<string, string>();
  const expected = { catalogues: [catalogue], plan };
  assert.deepEqual(checkPayload(bytes(payload), coverage, bindings, known), expected);
  assert.equal(known.size, catalogue.measures.length + 3);
  assert.deepEqual(checkPayload(bytes(payload), coverage, undefined, known), expected);
  assert.equal(known.size, catalogue.measures.length + 3);
});

test("#165 reject stale or incomplete coverage, including omissions shared by plan and manifest", () => {
  const changes: ((input: ReturnType<typeof fixture>) => void)[] = [
    f => f.bindings.revision = "map-v2",
    f => f.plan.organisation.id = "other",
    f => f.bindings.map.projects.shift(),
    f => f.coverage.targets[1].repositories.pop(),
    f => f.coverage.targets[0].repositories.push("test/app"),
    f => f.coverage.targets[0].repositories.push("TEST/ENGINE"),
    f => { f.plan.projects[0].offerings.pop(); f.coverage.targets[1].offerings.shift(); },
    f => f.coverage.targets.pop(),
    f => f.plan.projects.pop(),
    f => f.plan.projects[0].offerings.pop(),
    f => f.plan.offerings.push({ id: "other", profiles: [] }),
    f => f.plan.offerings.shift(),
    f => f.coverage.mandatoryBaseline = pin("BASE", 2),
    f => f.plan.organisation.profiles.pop(),
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    assert.throws(() => checkPayload(bytes(f.payload), f.coverage, f.bindings, new Map()), invalid, String(change));
  }
});

test("#165 strict private payload never accepts example content, action flags or malformed JSON", () => {
  const { payload, coverage, bindings, catalogue, plan } = fixture();
  const secret = randomUUID();
  const malformed = [
    Buffer.from([0xff]),
    Buffer.from('{"format":"ignored",' + JSON.stringify(payload).slice(1)),
    bytes({ ...payload, format: "factory-policy/v2" }),
    bytes({ ...payload, allowed: true }),
    bytes({ ...payload, catalogues: [{ ...catalogue, usage: "example-only" }] }),
    bytes({ ...payload, plan: { ...plan, [secret]: true } }),
    bytes({ ...payload, catalogues: [{ ...catalogue, [secret]: true }] }),
  ];
  for (const input of malformed) {
    assert.throws(() => checkPayload(input, coverage, bindings, new Map()), invalid);
  }
});

test("#165 reject conflicting pins even in the second project or its work item, with no partial history", () => {
  for (const location of ["project", "work-item"]) {
    const { payload, coverage, plan } = fixture();
    plan.profiles.push({ ...plan.profiles[0], revision: 2 });
    const b = plan.projects[1];
    (location === "project" ? b : b.workItems[0]).profiles = [pin("BASE", 2)];
    const known = new Map([["existing", "unchanged"]]);
    assert.throws(() => checkPayload(bytes(payload), coverage, undefined, known), invalid);
    assert.deepEqual([...known], [["existing", "unchanged"]]);
  }
  const { payload, coverage, plan } = fixture();
  plan.projects[0].workItems = Array.from({ length: 128 }, (_, i) => ({ id: "issue:" + i, profiles: [] }));
  assert.throws(() => checkPayload(bytes(payload), coverage, undefined, new Map()), invalid);
});

test("#165 revision history covers TOMs, original profiles and unused extra definitions across releases", () => {
  const { payload, coverage, bindings } = fixture();
  const known = new Map<string, string>();
  checkPayload(bytes(payload), coverage, undefined, known);
  const initial = new Map(known);
  for (const record of ["measure", "original", "extra", "unused"]) {
    const { payload: next, plan, catalogue } = fixture();
    if (record === "measure") catalogue.measures[0].purpose = randomUUID();
    if (record === "original") catalogue.profile.name = randomUUID();
    if (record === "extra") plan.profiles[0].description = randomUUID();
    if (record === "unused") plan.profiles[1].description = randomUUID();
    assert.throws(() => checkPayload(bytes(next), coverage, bindings, known), invalid);
    assert.deepEqual(known, initial);
  }
  payload.plan.profiles[1].revision++;
  payload.plan.profiles[1].description = "Updated";
  checkPayload(bytes(payload), coverage, bindings, known);
  assert.equal(known.size, initial.size + 1);
});

test("#166 display text is optional, bilingual, plain and pinned to exactly one distributed measure", () => {
  const { payload, coverage, bindings } = fixture();
  const entry = { measure: pin("TOM-TRANSFER"), en: "Confirm the audience.", de: "Empfängerkreis prüfen." };
  const read = (display: unknown) => checkPayload(bytes({ ...payload, display }), coverage, bindings, new Map());
  assert.deepEqual(read([entry]).display, [entry]);
  assert.ok(!("display" in read(undefined)));
  for (const value of [
    null, {}, [entry, entry], [{ ...entry, measure: pin("TOM-TRANSFER", 2) }],
    [{ ...entry, measure: pin("BASE") }], [{ ...entry, measure: { ...entry.measure, source: randomUUID() } }],
    [{ ...entry, de: undefined }], [{ ...entry, secret: randomUUID() }],
    ...["", " ", "a".repeat(301), "a\nb", "<a>", "https://example.org", "test@example.org", "a\u202eb"]
      .map(en => [{ ...entry, en }]),
  ]) assert.throws(() => read(value), invalid);
});

test("#174 an automatic assignment cannot be smuggled into an existing v1 release", () => {
  const { payload, bindings, plan, coverage } = fixture();
  plan.projects[0].profiles = [];
  plan.projects[0].automaticBaseline = pin("BASE");
  assert.throws(() => checkPayload(bytes(payload), coverage, bindings, new Map()), invalid);
  assert.throws(() => checkPayload(bytes({ ...payload, format: "factory-policy/v2" }), coverage, bindings, new Map()), invalid);
});
