import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, loadConfig } from "./config.ts";
import { archiveFactory, archiveRoot, archiveSession, type Kind } from "./archive-capture.ts";
import { restoreSession, verifyArchive } from "./archive-restore.ts";
import { regular } from "./archive-files.ts";

function key(name: string, secret = false) {
  const path = process.env["FACTORY_ARCHIVE_" + name];
  if (!path) throw new Error("Set FACTORY_ARCHIVE_" + name + " to a PEM file path");
  return regular(path, 16384, secret).data;
}
function writeKeys() {
  return { signing: key("SIGNING_KEY", true), recipient: key("RECIPIENT") };
}
function readKeys() {
  return { identity: key("IDENTITY", true), verifier: key("VERIFY_KEY") };
}
const usage = "Usage: factory-sessions archive ID [metadata|history|recoverable] | archive-factory | archives | " +
  "verify FILE | inspect-archive FILE | (restore|extract-history) FILE --repo OWNER/REPO --session ID (--dry-run | --staging NEW_DIR)";

export function archiveCommand([command, file, ...args]: string[]) {
  if (command === "archives" && !file) {
    const root = archiveRoot(loadConfig());
    for (const name of readdirSync(root).sort()) if (/^[a-f0-9-]{36}\.sfa$/.test(name)) console.log(join(root, name));
    return;
  }
  if (command === "archive-factory" && !file) {
    const cfg = loadConfig(), runner = join(cfg.dataDir, "runner.json");
    const version = existsSync(runner) ? JSON.parse(regular(runner, 1_000_000).data.toString()).version : null;
    console.log(archiveFactory(cfg, typeof version === "string" ? version : "unknown", writeKeys()));
    return;
  }
  if (!file) throw new Error(usage);
  if (command === "archive" && args.length <= 1) {
    console.log(archiveSession(loadConfig(), file, writeKeys(), args[0] as Kind | undefined));
    return;
  }
  if ((command === "verify" || command === "inspect-archive") && !args.length) {
    const { snapshot, session } = verifyArchive(file, readKeys(), undefined, command === "inspect-archive");
    const { entries, ...manifest } = snapshot;
    console.log(JSON.stringify({ ...manifest, files: entries.length, session }, null, 2));
    if (command === "inspect-archive") {
      const summary = entries.find(e => e.path === "SESSION.md");
      if (summary) console.log(Buffer.from(summary.data, "base64").toString().replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""));
    }
    return;
  }
  if (["restore", "extract-history"].includes(command) && args[0] === "--repo" && args[2] === "--session") {
    const historyOnly = command === "extract-history";
    const options = args.length === 5 && args[4] === "--dry-run" ? { dryRun: true as const, historyOnly } :
      args.length === 6 && args[4] === "--staging" && args[5] ? { staging: args[5], historyOnly } : null;
    if (!options) throw new Error(usage);
    const dataDir = existsSync(CONFIG_PATH) ? loadConfig().dataDir : "/var/lib/software-factory";
    console.log(JSON.stringify(restoreSession(file, readKeys(), { repo: args[1], sessionId: args[3] }, dataDir, options)));
    return;
  }
  throw new Error(usage);
}
