// A reviewed proposal contains two files. Neither the request journal nor
// a merged PR authorises a factory issue. Handover checks the current head.
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { scan } from "./archive-files.ts";
import { currentConfig, REPO_NAME, type Config } from "./config.ts";
import { matchesSignature, watchSignature } from "./context-watch-access.ts";
import { listed, validWatchBranch } from "./context-watch.ts";
import { githubFeatureRepository } from "./feature-repository-github.ts";
import { featureLimit, featurePath, type FeatureSnapshot } from "./feature-specification.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { sessionStore } from "./workbench-session-store.ts";
import { sourceContent } from "./workbench-source-content.ts";

export type FeatureTarget = { actor: string; project: string; repo: string };
export type FeatureReviewInput = {
  head: string; path: string; index: string; spec: string; approval: string; approvedAt: number; draft: string; version: number;
};
export type FeatureReview = Omit<FeatureReviewInput, "spec" | "index"> & {
  id: string; status: "requested" | "created" | "rejected" | "merged";
  url?: string; commit?: string; specDigest: string; indexDigest: string;
};
export type ReviewJob = FeatureReview & {
  target: FeatureTarget; generation: string; policy: string; repoId: string; branch: string;
  expires: number; content?: { spec: string; index: string }; proposed?: string; attempted?: boolean; number?: number;
};
export type FeatureRepository = {
  recording?: true;
  read(cfg: Config, target: FeatureTarget): Promise<FeatureSnapshot | undefined>;
  publish(cfg: Config, job: ReviewJob, live: () => boolean,
    checkpoint: (fields: Pick<Partial<ReviewJob>, "proposed" | "attempted">) => void):
    Promise<{ status: "created"; number: number } | { status: "merged"; number: number; commit: string } |
      { status: "rejected"; number?: number } | undefined>;
};
export type ReviewGuard = (cfg: Config, secret: string, target: FeatureTarget,
  input: FeatureReviewInput, snapshot: FeatureSnapshot) => Promise<boolean>;

export { featurePath };
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const sha = (s: string) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);
const hash = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const pending = (job: ReviewJob) => job.status === "requested" || job.status === "created";

function grant(cfg: Config, target: FeatureTarget) {
  const { actor, repo, project } = target;
  const slots = cfg.featureRepositories;
  if (!slots || !Object.hasOwn(slots, repo) || !REPO_NAME.test(repo) || !GITHUB_LOGIN.test(actor) ||
      Object.keys(cfg.paused ?? {}).some(name => name.toLowerCase() === repo.toLowerCase()) ||
      Object.values(cfg.policySources ?? {}).some(p => p.repo.toLowerCase() === repo.toLowerCase()) ||
      lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
  const slot = slots[repo], { app, repoId, proposers } = slot;
  if (!app || typeof repoId !== "string" || !/^[a-zA-Z0-9_=-]{1,256}$/.test(repoId) ||
      !Array.isArray(proposers) || !proposers.every(p => typeof p === "string" && GITHUB_LOGIN.test(p)) ||
      !listed(proposers, actor) || !positive(app.appId) || !positive(app.installationId) ||
      typeof app.slug !== "string" || !/^[a-z0-9-]+$/.test(app.slug) ||
      (app.keyRef === undefined) === (app.keyFile === undefined) ||
      (app.keyRef !== undefined ? typeof app.keyRef !== "string" || !/^[A-Za-z0-9_-]+$/.test(app.keyRef) :
        typeof app.keyFile !== "string" || !/^\/etc\/software-factory\/(?!.*\.\.)[a-zA-Z0-9._/-]+$/.test(app.keyFile))) return;
  const others = [...Object.values(cfg.githubApps ?? {}), ...Object.values(cfg.projectSetup?.creatorApps ?? {}),
    ...Object.values(cfg.policySources ?? {}).map(p => p.app), ...Object.values(cfg.contextSources ?? {}).map(s => s.app),
    ...Object.values(cfg.contextProposals ?? {})];
  if (others.some(a => a.appId === app.appId || a.installationId === app.installationId || a.slug === app.slug ||
      app.keyRef && app.keyRef.toLowerCase() === a.keyRef?.toLowerCase() || app.keyFile && a.keyFile === app.keyFile)) return;
  const member = workspacePrincipal(cfg, actor);
  if (!member?.repositories.some(r => r.repo === repo && r.projects.includes(project) && r.answer)) return;
  const generation = projectGenerations(cfg, member.revision).get(project);
  if (!generation) return;
  const policy = fingerprint(["feature-review/v1", target, member.revision, generation, slot, cfg.repos, cfg.label,
    cfg.securityProfiles, cfg.enforcePolicies, cfg.agentExecution?.deployment, cfg.infisical]);
  return { repoId, policy, generation };
}

export function featureEnabled(cfg: Config, target: FeatureTarget) {
  try { return !!grant(cfg, target); } catch { return false; }
}

export async function featureSnapshot(cfg: Config, target: FeatureTarget, adapter?: FeatureRepository) {
  const allowed = grant(cfg, target);
  if (!allowed || !adapter?.recording && cfg.agentExecution?.deployment === "test") return;
  const view = await (adapter ?? githubFeatureRepository()).read(cfg, target);
  if (view?.repo === target.repo && view.repoId === allowed.repoId && sha(view.head) &&
      validWatchBranch(view.branch) && !view.branch.startsWith("sf-spec-") &&
      grant(currentConfig(cfg), target)?.policy === allowed.policy) return view;
}

// A marker helps the runner find a queue. The independently witnessed
// version, never a marker or mutable status file, decides what can run.
const markers = (cfg: Config) => join(cfg.dataDir, "feature-reviews");
const queueKey = (repoId: string, path: string) => fingerprint(["feature-review/v1", repoId, featurePath.exec(path)![1]]);
function journal(cfg: Config, key: string, secret: string) {
  if (!hash(key) || secret.length < 32) throw Error("Invalid feature journal");
  const store = sessionStore<{ job: ReviewJob; signature: string }>(cfg, key);
  const sign = (job: ReviewJob) => watchSignature(secret, "feature-review", [key, job]);
  const state = store.read();
  if (state && !matchesSignature(state.value.signature, sign(state.value.job))) throw Error("Unverified feature journal");
  let version = state?.version ?? 0;
  return {
    job: state?.value.job,
    // Request, proposed commit, PR claim, observed PR, final review.
    capacity: store.slots - version >= 5,
    write(job: ReviewJob) {
      if (!store.append(version, { job, signature: sign(job) }, Date.now())) throw Error("Concurrent review");
      version++;
    },
  };
}
function publicReview(job: ReviewJob): FeatureReview {
  const { id, status, commit, approval, approvedAt, path, head, specDigest, indexDigest, draft, version } = job;
  const url = job.number ? "https://github.com/" + job.target.repo + "/pull/" + job.number : undefined;
  return { id, status, commit, approval, approvedAt, path, head, specDigest, indexDigest, draft, version, url };
}

// Only after a fresh featureSnapshot has rechecked the remote actor.
export function featureReview(cfg: Config, secret: string, target: FeatureTarget, path: string) {
  const allowed = grant(cfg, target);
  if (!allowed || !featurePath.test(path)) return;
  const { job } = journal(cfg, queueKey(allowed.repoId, path), secret);
  if (job?.path === path && job.generation === allowed.generation && job.target.actor === target.actor &&
      job.target.repo === target.repo && job.target.project === target.project) return publicReview(job);
}

function valid(input: FeatureReviewInput) {
  if (typeof input.path !== "string" || !featurePath.test(input.path) || !sha(input.head) || !hash(input.approval) || !positive(input.version) ||
      !positive(input.approvedAt) || input.approvedAt > Date.now() ||
      typeof input.draft !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(input.draft)) return false;
  try {
    for (const text of [input.index, input.spec]) {
      if (typeof text !== "string" || !text.trim() || !text.isWellFormed()) return false;
      const bytes = Buffer.from(text);
      sourceContent({ kind: "file", path: input.path, mode: "100644", bytes });
      scan(bytes);
    }
    return true;
  } catch { return false; }
}

export async function reviewFeature(cfg: Config, secret: string, target: FeatureTarget, input: FeatureReviewInput,
    confirmation?: string, adapter?: FeatureRepository, guard: () => boolean = () => true):
    Promise<{ confirmation: string } | FeatureReview | undefined> {
  if (!valid(input)) return;
  const allowed = grant(cfg, target);
  if (!allowed) return;
  const snapshot = await featureSnapshot(cfg, target, adapter);
  if (!snapshot || snapshot.head !== input.head || !guard() ||
      !Object.hasOwn(snapshot.specs, input.path) && Object.keys(snapshot.specs).length >= featureLimit ||
      grant(currentConfig(cfg), target)?.policy !== allowed.policy) return;
  const key = queueKey(allowed.repoId, input.path);
  const queue = journal(cfg, key, secret), last = queue.job;
  const body = fingerprint([input, allowed, target, snapshot.branch]);
  const proof = (expires: number, prior: string) => watchSignature(secret, "feature-preview", [body, expires, prior]);
  if (confirmation === undefined) {
    if (!queue.capacity || last && pending(last)) return;
    const expires = input.approvedAt + 600_000, prior = last?.id ?? "";
    if (expires <= Date.now()) return;
    return { confirmation: [expires, prior, proof(expires, prior)].join(".") };
  }
  if (!/^\d{13}\.([a-f0-9]{64})?\.[a-f0-9]{64}$/.test(confirmation)) return;
  const [until, prior, signature] = confirmation.split("."), expires = Number(until);
  if (!matchesSignature(signature, proof(expires, prior))) return;
  const id = fingerprint(confirmation);
  if (last?.id === id) return publicReview(last);
  if (!queue.capacity || Date.now() >= expires || prior !== (last?.id ?? "") || last && pending(last)) return;
  const { spec, index, head, path, draft, version, approval, approvedAt } = input;
  const job: ReviewJob = { ...allowed, id, target, head, path, draft, version, approval, approvedAt,
    branch: snapshot.branch, expires, specDigest: digest(spec), indexDigest: digest(index),
    content: { spec, index }, status: "requested" };
  const root = markers(cfg), marker = join(root, key);
  for (const folder of [root, marker]) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) throw Error("Invalid review index");
  }
  syncDirectory(root);
  syncDirectory(cfg.dataDir);
  queue.write(job);
  return publicReview(job);
}

export async function tickFeatureReviews(cfg: Config, secret: string, adapter: FeatureRepository, verify: ReviewGuard) {
  const root = markers(cfg);
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
      cfg.agentExecution?.deployment === "test" && !adapter.recording) return;
  // A failed response or damaged journal in one repository cannot prevent
  // the remaining queues from independently reconciling their observations.
  let failed: unknown;
  for (const key of readdirSync(root).filter(hash)) {
    try { await advance(key); } catch (error) { failed ??= error; }
  }
  if (failed) throw failed;
  async function advance(key: string) {
    const queue = journal(cfg, key, secret);
    let job = queue.job;
    if (!job || !pending(job)) return;
    const reconcile = job.attempted || job.status === "created";
    const live = () => {
      const allowed = grant(currentConfig(cfg), job!.target);
      return allowed?.repoId === job!.repoId && allowed.generation === job!.generation &&
        (reconcile || allowed.policy === job!.policy && Date.now() < job!.expires);
    };
    const save = (update: Partial<ReviewJob>) => {
      const next = { ...job!, ...update };
      if (next.status !== "requested" || next.attempted) delete next.content;
      if (fingerprint(job) !== fingerprint(next)) queue.write(next);
      job = next;
    };
    if (!live()) {
      if (!reconcile) save({ status: "rejected" });
      return;
    }
    if (!reconcile) {
      const snapshot = await featureSnapshot(currentConfig(cfg), job.target, adapter);
      const { approval, approvedAt, draft, version, path, head } = job;
      const input = { ...job.content!, approval, approvedAt, draft, version, path, head };
      if (!snapshot || snapshot.head !== head || snapshot.branch !== job.branch || !valid(input) ||
          !await verify(currentConfig(cfg), secret, job.target, input, snapshot) || !live()) {
        save({ status: "rejected" });
        return;
      }
    }
    const outcome = await adapter.publish(currentConfig(cfg), structuredClone(job), live, save);
    if (!outcome || job.number && job.number !== outcome.number ||
        (outcome.status !== "rejected" || outcome.number !== undefined) && !positive(outcome.number!) ||
        outcome.status === "merged" && !sha(outcome.commit)) return;
    save(outcome);
  }
}

export async function pollFeatureReviews(snapshot: Config) {
  const cfg = currentConfig(snapshot);
  if (!cfg.featureRepositories || !cfg.admin?.workspace?.enabled || cfg.agentExecution?.deployment === "test" ||
      !lstatSync(markers(cfg), { throwIfNoEntry: false })) return;
  const secret = readFileSync(join(cfg.dataDir, "admin", "secret"), "utf8").trim();
  const { verifyFeatureReview } = await import("../admin/workspace-feature-api.ts");
  await tickFeatureReviews(cfg, secret, githubFeatureRepository(), verifyFeatureReview);
}
