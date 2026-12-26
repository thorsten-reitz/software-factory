import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { activateWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import { loadConfig, securitySettings, type SecurityProfiles } from "./config.ts";
import type { Catalogue, Parameters } from "./security-catalogue.ts";
import type { Evidence } from "./security-evidence.ts";
import { resolvePolicy, type PolicyScope, type PolicyInputs, type ProjectRevision } from "./security-policy.ts";

const now = Date.UTC(2027, 0, 1);
const pin = (id: string) => ({ id, revision: 1 });
const managed: SecurityProfiles = { mode: "managed" };
const scope: PolicyScope = {
  revision: "map-1", organisation: "demo", repo: "sample/engine", workItem: "issue:42",
  projects: [
    { id: "a", offerings: ["north", "south"], repositories: ["sample/engine", "Acme/other"], owners: ["first"] },
    { id: "b", offerings: ["south"], repositories: ["sample/engine"], owners: ["second"] },
  ],
};
const inputs = {
  provider: "example-assistant", tool: "review", destination: "example-review-space", audience: "reviewers",
  payloadDigest: "exact-content", sourceRevision: "commit", artefactDigest: "tested", changeVerification: "ci",
  resource: "grants", grantRevision: "grants-1",
};

function fixture() {
  // Model the importer with synthetic reviewed inputs, separate from the
  // immutable example-only walkthrough. All extra profiles exist in memory.
  const doc: Catalogue = JSON.parse(readFileSync(new URL("./security-catalogue/open-source.example.json", import.meta.url), "utf8"));
  doc.usage = "proposal";
  doc.measures[0].rule.parameters!.allowedProviders!.push("second-provider");
  const profile = (id: string, narrow?: Parameters) => ({
    ...pin(id), name: id, description: "Test only", requires: [],
    measures: [{ ...pin("TOM-TRANSFER"), ...(narrow && { narrow }) }],
  });
  const revisions: ProjectRevision[] = scope.projects.map(({ id, offerings }) => ({
    project: id, revision: id + "-1", bindingRevision: scope.revision, source: "private-source",
    ismsApproved: true, ownerApproved: true, active: true, effectiveAt: now - 1, expiresAt: now + 10 * 86_400_000,
    mandatoryBaseline: pin("BASE"), catalogues: [structuredClone(doc)],
    plan: {
      profiles: [
        profile("BASE"), profile("NORTH", { allowedTools: ["review", "build"] }),
        profile("SOUTH", { allowedTools: ["review", "publish"] }),
        profile("LIMIT-" + id, { allowedProviders: ["example-assistant"], maxApprovalMinutes: id === "a" ? 35 : 15 }),
        profile("PRIVATE", { allowedDestinations: ["example-review-space"] }),
      ],
      organisation: { id: scope.organisation, profiles: [pin("BASE")] },
      offerings: offerings.map(o => ({ id: o, profiles: [pin(o.toUpperCase())] })),
      projects: [{
        id, offerings: [...offerings], ownerRef: "project.owner", profiles: [pin("OPEN-SOURCE"), pin("LIMIT-" + id)],
        workItems: [{ id: scope.workItem!, profiles: id === "a" ? [pin("PRIVATE")] : [] }],
      }],
    },
  }));
  const evidence: Evidence[] = revisions.flatMap(row => doc.measures.map(m => ({
    kind: m.rule.type, result: "passed" as const, source: m.verification.evidenceSource,
    measure: pin(m.id), repo: scope.repo, project: row.project, workItem: scope.workItem,
    projectRevision: row.revision, bindingRevision: scope.revision, at: now, inputs: { ...inputs },
    ...(m.rule.type === "manual-review" && { reviewer: row.project === "a" ? "first" : "second" }),
  })));
  return { now, revisions, evidence, author: "author", inputs: { ...inputs } };
}

test("#164 both projects and every offering contribute to a deterministic OFF preview and active result", () => {
  const data = fixture();
  const run = (preview = false) => resolvePolicy(scope, "send", data, managed, preview);
  const result = run();
  assert.equal(result.ready, true);
  assert.equal(result.checks.length, 1);
  assert.deepEqual(result.projects.map(p => p.revision), ["a-1", "b-1"]);
  assert.deepEqual(result.constraints, {
    allowedProviders: ["example-assistant"], allowedTools: ["review"],
    allowedDestinations: ["example-review-space"], maxApprovalMinutes: 15,
  });
  assert.deepEqual(result.checks[0].origins.map(o => o.id), [
    "demo", "demo", "north", "south", "south", "a", "a", "b", "b", "issue:42",
  ]);
  assert.deepEqual(run(), result);
  const preview = { ...result, preview: true, ready: false, policyReady: false };
  assert.deepEqual(run(true), preview);
  data.revisions.reverse();
  data.evidence.reverse();
  for (const { plan } of data.revisions) {
    plan.profiles.reverse();
    plan.offerings.reverse();
    plan.projects[0].offerings.reverse();
    plan.projects[0].profiles.reverse();
  }
  assert.deepEqual(run(true), preview);
  const reversed = { ...scope, projects: [...scope.projects].reverse() };
  assert.equal(JSON.stringify(resolvePolicy(reversed, "send", data, managed)), JSON.stringify(result));
  data.revisions[0].ownerApproved = false;
  assert.deepEqual(run(true).constraints, result.constraints);
  assert.equal(run().ready, false);
  assert(run().reasons.includes("owner-approval-required"));
});

test("#164 intersect choices, distinguish omissions from empty sets, preserve offline editing", () => {
  const data = fixture();
  const limit = data.revisions[1].plan.profiles[3].measures[0].narrow!;
  const send = () => resolvePolicy(scope, "send", data, managed);
  limit.allowedProviders = ["second-provider"];
  const result = send();
  assert.deepEqual(result.constraints.allowedProviders, []);
  assert(!result.ready);
  assert.equal(result.conflicts[0].reason, "empty-provider-set");
  assert.deepEqual(result.conflicts[0].projects, ["a", "b"]);
  assert(result.conflicts[0].origins.some(o => o.path[0].id === "LIMIT-b"));
  assert(resolvePolicy(scope, "edit-offline", data, managed).ready);
  limit.allowedProviders = [];
  assert(!send().ready);
  delete limit.allowedProviders;
  assert(send().ready);
  for (const k of ["tool", "provider", "destination"] as const) {
    const original = data.inputs[k];
    data.inputs[k] = "unlisted";
    assert(send().reasons.includes("excluded-" + k));
    data.inputs[k] = "";
    assert(send().reasons.includes("missing-" + k));
    data.inputs[k] = original;
  }
  Object.assign(limit, { unrecognisedBound: 4 });
  assert.deepEqual(send().conflicts[0].projects, ["b"]);
});

test("#178 a model is bound to its provider, every linked project and the evidence for that call", () => {
  const data = fixture();
  const [a, b] = data.revisions.map(r => r.plan.profiles[3].measures[0].narrow!);
  const pair = "example-assistant/small", other = "second-provider/large";
  const inputs = { ...data.inputs, model: "small" };
  const send = () => resolvePolicy(scope, "send", { ...data, inputs }, managed);
  const previous = send();
  assert.ok(previous.ready && !previous.constraints.allowedModels);
  a.allowedModels = [other, pair, "example-assistant/large"];
  b.allowedModels = [pair, other];
  const result = send();
  assert.notEqual(result.policyRevision, previous.policyRevision);
  assert.deepEqual(result.constraints.allowedModels, [pair]);
  assert.deepEqual(result.reasons, ["unverified"]);
  assert.deepEqual(result.checks[0].validity.boundTo.slice(-2), ["provider", "model"]);
  for (const record of data.evidence) record.inputs.model = "small";
  assert.ok(send().ready);
  inputs.model = "Small";
  assert.ok(send().reasons.includes("excluded-model"));
  inputs.model = "large";
  assert.ok(send().reasons.includes("excluded-model"));
  delete a.allowedProviders;
  delete b.allowedProviders;
  assert.deepEqual(send().constraints.allowedModels, [pair, other]);
  assert.ok(send().reasons.includes("excluded-model"), "cannot mix pairs");
  inputs.provider = "second-provider";
  assert.deepEqual(send().reasons, ["unverified"], "another permitted pair needs its own evidence");
  inputs.model = "";
  assert.ok(send().reasons.includes("missing-model"));
  inputs.model = "large";
  inputs.provider = "";
  for (const row of data.revisions)
    delete (row.catalogues[0] as Catalogue).measures[0].rule.parameters!.allowedProviders;
  assert.ok(send().reasons.includes("missing-provider"));
});

test("#178 trusted operation mapping scopes only choice lists, never declared inputs or evidence", () => {
  const data: PolicyInputs = fixture();
  const measures = data.revisions!.map(r => (r.catalogues[0] as Catalogue).measures[0]);
  for (const measure of measures)
    measure.rule.parameters!.allowedModels = ["example-assistant/small"];
  const send = (usesModel: boolean, usesTool: boolean) =>
    resolvePolicy(scope, "send", data, managed, false, { usesModel, usesTool });
  const inputs = data.inputs!;
  delete inputs.provider;
  delete inputs.tool;
  const full = resolvePolicy(scope, "send", data, managed);
  assert.ok(full.reasons.includes("missing-provider") && full.reasons.includes("missing-model"));
  assert.ok(full.reasons.includes("missing-tool"));
  assert.ok(send(false, false).ready);
  assert.deepEqual(send(false, true).reasons, ["missing-tool"]);
  inputs.tool = "build";
  assert.deepEqual(send(false, true).reasons, ["excluded-tool"]);
  inputs.tool = "review";
  assert.ok(send(false, true).ready);
  delete inputs.tool;
  inputs.provider = "example-assistant";
  inputs.model = "small";
  for (const record of data.evidence!) record.inputs.model = "small";
  assert.ok(send(true, false).ready);
  inputs.model = "large";
  assert.ok(send(true, false).reasons.includes("excluded-model"));
  delete inputs.provider;
  delete inputs.model;
  for (const measure of measures) {
    measure.inputs.push("model");
    measure.verification.validity.boundTo.push("model");
  }
  assert.deepEqual(send(false, false).reasons, ["missing-input", "unverified"]);
  inputs.destination = "example-public-forum";
  assert.ok(send(false, false).reasons.includes("excluded-destination"));
});

test("#178 incompatible providers and models block sending but leave offline work independent", () => {
  const data = fixture();
  const [a, b] = data.revisions.map(r => r.plan.profiles[3].measures[0].narrow!);
  const send = () => resolvePolicy(scope, "send", data, managed);
  delete b.allowedProviders;
  b.allowedModels = ["second-provider/large"];
  const result = send();
  assert.ok(!result.policyReady);
  assert.deepEqual(result.constraints.allowedModels, []);
  assert.equal(result.conflicts[0].reason, "empty-model-set");
  assert.deepEqual(result.conflicts[0].projects, ["a", "b"]);
  assert.ok(resolvePolicy(scope, "edit-offline", data, managed).ready);
  a.allowedModels = ["example-assistant/small"];
  assert.ok(send().reasons.includes("empty-model-set"));
  b.allowedModels = [];
  assert.ok(send().reasons.includes("empty-model-set"));
  for (const row of data.revisions)
    (row.catalogues[0] as Catalogue).measures[0].rule.parameters!.allowedModels = ["example-assistant/large"];
  assert.ok(send().reasons.includes("invalid-profile"), "narrowing cannot add a model");
});

test("#164 missing or incompatible mandatory inputs hold shared work without choosing a winner", () => {
  for (const [reason, edit] of [
    ["missing-revision", (r) => r.pop()],
    ["ambiguous-revision", (r) => r.push({ ...r[1], revision: "b-2" })],
    ["inactive", (r) => r[1].active = false],
    ["isms-approval-required", (r) => r[1].ismsApproved = false],
    ["missing-baseline", (r) => r[1].plan.organisation.profiles = []],
    ["incompatible-baselines", (r) => {
      r[1].plan.organisation.profiles = [pin("SOUTH")];
      r[1].mandatoryBaseline = pin("SOUTH");
    }],
    ["incomplete-scope", (r) => r[0].plan.projects[0].offerings.pop()],
    ["invalid-profile", (r) => r[0].plan.projects[0].workItems = []],
    ["example-only", (r) => (r[1].catalogues[0] as Catalogue).usage = "example-only"],
    ["incompatible-measures", (r) => {
      const doc = r[1].catalogues[0] as Catalogue;
      doc.measures[0].purpose = "Different content behind the same pin";
    }],
    ["incompatible-profiles", (r) => r[1].plan.profiles[0].description = "Different baseline"],
  ] satisfies [string, (r: ProjectRevision[]) => void][]) {
    const data = fixture();
    edit(data.revisions);
    const result = resolvePolicy(scope, "send", data, managed);
    assert.equal(result.ready, false, reason);
    assert(result.reasons.includes(reason), reason);
  }
  const stale = resolvePolicy({ ...scope, revision: "map-2" }, "send", fixture(), managed);
  assert(stale.reasons.includes("stale-binding") && !stale.ready);
  assert.equal(stale.checks.length, 0);
});

test("#164 effective instants, scoped mandatory notices and withdrawal use the host clock", () => {
  const data: PolicyInputs = fixture();
  const send = (time: number) => resolvePolicy(scope, "send", { ...data, now: time }, managed);
  const deadline = now + 200;
  data.notices = [{
    type: "require", project: "a", repo: "SAMPLE/Engine", action: "send",
    revision: "a-2", effectiveAt: deadline,
  }];
  assert(send(deadline - 1).ready);
  assert(!send(deadline).ready && !send(deadline + 1).ready);
  assert(send(deadline).reasons.includes("update-required"));
  assert(resolvePolicy(scope, "verify-change", { ...data, now: deadline }, managed).ready);
  assert(resolvePolicy({ ...scope, projects: [scope.projects[1]] }, "send", { ...data, now: deadline }, managed).ready);
  data.notices.push({ ...data.notices[0], revision: "other" });
  assert(send(deadline).reasons.includes("conflicting-notices"));
  data.notices.push({ ...data.notices[0], revision: "a-1", effectiveAt: deadline + 1 });
  assert(send(deadline + 1).ready);
  data.notices.reverse();
  assert(send(deadline + 1).ready);
  data.notices = [{ type: "withdraw", project: "a", revision: "a-1", effectiveAt: now }];
  assert(send(now).reasons.includes("withdrawn"));
  data.notices = [];
  const row = data.revisions![0];
  row.effectiveAt = now + 1;
  row.expiresAt = deadline;
  assert(send(now).reasons.includes("not-yet-effective"));
  assert(send(now + 1).ready && send(deadline - 1).ready);
  assert(send(deadline).reasons.includes("expired"));
  row.withdrawnAt = now + 1;
  assert(!send(now + 1).ready);
});

test("#164 one project cannot supply another's approval, and passing tests cannot approve a release", () => {
  const data = fixture();
  const run = () => resolvePolicy(scope, "release", data, managed);
  assert(run().ready);
  for (const name of ["sourceRevision", "artefactDigest"] as const) {
    const prior = data.inputs[name];
    data.inputs[name] = "changed";
    assert(run().checks.every(c => !c.verified));
    data.inputs[name] = prior;
  }
  data.author = "first";
  const change = () => run().checks.find(c => c.action === "verify-change")!;
  const release = () => run().checks.find(c => c.action === "release")!;
  assert(change().verified && !release().verified);
  assert.deepEqual(release().unverified, ["a"]);
  data.author = "author";
  data.evidence = data.evidence.filter(r => r.measure.id !== "TOM-RELEASE");
  assert(!run().ready && change().verified && !release().verified);
  assert(resolvePolicy(scope, "verify-change", data, managed).ready);
  data.now += 15 * 60_000;
  assert(!resolvePolicy(scope, "send", data, managed).ready);
  assert(resolvePolicy(scope, "review-access", data, managed).ready);
});

test("#164 a mandatory source follows the project across repositories, including with profiles off", () => {
  const data = fixture();
  for (const mode of ["off", "foss", "managed"] as const) {
    const settings = { mode, requiredSources: { ACME: "private-source" } };
    const missing = resolvePolicy(scope, "send", { now }, settings);
    assert(!missing.ready && missing.projects[0].reasons.includes("missing-revision"));
    assert.equal(missing.projects[0].mode, "managed");
    assert.equal(missing.projects[1].mode, mode);
    const wrong = resolvePolicy(scope, "send", data, { mode, requiredSources: { acme: "other" } });
    assert(!wrong.ready && wrong.projects[0].reasons.includes("wrong-source"));
    const active = resolvePolicy(scope, "send", data, settings);
    assert.equal(active.projects[0].revision, "a-1");
    assert.equal(active.projects[1].mode, mode);
    assert.equal(active.ready, mode !== "foss");
  }
  const disabled = resolvePolicy(scope, "send", data, { mode: "off" });
  assert.equal(disabled.mode, "off");
  assert(!disabled.ready && !disabled.checks.length);
  const near = resolvePolicy(scope, "send", data, { mode: "off", requiredSources: { "acme-extra": "other" } });
  assert.equal(near.mode, "off");
  for (const bad of [null, false, {}, { mode: "OFF" }, { mode: "off", requiredSource: {} },
    { mode: "foss", requiredSources: { A: "one", a: "two" } }, { mode: "off", requiredSources: { a: "" } }])
    assert.throws(() => securitySettings(bad), /Invalid securityProfiles/);
});

test("#164 policy results expose scoped origins without private inputs, proof, owners or agreements", () => {
  const data = fixture();
  const secret = "private-" + randomUUID();
  data.author = secret;
  data.inputs.payloadDigest = secret;
  data.revisions.forEach(r => {
    r.source = secret;
    const m = (r.catalogues[0] as Catalogue).measures[0];
    m.source.id = m.verification.evidenceSource = secret;
    m.purpose = m.ownerRef = secret;
    if (m.rule.type === "manual-review") m.rule.procedure = secret;
  });
  const result = resolvePolicy(scope, "send", data, managed);
  assert(!result.ready);
  assert(!JSON.stringify(result).includes(secret));
  assert(!("allowed" in result));
});

test("#164 FOSS has a distinct public-content check and keeps manual reviews for everything else", () => {
  const host: SecurityProfiles = { mode: "foss", publicDestinations: [inputs.destination] };
  const proof: Evidence[] = scope.projects.map(({ id }) => ({
    project: id, projectRevision: "FOSS:1", bindingRevision: scope.revision, repo: scope.repo,
    workItem: scope.workItem, source: "public-content-check", kind: "machine-check",
    measure: pin("FOSS-PUBLIC"), inputs: { ...inputs }, at: now, result: "passed",
  }));
  const data = { now, inputs, evidence: proof };
  const result = resolvePolicy(scope, "send", data, host);
  assert.equal(result.mode, "foss");
  assert(result.ready);
  assert.equal(result.checks[0].kind, "machine-check");
  assert.deepEqual(result.checks[0].measure, pin("FOSS-PUBLIC"));
  const other = resolvePolicy(scope, "send", data, { mode: "foss" });
  assert(!other.ready && other.checks[0].kind === "manual-review");
  assert.notEqual(other.policyRevision, result.policyRevision);
  for (const changed of [
    { evidence: [proof[0]] }, { evidence: [], inputs: { ...inputs, public: "yes" } },
    { now: now + 60 * 60_000 }, { inputs: { ...inputs, payloadDigest: "other" } },
    { inputs: { ...inputs, destination: "other" } }, { inputs: { ...inputs, audience: "other" } },
  ]) {
    const blocked = resolvePolicy(scope, "send", { ...data, ...changed }, host);
    assert(!blocked.ready && blocked.checks.some(c => c.kind === "manual-review"));
  }
  const reviews = proof.map((p, i) => ({
    ...p, kind: "manual-review" as const, reviewer: scope.projects[i].owners[0],
    measure: pin("FOSS-DISCLOSURE"), source: "disclosure-review",
  }));
  assert(resolvePolicy(scope, "send", { ...data, evidence: reviews }, { mode: "foss" }).ready);
  const mixed = resolvePolicy(scope, "send", { ...fixture(), evidence: proof },
    { ...host, requiredSources: { acme: "private-source" } });
  assert(!mixed.ready && mixed.checks.some(c => c.measure.id === "TOM-TRANSFER" && !c.verified));
  assert.equal(mixed.mode, "mixed");
});

test("#178 a public check for another model cannot displace a current FOSS review on shared work", () => {
  const data = fixture();
  const host: SecurityProfiles = {
    mode: "foss", publicDestinations: [inputs.destination], requiredSources: { acme: "private-source" },
  };
  const selected = { ...inputs, model: "small" };
  data.revisions[0].plan.profiles[3].measures[0].narrow!.allowedModels = ["example-assistant/small"];
  const managedReview = { ...data.evidence[0], inputs: selected };
  const review: Evidence = {
    ...managedReview, project: "b", reviewer: "second", projectRevision: "FOSS:1",
    measure: pin("FOSS-DISCLOSURE"), source: "disclosure-review",
  };
  const published: Evidence = {
    ...review, kind: "machine-check", measure: pin("FOSS-PUBLIC"), source: "public-content-check",
    inputs: { ...inputs, model: "other" },
  };
  const run = () => resolvePolicy(scope, "send", {
    ...data, inputs: selected, evidence: [managedReview, review, published],
  }, host);
  const before = run();
  assert.ok(before.ready && before.checks.some(c => c.measure.id === "FOSS-DISCLOSURE"));
  published.inputs = selected;
  const after = run();
  assert.ok(after.ready && after.checks.some(c => c.measure.id === "FOSS-PUBLIC"));
});

test("#164 built-in access, CI and release checks are separate and never use the example as policy", () => {
  const run = (action: "review-access" | "verify-change" | "release") =>
    resolvePolicy(scope, action, { now, inputs }, { mode: "foss" });
  const access = run("review-access");
  assert.equal(access.checks[0].validity.maxAgeMinutes, 90 * 24 * 60);
  assert.equal(access.checks[0].reviewerRole, "owner");
  assert(!access.ready);
  assert.deepEqual(run("verify-change").checks.map(c => c.measure.id), ["FOSS-CHANGE"]);
  const release = run("release");
  assert.deepEqual(release.checks.map(c => c.measure.id), ["FOSS-CHANGE", "FOSS-RELEASE"]);
  assert(!release.ready);
  assert(release.projects.every(p => p.revision === "FOSS:1"));
});

test("#164 repeat the OFF preview and service read through activated all-project bindings", t => {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-policy-scope-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const path = join(dataDir, "config.json");
  writeFileSync(path, JSON.stringify({
    dataDir, repos: ["sample/engine", "Acme/other"], admin: { workspace: { enabled: true } },
    securityProfiles: { mode: "managed", requiredSources: { ACME: "private-source" } },
  }));
  const cfg = loadConfig(path);
  assert.deepEqual(cfg.securityProfiles?.requiredSources, { acme: "private-source" });
  const draft = {
    organisation: { id: scope.organisation, name: "Demo", defaults: { language: "en", theme: "light" } },
    offerings: ["north", "south"].map(id => ({ id, name: id })),
    projects: scope.projects.map(({ id, offerings, repositories }) => ({
      id, name: id, offerings, repositories, primary: offerings[0],
    })),
    memberships: scope.projects.flatMap(({ id, owners }) => [
      { login: owners[0], project: id, role: "owner" }, { login: "reader", project: id, role: "auditor" },
    ]),
  };
  const revision = activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "review", "host").revision;
  const data = fixture();
  for (const record of [...data.revisions, ...data.evidence]) record.bindingRevision = revision;
  const service = workspaceSecurity(() => cfg, "reader", () => data);
  const target = { revision, project: "a", repo: scope.repo, workItem: scope.workItem, action: "send" };
  const active = service.resolve(target);
  const preview = service.preview(target);
  assert(active.ready && !preview.ready);
  assert.deepEqual(preview, { ...active, preview: true, policyReady: false, ready: false });
  data.revisions.reverse();
  data.evidence.reverse();
  const other = { ...target, project: "b" };
  assert.deepEqual(service.resolve(other), active);
  assert.deepEqual(service.preview(other), preview);
  assert.throws(() => workspaceSecurity(() => cfg, "first", () => data).resolve(target), /not-found/);
});
