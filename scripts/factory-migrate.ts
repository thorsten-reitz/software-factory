// Run through the root-only, serialized factory-migrate wrapper installed by setup or rollout.
import { hostname } from "node:os";
import { readKeys, writeKeys } from "../runner/archive-cli.ts";
import { requireValid } from "../runner/archive-envelope.ts";
import { remote } from "../runner/backup-storage.ts";
import { CONFIG_PATH, loadConfig } from "../runner/config.ts";
import { activate, emptyDestination, prepare, rollback } from "../runner/migration.ts";
import { ask, bootstrap } from "../runner/migration-config.ts";
import { checkBackupKeys, fenceSource, verifyFence } from "../runner/migration-host.ts";
import { destination, handoverKey, sendHandover } from "../runner/migration-transfer.ts";
import { run } from "../runner/shell.ts";

const usage = "Usage: factory-migrate prepare | handover TICKET | activate [--no-start] | rollback";
async function main([command, ...args]: string[]) {
  const handover = command === "handover", noStart = command === "activate" && args[0] === "--no-start";
  requireValid(["prepare", "activate", "rollback", "handover"].includes(command) &&
    (handover ? args.length <= 1 : args.length === Number(noStart)), usage);
  requireValid(process.getuid?.() === 0 && CONFIG_PATH === "/etc/software-factory/config.json",
    "Run as root with the installed configuration");
  delete process.env.CREDENTIALS_DIRECTORY;
  const cfg = loadConfig();
  if (handover) {
    const ticket = args[0] ?? ask("Ticket from factory-migrate prepare");
    handoverKey(ticket);
    destination(cfg);
    checkBackupKeys(cfg);
    const keys = writeKeys();
    const unchanged = () => requireValid(JSON.stringify(cfg) === JSON.stringify(loadConfig()),
      "Source configuration changed. Check the fence and prepare a new handover");
    const result = await sendHandover(cfg, await remote(cfg), keys, ticket, hostname(), {
      fence: fenceSource,
      verify: async cfg => { await verifyFence(cfg); unchanged(); },
      checkpoint: async () => {
        unchanged();
        console.error("Source fenced. Uploading the final checkpoint and verifying session receipts.");
        try { await run(["factory-backup", "run", "--checkpoint"], { timeoutMs: 3600_000 }); }
        catch { throw Error("Final checkpoint failed. Inspect factory-backup status and retry handover"); }
      },
    });
    console.log("Verified handover from", result.previousHost, "with", result.sessions, "sessions. Keep this host fenced.");
    console.log("On the destination run factory-migrate activate within 24 hours.");
    return;
  }
  if (command === "rollback") {
    const result = await rollback(cfg);
    if (result.directory) console.log("Import moved to", result.directory);
    console.log("Ticket retired. Destination remains fenced. Verify both hosts before restoring source services.");
    return;
  }
  await emptyDestination(cfg);
  const keys = readKeys();
  if (command === "prepare") {
    const initial = await bootstrap();
    console.error("Checking R2 inventory and signatures. The source can keep running.");
    const ticket = await prepare(initial, await remote(initial), keys);
    console.log("Trial successful. To drain and disable the source, run this command there.");
    console.log("factory-migrate handover " + ticket);
    return;
  }
  await activate(cfg, remote, keys, !noStart);
  console.log(noStart ? "Import complete. Services remain disabled. You can still run factory-migrate rollback." :
    "Runner, admin, OAuth proxy and backup timer passed startup checks. Verify public access and the next backup readback.");
  console.log("Remove temporary access to recovery keys. Keep the source fenced. Review held issues and pauses in Admin.");
}

main(process.argv.slice(2)).catch(e => {
  // Only display operator guidance. JSON parser errors and output from subprocesses may contain credentials.
  const message = e instanceof Error ? e.message : "";
  const safe = /^(Usage: factory-migrate|Run as root|Run factory-migrate|Set FACTORY_ARCHIVE_|Check backup credentials|Configure |Finish host settings|Migration requires|Provision |Use |Missing |Invalid (Infisical|credential|source|admin login)|Unexpected or invalid archived|Destination |Source |Check the previous|No (readable|verified|final|migration|unused)|A session |Session has |Factory not fenced|Factory job|Cannot (verify|obtain)|Drain timed|Runner already stopped|Final checkpoint|Startup may|Cutover declined|Handover |Expected the one-time|Wrong or expired|GitHub changed|Inspect the interrupted|Restore the reviewed|Enable backups|Services may be|Check destination|Error: (Check runner tick|factory-admin install failed|systemctl enable)|Infisical( login)?: )/;
  console.error(safe.test(message) ? message : "Migration stopped. Check host setup, R2 access, keys, GitHub permissions and the migration journal.");
  if (process.argv[2] === "handover") console.error("The source may be draining or stopped. Verify its state before retrying.");
  if (process.argv[2] === "activate") console.error("Keep the source fenced. Check destination services and journal before any rollback.");
  process.exitCode = 1;
});
