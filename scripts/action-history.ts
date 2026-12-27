// Service-account diagnostics only. Never accept a cutoff, actor, filter,
// arbitrary record path, replacement checkpoint or caller-supplied outcome.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, type Config } from "../runner/config.ts";
import { initializeHistory, historyStatus, pruneHistory } from "../runner/action-history.ts";
import { loadRun, viewRun } from "../runner/execution-scope.ts";

export function operatorStatus(cfg: Config, reference: string) {
  if (!/^[0-9a-f]{16}-[0-9a-f]{12}$/.test(reference)) throw Error("Invalid reference");
  const names = readdirSync(join(cfg.dataDir, "execution-runs"))
    .filter(name => /^live-[0-9a-f]{64}$/.test(name) && name.slice(5, 17) === reference.slice(17));
  if (names.length !== 1) throw Error("Unknown reference");
  const run = loadRun(cfg, names[0].slice(5));
  if (!run) throw Error("Unknown reference");
  const view = viewRun(cfg, run);
  if (view.correlation !== reference) throw Error("Unknown reference");
  const { status, at, reason, last, stopRequested } = view;
  return { status, at, reason, last, stopRequested };
}

if (import.meta.main) {
  try {
    const [command, ref, ...rest] = process.argv.slice(2);
    if (!["init", "verify", "prune"].includes(command) || rest.length || ref !== undefined && command !== "verify")
      throw Error("Usage");
    const cfg = loadConfig();
    if (command === "init") initializeHistory(cfg);
    if (command === "prune") pruneHistory(cfg);
    const history = historyStatus(cfg);
    const execution = ref === undefined ? undefined : operatorStatus(cfg, ref);
    console.log(JSON.stringify({ history, execution }));
    if (["damaged", "unavailable"].includes(history.status) || history.pending) process.exitCode = 1;
  } catch {
    console.error("Protected history unavailable. Check the installation and use init, verify [reference] or prune.");
    process.exitCode = 1;
  }
}
