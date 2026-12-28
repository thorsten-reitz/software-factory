import type { PolicyFacts, Role, WorkspaceMap } from "../admin/workspace-map.ts";
import type { PassageRef } from "./context-watch-passage.ts";
import type { ProjectSetupPolicy } from "./project-setup-policy.ts";
import type { RepositoryInspection, RepositoryPlan } from "./project-setup-repo.ts";

// These are ceilings, independent of both OAuth admission and runner trust.
// Only the reviewed configuration can supply classification facts.
export type SetupScope = {
  id: string; owners: string[]; members: { login: string; roles: Role[] }[];
  offerings: string[]; attach: string[]; create: string[]; facts?: PolicyFacts;
};
export type ProjectSetup = {
  creatorApps?: import("./config.ts").Config["githubApps"];
  organisation: WorkspaceMap["organisation"];
  offerings: { id: string; leads: string[] }[];
  projects: (SetupScope & { leads: string[] })[];
};

export type Brief = Record<"purpose" | "users" | "outcome" | "constraints" | "sensitivity" | "responsibilities" | "exclusions", string>;
export type SetupDraft = {
  kind: "project" | "offering"; id: string; name: string;
  brief?: Partial<Brief>; owner?: string; members?: { login: string; role: Role }[];
  offerings?: string[]; primary?: string; attach?: string[]; create?: string;
  delivery?: "service" | "component" | "non-service";
  source?: { document: string; version: number } | { reference: PassageRef };
};
export type SetupPreview = {
  approval?: string; blockers: string[]; policy: ProjectSetupPolicy;
  attach: RepositoryInspection[]; create?: RepositoryPlan;
  access: { login: string; role: Role; repositories: string[] }[];
  shared: { repo: string; gained: number; lost: number }[];
  steps: string[];
};
export type SetupStatus = {
  id: string; target: string; state: "queued" | "attention" | "complete";
  steps: string[]; reason?: string; retry: boolean; actor: string; at: string; pullRequest?: string;
};
