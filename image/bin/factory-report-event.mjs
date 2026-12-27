// Image only. The runner revalidates every field against the reserved attempt and GitHub.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [file, command, bodyFile] = process.argv.slice(2);
const { FACTORY_WORK: work = "/work", REPO: repo, ISSUE, MODE: mode, ATTEMPT } = process.env;
const status = JSON.parse(readFileSync(file, "utf8"));
const issue = Number(ISSUE), stage = command === "review" ? "accepted" : command;
if (!repo || !Number.isSafeInteger(issue) || issue <= 0 || !mode || !ATTEMPT || status.attempt !== ATTEMPT)
  throw new Error("Missing factory report context");

let sha = "", body = "";
try {
  sha = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: join(work, "repo"), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000,
  }).trim();
} catch { /* A problem can still be reported without a checkout. */ }
if (!sha && (status.phase === "accept" || !["failed", "question"].includes(stage)))
  throw new Error("Cannot determine the checkout SHA");
if (bodyFile) {
  const info = statSync(bodyFile);
  if (!info.isFile() || info.size > 200_000) throw new Error("Invalid or oversized report file");
  body = readFileSync(bodyFile, "utf8");
}
if (["accepted", "unresolved", "rework"].includes(stage) && !body.trim())
  throw new Error("Provide a non-empty report with --body-file");
if (stage === "waiting" && (status.needs.length > 100 || new Set(status.needs).size !== status.needs.length ||
    status.needs.some(n => !Number.isSafeInteger(n) || n <= 0 || n === issue)))
  throw new Error("Use up to 100 distinct dependency issue numbers, excluding this issue");
if (status.secrets?.length > 100) throw new Error("At most 100 secret names");
const text = [status.summary, status.question, ...(status.options ?? []), body].join("\n");
if (/<!--\s*(?:software-factory|factory-attempt|factory-publication)|\0/i.test(text)) throw new Error("Reserved marker in factory report");

// Each attempt has its own work mount. Link the flushed file without replacing
// an existing slot, even if two invocations race. Never append after a terminal.
const slot = n => join(work, `report-${String(n).padStart(6, "0")}.json`);
let n = 1, bytes = 0;
for (; n <= 100; n++) {
  const prior = lstatSync(slot(n), { throwIfNoEntry: false });
  if (!prior) break;
  if (!prior.isFile() || prior.size > 200_000) throw new Error("Invalid report queue");
  bytes += prior.size;
}
const event = JSON.stringify({ ...status, version: 1, sequence: n, stage, repo, issue, mode, sha, body }) + "\n";
if (text.length > 60_010 || Buffer.byteLength(event) > 200_000) throw new Error("Factory report too large");
if (bytes + Buffer.byteLength(event) > 2_000_000) throw new Error("Factory report queue too large");
if (n > 100) throw new Error("Too many reports in this attempt");
if (n > 1 && !["checking", "architecture", "implementing", "verifying"].includes(
  JSON.parse(readFileSync(slot(n - 1), "utf8")).stage)) throw new Error("Terminal report already queued");
const temporary = join(work, ".event-" + randomUUID());
writeFileSync(temporary, event, { flag: "wx", mode: 0o600, flush: true });
try { linkSync(temporary, slot(n)); } finally { unlinkSync(temporary); }
if (process.platform !== "win32") {
  const dir = openSync(work, "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

// Local progress mirrors only. Keep report bodies out of status.json.
renameSync(file, join(work, "status.json"));
if (status.step) {
  const { step, at, attempt } = status;
  appendFileSync(join(work, "steps.jsonl"), JSON.stringify({ step, at, attempt }) + "\n");
}
