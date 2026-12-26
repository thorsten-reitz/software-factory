import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkShape } from "./security-catalogue/shape.ts";
import { CatalogueError, parseCatalogueJSON, validateCatalogue } from "./security-catalogue.ts";

const dir = join(import.meta.dirname, "security-catalogue");
const filename = "open-source.example.json";
const example = () => JSON.parse(readFileSync(join(dir, filename), "utf8"));

test("#162 the only distributed profile resolves all four OFF requirements locally", () => {
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith(".json") && !f.endsWith(".schema.json")), [filename]);
  const doc = example();
  const { catalogue, resolved, digests } = validateCatalogue(doc);
  assert.equal(catalogue.usage, "example-only");
  assert.equal(catalogue.profile.name, "Open Source");
  assert.match(catalogue.profile.description, /unapproved/);
  assert.equal(resolved.length, 4);
  assert.deepEqual(resolved.map(m => m.action), ["send", "review-access", "verify-change", "release"]);
  assert.equal(resolved[0].id, "TOM-TRANSFER");
  assert.deepEqual(resolved.map(m => m.rule.type), ["manual-review", "manual-review", "machine-check", "manual-review"]);
  for (const m of resolved) if (m.rule.type === "manual-review") assert.equal(m.rule.reviewerRole, "owner");
  assert.ok(resolved[2].verification.validity.boundTo.includes("sourceRevision"));
  assert.ok(resolved[3].verification.validity.boundTo.includes("artefactDigest"));
  assert.notEqual(resolved[2].verification.evidenceSource, resolved[3].verification.evidenceSource);
  assert.ok(resolved[1].exceptionsPermitted);
  assert.equal(digests.measures.length, resolved.length);
  for (const hash of [...digests.measures, digests.profile]) assert.match(hash, /^[0-9a-f]{64}$/);
  for (const m of doc.measures) delete m.soaRefs;
  assert.equal(validateCatalogue(doc).resolved.length, 4);
});

function rejected(mutate: (bundle: any) => void, path: string) {
  const doc = example();
  mutate(doc);
  assert.throws(() => validateCatalogue(doc), (err: unknown) =>
    err instanceof CatalogueError && err.message.startsWith(path + ": "));
}

test("#162 require complete TOM metadata, project-owner reviews and verifiable evidence", () => {
  const required = ["id", "revision", "purpose", "ownerRef", "source", "applicability", "riskRefs",
    "exceptionsPermitted", "action", "inputs", "rule", "expectedResult", "verification", "enforcementPoint"];
  for (const key of required) rejected(d => delete d.measures[0][key], "bundle.measures[0]." + key);
  for (const key of ["method", "evidenceSource", "validity"])
    rejected(d => delete d.measures[1].verification[key], "bundle.measures[1].verification." + key);
  rejected(d => delete d.measures[0].source.revision, "bundle.measures[0].source.revision");
  rejected(d => delete d.measures[1].rule.reviewerRole, "bundle.measures[1].rule.reviewerRole");
  for (const value of ["auditor", "contributor", "operator", "person:example", "reviewer"])
    rejected(d => d.measures[1].rule.reviewerRole = value, "bundle.measures[1].rule.reviewerRole");
  rejected(d => d.measures[1].rule.reviewerRef = "person:example", "bundle.measures[1].rule");
  rejected(d => d.measures[0].ownerRef = " ", "bundle.measures[0].ownerRef");
  rejected(d => d.measures[0].riskRefs = [], "bundle.measures[0].riskRefs");
  rejected(d => d.measures[0].soaRefs = [false], "bundle.measures[0].soaRefs[0]");
  rejected(d => d.measures[1].verification.verified = true, "bundle.measures[1].verification");
  rejected(d => d.measures[1].exceptionGranted = true, "bundle.measures[1]");
  rejected(d => d.profile.approved = true, "bundle.profile");
  rejected(d => d.usage = "active", "bundle.usage");
});

test("#162 unsupported versions, rule types, input bindings and parameters fail closed", () => {
  rejected(d => d.format = "security-catalogue/v2", "bundle.format");
  rejected(d => d.measures[0].rule.type = "script", "bundle.measures[0].rule.type");
  rejected(d => d.measures[0].action = "other", "bundle.measures[0].action");
  rejected(d => d.measures[0].rule.parameters.allowedTools = "any", "bundle.measures[0].rule.parameters.allowedTools");
  rejected(d => d.measures[1].rule.parameters = {}, "bundle.measures[1].rule.parameters");
  for (const value of [null, 0, -1, 1.2, "60", false, 2 ** 32]) {
    rejected(d => d.measures[0].rule.parameters.maxApprovalMinutes = value,
      "bundle.measures[0].rule.parameters.maxApprovalMinutes");
    rejected(d => d.measures[1].verification.validity.maxAgeMinutes = value,
      "bundle.measures[1].verification.validity.maxAgeMinutes");
  }
  rejected(d => d.measures[1].verification.validity.boundTo = ["unknown"], "bundle.measures[1].verification.validity.boundTo[0]");
  rejected(d => d.measures[2].verification.validity.boundTo = ["artefactDigest"], "bundle.measures[2].verification.validity.boundTo");
  rejected(d => d.measures[3].verification.validity.boundTo = ["sourceRevision"], "bundle.measures[3].verification.validity.boundTo");
  const doc = example();
  doc.measures[0].rule.parameters.allowedProviders = [];
  assert.deepEqual(validateCatalogue(doc).resolved[0].rule.parameters?.allowedProviders, []);
});

test("#162 reject duplicate definitions, conflicting revisions, floating and dangling pins", () => {
  rejected(d => d.measures.push(d.measures[0]), "bundle.measures[4].id");
  rejected(d => d.measures.push({...d.measures[0], revision:2}), "bundle.measures[4].id");
  rejected(d => d.profile.measures.push(d.profile.measures[0]), "bundle.profile.measures[4].id");
  rejected(d => delete d.profile.measures[0].revision, "bundle.profile.measures[0].revision");
  for (const value of ["latest", "*", 0, 1.5, -1])
    rejected(d => d.profile.measures[0].revision = value, "bundle.profile.measures[0].revision");
  rejected(d => d.measures.pop(), "bundle.profile.measures[3].id");
  rejected(d => d.measures[1].revision++, "bundle.profile.measures[1].revision");
  rejected(d => d.profile.measures = [], "bundle.profile.measures");
});

test("#162 four levels, with customer restrictions only on projects and work items", () => {
  const doc = example();
  doc.measures[1].applicability = {type:"customer-specific", levels:["project", "work-item"]};
  assert.doesNotThrow(() => validateCatalogue(doc));
  rejected(d => d.measures[0].applicability.levels = ["customer"], "bundle.measures[0].applicability.levels[0]");
  rejected(d => d.measures[1].applicability.levels = ["project", "project"], "bundle.measures[1].applicability.levels[1]");
  for (const level of ["organisation", "offering"])
    rejected(d => d.measures[0].applicability = {type:"customer-specific", levels:[level]},
      "bundle.measures[0].applicability.levels[0]");
});

test("#178 closed catalogue readers reject unsupported model rules and ambiguous pairs", () => {
  const doc = example();
  const before = validateCatalogue(doc);
  // Simulate the pre-extension reader. Both TOMs and profile narrowing
  // use this same closed parameter schema.
  const legacy = JSON.parse(readFileSync(join(dir, "v1.schema.json"), "utf8"));
  delete legacy.$defs.parameters.properties.allowedModels;
  checkShape(legacy, doc, "bundle");
  doc.measures[0].rule.parameters.allowedModels = ["example-assistant/model-A:1.2"];
  assert.throws(() => checkShape(legacy, doc, "bundle"), /unexpected field/);
  const current = validateCatalogue(doc);
  assert.notEqual(current.digests.measures[0], before.digests.measures[0]);
  const path = "bundle.measures[0].rule.parameters.allowedModels";
  for (const pair of ["model", "/model", "provider/", "*/model", "a/*", "a/b/c", "a/ b", "a/b\n", "a/" + "b".repeat(101)])
    rejected(d => d.measures[0].rule.parameters.allowedModels = [pair], path + "[0]");
  rejected(d => d.measures[0].rule.parameters.allowedModels = ["a/b", "a/b"], path + "[1]");
});

test("#162 canonical revision digests ignore key order and bind changed content", () => {
  const previous = example();
  const original = validateCatalogue(previous);
  // Simulate the future private importer's existing revision store.
  const lookup = (kind: "measure" | "profile", id: string, revision: number) => {
    if (kind === "profile") {
      const p = original.catalogue.profile;
      return p.id === id && p.revision === revision ? original.digests.profile : undefined;
    }
    const index = original.catalogue.measures.findIndex(m => m.id === id && m.revision === revision);
    return original.digests.measures[index];
  };
  const reordered = JSON.parse(JSON.stringify(previous, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse()) : value));
  assert.deepEqual(validateCatalogue(reordered, lookup).digests, original.digests);

  const current = example();
  current.measures[0].verification.validity.maxAgeMinutes++;
  assert.notEqual(validateCatalogue(current).digests.measures[0], original.digests.measures[0]);
  assert.throws(() => validateCatalogue(current, lookup), /known measure revision changed/);
  current.measures[0].revision++;
  current.profile.measures[0].revision++;
  assert.throws(() => validateCatalogue(current, lookup), /known profile revision changed/);
  current.profile.revision++;
  const revised = validateCatalogue(current, lookup);
  assert.notEqual(revised.digests.profile, original.digests.profile);
  assert.deepEqual(revised.digests.measures.slice(1), original.digests.measures.slice(1));
  assert.deepEqual(validateCatalogue(current, lookup).digests, revised.digests);
  current.measures[0].revision++;
  assert.equal(revised.resolved[0].revision, 2, "later draft edits cannot change checked records");
  assert.throws(() => validateCatalogue(revised.catalogue, () => { throw new Error("private history error"); }),
    { message:"bundle.measures[0].revision: revision history unavailable" });
  assert.throws(() => validateCatalogue({ ...previous, usage:"proposal" }, lookup), /known measure revision changed/);
});

test("#162 reject ambiguous JSON before comparison, including escaped duplicate fields", () => {
  const parse = (source: string) => parseCatalogueJSON(Buffer.from(source));
  assert.throws(() => parse('{"revision": 2, "re\\u0076ision": 1}'), /duplicate JSON field/);
  assert.throws(() => parse('{"x":[{"id":1,"id":2}]}'), /duplicate JSON field/);
  assert.throws(() => parse('{"revision":1.00000000000000001}'), /inexact integer/);
  assert.throws(() => parse('{"revision":100000000000000001e-17}'), /inexact integer/);
  assert.deepEqual(parse('{"revision":10.0e-1}'), { revision:1 });
  assert.throws(() => parseCatalogueJSON(Buffer.from([34, 0xff, 34])), /invalid UTF-8/);
  const doc = example();
  doc.profile.description = '{"key": "example", "key": "example"}';
  assert.deepEqual(parse(JSON.stringify(doc)), doc);
});

test("#162 offline CLI works with a clean copy and never reflects private data", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-catalogue-"));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const home = join(root, "runner"), data = join(home, "security-catalogue");
  mkdirSync(data, { recursive:true });
  const cli = join(home, "security-catalogue.ts");
  copyFileSync(join(import.meta.dirname, "security-catalogue.ts"), cli);
  for (const name of ["shape.ts", "v1.schema.json", filename])
    copyFileSync(join(dir, name), join(data, name));

  const canary = "restricted-" + randomUUID();
  const path = join(root, canary + ".json");
  const original = join(data, filename);
  const run = (args: string[], expected: number) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, encoding:"utf8", timeout:10000, env: { SystemRoot:process.env.SystemRoot },
    });
    assert.ok(!result.error, "could not launch offline validator");
    assert.ok(!result.stdout.includes(canary) && !result.stderr.includes(canary), "sensitive diagnostic");
    assert.equal(result.status, expected);
    if (expected) assert.equal(result.stdout.length, 0);
    else assert.equal(result.stderr.length, 0);
    return result.stdout || result.stderr;
  };
  const ok = run([original], 0);
  assert.equal(JSON.parse(ok).resolved, 4);
  assert.equal(run([original], 0), ok);
  run([], 2);
  run([path], 1);
  const doc = example();
  doc.measures[0].purpose = canary;
  doc.measures[0].ownerRef = canary;
  writeFileSync(path, JSON.stringify(doc));
  assert.equal(run([path], 0), ok);
  doc.measures[0].rule.type = canary;
  writeFileSync(path, JSON.stringify(doc));
  const invalid = run([path], 1);
  assert.match(invalid, /bundle\.measures\[0\]\.rule\.type: unsupported type/);
  assert.equal(run([path], 1), invalid);
  doc[canary] = canary;
  writeFileSync(path, JSON.stringify(doc));
  assert.match(run([path], 1), /bundle: unexpected field/);
  writeFileSync(path, "{" + canary);
  assert.match(run([path], 1), /invalid UTF-8 or JSON/);
  run([original, path], 2);
  // The CLI generates no documents, caches, logs or secondary profiles.
  for (const file of [filename, "v1.schema.json", "shape.ts"]) {
    const shipped = readFileSync(join(data, file));
    assert.ok(!shipped.includes(canary));
    assert.deepEqual(shipped, readFileSync(join(dir, file)));
  }
  assert.equal(readdirSync(root, {recursive:true}).length, 7);
});
