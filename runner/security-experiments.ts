// Source selection is a host decision. A specific project assignment always
// takes priority over a reusable rule, even when its release is unavailable.
import type { Config } from "./config.ts";
import type { Bindings, Coverage } from "./security-payload.ts";
import type { Verified } from "./security-manifest.ts";

export function sourceFor(cfg: Config, project: string, bindings?: Bindings) {
  const sources = Object.entries(cfg.policySources ?? {});
  const explicit = sources.find(([, source]) => source.projects.includes(project));
  if (explicit || !bindings?.map.projects.some(p => p.id === project && p.policyFacts)) return explicit;
  return sources.find(([, source]) => source.experimentOrganisation === bindings.map.organisation.id);
}

export function eligibleExperiment({ map }: Bindings, project: string, rule?: Coverage["experimentRule"]) {
  const facts = map.projects.find(p => p.id === project)?.policyFacts;
  if (!facts || facts.kind !== "experiment" || facts.production !== false ||
      facts.customerObligations !== false || facts.requiresProfile !== false ||
      (facts.data !== "public" && facts.data !== "synthetic" && facts.data !== "internal")) return false;
  return map.memberships.some(m => m.project === project && m.role === "owner") &&
    (!rule || (rule.organisation === map.organisation.id && rule.allowedData.includes(facts.data)));
}

// A reusable notice covers only the automatic projects of this source.
// Ordinary v1 and shared peer selections retain their own notices.
export function scopedNotices(row: Verified, experiments: string[]) {
  if (row.statement.format === "factory-policy-release/v1") return row.statement.notices;
  return row.statement.notices.flatMap(n => experiments.map(project => ({ ...n, project })));
}

// Respect a deliberately unmanaged installation. Missing release bytes,
// loss of eligibility or removal of a source are never a downgrade path.
export function managedAssignments(cfg: Config, bindings: Bindings, previous: Set<string>) {
  const orgSource = Object.values(cfg.policySources ?? {}).some(s =>
    s.experimentOrganisation === bindings.map.organisation.id);
  const required = cfg.securityProfiles?.requiredSources ?? {};
  return bindings.map.projects.filter(({ id, policyFacts, repositories }) =>
    previous.has(id) || orgSource || sourceFor(cfg, id) || (policyFacts &&
      (!eligibleExperiment(bindings, id) || cfg.securityProfiles?.mode === "managed" ||
        repositories.some(repo => Object.hasOwn(required, repo.split("/")[0].toLowerCase()))))
  ).map(p => p.id);
}
