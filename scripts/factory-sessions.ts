// Host only. Inspection never prints transcripts or raw logs.
import { archiveCommand } from "../runner/archive-cli.ts";
import { loadConfig } from "../runner/config.ts";
import { ExportError, prepareSessionExport } from "../runner/session-export.ts";
import { SessionStore, type Session } from "../runner/sessions.ts";

function summary(store: SessionStore, s: Session) {
  return [s.sessionId, s.repo + "#" + s.issue, s.phase, s.driver, s.model, s.status,
    s.attempts.length, s.updatedAt, s.preserve ? "preserved" : "-", store.quarantine(s.sessionId) ? "quarantined" : "-"].join("\t");
}
const previewUsage = "export-preview <session-id> [--prompts] [--evidence] [--bundle]";
const usage = "Usage: factory-sessions list | quarantined | (show|inspect|preserve|release-quarantine) <session-id> | " +
  "unlock <session-id> [--force] | " + previewUsage;

function main([command, id, ...extra]: string[]) {
  if (command === "export-preview") {
    const flags = new Set(extra);
    if (!id || id.startsWith("-") || flags.size !== extra.length ||
        extra.some(flag => !["--prompts", "--evidence", "--bundle"].includes(flag)))
      throw new Error("Usage: factory-sessions " + previewUsage);
    try {
      const result = prepareSessionExport(loadConfig(), id, { prompts: flags.has("--prompts"), evidence: flags.has("--evidence") });
      console.log(JSON.stringify(flags.has("--bundle") ? result : result.preview, null, 2));
    } catch (e) {
      // Parser and filesystem errors may contain host paths or private inputs.
      throw e instanceof ExportError ? e : new Error("Cannot prepare session export. Check configuration and session files.");
    }
    return;
  }
  if (["archive", "archives", "archive-factory", "verify", "inspect-archive", "restore", "extract-history", "activate"].includes(command))
    return archiveCommand(process.argv.slice(2));
  const ok = ["list", "quarantined"].includes(command) ? id === undefined && !extra.length
    : command === "unlock" ? !!id && (!extra.length || (extra.length === 1 && extra[0] === "--force"))
    : ["show", "inspect", "preserve", "release-quarantine"].includes(command) && !!id && !extra.length;
  if (!ok) throw new Error(usage);
  const store = new SessionStore(loadConfig().dataDir);
  if (command === "unlock") {
    console.log(store.unlock(id, extra[0] === "--force"));
    return;
  }
  if (command === "release-quarantine") {
    console.log(store.releaseQuarantine(id) ? "Quarantine released" : "Not quarantined");
    return;
  }
  if (command === "quarantined") {
    // Reasons name the rule that matched, never the rejected content
    for (const s of store.list().sessions) {
      const q = store.quarantine(s.sessionId);
      if (q) console.log([s.sessionId, s.repo + "#" + s.issue, s.phase, q.at ?? "-", q.reason].join("\t"));
    }
    return;
  }
  if (command === "list") {
    const { sessions, invalid } = store.list();
    for (const s of sessions) console.log(summary(store, s));
    for (const bad of invalid) console.error(bad.sessionId + "\tinvalid\t" + bad.reason);
    if (invalid.length) process.exitCode = 1;
    return;
  }
  const s = command === "preserve" ? store.update(id, { preserve: true }) : store.load(id);
  if (command === "inspect") {
    console.log(JSON.stringify({ session: s, attempts: store.attempts(s) }, null, 2));
  } else console.log(summary(store, s));
}

try { await main(process.argv.slice(2)); }
catch (e) {
  console.error(e instanceof SyntaxError ? "Invalid JSON" : e instanceof Error ? e.message : "Session command failed");
  process.exitCode = 1;
}
