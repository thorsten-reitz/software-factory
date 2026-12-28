// Offline, bounded OFF rehearsal. This is a private recovery point, never
// a session export. It has no uploader, activation or scheduler entry point.
import { lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { historyStatus, witnessPath } from "./action-history.ts";
import { sessionKey } from "./agent-limits.ts";
import { validExecution } from "./agent-mandates.ts";
import { openEnvelope, seal, type OpenKeys, type SealKeys } from "./archive-envelope.ts";
import { checkPath, directory, Files, regular, writeBelow, type Entry } from "./archive-files.ts";
import { currentConfig, type Config } from "./config.ts";
import { effectLedger } from "./execution-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { queue } from "./supervised-queue.ts";
import { executionEffects } from "./supervised-reconciliation.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type SupervisedBackupHost = {
  load(): Config;
  registry: string; // Private host catalogue including external binding references.
  // Verify the writer fence, independently recovered credential versions,
  // grants and policy pins. Never take these values from the backup.
  inspect(): { fenced: boolean; credentials: string; grants: string; policy: string } | undefined;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Supervised recovery held");
}
function current(host: SupervisedBackupHost) {
  const cfg = currentConfig(host.load()), { dataDir, ...settings } = cfg;
  const bindings = host.inspect();
  check(isAbsolute(dataDir) && settings.agentExecution && validExecution(settings.agentExecution) &&
    settings.agentExecution.deployment !== "production" && bindings?.fenced === true &&
    [bindings.credentials, bindings.policy, bindings.grants].every(d => typeof d === "string" && /^[a-f0-9]{64}$/.test(d)));
  return { cfg, scope: fingerprint([settings, bindings]) };
}

type Tree = { dirs: string[]; files: Entry[] };
const format = "factory-supervised-recovery/v1";
function privateDirectory(root: string) {
  const stat = lstatSync(root);
  check(isAbsolute(root) && stat.isDirectory() &&
    (process.platform === "win32" || stat.uid === process.getuid!() && !(stat.mode & 0o077)));
}
function tree(root: string, budget: { remaining: number }, staged = false): Tree {
  const dirs: string[] = [], files = new Files();
  files.remaining = budget.remaining;
  function visit(parent: string) {
    for (const name of readdirSync(directory(join(root, parent))).sort()) {
      const path = parent + name, source = join(root, path);
      checkPath(path);
      if (path === ".activation" && staged) {
        check(readdirSync(directory(source)).length === 0);
        continue;
      }
      check(path !== ".activation" && path !== ".action-history-lock" && dirs.length < 50000);
      if (lstatSync(source).isDirectory()) {
        dirs.push(path);
        visit(path + "/");
      } else {
        // No exclusions or partial success. Unsafe links, unexpected secrets
        // and oversized installations must refuse the whole recovery point.
        const { data, executable } = regular(source, files.remaining);
        files.add(path, data, executable);
      }
    }
  }
  privateDirectory(root);
  visit("");
  check(files.entries.length);
  budget.remaining = files.remaining;
  return { dirs, files: files.entries };
}

function point(cfg: Config, registry: string, staged = false) {
  const history = historyStatus(cfg);
  check((history.status === "verified" || history.status === "pruned") && !history.pending && !history.due);
  const revision = activeWorkspace(cfg).revision, { jobs } = queue(cfg);
  const started = jobs.filter(job => job.started && !job.stopped && !job.confirmed);
  for (const job of started) check(sessionStore(cfg, sessionKey(job.execution.session)).read());
  const unsettled = jobs.filter(job => executionEffects(cfg, job.execution).uncertain);
  const ledger = effectLedger(cfg.dataDir), effects = join(cfg.dataDir, "execution-effects");
  const claims = lstatSync(effects, { throwIfNoEntry: false }) ? readdirSync(directory(effects)) : [];
  const unknown = unsettled.length + claims.filter(key => {
    const effect = ledger.read(key);
    check(effect);
    return effect.state === "unknown";
  }).length;
  const budget = new Files();
  return { revision, running: started.length, unknown, history, registry: tree(registry, budget),
    data: tree(cfg.dataDir, budget, staged), witness: tree(witnessPath(cfg), budget) };
}

export function captureSupervisedBackup(host: SupervisedBackupHost, keys: SealKeys) {
  const { cfg, scope } = current(host);
  const snapshot = point(cfg, host.registry);
  const archive = seal({ format, scope, snapshot }, keys);
  const latest = current(host);
  check(latest.scope === scope && latest.cfg.dataDir === cfg.dataDir &&
    fingerprint(point(latest.cfg, host.registry)) === fingerprint(snapshot));
  return { archive, reference: digest(archive), sequence: snapshot.history.sequence };
}

function write(root: string, tree: Tree) {
  mkdirSync(root, { mode: 0o700 });
  for (const dir of tree.dirs) {
    checkPath(dir);
    mkdirSync(join(root, dir), { mode: 0o700 });
  }
  for (const file of tree.files)
    writeBelow(root, file.path, Buffer.from(file.data, "base64"), file.executable);
}

// Supply the latest reviewed reference from separate custody. A self-consistent
// but superseded archive cannot substitute for the independent witness. The
// copy in staging permits offline verification only. Never mount it as live.
export function restoreSupervisedBackup(host: SupervisedBackupHost, archive: Buffer, keys: OpenKeys,
    reference: string, stage: string) {
  const { cfg, scope } = current(host);
  check(digest(archive) === reference);
  const saved = openEnvelope(archive, keys) as { format: string; scope: string; snapshot: ReturnType<typeof point> };
  const { snapshot } = saved;
  check(saved.format === format && saved.scope === scope);
  const witness = fingerprint(snapshot.witness);
  check(fingerprint(tree(witnessPath(cfg), new Files())) === witness);
  // A private, isolated sibling. Never publish, merge or replace host state.
  check(isAbsolute(stage) && resolve(stage) === stage && realpathSync.native(dirname(stage)) === dirname(stage));
  for (const root of [cfg.dataDir, witnessPath(cfg), host.registry]) {
    const path = relative(root, stage);
    check(isAbsolute(path) || path.startsWith(".." + sep));
  }
  const restored = { ...cfg, dataDir: join(stage, "data") };
  const registry = join(stage, "registry"), fence = join(restored.dataDir, ".activation");
  if (!lstatSync(stage, { throwIfNoEntry: false })) {
    mkdirSync(stage, { mode: 0o700 });
    write(restored.dataDir, { ...snapshot.data, dirs: [".activation", ...snapshot.data.dirs] });
    write(witnessPath(restored), snapshot.witness);
    write(registry, snapshot.registry);
  }
  // Repeating the operation checks the exact same bytes. An interrupted or
  // modified stage remains fenced for investigation, never silently repaired.
  privateDirectory(stage);
  check(readdirSync(stage).length === 3);
  directory(fence);
  check(fingerprint(point(restored, registry, true)) === fingerprint(snapshot));
  const latest = current(host);
  check(latest.scope === scope && latest.cfg.dataDir === cfg.dataDir &&
    fingerprint(tree(witnessPath(latest.cfg), new Files())) === witness);
  return { status: "held" as const, sequence: snapshot.history.sequence,
    pruned: snapshot.history.pruned, running: snapshot.running, unknown: snapshot.unknown };
}
