// Synthetic OFF host with real local Git objects and no live receiver.
import type { TestContext } from "node:test";
import { projectGenerations } from "../admin/workspace-store.ts";
import { checkoutRevision, fileId, recordingModel, type CheckoutHost, type CheckoutProfile } from "./checkout-scope.ts";
import { checkoutRepository } from "./checkout-tree-fixture.ts";
import type { Phase } from "./config.ts";
import { recordFossAccess } from "./foss-access.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { sourceRecord, type Handling } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { pickupFixture, type BeforeHandover, type ReviewEngineering } from "./supervised-pickup-fixture.ts";
import { signalPickup, claimPickup, completePickup, startPickup } from "./supervised-pickup.ts";

export const spec = "features/PROJ-55-roads/spec.md", code = "src/roads.cjs", check = "tests/roads.test.cjs";
export const prompt = "Report disconnected road components.";
export const edit = { tool: "edit", path: code, content: "module.exports = () => 2;" };
export const read = { tool: "read", path: code }, model = { tool: "model" };
const files = {
  [spec]: prompt, [code]: "module.exports = () => 1;",
  [check]: `const fs = require("node:fs"), assert = require("node:assert/strict");
    assert.equal(require("../src/roads.cjs")(), 2);
    for (const path of [".git", "private/scenarios.txt", "other/roads.cjs", ".env"])
      assert.ok(!fs.existsSync(path));
    assert.equal(process.env.SF_ENGINEERING_TEST_KEY, undefined);
    console.log("PRIVATE_TEST_LOG");`,
};

export async function checkoutFixture(t: TestContext, phase: Phase = "build",
    configure?: (profile: CheckoutProfile) => void, source = files, setup?: string, beforeHandover?: BeforeHandover,
    review?: ReviewEngineering) {
  const { repository, commit } = checkoutRepository(t, { ...source, ...(setup && { ".factory/setup.json": setup }),
    "private/scenarios.txt": "PRIVATE_SCENARIO",
    "other/roads.cjs": "OTHER_PROJECT", ".env": "PRIVATE_CREDENTIAL" });
  const grantRevision = fingerprint("reviewed-acl");
  const f = await pickupFixture(t, commit, grantRevision, source[spec], beforeHandover, review);
  const { cfg, pickup, issue, revision, planPickup, worker } = f;
  const { repo, repoId, number } = issue, projects = ["off-engine", "off-portal"];
  const registration = { provider: "off-example", model: "engineer", destination: "off-recording",
    audience: "off-engineers", revision: "local-v1" };
  const receiver = recordingModel(registration, "Consider the two disjoint loops.");
  const handling: Handling = { categories: ["synthetic"], obligations: [],
    destinations: [registration.destination], audiences: [registration.audience] };
  const profile: CheckoutProfile = {
    phase, repo, repoId, commit, grantRevision, maxCalls: 6, maxBytes: 100000,
    files: Object.entries(source).map(([path, content]) => ({ path, source: sourceRecord({
      id: fileId(repoId, path), revision: commit, scope: { repo, issue: number, projects },
      authority: "off-source", handling, content,
    }) })),
    edits: phase === "build" ? [code] : [],
    model: { path: spec, registration, disclosure: projects.map(project => ({
      bindingRevision: revision, project, projectRevision: "FOSS:1", repo,
      workItem: policyWorkItem(repo, "issue", number), measure: { id: "FOSS-DISCLOSURE", revision: 1 },
      at: f.now(), reviewer: "author", source: "disclosure-review", kind: "manual-review", result: "passed",
      inputs: { ...registration, sourceRevision: commit, payloadDigest: digest(source[spec]), operation: "model" },
    })) },
  };
  configure?.(profile);
  const rights = { source: true };
  const host: CheckoutHost = {
    pickup, resolve: () => ({ profile, repository, receiver }),
    current: source => ({ ...source, access: rights.source }),
  };
  const access = (project: string, result: "passed" | "failed") => recordFossAccess(cfg, "author", {
    repo, project, generation: projectGenerations(cfg, revision).get(project)!, grantRevision,
    bindingRevision: revision, result, reference: "review-" + project + "-" + result,
  });
  for (const project of projects) access(project, "passed");
  const decision = planPickup.decision;
  function start(p: Phase) {
    decision.phase = p;
    if (signalPickup(pickup, "poll") !== "requested") throw Error("Fixture pickup refused");
    const lease = claimPickup(pickup, 1);
    if (!lease || !startPickup(pickup, lease)) throw Error("Fixture start refused");
    return lease;
  }
  for (const p of ["check", "build", "accept"] as const) {
    if (phase === p) break;
    const previous = start(p);
    if (!completePickup(pickup, previous, "passed", fingerprint(p))) throw Error("Fixture phase held");
    decision.previous = previous.execution.attempt;
  }
  decision.worker = worker.revision = checkoutRevision(profile);
  const lease = start(phase);
  return { ...f, checkout: host, profile, lease, receiver, rights, review: access, start, repository };
}
