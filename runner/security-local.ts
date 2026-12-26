import { activeWorkspace } from "../admin/workspace-store.ts";
import type { Config } from "./config.ts";
import { ends, readCache } from "./security-cache.ts";
import { ensure, type Verified } from "./security-manifest.ts";
import type { PolicyAction, PolicyInputs, PolicyScope, ProjectRevision } from "./security-revisions.ts";

// Only trusted host code supplies these selections. #167 will provide the
// adoption lookup. The importer has no method to create or update approvals.
export type PolicyPin = { source: string; commit: string; digest: string };
type Selection = (project: string, bindingRevision: string) => PolicyPin | undefined;
type Options = { adopted?: Selection; candidate?: Selection; now?: () => number };

function summary(row: Verified, now: number) {
  const { tag, commit, bundle } = row.statement;
  ensure(bundle);
  const expiresAt = ends(row);
  return {
    tag, commit, digest: row.digest, effectiveAt: bundle.effectiveAt, expiresAt,
    state: now >= expiresAt ? "expired" : now < bundle.effectiveAt ? "scheduled" : "verified",
  };
}

// The root-only CLI can enumerate staged releases and inspect a single pin.
// Neither the general logs nor the workspace receives this projection.
export function inspectStaging(cfg: Config, name: string, now: number, commit?: string) {
  const cache = readCache(cfg, name, now);
  const bindings = activeWorkspace(cfg);
  const result = [];
  for (const row of cache.chain) {
    if (!row.statement.bundle || (commit && commit !== row.header.commit)) continue;
    try {
      cache.payload(row, bindings);
      result.push({ ...summary(row, now), ...(commit && { coverage: row.statement.bundle.coverage }) });
    } catch {
      if (commit) throw new Error("Candidate unavailable");
    }
  }
  if (commit) ensure(result.length === 1);
  return result;
}

// A request can select a visible item, never a cache path, release, signer,
// source, adoption state or verification record. No network on this path.
export function localPolicy(cfg: Config, options: Options = {}) {
  return (scope: PolicyScope, _action: PolicyAction, preview = false): PolicyInputs => {
    const now = (options.now ?? Date.now)();
    const bindings = activeWorkspace(cfg);
    ensure(bindings.revision === scope.revision);
    const revisions: ProjectRevision[] = [];
    const notices: NonNullable<PolicyInputs["notices"]> = [];
    for (const [name, source] of Object.entries(cfg.policySources ?? {})) {
      const projects = scope.projects.filter(p => source.projects.includes(p.id));
      if (!projects.length) continue;
      let cache;
      try { cache = readCache(cfg, name, now); }
      catch { continue; } // No row means missing-revision, never the public example.
      for (const row of cache.chain)
        notices.push(...row.statement.notices.filter(n => projects.some(p => p.id === n.project)));
      for (const { id } of projects) {
        const selection = preview ? options.candidate : options.adopted;
        const pin = selection?.(id, scope.revision);
        const row = preview && !selection ? cache.latestStaged(id, scope.revision) :
          pin?.source === name ? cache.chain.find(r => r.header.commit === pin.commit && r.digest === pin.digest) : undefined;
        const bundle = row?.statement.bundle;
        if (!row || !bundle || !bundle.coverage.targets.some(t => t.project === id)) continue;
        try {
          const { bindingRevision, mandatoryBaseline, compatibility } = bundle.coverage;
          const payload = cache.payload(row, bindings);
          revisions.push({
            project: id, revision: row.header.commit, source: name, bindingRevision, mandatoryBaseline, compatibility,
            ismsApproved: true, ownerApproved: !preview, active: !preview,
            effectiveAt: bundle.effectiveAt, expiresAt: ends(row), ...payload,
          });
        } catch { /* Missing, damaged or differently bound payload. Omit the complete row. */ }
      }
    }
    return { now, revisions, notices };
  };
}
