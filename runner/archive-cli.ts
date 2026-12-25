import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, loadConfig } from "./config.ts";
import { archiveFactory, archiveRoot, archiveSession, type Kind } from "./archive-capture.ts";
import { Refusal } from "./archive-envelope.ts";
import { restoreSession, verifyArchive } from "./archive-restore.ts";
import { regular } from "./archive-files.ts";

function key(name: string, secret = false) {
  const path = process.env["FACTORY_ARCHIVE_" + name];
  if (!path) throw new Refusal("Set FACTORY_ARCHIVE_" + name + " to a PEM file path");
  return regular(path, 16384, secret).data;
}
export function writeKeys() {
  return { signing: key("SIGNING_KEY", true), recipient: key("RECIPIENT") };
}
export function readKeys() {
  return { identity: key("IDENTITY", true), verifier: key("VERIFY_KEY") };
}
const usage = "Usage: factory-sessions archive ID [metadata|history|recoverable] | archive-factory | archives | " +
  "verify FILE [--base-repo CLONE] | inspect-archive FILE | " +
  "(restore|extract-history) FILE --repo OWNER/REPO --session ID (--dry-run | --staging NEW_DIR) [--base-repo CLONE] | " +
  "activate FILE --repo OWNER/REPO --session ID --issue N [--dry-run] [--retry-only] [--base-repo CLONE]";
/** Optional trailing --base-repo CLONE: a local clone that holds the pushed history (factory branch and default branch) */
function baseRepo(args: string[]) {
  const at = args.indexOf("--base-repo");
  if (at < 0) return { rest: args, base: undefined };
  if (at !== args.length - 2 || !args[at + 1]) throw new Error(usage);
  return { rest: args.slice(0, at), base: args[at + 1] };
}

export async function archiveCommand([command, file, ...all]: string[]) {
  const { rest: args, base } = baseRepo(all);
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
  if ((command === "verify" || command === "inspect-archive") && !args.length && !(base && command === "inspect-archive")) {
    const { snapshot, session, git } = verifyArchive(file, readKeys(), undefined, command === "inspect-archive", base);
    const { entries, ...manifest } = snapshot;
    console.log(JSON.stringify({ ...manifest, files: entries.length, session, ...(git ? { git } : {}) }, null, 2));
    if (command === "inspect-archive") {
      const summary = entries.find(e => e.path === "SESSION.md");
      if (summary) console.log(Buffer.from(summary.data, "base64").toString().replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""));
    }
    return;
  }
  const flags = args.slice(6);
  if (command === "activate" && args[0] === "--repo" && args[2] === "--session" && args[4] === "--issue" &&
      /^[1-9]\d*$/.test(args[5] ?? "") && new Set(flags).size === flags.length && flags.every(f => f === "--dry-run" || f === "--retry-only")) {
    const { activateSession } = await import("./archive-activation.ts");
    console.log(JSON.stringify(await activateSession(loadConfig(), file, readKeys(),
      { repo: args[1], sessionId: args[3], issue: Number(args[5]), baseRepo: base,
        dryRun: flags.includes("--dry-run"), retryOnly: flags.includes("--retry-only") }), null, 2));
    return;
  }
  if (["restore", "extract-history"].includes(command) && args[0] === "--repo" && args[2] === "--session") {
    const historyOnly = command === "extract-history";
    const options = args.length === 5 && args[4] === "--dry-run" ? { dryRun: true as const, historyOnly, baseRepo: base } :
      args.length === 6 && args[4] === "--staging" && args[5] ? { staging: args[5], historyOnly, baseRepo: base } : null;
    if (!options) throw new Error(usage);
    const dataDir = existsSync(CONFIG_PATH) ? loadConfig().dataDir : "/var/lib/software-factory";
    console.log(JSON.stringify(restoreSession(file, readKeys(), { repo: args[1], sessionId: args[3] }, dataDir, options)));
    return;
  }
  throw new Error(usage);
}
