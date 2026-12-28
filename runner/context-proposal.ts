// The browser can request one reviewed change to an existing Markdown
// file. Only the host consumes the request. No issue, job or merge route.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scan } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import { checkContextSources, type WatchReader } from "./context-watch.ts";
import { boundWatch, matchesSignature, watchScope, watchSignature } from "./context-watch-access.ts";
import { githubWatchReader } from "./context-watch-github.ts";
import { passageReference, watchedPassage, type PassageRef } from "./context-watch-passage.ts";
import { watchStore } from "./context-watch-store.ts";
import { githubProposals, type Publish } from "./context-proposal-github.ts";
import { proposalStore, type ProposalInput, type ProposalJob, type ProposalStatus } from "./context-proposal-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sourceContent } from "./workbench-source-content.ts";

export type { ProposalInput, ProposalStatus };

export function proposalEnabled(cfg: Config, id: string) {
  // Reuse the strict App schema and isolation checks without coupling the
  // read-only watch to a broken or absent publication configuration.
  try {
    if (!cfg.contextProposals || Object.getPrototypeOf(cfg.contextProposals) !== Object.prototype ||
        !Object.hasOwn(cfg.contextProposals, id) || !cfg.contextSources || !Object.hasOwn(cfg.contextSources, id)) return false;
    const source = cfg.contextSources[id], app = cfg.contextProposals[id];
    checkContextSources(cfg);
    checkContextSources({ ...cfg, contextSources: { [id]: { ...source, app } } });
    const others = [...Object.values(cfg.contextSources).map(s => s.app),
      ...Object.values(cfg.projectSetup?.creatorApps ?? {}), ...Object.values(cfg.githubApps ?? {}),
      ...Object.values(cfg.policySources ?? {}).map(s => s.app)];
    return !others.some(a => a.appId === app.appId || a.installationId === app.installationId || a.slug === app.slug ||
      app.keyRef && a.keyRef?.toLowerCase() === app.keyRef.toLowerCase() || app.keyFile && a.keyFile === app.keyFile) &&
      !Object.values(cfg.contextSources).some(s => s.repoId === source.repoId &&
        s.branches.some(b => b.startsWith("sf-context-"))) &&
      !Object.keys(cfg.paused ?? {}).some(repo => repo.toLowerCase() === source.repo.toLowerCase());
  } catch { return false; }
}

function access(cfg: Config, actor: string, reference: PassageRef, write: boolean) {
  const { id, binding, commit } = reference;
  const scope = watchScope(cfg, id, actor);
  if (!scope?.read || write && (!scope.propose || !proposalEnabled(cfg, id))) return;
  const store = watchStore(cfg, id), state = store.read();
  if (!state || !boundWatch(scope, state) || state.binding !== binding ||
      !["current", "updated"].includes(state.health) ||
      write && (state.paused || store.pending() || state.commit !== commit)) return;
  const { source, revision } = scope;
  const policy = fingerprint(["context-proposal/v1", scope.catalogue, revision, cfg.contextProposals?.[id],
    cfg.repos, cfg.securityProfiles, cfg.enforcePolicies, cfg.agentExecution?.deployment, cfg.infisical]);
  return { source, revision, policy, target: state.target };
}

function status(job: ProposalJob): ProposalStatus {
  const { id, at, status, repo, number } = job;
  return { id, at, status, ...(number && { url: "https://github.com/" + repo + "/pull/" + number }) };
}

export async function proposalStatus(cfg: Config, reader: WatchReader, secret: string, actor: string, reference: PassageRef) {
  if (!reference?.seal || !matchesSignature(reference.seal, passageReference(secret, reference, reference.digest).seal)) return;
  const allowed = access(cfg, actor, reference, false);
  if (!allowed) return;
  const job = proposalStore(cfg, secret).latest(actor, reference);
  if (!job) return;
  const grant = await reader.permission(allowed.source, actor);
  if ((grant === "read" || grant === "write") &&
      access(currentConfig(cfg), actor, reference, false)?.policy === allowed.policy) return status(job);
}

function valid(input: ProposalInput) {
  const { text, reason, impact, reference } = input;
  if (!reference?.seal || reference.start !== undefined || reference.end !== undefined ||
      typeof text !== "string" || !text.trim() || !text.isWellFormed() ||
      typeof reason !== "string" || !reason.trim() || reason.length > 1000 || !reason.isWellFormed() ||
      typeof impact !== "string" || !/^[a-f0-9]{64}$/.test(impact)) return false;
  try {
    for (const part of [text, reason]) {
      const bytes = Buffer.from(part);
      sourceContent({ kind: "file", path: reference.path, mode: "100644", bytes });
      scan(bytes);
    }
    return true;
  } catch { return false; }
}

// Bind the exact edit, reason, impact preview, source, caller, destination
// and prior receipt. Two tabs cannot replay an older comparison.
export async function reviewProposal(cfg: Config, reader: WatchReader, secret: string, actor: string,
    input: ProposalInput, confirmation?: string,
    guard: () => boolean = () => true): Promise<{ confirmation: string } | ProposalStatus | undefined> {
  if (!valid(input)) return;
  const { text, reason, reference, impact } = input;
  const live = access(cfg, actor, reference, true);
  if (!live) return;
  const { source, target, policy, revision } = live;
  const store = proposalStore(cfg, secret), last = store.latest(actor, reference);
  const digest = fingerprint([actor, input, policy]);
  const document = await watchedPassage(cfg, reader, secret, actor, reference);
  if (!document || document.text === text) return;
  const head = await reader.observe(source, target);
  if (head.status !== "ok" || head.commit !== reference.commit || await reader.permission(source, actor) !== "write" ||
      access(currentConfig(cfg), actor, reference, true)?.policy !== policy || !guard()) return;
  const approval = (expires: number, prior: string) => watchSignature(secret, "proposal-review", [digest, prior, expires]);
  if (confirmation === undefined) {
    if (last?.status === "requested" || last?.status === "created") return;
    const expires = Date.now() + 600_000, prior = last?.id ?? "";
    return { confirmation: [expires, prior, approval(expires, prior)].join(".") };
  }
  if (typeof confirmation !== "string" || !/^\d{13}\.([a-f0-9]{64})?\.[a-f0-9]{64}$/.test(confirmation)) return;
  const [until, previous, proof] = confirmation.split("."), expires = Number(until);
  if (!matchesSignature(proof, approval(expires, previous))) return;
  const id = fingerprint(confirmation), at = Date.now();
  if (last?.id === id) return status(last);
  if (expires <= at) return;
  const job = store.enqueue({ id, actor, revision, policy, reference: document.reference, impact, digest, expires,
    repo: source.repo, repoId: source.repoId, target, submitted: at, at, status: "requested",
    payload: { text, reason } }, previous || undefined);
  if (job) return status(job);
}

export async function tickProposals(cfg: Config, reader: WatchReader, secret: string, publish: Publish, now?: number) {
  const store = proposalStore(cfg, secret), clock = () => now ?? Date.now();
  const pending = store.pending().filter(j => !j.checked || j.checked + (j.status === "created" ? 300_000 : 30_000) <= clock());
  for (let job of pending) {
    const { reference, actor } = job;
    const save = (change: Partial<ProposalJob>) => { job = store.checkpoint(job, change); };
    const reconcile = !!job.attempted || job.status === "created";
    // Reconciliation can inspect a PR after the canonical branch moved.
    // It can never dispatch another write or advance the watch.
    function live() {
      const fresh = currentConfig(cfg), scope = access(fresh, actor, reference, !reconcile);
      if (!scope || !proposalEnabled(fresh, reference.id) ||
          !reconcile && (scope.policy !== job.policy || clock() >= job.expires)) return;
      return scope;
    }
    async function authorised() {
      const scope = live();
      if (!scope) return false;
      if (!reconcile) {
        const head = await reader.observe(scope.source, scope.target);
        if (head.status === "failed") throw Error("Unavailable");
        if (head.status !== "ok" || head.commit !== reference.commit) return false;
      }
      const grant = await reader.permission(scope.source, actor);
      if (grant === "failed") throw Error("Unavailable");
      return (grant === "write" || reconcile && grant === "read") && !!live();
    }
    try {
      if (!await authorised()) {
        if (!reconcile) save({ status: "rejected", at: clock() });
        continue;
      }
      const outcome = await publish(structuredClone(job), () => !!live(), save);
      if (!outcome || (outcome.status !== "rejected" || outcome.number !== undefined) &&
          (!Number.isSafeInteger(outcome.number) || outcome.number! <= 0) ||
          job.number && job.number !== outcome.number) throw Error("Unconfirmed");
      save({ status: outcome.status, number: outcome.number, checked: clock(),
        at: outcome.status === job.status ? job.at : clock() });
    } catch {
      // Preserve the exact branch and intent across an interrupted reply.
      // A concurrent winner's receipt must not be overwritten.
      try { save({ checked: clock() }); } catch { /* Re-read next tick. */ }
    }
  }
}

export async function pollContextProposals(snapshot: Config) {
  const cfg = currentConfig(snapshot);
  if (!cfg.contextProposals || !cfg.admin?.workspace?.enabled || cfg.agentExecution?.deployment === "test" ||
      !lstatSync(join(cfg.dataDir, "context-proposals"), { throwIfNoEntry: false })) return;
  const secret = readFileSync(join(cfg.dataDir, "admin", "secret"), "utf8").trim();
  await tickProposals(cfg, githubWatchReader(cfg), secret, githubProposals(cfg, secret));
}
