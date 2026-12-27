// Trusted host intake for an owner's review of the actual repository grants.
// Keep ACL attestations separate from per-request disclosure approvals.
import { permittedRepositories, repositoryScope, type WorkspaceMap } from "../admin/workspace-map.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { appendReceipt, inspectHistory } from "./action-history.ts";
import { currentConfig, type Config } from "./config.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Evidence } from "./security-evidence.ts";
import type { PolicyScope } from "./security-policy.ts";

export type FossAccessReview = {
  project: string; generation: string; repo: string; bindingRevision: string; grantRevision: string;
  reference: string; result: "passed" | "failed";
};
const service = fingerprint("foss-access-review/v1");
const fields = ["project", "generation", "repo", "bindingRevision", "grantRevision", "reference", "result"];
const validGrant = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const measure = { id: "FOSS-ACCESS", revision: 1 };
const policy = fingerprint(["FOSS:1", measure]);
const itemFor = (repo: string, revision: string) => fingerprint([service, repo, revision]);
const scopeFor = (item: string, project: string, generation: string) => fingerprint([item, project, generation]);
const actorFor = (login: string) => fingerprint(login.toLowerCase());

function owner(map: WorkspaceMap, repo: string, project: string, actor: string) {
  const member = map.memberships.find(g => g.project === project && g.role === "owner" && actorFor(g.login) === actor);
  if (member && permittedRepositories(map, member.login, [repo]).some(r => r.answer && r.projects.includes(project)))
    return member.login;
}

// The host authenticates the reviewer and reads the versioned grant snapshot
// from its repository ACL adapter. A retry cannot change or extend a review.
export function recordFossAccess(snapshot: Config, reviewer: string, review: FossAccessReview, now = Date.now()) {
  const cfg = currentConfig(snapshot);
  const { revision, map } = activeWorkspace(cfg);
  const { project, generation, repo, bindingRevision, grantRevision, reference, result } = review;
  const actor = actorFor(reviewer);
  if (cfg.admin?.workspace?.enabled !== true || !cfg.repos.includes(repo) || revision !== bindingRevision ||
      !validGrant(grantRevision) ||
      projectGenerations(cfg, revision).get(project) !== generation || !owner(map, repo, project, actor) ||
      typeof reference !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(reference) ||
      !["passed", "failed"].includes(result) || Object.keys(review).length !== fields.length ||
      !fields.every(k => Object.hasOwn(review, k)))
    throw Error("Invalid FOSS access review");
  const item = itemFor(repo, revision), scope = scopeFor(item, project, generation);
  const evidence = fingerprint(reference), request = fingerprint([service, project, repo, evidence]);
  const grant = fingerprint(grantRevision), descriptor = fingerprint([policy, scope, grant, actor, evidence, result]);
  const kind = result === "passed" ? "approved" : "refused";
  appendReceipt(cfg, {
    item, projects: repositoryScope(map, repo).projects.map(fingerprint), scope, policy, descriptor,
    at: now, kind, reason: kind, operation: "control", actor, reviewer: actor, service,
    request, correlation: request, attempt: request, evidence, grant,
  }, request, descriptor);
}

// An ACL review concerns the resource and grant revision, independent of a
// particular prompt. Project it onto the verified work item for FOSS:1.
export function readFossAccess(snapshot: Config, scope: PolicyScope, grantRevision: string, now: number): Evidence[] {
  if (!validGrant(grantRevision)) return [];
  const cfg = currentConfig(snapshot), { repo, workItem } = scope;
  const { revision, map } = activeWorkspace(cfg);
  const projects = repositoryScope(map, repo).projects;
  if (cfg.admin?.workspace?.enabled !== true || !cfg.repos.includes(repo) || revision !== scope.revision ||
      map.organisation.id !== scope.organisation || projects.length !== scope.projects.length ||
      !projects.every(id => scope.projects.some(p => p.id === id))) return [];
  const item = itemFor(repo, revision), history = inspectHistory(cfg, item, now);
  if (history.status === "damaged" || history.status === "unavailable") throw Error("FOSS access history unavailable");
  const generations = projectGenerations(cfg, revision), grant = fingerprint(grantRevision);
  const evidence: Evidence[] = [];
  for (const project of projects) {
    const key = scopeFor(item, project, generations.get(project)!);
    const rows = history.rows.filter(r => r.scope === key);
    const row = rows.at(-1);
    // Match the latest review across grant revisions. Never search backwards
    // for a pass when permissions changed or a newer review failed.
    if (!row || row.grant !== grant || row.at > now ||
        rows.some(r => r.at > row.at || (r.at === row.at && r.kind !== "approved")) ||
        row.service !== service || row.policy !== policy || row.operation !== "control") continue;
    const reviewer = owner(map, repo, project, row.actor);
    const at = row.at, expiresAt = at + Math.min(90, cfg.actionHistoryDays || 90) * 86_400_000;
    if (!reviewer || now >= expiresAt) continue;
    evidence.push({
      kind: "manual-review", measure: { ...measure }, source: "access-review", result: "passed", at, expiresAt, reviewer,
      project, projectRevision: "FOSS:1", repo, workItem, bindingRevision: revision,
      inputs: { resource: repo, grantRevision, accessReview: row.evidence },
    });
  }
  return evidence;
}
