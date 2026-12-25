// Destination coordinator. Keep the ticket outside the live tree so even a failed trial cannot create a job.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { requireValid, type OpenKeys } from "./archive-envelope.ts";
import { directory, regular } from "./archive-files.ts";
import { hash, type Storage } from "./backup-storage.ts";
import { loadConfig, type Config } from "./config.ts";
import { clean, rollbackFactory } from "./factory-publish.ts";
import { factoryHost } from "./factory-reconcile.ts";
import { restoreFactory } from "./factory-restore.ts";
import { configure, confirm, loadSecrets } from "./migration-config.ts";
import { checkBackupKeys, startDestination, verifyFence } from "./migration-host.ts";
import { discover, finalSelection, getHandover, migrationPlan, mirror, pinnedSource } from "./migration-transfer.ts";
import { atomic } from "./sessions.ts";
import { configureGitHub } from "./shell.ts";

export const destinationHost = {
  root: "/var/lib/software-factory-migration",
  load: loadConfig, configure, confirm, mirror,
  preflight(cfg: Config) { loadSecrets(); checkBackupKeys(cfg); },
  factory: { ...factoryHost, stopped: (cfg: Config) => verifyFence(cfg) },
  start: (cfg: Config) => startDestination(cfg),
  show: (summary: object) => console.error(JSON.stringify(summary, null, 2)),
};
type Host = typeof destinationHost;
type Journal = {
  phase: "prepared" | "publishing" | "installed" | "starting" | "running" | "retired";
  ticket: string; config: string; policy: string; verifier: string; checkpoint: number; review?: string;
};

const digest = (value: unknown) => hash(JSON.stringify(value));
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const unsafe = "Startup may have occurred. Keep the source fenced. Stop both factories and reconcile new work before switching back.";

function journal(host: Host) {
  if (!present(host.root)) mkdirSync(host.root, { mode: 0o700 });
  const details = lstatSync(directory(host.root));
  requireValid(process.platform === "win32" || (!(details.mode & 0o077) && details.uid === process.getuid!()),
    "Use a private migration directory");
  // An interrupted run (Ctrl+C, lost connection) leaves its decrypted trial behind. The wrapper admits one run at a time.
  for (const name of readdirSync(host.root)) if (/^(?:trial|final)-\w+$/.test(name)) rmSync(join(host.root, name), { recursive: true, force: true });
  const file = join(host.root, "journal.json");
  const read = (): Journal => JSON.parse(regular(file, 4096, true).data.toString());
  return { exists: present(file), read, save: (entry: Journal) => atomic(file, JSON.stringify(entry, null, 2) + "\n") };
}

export async function emptyDestination(cfg: Config, host = destinationHost) {
  await host.factory.stopped(cfg);
  requireValid(!present(join(directory(cfg.dataDir), ".activation")), "Inspect the interrupted activation before preparing again");
  clean(cfg);
}

function ready(report: Awaited<ReturnType<typeof restoreFactory>>) {
  requireValid(report.review, "Missing destination settings: " + report.required.join(", "));
  return { checkpoint: report.checkpoint, sourceRelease: report.release, changesFromArchive: report.changes,
    sessions: report.sessions.length, eligiblePauses: report.sessions.filter(s => s.eligible).length,
    unusablePauses: report.sessions.filter(s => s.unusable).map(s => ({ repo: s.repo, issue: s.issue, reason: s.unusable })),
    metadataOnly: report.sessions.filter(s => s.kind === "metadata").length };
}

export async function prepare(cfg: Config, storage: Storage, keys: OpenKeys, host = destinationHost) {
  await emptyDestination(cfg, host);
  const state = journal(host);
  if (state.exists) {
    const prior = state.read();
    requireValid(["prepared", "retired"].includes(prior.phase), "Check the previous migration before preparing another");
    state.save({ ...prior, phase: "retired" });
  }
  const selection = await discover(storage, keys);
  host.show({ latestVerifiedCheckpoint: new Date(selection.factory.created).toISOString(),
    unverifiedObjectsSkipped: selection.unreadable, candidateSessions: selection.sessions.length });
  cfg = await host.configure(cfg, selection.factory.saved);
  await emptyDestination(cfg, host);
  host.preflight(cfg);
  configureGitHub(cfg);
  await host.factory.authorize(cfg);
  const root = mkdtempSync(join(host.root, "trial-"));
  try {
    const plan = await migrationPlan(cfg, "rehearsal", selection, root, host.mirror);
    const report = await restoreFactory(cfg, plan, keys, pinnedSource(storage, selection),
      { staging: join(root, "stage"), move: true }, host.factory);
    host.show({ trial: ready(report), excluded: selection.sessions.length - plan.sessions.length });
    await emptyDestination(cfg, host);
    requireValid(digest(host.load()) === digest(cfg), "Configuration changed during preparation");
    const ticket = randomUUID();
    state.save({ phase: "prepared", ticket, config: digest(cfg), policy: digest(selection.factory.saved),
      checkpoint: selection.factory.created, verifier: hash(keys.verifier) });
    return ticket;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function activate(cfg: Config, connect: (cfg: Config) => Promise<Storage>, keys: OpenKeys, start: boolean, host = destinationHost) {
  const state = journal(host);
  requireValid(state.exists, "Run factory-migrate prepare first");
  const saved = state.read();
  requireValid(saved.phase === "prepared", "No unused preparation. Check the migration journal");
  requireValid(saved.config === digest(cfg) && saved.verifier === hash(keys.verifier), "Destination settings or trust changed. Prepare again");
  await emptyDestination(cfg, host);
  host.preflight(cfg);
  const storage = await connect(cfg); // Only after the local endpoints match the reviewed destination.
  const { manifest, source } = await getHandover(cfg, storage, keys, saved.ticket);
  const selection = await finalSelection(manifest, source, keys);
  requireValid(selection.factory.created >= saved.checkpoint && digest(selection.factory.saved) === saved.policy,
    "Source policy changed or checkpoint is stale. Prepare a new handover");
  const root = mkdtempSync(join(host.root, "final-"));
  try {
    const plan = await migrationPlan(cfg, manifest.previousHost, selection, root, host.mirror);
    // Allow staging a retry-only pause. The callback below must explicitly accept the actual outcomes before publication.
    for (const item of plan.sessions) item.retryOnly = true;
    const preview = await restoreFactory(cfg, plan, keys, source, { dryRun: true, move: true }, host.factory);
    const summary = ready(preview);
    const chosen = new Set(plan.sessions.map(s => s.sessionId));
    const excluded = selection.sessions.filter(s => !chosen.has(s.sessionId)).map(s => ({ repo: s.repo, issue: s.issue }));
    const mode = { activate: preview.review, fenced: manifest.previousHost, networkReady: true, move: true as const };
    const installed: Journal = { ...saved, review: preview.review, phase: "installed" };
    await restoreFactory(cfg, plan, keys, source, mode, host.factory, async ({ issues, pauses }) => {
      host.show({ source: manifest.previousHost, admin: cfg.admin?.domain, preview: cfg.preview?.domain,
        final: summary, excluded, issues,
        manualPauses: pauses.map(({ repo, issue, canResume, resumeBlocked }) => ({ repo, issue, canResume, resumeBlocked })) });
      const action = start ? "import and start services" : "import with services disabled";
      requireValid(await host.confirm("Source still fenced, DNS, HTTPS and OAuth ready? Accept the holds and any retry-only pauses, then " +
        action + "?"), "Cutover declined. Keep the source fenced until retry or rollback");
      const fresh = await getHandover(cfg, storage, keys, saved.ticket);
      requireValid(digest(fresh.manifest) === digest(manifest), "Handover changed during confirmation");
      requireValid(saved.config === digest(host.load()), "Destination settings changed. Prepare again");
      host.preflight(cfg);
      state.save({ ...installed, phase: "publishing" });
    }).catch(error => {
      // Publication moves the receipt last. Never advertise a retry if publication was partial.
      if (!present(join(cfg.dataDir, "factory-restore.json")) && !present(join(cfg.dataDir, ".activation"))) state.save(saved);
      throw error;
    });
    state.save(installed);
    if (!start) return;
    requireValid(saved.config === digest(host.load()), "Destination settings changed after import. Roll back before startup");
    state.save({ ...installed, phase: "starting" });
    await host.start(cfg);
    state.save({ ...installed, phase: "running" });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function rollback(cfg: Config, host = destinationHost) {
  const state = journal(host);
  requireValid(state.exists, "No migration to roll back");
  const entry = state.read();
  requireValid(["prepared", "publishing", "installed"].includes(entry.phase), unsafe);
  requireValid(entry.config === digest(cfg), "Restore the reviewed destination configuration before rollback");
  let directory: string | undefined;
  if (entry.phase === "prepared" || !present(join(cfg.dataDir, "factory-restore.json"))) {
    await emptyDestination(cfg, host);
  } else {
    directory = (await rollbackFactory(cfg, entry.review!, cfg.dataDir + ".rollback-" + randomUUID(), host.factory.stopped)).directory;
  }
  state.save({ ...entry, phase: "retired" });
  return { directory, ticketRetired: true };
}
