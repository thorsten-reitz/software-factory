// Host-only, offline companion to factory-verify. The frozen checkout has no
// Git metadata. Scan every selected file, including unchanged test inputs.
// JSON travels only over a private pipe. Never persist findings or stderr.
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { regular } from "./archive-files.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";

const version = "8.30.0"; // image/Dockerfile
const flags = ["dir", "--gitleaks-ignore-path", ".", "--ignore-gitleaks-allow", "--exit-code", "1",
  "--redact", "--no-banner", "--no-color", "--report-format", "json", "--report-path", "-", "."];

export function candidateScannerRevision() {
  const sha = process.env.FACTORY_GITLEAKS_SHA256;
  return sha && /^[a-f0-9]{64}$/.test(sha) ? fingerprint(["gitleaks", version, sha, flags]) : undefined;
}

// Gitleaks ignores some file types by default. An empty report cannot prove
// coverage if the completed byte count is short, even on a zero exit code.
function inputSize(root: string): number {
  if (!lstatSync(root).isDirectory()) throw Error("Invalid scan directory");
  let bytes = 0;
  for (const name of readdirSync(root)) {
    const path = join(root, name), stat = lstatSync(path);
    if (name.startsWith(".") || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))
      throw Error("Invalid scan input");
    bytes += stat.isDirectory() ? inputSize(path) : stat.size;
  }
  return bytes;
}

type Scan = { status: "passed" | "failed" | "unavailable"; revision: string };
export function scanCandidate(root: string, current: () => boolean): Scan {
  const revision = candidateScannerRevision(), binary = process.env.FACTORY_GITLEAKS;
  const unavailable: Scan = { status: "unavailable", revision: revision ?? fingerprint("unavailable") };
  try {
    if (process.platform !== "linux" || !revision || !binary || !isAbsolute(binary) ||
        realpathSync(binary) !== binary || realpathSync(root) !== root || root === "/" ||
        binary.startsWith(root + "/") || !current()) return unavailable;
    const pinned = () => revision === candidateScannerRevision() &&
      digest(regular(binary, 64 * 1024 * 1024).data) === process.env.FACTORY_GITLEAKS_SHA256;
    const options = { cwd: root, env: {}, encoding: "utf8" as const, timeout: 15000, maxBuffer: 1024 * 1024 };
    if (!pinned()) return unavailable;
    const info = spawnSync(binary, ["version"], options);
    if (info.status !== 0 || info.stdout.trim().replace(/^v/, "") !== version) return unavailable;
    const bytes = inputSize(root);
    if (!bytes || !current() || !pinned()) return unavailable;
    const run = spawnSync(binary, flags, options);
    if (run.error || run.signal || !current() || !pinned() || inputSize(root) !== bytes ||
        !run.stderr.includes("scanned ~" + bytes + " bytes ") || run.stderr.includes("partial scan")) return unavailable;
    const findings = JSON.parse(run.stdout);
    if (!Array.isArray(findings)) return unavailable;
    if (run.status === 0 && !findings.length && run.stderr.includes("no leaks found")) return { status: "passed", revision };
    if (run.status === 1 && findings.length) return { status: "failed", revision };
  } catch { /* An error may itself contain secrets or private paths. */ }
  return unavailable;
}
