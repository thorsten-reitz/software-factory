// Host only. Inspection never prints transcripts or raw logs.
import { archiveCommand } from "../runner/archive-cli.ts";
import { loadConfig } from "../runner/config.ts";
import { SessionStore, type Session } from "../runner/sessions.ts";

function summary(s: Session) {
  return [s.sessionId, s.repo + "#" + s.issue, s.phase, s.driver, s.model, s.status,
    s.attempts.length, s.updatedAt, s.preserve ? "preserved" : "-"].join("\t");
}

function main([command, id, ...extra]: string[]) {
  if (["archive", "archives", "archive-factory", "verify", "inspect-archive", "restore", "extract-history"].includes(command))
    return archiveCommand(process.argv.slice(2));
  if (extra.length || !(command === "list" ? id === undefined :
    ["show", "inspect", "preserve"].includes(command) && id)) {
    throw new Error("Usage: factory-sessions list | (show|inspect|preserve) <session-id>");
  }
  const store = new SessionStore(loadConfig().dataDir);
  if (command === "list") {
    const { sessions, invalid } = store.list();
    for (const s of sessions) console.log(summary(s));
    for (const bad of invalid) console.error(bad.sessionId + "\tinvalid\t" + bad.reason);
    if (invalid.length) process.exitCode = 1;
    return;
  }
  const s = command === "preserve" ? store.update(id, { preserve: true }) : store.load(id);
  if (command === "inspect") {
    console.log(JSON.stringify({ session: s, attempts: store.attempts(s) }, null, 2));
  } else console.log(summary(s));
}

try { main(process.argv.slice(2)); }
catch (e) {
  console.error(e instanceof SyntaxError ? "Invalid JSON" : e instanceof Error ? e.message : "Session command failed");
  process.exitCode = 1;
}
