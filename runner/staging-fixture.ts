// Disposable controller for tests and the local walkthrough only.
import { join } from "node:path";
import type { TestContext } from "node:test";
import { controllerFixture } from "../admin/workspace-rehearsal-fixture.ts";
import { rehearsalReceipt } from "./rehearsal-evidence.ts";
import type { StagingProfile } from "./staging-contract.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";

export function stagingFixture(t?:TestContext, previous = "v0.6.2", configure?:Parameters<typeof controllerFixture>[1]) {
  const baseline = imageFixture(previous).reviewed;
  const f = controllerFixture(t,source => {
    source.previous = previous;
    source.previousCommit = baseline.runner.commit;
    source.images.installed = structuredClone(baseline);
    source.target = "staging-off";
    configure?.(source);
    const ci = source.observations.ci!;
    const { pin,receipt } = rehearsalReceipt(source,"ci",ci.at,ci.expiresAt,"observed",ci.facts);
    source.observations = {ci:receipt};
    source.pins = {ci:pin};
  });
  const { source:s,cfg } = f;
  const profile:StagingProfile = {
    id:"off-staging",revision:1,provider:"local",project:s.project,target:s.target,repo:s.repo,
    boundary:"offline",fixture:"synthetic",credential:"recording",policy:s.policy,
    requiredCI:s.checks.slice(),baseline,candidate:structuredClone(s.images.reviewed),
    maxCostCents:0,maxMinutes:60,storageMiB:256,expiresAt:s.grants[0].expiresAt,
  };
  cfg.stagingProfiles = [profile];
  const root = join(cfg.dataDir,"disposable-staging");
  async function tick() {
    const { stagingTick } = await import("./staging-worker.ts");
    const { stagingLocal } = await import("./staging-local.ts");
    await stagingTick(() => cfg,() => stagingLocal(root),s.run);
  }
  return {...f,profile,root,tick};
}
