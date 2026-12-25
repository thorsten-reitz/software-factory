// Local documentation only. Never walk a session tree or use its private Markdown as a publication template.
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { directory } from "./archive-files.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { block, ensure, ExportError, inline, inspect, location, optional, prose, validateFiles, type ExportFile } from "./export-safety.ts";
import { eligibleFor, SessionStore, type Session } from "./sessions.ts";

export { ExportError };
type Source = Pick<Config, "dataDir" | "repos" | "sessionExports">;
type Selection = { prompts?: boolean; evidence?: boolean };
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const sha = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{40}$/.test(v);
const hash = (value: string) => "sha256:" + createHash("sha256").update(value).digest("hex");
const missing = "No runner-confirmed verification recorded.";

function policy(cfg: Source, s: Session, selection: Selection) {
  const rules = cfg.sessionExports?.[s.repo];
  ensure(REPO_NAME.test(s.repo) && Array.isArray(cfg.repos) && cfg.repos.includes(s.repo) && rules?.enabled === true &&
    eligibleFor("export", "summary", ["task", "decisions", "verification"]), "Session export is disabled for this source.");
  ensure(Object.entries(selection).every(([k, v]) => ["prompts", "evidence"].includes(k) && typeof v === "boolean"),
    "Invalid export selection.");
  if (selection.prompts) ensure(eligibleFor("export", "prompt", ["task"], { phase: s.phase, prompts: rules.prompts === true }),
    "Prompt export requires explicit approval for a build session.");
  if (selection.evidence) ensure(rules.evidence === true && s.phase === "build",
    "Detailed evidence requires explicit approval for a build session.");
}

function facts(dir: string, s: Session) {
  const raw = optional(dir, "facts.json", 16_384);
  const record = raw === undefined ? {} : JSON.parse(raw);
  const { pr, buildCheck: check } = record;
  if (pr !== undefined) {
    const prefix = "https://github.com/" + s.repo + "/pull/";
    ensure(typeof pr === "string" && pr.startsWith(prefix) && /^[1-9]\d{0,15}$/.test(pr.slice(prefix.length)),
      "Invalid pull request reference.");
  }
  let verification = missing, passed = false;
  if (check != null) {
    ensure(s.phase === "build" && ["passed", "failed", "reverify"].includes(check.result) &&
      (check.sha == null || sha(check.sha)), "Invalid verification record.");
    passed = check.result === "passed" && sha(check.sha) && check.sha === s.headSha;
    verification = check.result === "passed" && !passed ? "No pass confirmed for the final revision." :
      "Runner build check: **" + check.result + "**" + (check.sha ? " at `" + check.sha + "`." : ".");
  }
  return { pr: pr as string | undefined, verification, passed, check: check?.result as unknown };
}

// "completed" only says that the run reported something. These words say what. They are the statuses the factory
// already shows as labels on the issue, so a check or acceptance reveals nothing else of its private report.
const results = {
  approved: "approved", waiting: "approved, waiting for other issues", question: "ended with a question", rejected: "rejected",
  built: "built", updated: "branch updated", reverify: "to be verified again",
  passed: "passed", unresolved: "unresolved, left to a human", rework: "returned for rework",
};
type Report = { status?: unknown; unresolved?: unknown; update?: unknown; summary?: unknown; assumptions?: unknown };
function report(dir: string, attempt: string, phase: Session["phase"]): Report | undefined {
  const raw = optional(dir, "report.json");
  const r = raw === undefined ? undefined : JSON.parse(raw);
  return r?.attempt === attempt && r.phase === phase ? r : undefined;
}
function resultOf(phase: Session["phase"], r: Report | undefined, check: unknown): keyof typeof results | undefined {
  const status = r?.status;
  if (status === "question") return "question";
  if (phase === "check") return status === "approved" || status === "waiting" || status === "rejected" ? status : undefined;
  if (phase === "accept") return status === "review" ? (r!.unresolved === true ? "unresolved" : "passed")
    : status === "working" ? (r!.update === true ? "passed" : "rework") : undefined;
  if (check === "failed" || !["accepting", "review"].includes(String(status))) return undefined;
  return check === "reverify" ? "reverify" : status === "review" ? "updated" : "built";
}

// Never publish verify.md, command strings, or log tails. Even selected details need an exact verified revision.
function details(root: string, s: Session) {
  const dir = join(root, "evidence");
  if (!present(dir)) return;
  const json = optional(directory(dir), "verify.json");
  if (json === undefined) return;
  const v = JSON.parse(json);
  ensure(v.ok === true && v.sha === s.headSha, "Evidence does not match the verified revision.");
  if (!v.results?.length) return;
  ensure(Array.isArray(v.results) && v.results.length <= 500, "Invalid verification evidence.");
  const rows = v.results.map((r: { name: string; exit: number }) => {
    // Any key of "checks" in setup.json. A code span quotes everything but a backtick or line break.
    ensure(typeof r?.name === "string" && /^[^`\r\n]{1,100}$/.test(r.name) && r.name.trim() && r.exit === 0,
      "Invalid check name or result.");
    return "- `" + r.name + "` · exit 0";
  });
  return ["## Checks on the verified revision", "", ...rows].join("\n");
}

// History can contain comments, private responses and marker receipts. Never copy it into a prompt export.
function prompt(dir: string, attempt: number) {
  const raw = optional(dir, "prompt.md", 512 * 1024);
  ensure(raw && raw.trim(), "Selected prompt is missing.");
  const beforeHistory = raw.split(/^## History\s*$/m, 1)[0];
  const last = raw.trimEnd().split("\n").at(-1)!;
  // buildPrompt ends with a host-authored single line after the comments.
  const footer = beforeHistory !== raw && last.startsWith("Follow the factory playbook from your system prompt. Phase **Build**")
    ? "\n\n" + last : "";
  const instructions = (beforeHistory + footer)
    .replace(/\/factory\/workflows\/[\w./-]+\/workflow\.md/g, "[workflow instructions]")
    .replace(/\/work\/(repo|ci-failed\.log)\b/g, "[job input]");
  return "# Build instructions\n\n" + block(instructions, "the build instructions of attempt " + attempt) + "\n";
}

// A build report contains distinct disclosure fields. Never infer decisions from a handover or publish
// the checkpoint-derived decisions.md, even when the prose looks harmless.
function buildNotes(root: string, r: Report | undefined, hasHandover: boolean) {
  const decisions: string[] = [];
  let summary = "";
  if (!hasHandover) {
    const record = optional(root, "decisions.md");
    if (record && /^# Decisions\r?\n/.test(record) && !record.includes("Private agent notes.")) {
      const body = record.slice(record.indexOf("\n")).trim();
      if (body) decisions.push(prose(body, "decisions.md"));
    }
  }
  if (r && ["accepting", "review"].includes(String(r.status))) {
    if (typeof r.summary === "string" && r.summary.trim()) summary = prose(r.summary, "the builder summary");
    if (Array.isArray(r.assumptions) && r.assumptions.length) {
      ensure(r.assumptions.length <= 20 && r.assumptions.every((v: unknown) => typeof v === "string" && v.length <= 500),
        "Invalid build assumptions.");
      inspect(r.assumptions.join("\n"), "the builder assumptions");
      decisions.push("## Assumptions reported by the builder\n\n" + r.assumptions.map(v => "- " + inline(v)).join("\n"));
    }
  }
  return { summary, decisions };
}

function render(store: SessionStore, root: string, s: Session, selection: Selection, template?: string) {
  ensure(s.status === "completed" && !present(join(root, "quarantined")), "Only completed, non-quarantined sessions can be exported.");
  ensure(s.attempts.length > 0 && s.attempts.length <= 1000, "Invalid attempt count.");
  const attempts = store.attempts(s);
  ensure(attempts.every((a, i) => a.outcome === (i === attempts.length - 1 ? "completed" : "interrupted")),
    "Incomplete attempt history.");
  const task = optional(root, "task.md");
  ensure(task && hash(task) === s.taskDigest, "Invalid task snapshot.");
  const title = task.split(/\r?\n/, 1)[0].replace(/^#\s+/, "").trim();
  inspect(title, "the task title");
  const path = location(s, title, template);
  const files: ExportFile[] = [], diagnostics: string[] = [];
  const omissions = ["Native history, handovers, private notes, scenarios, raw logs, commands and working files"];
  let bytes = 0;
  const add = (name: string, content: string) => {
    bytes += Buffer.byteLength(content);
    ensure(bytes <= 4 * 1024 * 1024, "Export exceeds the size limit.");
    files.push({ path: path + "/" + name, content });
  };
  add("task.md", "# Task snapshot\n\n" + block(task, "task.md") + "\n");
  const base = "https://github.com/" + s.repo;
  const history: string[] = [], checks: string[] = [];
  const attemptsDir = directory(join(root, "attempts"));
  let pr: string | undefined, hasHandover = false, summary = "", decisions: string[] = [];
  let result: keyof typeof results | undefined;
  const manifest = attempts.map((a, i) => {
    const n = i + 1, label = String(n).padStart(2, "0");
    const dir = directory(join(attemptsDir, a.attempt));
    const observed = facts(dir, s);
    hasHandover ||= present(join(dir, "handover.md"));
    const last = n === attempts.length, reported = last ? report(dir, a.attempt, s.phase) : undefined;
    if (last) result = resultOf(s.phase, reported, observed.check);
    const outcome = a.outcome + (last && result ? " · " + results[result] : "");
    const lines = ["# Attempt " + n, "", "**" + outcome + "** · " + a.startedAt + " → " + a.endedAt,
      "", observed.verification];
    if (observed.pr) lines.push("", "[Pull request](" + observed.pr + ")");
    if (selection.prompts) {
      add("attempts/" + label + "-prompt.md", prompt(dir, n));
      lines.push("", "[Build instructions](" + label + "-prompt.md)");
    }
    checks.push("Attempt " + n + " · " + observed.verification);
    if (last) {
      pr = observed.pr;
      if (s.phase === "build") {
        ({ summary, decisions } = buildNotes(root, reported, hasHandover));
        if (summary) lines.push("", "## Builder report", "", summary);
      }
      if (selection.evidence) {
        const evidence = observed.passed && details(root, s);
        if (evidence) checks.push(evidence);
        else diagnostics.push("Detailed evidence unavailable for the final revision.");
      }
      if (observed.verification === missing) diagnostics.push(missing);
    }
    add("attempts/" + label + ".md", lines.join("\n") + "\n");
    history.push("| [" + n + "](attempts/" + label + ".md) | " + a.startedAt + " | " + a.endedAt + " | " + outcome + " |");
    return { number: n, startedAt: a.startedAt, endedAt: a.endedAt, outcome: a.outcome };
  });
  if (!selection.prompts) omissions.push("Effective prompts");
  else omissions.push("Prompt history and local input paths");
  if (!selection.evidence) omissions.push("Detailed verification evidence");
  if (s.phase !== "build") omissions.push("Private check and acceptance reports");
  add("decisions.md", "# Decisions\n\n" + (decisions.join("\n\n") || "No shareable decisions were recorded.") + "\n");
  add("verification.md", "# Verification\n\n" + checks.join("\n\n") + "\n");
  const { repo, issue, phase, role, driver, model, effort, originalMode, status, sessionId, createdAt, headSha } = s;
  add("session.json", JSON.stringify({ schemaVersion: 1, sessionId, repo, issue, phase, role, driver, model, effort,
    originalMode, status, result, createdAt, endedAt: attempts.at(-1)!.endedAt, headSha, pr, attempts: manifest }, null, 2) + "\n");
  const links = ["[" + repo + "#" + issue + "](" + base + "/issues/" + issue + ")"];
  if (headSha) links.push("[Commit " + headSha.slice(0, 12) + "](" + base + "/commit/" + headSha + ")");
  if (pr) links.push("[Pull request](" + pr + ")");
  const overview = [
    "# " + (inline(title) || repo + " #" + issue), "", links.join(" · "), "",
    "[Task snapshot](task.md) · [Decisions](decisions.md) · [Session data](session.json)", "",
    "## Execution", "", "**" + phase + " · " + (result ? results[result] : status) + "** · " + role + " · " + originalMode + " · " + driver + " · `" + model + "` · " + effort, "",
    ...(summary ? ["## Builder report", "", summary, ""] : []),
    "## Verification", "", checks[attempts.length - 1], "", "[Verification by attempt](verification.md)", "",
    "## Attempts", "", "| Attempt | Started (UTC) | Finished (UTC) | Outcome |", "| --- | --- | --- | --- |", ...history, "",
  ].join("\n");
  add("README.md", overview);
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  validateFiles(files, path);
  const digest = hash(JSON.stringify(files.map(f => [f.path, f.content])));
  const preview = { path, digest, overview, omissions, diagnostics,
    files: files.map(f => ({ path: f.path, bytes: Buffer.byteLength(f.content) })) };
  return { preview, files };
}

/** No credentials, backup receipts, mutable issue titles or destination names are inputs. */
export function prepareSessionExport(cfg: Source, id: string, selection: Selection = {}, template?: string) {
  try {
    const store = new SessionStore(cfg.dataDir);
    return store.withSnapshot(id, (s, root) => {
      policy(cfg, s, selection);
      return render(store, root, s, selection, template);
    });
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError("Session unavailable. Check the completed history, file safety and writer lock.", { cause: error });
  }
}
