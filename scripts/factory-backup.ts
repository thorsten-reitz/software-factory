import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../runner/config.ts";
import { writeKeys } from "../runner/archive-cli.ts";
import { seal, requireValid } from "../runner/archive-envelope.ts";
import { regular } from "../runner/archive-files.ts";
import { hash, objectName, remote } from "../runner/backup-storage.ts";
import { backupPass, backupStatus } from "../runner/backup-worker.ts";

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const cfg = loadConfig();
  if (command === "status" || command === "run") {
    if (!cfg.backup?.enabled) { console.log("Backup disabled"); return; }
    const runner = join(cfg.dataDir, "runner.json");
    const version = command === "run" && existsSync(runner) ?
      JSON.parse(regular(runner, 1_000_000).data.toString()).version : null;
    const result = command === "status" ? backupStatus(cfg) : await backupPass(cfg, {
      release: typeof version === "string" ? version : "unknown", keys: writeKeys(), connect: () => remote(cfg),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.alerts.length) process.exitCode = 1;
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
    console.error("Usage: factory-backup status | run | list | download KEY NEW_FILE | smoke");
    process.exitCode = 2;
  }
}
main().catch(() => {
  console.error("Backup operation failed. Check config, queue, permissions, key files and service credentials.");
  process.exitCode = 1;
});
