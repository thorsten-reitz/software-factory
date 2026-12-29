// Trusted host metadata. No credential material or receiver callback belongs
// in an activation record, preview token or admin request.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { validExecution } from "./agent-mandates.ts";
import { type Config, REPO_NAME } from "./config.ts";
import type { CodingRegistration } from "./engineering-eligibility.ts";
import type { PickupHost } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { supervisedImages, type SupervisedImages } from "./supervised-compatibility.ts";
import type { HandoverHost } from "./supervised-handover.ts";
import type { queue } from "./supervised-queue.ts";

const services = ["handover", "worker", "checkout", "verification", "reports", "publication", "acceptance", "ci"] as const;
export type Registration = {
  repo: string; repoId: string; deployment: "test" | "staging"; target: string;
  coding?: CodingRegistration;
  projects: { id: string; generation: string }[];
  capabilities: Record<typeof services[number], string>;
  credentials: { repoId: string; target: string; grantRevision: string; version: string; expiresAt: number };
  images: SupervisedImages;
};
export type Registry = (repo: string) => Registration | undefined;

const identifier = (s: string) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(s);
export function installation(cfg: Config, repo: string, registry?: Registry) {
  const deployment = cfg.agentExecution;
  if (!REPO_NAME.test(repo) || !cfg.repos.includes(repo) || !deployment || !validExecution(deployment) ||
      deployment.deployment === "production" || !cfg.admin?.workspace?.enabled) return;
  const registered = structuredClone(registry?.(repo));
  if (!registered || registered.repo !== repo || !identifier(registered.repoId) ||
      registered.target !== deployment.target || registered.deployment !== deployment.deployment) return;
  const { images, credentials, capabilities, repoId } = registered;
  if (!supervisedImages(images) || !credentials || credentials.target !== deployment.target ||
      credentials.repoId !== repoId || !identifier(credentials.grantRevision) || !identifier(credentials.version) ||
      !Number.isSafeInteger(credentials.expiresAt) || credentials.expiresAt <= Date.now() ||
      !capabilities || Object.keys(capabilities).length !== services.length ||
      !services.every(key => identifier(capabilities[key]))) return;
  const { map, revision } = activeWorkspace(cfg), generations = projectGenerations(cfg, revision);
  const scope = { ...issueScope(map, revision, repo, 1), workItem: policyWorkItem(repo, "supervision", repoId) };
  const projects = scope.projects.map(({ id }) => ({ id, generation: generations.get(id) })).sort((a, b) => a.id.localeCompare(b.id));
  if (!projects.length || projects.some(p => !p.generation) ||
      fingerprint(registered.projects) !== fingerprint(projects)) return;
  const policy = localPolicy(cfg)(scope, "send");
  const policies = (["send", "review-access", "verify-change"] as const).map(action => {
    const decision = resolvePolicy(scope, action, policy, cfg.securityProfiles, false,
      { usesModel: true, usesTool: true });
    if (!decision.policyReady) throw Error("Policy unavailable");
    return { action, revision: decision.policyRevision };
  });
  const binding = fingerprint(["supervised-activation/v1", deployment, registered, revision, policies,
    cfg.securityProfiles, cfg.enforcePolicies, cfg.allowedUsers, cfg.githubApps, cfg.jobTimeoutMinutes]);
  return { binding, registered, policies };
}

export function supervisionMode(cfg: Config, host: HandoverHost,
    plan: NonNullable<ReturnType<HandoverHost["resolve"]>>, q: ReturnType<typeof queue>,
    worker?: PickupHost["worker"]) {
  const { repo, repoId } = plan.ref, route = q.route(repo);
  if (!route || route.mode === "disabled" || route.repoId !== repoId) return "disabled";
  if (lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }) ||
      !cfg.admin?.users.some(u => fingerprint(u.toLowerCase()) === route.actor)) return "unavailable";
  const active = installation(cfg, repo, host.registry);
  if (!active || active.binding !== route.binding ||
      active.registered.credentials.grantRevision !== plan.grantRevision ||
      active.registered.capabilities.handover !== host.producer?.revision ||
      worker && worker.registration !== active.registered.capabilities.worker) return "unavailable";
  return route.mode;
}
