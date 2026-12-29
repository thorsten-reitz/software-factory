import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { deploymentEligibility, type DeploymentTarget } from "./deployment-eligibility.ts";
import { fingerprint } from "./security-action-storage.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import type { InstalledProfile } from "./workbench-installed-approval.ts";
import type { RegisteredModel } from "./workbench-registration.ts";

export class EligibilityHold extends Error {}
type Action = "ask" | "edit";
type Target = DeploymentTarget & { operation: Action };

// The only currently installed protocol is direct Messages. The registration
// covers the exact activated preset, settings, credential binding and payer.
export function workbenchTargets(model: RegisteredModel): Target[] {
  const { catalogue, deploymentId, account, funding } = model;
  const { provider, model: name, revision: registration } = catalogue;
  const { destination, audience } = catalogue.routes.model!;
  const accountRevision = funding?.summary.version ?? model.accountRevision ?? "";
  return (["ask", "edit"] as const).map(operation => ({
    deploymentId, registration, account, accountRevision, provider, model: name,
    destination, audience, runtime: "direct", tools: [...model.tools].sort(), operation, ...model.placement,
  }));
}

// Bind the entire approved inventory before offering even a single action.
// A search, prior answer or accepted edit may depend on any of these pins.
export function workbenchEligibility(cfg: Config, profile: InstalledProfile, model: RegisteredModel,
    now: number): { revision?: string; actions?: Action[] } {
  const { item, resources } = profile;
  const rules = resources.flatMap(({ pin }) => pin.handling.deploymentRules ?? []);
  if (cfg.deploymentEligibility === undefined && !rules.length) return {};
  const { map, revision } = activeWorkspace(cfg);
  const issue = issueScope(map, revision, item.repo, item.number);
  const scopes = [issue, ...resources.map(({ pin }) => ({
    ...issue, workItem: policyWorkItem(pin.repo, pin.kind, pin.kind === "issue" ? pin.number : pin.sourceId),
  }))];
  const passing = workbenchTargets(model).flatMap(target => {
    const decision = deploymentEligibility(cfg, scopes, target, now, rules);
    return decision.allowed ? [{ operation: target.operation, revision: decision.revision }] : [];
  });
  if (!passing.length) throw new EligibilityHold("Deployment unavailable");
  if (passing.every(row => !row.revision) && passing.length === 2) return {};
  if (passing.some(row => !row.revision)) throw new EligibilityHold("Deployment unavailable");
  return { revision: fingerprint(["workbench-eligibility/v1", passing]), actions: passing.map(p => p.operation) };
}
