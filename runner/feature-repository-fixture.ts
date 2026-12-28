// Disposable #137 review receiver. No installed App or transport is used.
// merge() stands for a human's decision, never a browser production route.
import type { Config } from "./config.ts";
import type { FeatureSnapshot } from "./feature-specification.ts";
import { tickFeatureReviews, type FeatureRepository, type ReviewGuard } from "./feature-repository.ts";
import { digest } from "./security-manifest.ts";

export function recordingRepository(snapshot: FeatureSnapshot) {
  const changes = new Map<string, {
    head: string; path: string; spec: string; index: string; number: number;
    commit?: string; rejected?: boolean;
  }>();
  const blocked = new Set<string>();
  const simulated = (cfg: Config) => ["test", "staging"].includes(cfg.agentExecution?.deployment ?? "");
  const adapter: FeatureRepository = {
    recording: true,
    async read(cfg, target) {
      if (simulated(cfg) && !blocked.has(target.actor) && target.repo === snapshot.repo)
        return structuredClone(snapshot);
    },
    async publish(cfg, job, live, checkpoint) {
      if (!simulated(cfg) || blocked.has(job.target.actor) || !live()) return;
      let pr = changes.get(job.id);
      if (!pr) {
        if (job.attempted || job.number || !job.content || job.head !== snapshot.head) return;
        pr = { head: job.head, path: job.path, ...job.content, number: 17 + changes.size };
        checkpoint({ proposed: digest(job.id).slice(0,40), attempted: true });
        changes.set(job.id, pr);
      }
      if (pr.rejected) return { status: "rejected", number: pr.number };
      if (pr.commit) return { status: "merged", number: pr.number, commit: pr.commit };
      return { status: "created", number: pr.number };
    },
  };
  function merge(commit?: string) {
    const pr = [...changes.values()].find(r => !r.commit && !r.rejected);
    if (!pr || snapshot.head !== pr.head) return;
    pr.commit = commit ?? digest(JSON.stringify(pr)).slice(0, 40);
    snapshot.head = pr.commit;
    snapshot.specs[pr.path] = pr.spec;
    snapshot.index = pr.index;
    return pr.commit;
  }
  async function tick(cfg: Config, secret: string, verify?: ReviewGuard) {
    return tickFeatureReviews(cfg, secret, adapter, verify ??
      (await import("../admin/workspace-feature-api.ts")).verifyFeatureReview);
  }
  return { adapter, snapshot, changes, blocked, merge, tick };
}
