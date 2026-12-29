// Synthetic reviews for offline tests. No provider URLs or live authority.
import type { DeploymentFacts, DeploymentService, DeploymentTarget } from "./deployment-facts.ts";
import { fingerprint } from "./security-action-storage.ts";

export function syntheticService(id: string, kind: DeploymentService["kind"], now: number,
    operator = "factory-ops", locations = ["DE"]): DeploymentService {
  const review = <T>(field: string, value: T) => ({
    value, evidence: fingerprint(["synthetic", id, field]), reviewer: "reviewer", revision: 1,
    reviewedAt: now, expiresAt: now + 3600000, approved: true,
  });
  return {
    id, kind, processing: review("processing", [...locations]), storage: review("storage", ["DE"]),
    operator: review("operator", { id: operator, country: "DE" }), jurisdiction: review("jurisdiction", ["DE"]),
    access: review("access", ["DE"]), hosting: review("hosting", "self" as const), retentionDays: review("retention", 1),
    onward: review("onward", { services: [], subprocessors: [], logs: [], telemetry: [] }),
  };
}

export function syntheticFacts(target: DeploymentTarget, now: number): DeploymentFacts {
  const selfOperator = target.operator ?? "factory-ops";
  return {
    version: 1, target: structuredClone(target), selfOperator,
    services: [
      syntheticService(target.destination, "model", now, selfOperator, target.locations),
      syntheticService(target.runtime, "runtime", now, selfOperator),
      ...target.tools.map(tool => syntheticService(tool, "tool", now, selfOperator)),
    ],
  };
}
