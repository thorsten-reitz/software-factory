// Host only. Both the scheduler and the backup worker respect .activation, including after a crash.
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { stoppedFactory } from "./activation-runtime.ts";
import { Refusal, requireValid } from "./archive-envelope.ts";
import { directory, regular } from "./archive-files.ts";
import type { Config } from "./config.ts";

const receipt = "factory-restore.json";
const allowed = ["runs", "sessions", "state", "events.jsonl", "metrics.jsonl"];
// setup.sh creates jobs/. Commands that only read, such as factory-backup status and factory-sessions list, create the others.
const mayBeEmpty = ["jobs", "archives", "sessions"];
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const empty = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && !readdirSync(path).length;
const lock = (cfg: Config) => join(directory(cfg.dataDir), ".activation");

export function clean(cfg: Config, imported: string[] = []) {
  for (const name of readdirSync(cfg.dataDir)) {
    if (name === ".activation" || imported.includes(name)) continue;
    if (mayBeEmpty.includes(name) && empty(join(cfg.dataDir, name))) continue;
    if (name === "release.json") { regular(join(cfg.dataDir, name), 1024 * 1024); continue; } // setup.sh
    throw new Refusal("Use a clean data directory before activation or roll back before starting services");
  }
}

// Only move complete top-level entries, on this filesystem. Never delete the destination on a failed rollback.
function move(from: string, to: string, names: string[]) {
  const moved: string[] = [];
  try {
    for (const name of names) {
      if (mayBeEmpty.includes(name) && empty(join(to, name))) rmdirSync(join(to, name));
      requireValid(!present(join(to, name)), "Recovery target already exists");
      renameSync(join(from, name), join(to, name));
      moved.push(name);
    }
  } catch (error) {
    for (const name of moved.reverse()) {
      if (present(join(from, name))) throw new Refusal("Incomplete rollback. Keep the factory stopped");
      renameSync(join(to, name), join(from, name));
    }
    throw error;
  }
}

export async function publishFactory<T>(cfg: Config, review: string, stopped: typeof stoppedFactory,
  build: (dataDir: string) => Promise<T>) {
  cfg = { ...cfg, dataDir: realpathSync.native(cfg.dataDir) };
  const scratch = lock(cfg);
  await stopped(cfg);
  mkdirSync(scratch, { mode: 0o700 });
  const data = join(scratch, "data");
  let safe = true;
  try {
    clean(cfg);
    mkdirSync(data, { mode: 0o700 });
    const result = await build(data);
    const names = readdirSync(data);
    requireValid(names.every(name => allowed.includes(name)), "Unexpected live recovery file");
    writeFileSync(join(data, receipt), JSON.stringify({ review, names, at: new Date().toISOString() }) + "\n",
      { flag: "wx", mode: 0o600, flush: true });
    await stopped(cfg);
    clean(cfg);
    safe = false;
    try { move(data, cfg.dataDir, [...names, receipt]); }
    catch (e) { safe = names.every(n => present(join(data, n))); throw e; }
    safe = true;
    return result;
  } finally { if (safe) rmSync(scratch, { recursive: true, force: true }); }
}

export async function rollbackFactory(cfg: Config, review: string, target: string, stopped = stoppedFactory) {
  const root = realpathSync.native(cfg.dataDir);
  cfg = { ...cfg, dataDir: root };
  const scratch = lock(cfg);
  const dest = resolve(target);
  requireValid(realpathSync.native(dirname(dest)) === dirname(root) && !present(join(dirname(root), basename(dest))),
    "Choose a new sibling directory for rollback");
  await stopped(cfg);
  mkdirSync(scratch, { mode: 0o700 });
  let safe = true;
  try {
    const record = JSON.parse(regular(join(root, receipt), 4096).data.toString());
    requireValid(/^[a-f0-9]{64}$/.test(review) && record.review === review && Array.isArray(record.names) &&
      record.names.every((name: string) => allowed.includes(name)) && new Set(record.names).size === record.names.length,
      "Wrong restore receipt");
    const names = [...record.names, receipt];
    clean(cfg, names);
    await stopped(cfg);
    clean(cfg, names);
    mkdirSync(dest, { mode: 0o700 });
    safe = false;
    try { move(root, dest, names); }
    catch (e) {
      if (!readdirSync(dest).length) { rmdirSync(dest); safe = true; }
      throw e;
    }
    safe = true;
    return { rolledBack: true, directory: dest };
  } finally { if (safe) rmdirSync(scratch); }
}
