import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../runner/config.ts";
import { readKeys, writeKeys } from "../runner/archive-cli.ts";
import { seal, requireValid } from "../runner/archive-envelope.ts";
import { regular } from "../runner/archive-files.ts";
import { hash, objectName, remote } from "../runner/backup-storage.ts";
import { backupPass, backupStatus, pingHeartbeat, releaseHold } from "../runner/backup-worker.ts";

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "drill" && args.length === 1) {
    // This must work before provisioning a new host, without any real config or secrets.
    const { drill } = await import("./factory-drill.ts");
    console.log(JSON.stringify(await drill(args[0]), null, 2));
    return;
  }
  const cfg = loadConfig();
  if (command === "inventory" && !args.length) {
    const { inventory } = await import("../runner/factory-restore.ts");
    for await (const item of inventory(await remote(cfg), readKeys())) {
      console.log(JSON.stringify(item));
      if (item.error) process.exitCode = 1;
    }
    return;
  }
  if (command === "rollback" && args.length === 2) {
    const { rollbackFactory } = await import("../runner/factory-publish.ts");
    console.log(JSON.stringify(await rollbackFactory(cfg, args[0], args[1])));
    return;
  }
  if (command === "restore") {
    const mode = args[1] === "--dry-run" && args.length === 2 ? { dryRun: true as const } :
      args[1] === "--staging" && args.length === 3 && args[2] ? { staging: args[2] } :
      args[1] === "--activate" && args.length === 6 && args[3] === "--fenced" && args[5] === "--network-ready" ?
        { activate: args[2], fenced: args[4], networkReady: true } : null;
    requireValid(mode, "Usage: factory-backup restore PLAN (--dry-run | --staging NEW_DIR | --activate REVIEW --fenced OLD_HOST --network-ready)");
    const { restoreFactory } = await import("../runner/factory-restore.ts");
    const plan = JSON.parse(regular(args[0], 1024 * 1024).data.toString());
    const result = await restoreFactory(cfg, plan, readKeys(), await remote(cfg), mode);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "status" || command === "run") {
    requireValid(!args.length || command === "run" && args.length === 1 && args[0] === "--checkpoint", "Invalid backup options");
    if (!cfg.backup?.enabled) { console.log("Backup disabled"); return; }
    let result;
    try {
      const runner = join(cfg.dataDir, "runner.json");
      const version = command === "run" && existsSync(runner) ?
        JSON.parse(regular(runner, 1_000_000).data.toString()).version : null;
      result = command === "status" ? backupStatus(cfg) : await backupPass(cfg, {
        checkpoint: args[0] === "--checkpoint", release: typeof version === "string" ? version : "unknown", keys: writeKeys(), connect: () => remote(cfg),
      });
    } catch (e) {
      if (command === "run") await pingHeartbeat(cfg.backup.heartbeatUrl, false);
      throw e;
    }
    if (command === "run") await pingHeartbeat(cfg.backup.heartbeatUrl, result.alerts.length === 0);
    console.log(JSON.stringify(result, null, 2));
    if (result.alerts.length) process.exitCode = 1;
  } else if (command === "release" && args.length === 1) {
    const backups = cfg.backup?.enabled === true;
    // Its refusals are operator guidance and contain no secrets
    try { console.log(JSON.stringify(await releaseHold(cfg, args[0], backups ? { connect: () => remote(cfg) } : {}), null, 2)); }
    catch (e) { console.error(e instanceof Error ? e.message : "Release failed"); process.exitCode = 1; }
  } else if (command === "list") {
    for (const key of await (await remote(cfg)).list()) console.log(key);
  } else if (command === "download" && args.length === 2) {
    const data = await (await remote(cfg)).get(args[0]);
    requireValid(data, "Missing object");
    writeFileSync(args[1], data, { flag: "wx", mode: 0o600, flush: true });
  } else if (command === "smoke") {
    const client = await remote(cfg), key = objectName(false);
    const data = seal({ probe: "factory-backup" }, writeKeys());
    console.log("Probe", key);
    await client.put(key, data);
    const readback = await client.get(key);
    requireValid(readback && hash(readback) === hash(data) && (await client.list()).includes(key), "Probe failed");
    await client.remove(key);
    requireValid(await client.get(key) === null, "Probe still present");
    console.log("Verified upload, listing, readback and removal");
  } else {
    console.error("Usage: factory-backup status | run [--checkpoint] | release SESSION_ID | list | download KEY NEW_FILE | smoke | " +
      "inventory | restore PLAN (--dry-run | --staging NEW_DIR | --activate REVIEW --fenced OLD_HOST --network-ready) | rollback REVIEW NEW_DIR | drill REPORT");
    process.exitCode = 2;
  }
}
main().catch(e => {
  const message = e instanceof Error ? e.message : "";
  // Limit recovery diagnostics to operator guidance. Never echo remote payloads or JSON parse errors.
  if (/^(Usage: factory-backup|Only a fresh Retry|Missing host setup|Confirm the old host|Provision the host|Choose a new|Use a clean|GitHub changed|Stop (software|the admin)|Provide the local baseRepo|Wrong restore receipt)/.test(message))
    console.error(message);
  else console.error("Backup operation failed. Check config, queue, permissions, key files and service credentials.");
  process.exitCode = 1;
});
