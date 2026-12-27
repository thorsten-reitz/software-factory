// A handover is a conditional route through an existing attribution. There
// is no background importer or copied GitHub edge to outlive an unlink.
import { specifications, type HandoverProvider, type Specification } from "./workspace-handover.ts";
import { linked, sourceKey, type Association, type SpecSource } from "./workspace-contribution-store.ts";
import { safeTitle } from "./workspace-queue.ts";
import { ScopeError } from "./workspace-scope-error.ts";
import type { Target } from "./workspace-links.ts";

type Repository = { repo: string; projects: string[] };
export type Spec = SpecSource & { title: string; sourceRevision: string; issue?: Specification["issue"] };
type Summary = Pick<Spec, "title" | "repo" | "sourceRevision">;
export type Path = { direct?: Association; via: Summary[] };

function subject(s: Specification): Spec {
  return {
    type: "spec", number: null, sourceId: s.pin, repo: s.repo, repoId: s.repoId,
    sourceRevision: s.revision, title: safeTitle(s.title, s.repo + " · " + s.revision), issue: s.issue,
  };
}

export function specificationLinks(provider: HandoverProvider | undefined, login: string, project: string,
                                   generation: string, access: Map<string, Repository>) {
  function lookup({ repo, projects }: Repository, pins?: string[], includeHandover = true) {
    if (!provider || pins?.length === 0) return [];
    const scope = { login, project, generation, repo, projects };
    return specifications(provider, scope, pins, includeHandover).map(subject);
  }

  // The locator only identifies a candidate. Reconsult the original source
  // under the activation lock too, even when acknowledging an earlier save.
  function resolve(target: Target) {
    const scope = access.get(target.repo);
    if (scope && target.type === "spec" && target.number === null && target.binding?.generation === generation) {
      // Changing the specification link itself needs no decision lookup.
      const matches = lookup(scope, [target.id], false);
      if (matches.length === 1 && matches[0].sourceId === target.id && matches[0].repoId === target.binding.repoId)
        return matches[0];
    }
    throw new ScopeError("not-found");
  }

  // Rebuild after asynchronous GitHub reads. A hidden source contributes
  // neither history nor a missing-item signal. A provider failure is partial.
  function read(edges: Association[], onlyRepo?: string, query?: string) {
    const pins = new Map<string, Set<string>>();
    for (const { source } of edges) {
      if (!pins.has(source.repo)) pins.set(source.repo, new Set());
      pins.get(source.repo)!.add(source.sourceId);
    }
    const refs = new Map<string, Spec>();
    let incomplete = false;
    if (provider) for (const [key, scope] of access) {
      if (onlyRepo && key !== onlyRepo.toLowerCase()) continue;
      try {
        const page = lookup(scope, query === undefined ? [...(pins.get(key) ?? [])] : undefined);
        for (const spec of page) {
          if (query && ![spec.title, spec.repo, spec.sourceRevision].join(" ").toLowerCase().includes(query)) continue;
          refs.set(sourceKey(spec), spec);
        }
      } catch { incomplete = true; }
    }
    return { refs, incomplete };
  }
  return { resolve, read };
}

// Group by verified issue and then by delivery. Retain the independent
// direct edge (including its own version for edits) alongside any routes
// through specifications. Consumers still have to match the live issue.
export function contributionPaths(direct: Association[], edges: Association[], refs: Map<string, Spec>) {
  const paths = new Map<string, Map<string, Path>>();
  function path(key: string, delivery: string) {
    if (!paths.has(key)) paths.set(key, new Map());
    const group = paths.get(key)!;
    if (!group.has(delivery)) group.set(delivery, { via: [] });
    return group.get(delivery)!;
  }
  for (const edge of direct) path(sourceKey(edge.source), edge.delivery).direct = edge;
  for (const edge of edges) {
    if (!linked(edge)) continue;
    const spec = refs.get(sourceKey(edge.source));
    if (!spec?.issue) continue;
    const { repo, title, sourceRevision } = spec;
    path(sourceKey(spec.issue), edge.delivery).via.push({ repo, title, sourceRevision });
  }
  return paths;
}
