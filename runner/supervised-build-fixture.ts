// Synthetic OFF road connectivity task. The evaluator and model are local
// recordings. The test, scanner, Git objects and witnessed state are real.
import type { TestContext } from "node:test";
import { candidateScannerRevision } from "./candidate-scan.ts";
import { checkoutRevision } from "./checkout-scope.ts";
import type { Lease } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import type { SpecEvaluator } from "./spec-assessment.ts";
import { check, checkoutFixture, code, spec } from "./supervised-checkout-fixture.ts";
import type { BeforeHandover } from "./supervised-pickup-fixture.ts";
import { pilotGit } from "./workbench-release-sources.ts";

export const criterion = "- [ ] AC-1: Given disconnected road segments, return the number of connected components.";
export const brief = canonicalJSON({ criteria: [{ id: "AC-1", text: criterion }] });
const specification = "# Road connectivity\n\n## Acceptance Criteria\n" + criterion + "\n\n## Background\nPRIVATE_BACKGROUND";
export const review: SpecEvaluator = () => ({ findings: [], dependencies: [],
  scenarios: [{ id: "S-1", criterion: "AC-1", given: "PRIVATE_SCENARIO", when: "Count two loops", then: "Two components",
    probe: { path: code, edges: [[1, 2], [2, 3], [3, 1], [4, 5], [5, 6], [6, 4]], expected: 2 } }] });
export const solution = `module.exports = edges => {
  const groups = new Map();
  for (const [a, b] of edges) {
    const group = new Set([a, b, ...(groups.get(a) || []), ...(groups.get(b) || [])]);
    for (const node of group) groups.set(node, group);
  }
  return new Set(groups.values()).size;
};`;
const files = {
  [spec]: specification, [code]: "module.exports = () => 0;",
  [check]: `const fs = require("node:fs"), assert = require("node:assert/strict");
    require("node:test")("count disjoint roads and a connecting segment", () => {
      const components = require("../src/roads.cjs");
      assert.ok(!fs.existsSync("private/scenarios.txt"));
      assert.ok(!fs.existsSync(".factory/setup.json"));
      assert.ok(!fs.readFileSync("${spec}", "utf8").includes("PRIVATE_"));
      assert.equal(components([[1,2],[3,4]]), 2);
      assert.equal(components([[1,2],[3,4],[2,3]]), 1);
    });`,
};
export async function buildFixture(t: TestContext, image = "sha256:" + "a".repeat(64), beforeHandover?: BeforeHandover) {
  const setup = JSON.stringify({ checks: { roads: "node --test " + check } });
  const f = await checkoutFixture(t, "check", undefined, files, setup, beforeHandover);
  const { profile, worker, planPickup: { decision } } = f;
  const model = profile.model!;
  function advance(previous: Lease, phase: "check" | "build" | "accept", rework = false,
      acceptance?: typeof profile.acceptance, briefDigest = digest(brief)) {
    profile.phase = phase;
    if (acceptance) {
      profile.acceptance = acceptance;
      delete profile.model;
    } else {
      delete profile.acceptance;
      profile.model = model;
    }
    profile.edits = phase === "build" ? [code] : [];
    if (phase === "build") {
      profile.build = { brief: briefDigest, image, setup: digest(setup), timeoutMs: 15000,
        scanner: candidateScannerRevision() ?? fingerprint("unavailable"), checks: [{ name: "roads", path: check }] };
      for (const row of profile.model!.disclosure) row.inputs.payloadDigest = briefDigest;
    } else delete profile.build;
    decision.previous = previous.execution.attempt;
    if (rework) decision.rework = true;
    else delete decision.rework;
    worker.revision = decision.worker = checkoutRevision(profile);
    return f.start(phase);
  }
  // Simulate the #248 local commit step. Never configure a remote or push.
  function commit(changes: Record<string, string>) {
    const git = (args: string[], body?: string) => pilotGit(f.repository, args, body).toString().trim();
    git(["read-tree", profile.commit]);
    for (const [path, body] of Object.entries(changes)) {
      const blob = git(["hash-object", "-w", "--stdin"], body);
      git(["update-index", "--add", "--cacheinfo", "100644", blob, path]);
    }
    return git(["commit-tree", git(["write-tree"]), "-p", profile.commit, "-m", "Synthetic candidate"]);
  }
  return { ...f, advance, commit };
}
