import { digest } from "./security-manifest.ts";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import type { PolicyScope } from "./security-policy.ts";

// Stable across display projects, reissued bookmarks and delivery channels.
export function policyWorkItem(repo: string, type: string, key: string | number) {
  return type + ":" + digest(JSON.stringify([repo.toLowerCase(), type, key]));
}

// Session adoption and every subsequent action must resolve the same peers.
export function issueScope(map: WorkspaceMap, revision: string, repo: string, issue: number): PolicyScope {
  const links = map.projects.filter(p => p.repositories.some(r => r.toLowerCase() === repo.toLowerCase()));
  return {
    revision, organisation: map.organisation.id, repo, workItem: policyWorkItem(repo, "issue", issue),
    projects: links.map(p => ({
      id: p.id, offerings: p.offerings, repositories: p.repositories,
      owners: map.memberships.filter(g => g.project === p.id && g.role === "owner").map(g => g.login),
    })),
  };
}
