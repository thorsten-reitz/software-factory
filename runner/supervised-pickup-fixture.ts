// Synthetic OFF rehearsal. No live webhook, repository, credentials or model.
import type { TestContext } from "node:test";
import type { Execution } from "./engineering-contract.ts";
import type { Lease, PickupHost, PickupPlan } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { confirmHandover, previewHandover } from "./supervised-handover.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";

export type BeforeHandover = (f: ReturnType<typeof handoverFixture>,
  confirmation: NonNullable<ReturnType<typeof previewHandover>["confirmation"]>) => Promise<void>;
export type ReviewEngineering = (f: ReturnType<typeof handoverFixture>) => string | undefined;

export async function pickupFixture(t: TestContext, head?: string, grantRevision?: string, spec?: string,
    beforeHandover?: BeforeHandover, review?: ReviewEngineering) {
  const f = handoverFixture(t, head, grantRevision, spec, !review);
  const eligibility = review?.(f);
  const preview = previewHandover(f.host);
  if (preview.confirmation) await beforeHandover?.(f, preview.confirmation);
  if (!preview.confirmation || !preview.policyRevision ||
      await confirmHandover(f.host, preview.confirmation) !== "confirmed") throw Error("Fixture handover unavailable");
  const starts: Execution[] = [], owners: Lease[] = [];
  const worker: NonNullable<PickupHost["worker"]> = {
    kind: "recording", registration: "worker-1", revision: "worker-1", target: f.producer.target, deployment: f.producer.deployment,
    started: execution => { starts.push(execution); }, owned: lease => { owners.push(lease); },
  };
  const dependencies = fingerprint(["roads", "network-import"]);
  const planPickup: PickupPlan = {
    issue: { ...f.issue }, open: true, labelled: true, dependencies,
    decision: { handover: preview.confirmation.request, policy: preview.policyRevision, dependencies,
      worker: worker.revision, phase: "check", validUntil: Date.now() + 3600000, ...(eligibility && { eligibility }) },
  };
  const pickup: PickupHost = { handover: f.host, inspect: () => planPickup, worker,
    visible: () => f.access.source && f.access.history };
  return { ...f, pickup, planPickup, starts, worker, owners };
}
