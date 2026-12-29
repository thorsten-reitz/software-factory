// This is a private host input. UI selections, model labels and project
// preferences are never policy inputs or evidence of an eligible service.
import { isAbsolute } from "node:path";
import { activeWorkspace, recordedWorkspace } from "../admin/workspace-store.ts";
import { regular } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import { deploymentProfiles, eligibleFacts, validDeploymentTarget,
  type DeploymentProfile, type DeploymentFacts, type DeploymentTarget } from "./deployment-facts.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { deploymentPolicy, type PolicyScope } from "./security-policy.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";

export type { DeploymentTarget } from "./deployment-facts.ts";
type Rule = {
  level: "organisation" | "offering" | "project" | "work-item" | "source";
  id: string; profiles: DeploymentProfile[]; selfOperator?: string;
  allowedDeployments?: string[]; allowedAccounts?: string[]; allowedRuntimes?: string[]; allowedOperations?: string[];
};
type Directory = { version: 1; rules: Rule[]; facts: DeploymentFacts[] };
type Decision = { allowed: boolean; revision?: string; reason?: "eligibility" };
const hold: Decision = { allowed: false, reason: "eligibility" };
const alias = (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v);
const workItem = (id: unknown) => typeof id === "string" && /^(issue|file|specification):[a-f0-9]{64}$/.test(id);
const fields = ["allowedDeployments", "allowedAccounts", "allowedRuntimes", "allowedOperations"] as const;

function valid(rule: Rule) {
  return ["organisation", "offering", "project", "work-item", "source"].includes(rule.level) && alias(rule.id) &&
    (rule.level !== "work-item" || workItem(rule.id)) &&
    Object.keys(rule).every(k => ["level", "id", "profiles", "selfOperator", ...fields].includes(k)) &&
    Array.isArray(rule.profiles) && rule.profiles.every(p => deploymentProfiles.includes(p)) &&
    (rule.profiles.includes("self-hosted/v1") ? alias(rule.selfOperator) : rule.selfOperator === undefined) &&
    (rule.profiles.length || fields.some(k => k in rule)) &&
    fields.every(k => !(k in rule) || Array.isArray(rule[k]) && rule[k]!.every(alias)) &&
    (!rule.allowedOperations || rule.allowedOperations.every(v => ["ask", "edit", "engineering"].includes(v)));
}

function read(cfg: Config, map: ReturnType<typeof activeWorkspace>["map"]) {
  const ref = cfg.deploymentEligibility;
  if (!ref || ref.version !== 1 || Object.keys(ref).length !== 2 || !isAbsolute(ref.file)) throw Error();
  const input: Directory = JSON.parse(regular(ref.file, 4 * 1024 * 1024, true).data.toString("utf8"));
  if (input.version !== 1 || Object.keys(input).length !== 3 || !Array.isArray(input.rules) ||
      !input.rules.length || !input.rules.every(valid) || !Array.isArray(input.facts)) throw Error();
  for (const { level, id } of input.rules) {
    if (level === "organisation" && map.organisation.id !== id ||
        level === "project" && !map.projects.some(p => p.id === id) ||
        level === "offering" && !map.offerings.some(o => o.id === id)) throw Error();
  }
  return input;
}

function matches(scope: PolicyScope, rule: Rule) {
  switch (rule.level) {
    case "organisation": return rule.id === scope.organisation;
    case "project": return scope.projects.some(p => p.id === rule.id);
    case "offering": return scope.projects.some(p => p.offerings.includes(rule.id));
    case "work-item": return rule.id === scope.workItem;
    default: return false;
  }
}

// Legacy has no trusted item or source inventory and cannot demonstrate
// that an item- or source-specific restriction is out of scope.
export function unrestrictedRepository(snapshot: Config, repo: string): boolean {
  try {
    const cfg = currentConfig(snapshot);
    if (cfg.deploymentEligibility === undefined) return true;
    const { map, revision } = recordedWorkspace(cfg);
    const scope = issueScope(map, revision, repo, 1);
    return !read(cfg, map).rules.some(r => r.level === "source" || r.level === "work-item" || matches(scope, r));
  } catch { return false; }
}

export function withSourceScopes(scope: PolicyScope, refs: { id: string }[]) {
  return [scope, ...refs.map(({ id }) => ({ ...scope, workItem: policyWorkItem(scope.repo, "file", id) }))];
}

export function deploymentEligibility(snapshot: Config, scopes: PolicyScope[], target: DeploymentTarget | undefined,
    now: number, sourceRules: string[] = []): Decision {
  try {
    const cfg = currentConfig(snapshot);
    if (!Array.isArray(sourceRules) || !sourceRules.every(alias)) return hold;
    if (cfg.deploymentEligibility === undefined) return sourceRules.length ? hold : { allowed: true };
    const { map, revision } = activeWorkspace(cfg);
    const { rules, facts } = read(cfg, map);
    if (!scopes.length || scopes.some(s => {
      const expected = issueScope(map, revision, s.repo, 1);
      return !workItem(s.workItem) ||
        s.revision !== revision || s.organisation !== expected.organisation || !s.projects.length ||
        fingerprint(s.projects) !== fingerprint(expected.projects);
    })) return hold;
    const applicable = rules.filter(r => r.level === "source" ? sourceRules.includes(r.id) : scopes.some(s => matches(s, r)));
    if (sourceRules.some(id => !applicable.some(r => r.level === "source" && r.id === id))) return hold;
    if (!applicable.length) return { allowed: true };
    if (!target || !validDeploymentTarget(target)) return hold;
    const key = fingerprint(target);
    const records = facts.filter(f => fingerprint(f.target) === key);
    if (records.length !== 1) return hold;
    const [record] = records;
    if (applicable.some(r => r.selfOperator && r.selfOperator !== record.selfOperator ||
        r.allowedDeployments && !r.allowedDeployments.includes(target.deploymentId) ||
        r.allowedAccounts && !r.allowedAccounts.includes(target.account) ||
        r.allowedRuntimes && !r.allowedRuntimes.includes(target.runtime) ||
        r.allowedOperations && !r.allowedOperations.includes(target.operation)) ||
        !eligibleFacts(record, applicable.flatMap(r => r.profiles), now)) return hold;
    const lookup = localPolicy(cfg, { now: () => now });
    const policies = scopes.map(s => deploymentPolicy(s, lookup(s, "send"), cfg.securityProfiles, target));
    if (policies.some(p => !p)) return hold;
    return { allowed: true, revision: fingerprint(["deployment-eligibility/v1", scopes, policies, applicable, record]) };
  } catch { return hold; }
}
