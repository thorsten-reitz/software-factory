// Private queue. Only the transient work record contains proposed text.
// Preserve a signed, content-free receipt after the PR has been found.
import { lstatSync, mkdirSync, readdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { matchesSignature, watchSignature } from "./context-watch-access.ts";
import type { PassageRef } from "./context-watch-passage.ts";
import type { WatchTarget } from "./context-watch.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { atomic } from "./sessions.ts";

export type ProposalInput = { reference: PassageRef; text: string; reason: string; impact: string };
export type ProposalStatus = { id: string; status: "requested" | "created" | "rejected" | "merged"; at: number; url?: string };
export type ProposalJob = {
  id: string; actor: string; revision: string; policy: string; reference: PassageRef; impact: string;
  repo: string; repoId: number; target: WatchTarget; digest: string; expires: number; submitted: number;
  payload?: { text: string; reason: string };
  status: ProposalStatus["status"]; at: number; checked?: number;
  commit?: string; attempted?: boolean; number?: number;
};
const proposalSlot = (actor: string, ref: PassageRef) => fingerprint([actor.toLowerCase(), ref.binding, ref.path]);
const terminal = (job: ProposalJob) => job.status === "merged" || job.status === "rejected";

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Proposal unavailable");
}

export function proposalStore(cfg: Config, secret: string) {
  check(secret.length >= 32);
  const root = join(cfg.dataDir, "context-proposals");
  function directory() {
    const st = lstatSync(root, { throwIfNoEntry: false });
    if (!st) return false;
    check(st.isDirectory() && (process.platform === "win32" || st.uid === process.getuid!() && !(st.mode & 0o077)));
    return true;
  }
  function locked<T>(fn: () => T) {
    check(!lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }));
    if (!directory()) {
      mkdirSync(root, { mode: 0o700, recursive: true });
      check(directory());
      syncDirectory(cfg.dataDir);
    }
    const lock = join(root, ".writing");
    mkdirSync(lock, { mode: 0o700 });
    try { return fn(); } finally { rmdirSync(lock); }
  }
  const name = (j: ProposalJob) => proposalSlot(j.actor, j.reference) + "-" + j.id + ".json";
  const seal = (j: ProposalJob) => watchSignature(secret, "proposal-record", [name(j), j]);
  const files = () => directory() ? readdirSync(root).filter(n => /^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(n)) : [];
  function read(file: string): ProposalJob {
    const { data, tag } = JSON.parse(regular(join(root, file), 600 * 1024, true).data.toString("utf8"));
    check(name(data) === file && matchesSignature(tag, seal(data)));
    return data;
  }
  function write(job: ProposalJob) {
    const bytes = JSON.stringify({ data: job, tag: seal(job) });
    check(Buffer.byteLength(bytes) <= 600 * 1024);
    atomic(join(root, name(job)), bytes);
    syncDirectory(root);
  }
  function latest(actor: string, reference: PassageRef): ProposalJob | undefined {
    const slot = proposalSlot(actor, reference);
    return files().filter(n => n.startsWith(slot)).map(read).sort((a, b) => b.submitted - a.submitted)[0];
  }
  return {
    latest,
    enqueue: (job: ProposalJob, previous?: string) => locked(() => {
      const prior = latest(job.actor, job.reference);
      if (prior?.id === job.id) return prior;
      if (previous !== prior?.id || prior && !terminal(prior)) return;
      if (prior) job.submitted = job.at = Math.max(prior.submitted + 1, job.submitted);
      write(job);
      return job;
    }),
    pending: () => files().map(read).filter(job => !terminal(job)),
    // Each external step is checkpointed against exactly what this
    // worker read. A second worker cannot also claim PR creation.
    checkpoint: (before: ProposalJob, update: Partial<ProposalJob>) => locked(() => {
      const current = read(name(before));
      check(!terminal(current) && seal(before) === seal(current));
      const next = { ...before, ...update };
      if (next.status !== "requested" || next.attempted) delete next.payload;
      write(next);
      return next;
    }),
  };
}
