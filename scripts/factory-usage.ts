// Trusted host only. Dry run by default. Never echo a statement or private
// storage paths on error. A statement cannot settle or replay an execution.
import { resolve } from "node:path";
import { regular } from "../runner/archive-files.ts";
import { loadConfig } from "../runner/config.ts";
import { usageEvidence } from "../runner/usage-evidence.ts";

try {
  const [file, mode, ...extra] = process.argv.slice(2);
  if (!file || mode && mode !== "--record" || extra.length) throw Error();
  const input = JSON.parse(regular(resolve(file), 1024 * 1024, true).data.toString("utf8"));
  const { fresh } = usageEvidence(loadConfig(), input, mode === "--record");
  console.log(!fresh ? "Statement already recorded." : mode ? "Statement recorded." : "Statement validated.");
} catch {
  console.error("Usage statement unavailable. Verify the private file, request identities, workspace history and witness.");
  process.exitCode = 1;
}
