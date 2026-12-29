// Reviewed runner registrations only. No browser, job, GitHub event or
// issue body can choose an actor, workflow, candidate or set of readers.
import { featureContext } from "../admin/workspace-feature-scope.ts";
import type { Pipeline } from "./artefact-contract.ts";
import { assessedChecks } from "./change-requirements.ts";
import { publicationChecks } from "./check-build.ts";
import { actionSource, validActionCheck, type ActionProfile, type ActionCheck } from "./check-provider.ts";
import { currentConfig, type Config } from "./config.ts";
import type { Change, Execution } from "./engineering-contract.ts";
import { validOrigin, type EngineeringOrigin } from "./engineering-origin.ts";
import { appFor } from "./github-app.ts";
import { publicationStore } from "./publication-store.ts";
import type { Reviewer } from "./pr-reviews.ts";
import { fingerprint } from "./security-action-storage.ts";

export type CheckWatch = {
  actor: string; readers: string[]; expiresAt: number; origin: EngineeringOrigin;
  draft: string; ref: string; execution: Execution; pr: number; merge?: string;
  jobs: (ActionProfile & { control: string })[];
  // A distinct grant for retained originals, including earlier revisions.
  history?: { readers: string[]; reviewers: Reviewer[] };
  pipeline?: Pipeline;
};
type Registration = { provider: "github-actions" | "recorded-actions"; ttlMs: number; watches: CheckWatch[] };
export const watchId = (repoId: string, pr: number) => fingerprint(["check-watch/v1",repoId,pr]);

export function registeredChecks(cfg: Config) {
  const r = cfg.checkEvidence as Registration;
  if (!r || !cfg.agentExecution || !["github-actions","recorded-actions"].includes(r.provider) ||
      (r.provider === "recorded-actions") !== (cfg.agentExecution.deployment === "test") ||
      !Number.isSafeInteger(r.ttlMs) || r.ttlMs < 1000 || r.ttlMs > 86400000 ||
      !Array.isArray(r.watches) || !r.watches.length || r.watches.length > 32) return;
  const watches = new Map<string, CheckWatch>();
  for (const w of r.watches) {
    if (!w || !validOrigin(w.origin) || !Number.isSafeInteger(w.pr) || w.pr < 1) return;
    const id = watchId(w.origin.issue.repoId,w.pr);
    if (watches.has(id)) return;
    watches.set(id,w);
  }
  return { provider:r.provider, ttlMs:r.ttlMs, watches };
}

export function checkScope(snapshot: Config, id: string) {
  const cfg = currentConfig(snapshot), registry = registeredChecks(cfg), watch = registry?.watches.get(id);
  if (!watch || !registry) return;
  const { actor, readers, expiresAt, origin, draft, ref, execution, jobs, merge } = watch;
  const { issue:{ repo, repoId }, project, specification } = origin;
  const { provider, ttlMs } = registry;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
      !Array.isArray(readers) || !readers.every(login => typeof login === "string") ||
      !readers.includes(actor) || fingerprint(actor) !== origin.actor ||
      !cfg.repos.includes(repo) || origin.route === "legacy" ||
      provider === "github-actions" && (origin.route !== "supervised" || !appFor(cfg,repo)) ||
      !Array.isArray(jobs) || !jobs.length || !jobs.every(validActionCheck) ||
      new Set(jobs.map(j => j.name)).size !== jobs.length) return;
  const c = featureContext(cfg,{ actor, project, repo });
  if (!c || c.repoId !== repoId || c.generation !== origin.generation) return;
  const publication = publicationStore(cfg, execution).read()?.value;
  const local = publication && publicationChecks(cfg,origin,publication);
  const pr = local?.[0].change.pr;
  if (!local || !publication || !pr || pr.number !== watch.pr || jobs.length + local.length > 128 ||
      merge !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(merge) ||
      !merge && jobs.some(j => j.subject === "merge")) return;

  const assessment = assessedChecks(c,draft,ref,pr.base,pr.head);
  if (!assessment || assessment.path !== specification.path || assessment.work !== "PROJ-" + specification.work) return;
  const { plan, delivery } = assessment;
  if (plan.controls.some(c => c.classification === "required" && !jobs.some(j => j.control === c.control)) ||
      jobs.some(j => !plan.controls.some(c => c.control === j.control && c.classification !== "excluded"))) return;
  const change: Change = { ...local[0].change, pr:{ ...pr, ...(merge && { merge }) }, ...(delivery && { delivery }) };
  // One policy measure can require a matrix. Keep each original separate
  // and retain the parent control on the profile for the decision service.
  const expected = jobs.map((job,i): ActionCheck => {
    const { control, name, workflowId, path, appId, steps, subject } = job;
    const single = jobs.filter(j => j.control === control).length === 1;
    return { name, workflowId, path, appId, steps, subject, type:"run", id:Number.MAX_SAFE_INTEGER - i,
      check:{ kind:"check", control:single ? control : fingerprint([control,workflowId,name]),
        producer:"github-actions", source:actionSource(change,job,ttlMs), run:"pending", attempt:"1", execution,
        revision:change.pr![subject]! } };
  });
  const key = fingerprint(["original-checks/v1",provider,id,change,execution,publication.reference]);
  const requirements = fingerprint([plan.ref,plan.policy,plan.operation,jobs]);
  const binding = fingerprint([key,requirements,c.revision,watch,ttlMs,appFor(cfg,repo),cfg.agentExecution]);
  return { cfg, watch, provider, ttlMs, key, binding, requirements, expected, change, local, publication,
    inventory:assessment.inventory,
    builder:publication.target.identity, effect:publication.reference!, actor };
}
export type CheckScope = NonNullable<ReturnType<typeof checkScope>>;
