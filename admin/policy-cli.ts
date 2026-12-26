// Local maintainer command only. No HTTP route, token, file path, branch or
// credential can be supplied as an argument.
import { loadConfig, type Config } from "../runner/config.ts";
import { adoption } from "../runner/security-adoption.ts";
import { refreshSource } from "../runner/security-cache.ts";
import { inspectStaging } from "../runner/security-local.ts";
import { githubReleases } from "../runner/security-release.ts";
import { activeWorkspace } from "./workspace-store.ts";

export async function policyCommand(args: string[], load = () => loadConfig(), uid = process.getuid?.(),
                                    connect = githubReleases) {
  if (uid !== 0) throw new Error("Host maintainer required");
  const [command, name, commit] = args;
  if (!((["impact", "history", "rechecks"].includes(command) && args.length === 2 && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(name)) ||
      (command === "replay" && args.length === 2 && /^[0-9a-f-]{36}$/.test(name)) ||
      (command === "reconcile" && args.length === 1) || (command === "refresh" && args.length === 1) || (command === "list" && args.length === 2) ||
      (command === "inspect" && args.length === 3 && /^[0-9a-f]{40}$/.test(commit))))
    throw new Error("Invalid policy command");
  try {
    const cfg: Config = load();
    const host = adoption(load);
    if (command === "reconcile") return host.apply();
    if (command === "history") return host.history(name);
    if (command === "rechecks") return host.rechecks(name);
    if (command === "replay") return host.replay(name);
    if (command === "impact") return host.impact(name);
    const sources = cfg.policySources ?? {};
    if (command !== "refresh") {
      if (!Object.hasOwn(sources, name)) throw new Error();
      return inspectStaging(cfg, name, Date.now(), commit);
    }
    let staged = 0, pending = 0, failed = 0;
    for (const [id, source] of Object.entries(sources)) {
      try {
        const reader = await connect(cfg, source);
        const change = await refreshSource(cfg, id, reader, () => activeWorkspace(cfg));
        staged += change.staged;
        pending += change.pending;
      } catch { failed++; }
    }
    return { staged, pending, failed };
  } catch {
    throw new Error("Policy data unavailable");
  }
}

if (import.meta.main) {
  try {
    const result = await policyCommand(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if ("failed" in result && result.failed) process.exitCode = 1;
  } catch {
    console.error("Policy operation refused or unavailable");
    process.exitCode = 1;
  }
}
