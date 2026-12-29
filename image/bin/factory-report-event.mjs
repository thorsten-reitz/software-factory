// Image only. The runner revalidates every field against the reserved attempt and GitHub.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, readSync,
  renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const [file, command, bodyFile, reviewFile] = process.argv.slice(2);
const { FACTORY_WORK: work = "/work", REPO: repo, ISSUE, MODE: mode, ATTEMPT, ACCEPT_HEAD } = process.env;
const status = JSON.parse(readFileSync(file, "utf8"));
delete status.review; // Private findings never belong to the status mirror.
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

// "Queued" is a promise: the runner reads the report only after the run has ended, and what it refuses then is lost.
// So correct here what is unambiguous, and refuse the rest while the agent can still report again.
if (status.phase === "accept" && ACCEPT_HEAD && sha !== ACCEPT_HEAD)
  throw new Error(`The checkout is at ${sha}, but this acceptance is about ${ACCEPT_HEAD}. Run "git checkout ${ACCEPT_HEAD}" and report again`);
const progress = ["checking", "architecture", "implementing", "verifying"];
const outcomes = { check: ["approved", "waiting", "rejected"], build: ["built", "updated"], accept: ["accepted", "rework", "unresolved"] }[status.phase] ?? [];
if (![...outcomes, "question", "failed", ...{ check: ["checking"], build: progress.slice(1), accept: progress }[status.phase] ?? []].includes(stage))
  throw new Error(`${stage} is not a report of the phase ${status.phase}. Its outcomes: ${[...outcomes, "question", "failed"].join(", ")}`);
if (stage === "updated" && mode !== "update") throw new Error("updated is only allowed in an update run. Use built");
if (["built", "updated", "accepted", "unresolved"].includes(stage)) {
  // The full URL, also for "12", "#12" or a link to a tab of the pull request
  const prefix = `https://github.com/${repo}/pull/`, given = status.pr.trim();
  const rest = given.toLowerCase().startsWith(prefix.toLowerCase()) ? given.slice(prefix.length) : given.replace(/^#/, "");
  const number = rest.match(/^([1-9]\d*)(?:[/?#].*)?$/)?.[1];
  if (!number) throw new Error(`--pr must name a pull request of ${repo}, e.g. --pr ${prefix}12`);
  status.pr = prefix + number;
} else status.pr = "";
if (stage !== "waiting") status.needs = [];
if (!["question", "rejected"].includes(stage)) status.question = "";
else if (!status.question.trim()) throw new Error(`${stage} needs --question`);
if (!status.summary.trim()) throw new Error("Summary missing");
const long = (texts, max) => (texts ?? []).some(s => s.length > max);
if (long(status.options, 300)) throw new Error("--option is longer than 300 characters");
if (long(status.assumptions, 500)) throw new Error("--assumption is longer than 500 characters");
if (long([status.assessmentReason ?? ""], 600)) throw new Error("--assessment-reason is longer than 600 characters");
const withBody = ["built", "accepted", "unresolved", "rework"].includes(stage);
if (bodyFile && !withBody && !progress.includes(stage))
  throw new Error(`${stage} has no report file, so --body-file would not be published. Put the findings into the summary and report again`);
if (bodyFile && withBody) {
  const info = statSync(bodyFile);
  if (!info.isFile() || info.size > 200_000) throw new Error("Invalid or oversized report file");
  body = readFileSync(bodyFile, "utf8");
}
if (["accepted", "unresolved", "rework"].includes(stage) && !body.trim())
  throw new Error("Provide a non-empty report with --body-file");
if (stage === "waiting" && (!status.needs.length || status.needs.length > 100 || new Set(status.needs).size !== status.needs.length ||
    status.needs.some(n => !Number.isSafeInteger(n) || n <= 0 || n === issue)))
  throw new Error("waiting needs --needs with up to 100 distinct dependency issue numbers, excluding this issue");
if (status.secrets?.length > 100) throw new Error("At most 100 secret names");
const text = [status.summary, status.question, ...(status.options ?? []), body].join("\n");
if (/<!--\s*(?:software-factory|factory-attempt|factory-publication)|\0/i.test(text)) throw new Error("Reserved marker in factory report");

// Read the optional private object in the job, never via a host-side path.
// Require a bounded regular file, even if the path changes during the read.
function privateReview(file) {
  const path = resolve(file);
  if (![resolve(work), process.cwd()].includes(dirname(path)) || !path.endsWith(".json") || !lstatSync(path).isFile()) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > 65536) return;
    const bytes = Buffer.alloc(st.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== st.size) return;
    const review = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, st.size)));
    if (review && typeof review === "object" && !Array.isArray(review)) return review;
  } finally { closeSync(fd); }
}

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
const proposal = { ...status, version: 1, sequence: n, stage, repo, issue, mode, sha, body };
let event = JSON.stringify(proposal) + "\n";
if (text.length > 60_010 || Buffer.byteLength(event) > 200_000) throw new Error("Factory report too large");
if (bytes + Buffer.byteLength(event) > 2_000_000) throw new Error("Factory report queue too large");
if (n > 100) throw new Error("Too many reports in this attempt");
if (n > 1 && !progress.includes(JSON.parse(readFileSync(slot(n - 1), "utf8")).stage)) throw new Error("Terminal report already queued");
// Reserve all normal queue capacity for progress and the outcome first.
// An unreadable or malformed attachment must never lose the outcome.
if (reviewFile) {
  try {
    const review = !progress.includes(stage) && privateReview(reviewFile);
    if (!review) throw Error();
    const candidate = JSON.stringify({ ...proposal, review }) + "\n";
    if (Buffer.byteLength(candidate) > Math.min(200_000, 2_000_000 - bytes)) throw Error();
    event = candidate;
  } catch { console.error("Optional private review omitted"); }
}
const temporary = join(work, ".event-" + randomUUID());
writeFileSync(temporary, event, { flag: "wx", mode: 0o600, flush: true });
try { linkSync(temporary, slot(n)); } finally { unlinkSync(temporary); }
if (process.platform !== "win32") {
  const dir = openSync(work, "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

// Local progress mirrors only. Keep report bodies out of status.json.
writeFileSync(file, JSON.stringify(status) + "\n");
renameSync(file, join(work, "status.json"));
if (status.step) {
  const { step, at, attempt } = status;
  appendFileSync(join(work, "steps.jsonl"), JSON.stringify({ step, at, attempt }) + "\n");
}
