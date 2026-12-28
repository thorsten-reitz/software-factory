// Private, per-actor drafts and durable request receipts. The runner is
// the only writer of execution checkpoints. A restart replays queued work.
import { createHmac } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { projectGenerations } from "../admin/workspace-store.ts";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { matchesSignature } from "./context-watch-access.ts";
import { requireSetup } from "./project-setup-access.ts";
import type { RepositoryCheckpoint } from "./project-setup-repo.ts";
import type { Brief, SetupDraft, SetupStatus } from "./project-setup-types.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { atomic } from "./sessions.ts";

export type SetupJob = SetupStatus & {
  revision: string; draft: SetupDraft; approval: string; review: string; settings: string;
  inspected: { repo: string; id: number; files: string[]; revision: string }[];
  policy: string | null; register: string[]; registering?: string; checkpoint?: RepositoryCheckpoint;
  active?: string; generation?: string;
};
export const signSetup = (key: string, domain: string, value: unknown) =>
  createHmac("sha256", key).update("project-setup/v1/" + domain + "/" + fingerprint(value)).digest("hex");

export function setupStore(cfg: Config, key: string) {
  const root = join(cfg.dataDir, "project-setup");
  function directory() {
    const s = lstatSync(root, { throwIfNoEntry: false });
    if (!s) return false;
    requireSetup(s.isDirectory() && (process.platform === "win32" || s.uid === process.getuid!() && !(s.mode & 0o077)), "unavailable");
    return true;
  }
  function read<T>(name: string): T | undefined {
    const path = join(root, name);
    if (!directory() || !lstatSync(path, { throwIfNoEntry: false })) return;
    const { data, tag } = JSON.parse(regular(path, 128 * 1024, true).data.toString("utf8"));
    requireSetup(matchesSignature(tag, signSetup(key, name, data)), "unavailable");
    return data;
  }
  function write(name: string, data: unknown) {
    const bytes = JSON.stringify({ data, tag: signSetup(key, name, data) });
    requireSetup(Buffer.byteLength(bytes) <= 128 * 1024);
    atomic(join(root, name), bytes);
    syncDirectory(root);
  }
  function locked<T>(fn: () => T) {
    requireSetup(!lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }), "unavailable");
    if (!directory()) {
      mkdirSync(root, { mode: 0o700, recursive: true });
      requireSetup(directory());
      syncDirectory(cfg.dataDir);
    }
    const lock = join(root, ".writing");
    mkdirSync(lock, { mode: 0o700 });
    try { return fn(); } finally { rmdirSync(lock); }
  }
  const file = (id: string) => {
    requireSetup(typeof id === "string" && /^[a-f0-9]{64}$/.test(id));
    return id + ".request";
  };
  const job = (id: string) => read<SetupJob>(file(id));
  const jobs = () => directory() ? readdirSync(root).filter(n => /^[a-f0-9]{64}\.request$/.test(n))
    .map(n => read<SetupJob>(n)!).sort((a, b) => a.at.localeCompare(b.at)) : [];
  const draftFile = (actor: string, id: string) => fingerprint([actor.toLowerCase(), id]) + ".draft";
  return {
    jobs, job,
    draft: (actor: string, id: string) => read<SetupDraft>(draftFile(actor, id)),
    save: (actor: string, draft: SetupDraft) => locked(() => write(draftFile(actor, draft.id), draft)),
    enqueue: (request: SetupJob) => locked(() => {
      const existing = job(request.id);
      if (existing) return existing;
      requireSetup(!jobs().some(j => j.target === request.target && j.state === "queued"), "stale");
      write(file(request.id), request);
      return request;
    }),
    retry: (actor: string, id: string) => locked(() => {
      const row = job(id);
      requireSetup(row?.actor === actor && row.state === "attention" && row.retry, "denied");
      requireSetup(!jobs().some(j => j.target === row.target && j.state === "queued"), "stale");
      const next: SetupJob = { ...row, state: "queued", retry: false, reason: undefined };
      write(file(id), next);
      return next;
    }),
    checkpoint: (request: SetupJob) => locked(() => {
      requireSetup(job(request.id)?.state === "queued", "stale");
      write(file(request.id), request);
    }),
  };
}

export function statusOf(job: SetupJob): SetupStatus {
  const { id, actor, at, target, steps, state, reason, retry, pullRequest } = job;
  return { id, actor, at, target, steps, state, reason, retry, pullRequest };
}

// A reused project identifier is a different project. Never show the
// previous generation's briefing, pull requests or private source pins.
export function setupProject(cfg: Config, jobs: SetupJob[], revision: string, id: string) {
  const generation = projectGenerations(cfg, revision).get(id);
  const records = jobs.filter(row => generation && row.target === id && row.generation === generation);
  const first = records.find(row => row.draft.brief);
  return { owner: first?.draft.owner ?? "", brief: first?.draft.brief as Brief | undefined,
    settings: records.flatMap(row => row.inspected.map(({ repo, files, revision }) =>
      ({ repo, files, revision, delivery: row.draft.delivery }))),
    files: records.flatMap(row => row.pullRequest && row.draft.create ?
      [{ repo: row.draft.create, pullRequest: row.pullRequest }] : []) };
}
