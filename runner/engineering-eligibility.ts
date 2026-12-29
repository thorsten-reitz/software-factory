// Host-only, recording-only. No Workbench selection, billing authority or
// issue field can supply a coding runtime or remove one of its dependencies.
import type { Config } from "./config.ts";
import { deploymentEligibility, withSourceScopes, type DeploymentTarget } from "./deployment-eligibility.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { PolicyScope } from "./security-policy.ts";
import type { Handling } from "./security-provenance.ts";
import type { Registration } from "./supervised-activation.ts";

export type RecordingRegistration = {
  provider: string; model: string; destination: string; audience: string; revision: string;
};
export type CodingRegistration = {
  recording: RecordingRegistration; account: string; accountRevision: string;
};

export function fossEngineeringInputs({ categories, obligations }: Handling) {
  return categories.length > 0 && categories.every(c => c === "public" || c === "synthetic") && !obligations.length;
}

// Pin the entire activated installation, including the recording revision,
// images, worker, receiver capabilities and versioned host credential grant.
export function engineeringTarget(host?: Registration): DeploymentTarget | undefined {
  if (!host?.coding) return;
  const { recording, account, accountRevision } = host.coding;
  const { provider, model, destination, audience } = recording;
  if (typeof recording.revision !== "string" || !recording.revision.trim()) return;
  return {
    deploymentId: host.target, registration: fingerprint(["engineering-deployment/v1", host]),
    provider, model, runtime: host.capabilities.worker, account, accountRevision,
    destination, audience, operation: "engineering",
    tools: ["github-board", "github-branch", "github-issues", "github-pulls", "isolated-test"],
  };
}

// The provenance resolver already requires every contributing record to
// share this repository and project set. Keep each file restriction too.
export function engineeringEligibility(cfg: Config, scope: PolicyScope, host?: Registration,
    refs: { id: string }[] = [], sourceRules?: string[]) {
  return deploymentEligibility(cfg, withSourceScopes(scope, refs), engineeringTarget(host), Date.now(), sourceRules);
}
