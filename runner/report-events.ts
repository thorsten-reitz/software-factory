// v1: the job can propose an outcome. Only the host reservation chooses this reader.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Config, Container, Phase } from "./config.ts";
import { appFor } from "./github-app.ts";
import type { Reservation } from "./issues.ts";
import { readJobFile, redact } from "./jobfiles.ts";
import { reportData, SECRET_NAME, type ReportData } from "./report.ts";
import type { ReportTextInput } from "./report-text.ts";
import type { Intent } from "./reconciliation.ts";
import { docker } from "./shell.ts";

/** checkout: the commit the runner saw at launch. A check may legitimately read a newer one, so it is only a record. */
export type Reporting = {
  version: 1; identity: string; mode: string; base: string; checkout: string; pr?: string;
};
export type ReportEvent = ReportTextInput & ReportData & Intent & {
  sha: string; at: string; step: string; progress: boolean;
};

export function reportIdentity(cfg: Config, repo: string) {
  const app = appFor(cfg, repo);
  return app && [app.appId, app.installationId, app.slug].join("/");
}

// Inspect the immutable ID that docker run will use, including for derived project images.
// Never grant an old image a more powerful token to compensate for a missing capability.
export async function reportProtocol(cfg: Config, repo: string, imageId: string, inspect = docker) {
  const identity = reportIdentity(cfg, repo);
  if (!identity) return;
  const version = await inspect(["image", "inspect", imageId, "--format", '{{index .Config.Labels "software-factory.report"}}']);
  if (version.trim() !== "1") throw Error("Rebuild the job image with factory-report protocol 1 before starting App jobs");
  return identity;
}

/** `field`: which part of the report the runner refused. It is shown on the issue, so it never carries report content. */
export class InvalidReport extends Error {
  readonly field: string;
  constructor(field = "format") { super("Invalid factory report: " + field); this.field = field; }
}
export function requireReport(condition: unknown, field?: string): asserts condition {
  if (!condition) throw new InvalidReport(field);
}
const progress = ["architecture", "implementing", "verifying"];
const stages: Record<Phase, string[]> = {
  check: ["checking", "approved", "waiting", "rejected"],
  build: [...progress, "built", "updated"],
  accept: ["checking", ...progress, "accepted", "rework", "unresolved"],
};
// Only the supervised host can consume the private review. Keep it out of
// the public event, legacy publication, status and ordinary run summaries.
const fields = new Set(("version sequence repo issue attempt phase mode stage at sha body summary step question pr needs status update unresolved " +
  "prComment options recommend assessment assessmentReason criteria assumptions secrets review").split(" "));
const sha = /^[a-f0-9]{40}$/;
const line = (v: unknown, max: number) => typeof v === "string" && !!v.trim() && v.length <= max && !/[\r\n]/.test(v);
const texts = (v: unknown, max: number, count: number) =>
  Array.isArray(v) && v.length > 0 && v.length <= count && v.every(s => line(s, max));

// Outputs are never spread into host state. Reconstruct all control fields, including
// the update decision (computed later from the remote), and reject embedded instructions.
export function parseEvent(v: any, c: Container, ref: Reservation): ReportEvent {
  const r = ref.reporting;
  requireReport(r?.version === 1 && v?.version === 1 && Object.keys(v).every(k => fields.has(k)) &&
    c.sessionId === ref.sessionId && c.attempt === ref.attempt && v.attempt === ref.attempt &&
    v.phase === c.phase && v.mode === r.mode && v.issue === c.issue && v.repo === c.repo, "attempt");
  const { phase, stage } = v as { phase: Phase; stage: string };
  requireReport(stages[phase].includes(stage) || stage === "question" || stage === "failed", "stage");
  requireReport(stage !== "updated" || r.mode === "update", "stage");
  const intermediate = stage === "checking" || progress.includes(stage);
  const step = phase === "build" && intermediate ? stage : "";
  const status = intermediate ? phase === "build" ? "working" : phase === "check" ? "checking" : "accepting"
    : stage === "built" ? "accepting" : stage === "rework" ? "working"
    : ["accepted", "unresolved", "updated"].includes(stage) ? "review" : stage;
  requireReport(v.status === status && v.step === step && v.update === false && v.unresolved === (stage === "unresolved"), "status");
  requireReport(typeof v.at === "string" && Number.isFinite(Date.parse(v.at)) &&
    typeof v.sha === "string" && (sha.test(v.sha) || (!v.sha && ["question", "failed"].includes(stage))), "sha");
  // A check decides on the spec, which the runner compares itself. An acceptance decides on exactly one commit.
  if (phase === "accept") requireReport(ref.head && c.head === ref.head && v.sha === ref.head, "sha");
  const withPr = ["built", "updated", "accepted", "unresolved"].includes(stage);
  const prefix = "https://github.com/" + c.repo + "/pull/";
  requireReport(typeof v.pr === "string" && (withPr
    ? v.pr.toLowerCase().startsWith(prefix.toLowerCase()) && /^[1-9]\d*$/.test(v.pr.slice(prefix.length)) &&
      (!r.pr || r.pr.toLowerCase() === v.pr.toLowerCase())
    : v.pr === ""), "pr");
  const question = stage === "question" || stage === "rejected";
  requireReport(typeof v.summary === "string" && !!v.summary.trim(), "summary");
  requireReport(typeof v.question === "string" && (question ? !!v.question.trim() : !v.question), "question");
  requireReport(typeof v.body === "string", "body-file");
  if (["accepted", "unresolved", "rework"].includes(stage)) requireReport(v.body.trim(), "body-file");
  else if (stage !== "built") requireReport(!v.body, "body-file");
  const prComment = stage === "accepted" || stage === "unresolved";
  requireReport(v.prComment === undefined || v.prComment === prComment);
  requireReport(Array.isArray(v.needs) && (stage === "waiting" ? v.needs.length > 0 && v.needs.length <= 100 &&
    v.needs.every((n: number) => Number.isSafeInteger(n) && n > 0 && n !== c.issue) &&
    new Set(v.needs).size === v.needs.length : v.needs.length === 0), "needs");
  if (v.options !== undefined || v.recommend !== undefined) {
    requireReport(stage === "question" && texts(v.options, 300, 4) && v.options.length >= 2 &&
      (v.recommend === undefined || (Number.isInteger(v.recommend) && v.recommend > 0 && v.recommend <= v.options.length)), "option");
  }
  if (v.assessment !== undefined || v.assessmentReason !== undefined || v.criteria !== undefined || v.assumptions !== undefined) {
    requireReport(["built", "accepted", "unresolved"].includes(stage), "assessment");
    if (v.assessment !== undefined || v.assessmentReason !== undefined)
      requireReport(["safe", "careful"].includes(v.assessment) && line(v.assessmentReason, 600), "assessment");
    if (v.criteria !== undefined) requireReport(reportData(v).criteria && v.criteria.total <= 9999, "criteria");
    if (v.assumptions !== undefined) requireReport(texts(v.assumptions, 500, 20), "assumption");
  }
  if (v.secrets !== undefined) requireReport(stage === "built" && texts(v.secrets, 100, 100) &&
    v.secrets.every((s: string) => SECRET_NAME.test(s) && redact(s) === s), "secret");
  const publicText = [v.summary, v.question, v.body, ...v.options ?? []].join("\n");
  requireReport(publicText.length <= 60_010 && !/<!--\s*(?:software-factory|factory-attempt|factory-publication)|\0/i.test(publicText), "text");
  return { stage, phase, status, step, progress: intermediate, attempt: ref.attempt, sha: v.sha, at: new Date(v.at).toISOString(),
    summary: redact(v.summary), question: redact(v.question), pr: v.pr, body: redact(v.body), needs: v.needs,
    unresolved: stage === "unresolved", update: false, prComment, ...reportData(v) };
}

export function reportEvents(dir: string, c: Container, ref: Reservation) {
  const files = readdirSync(dir).filter(f => /^report-\d+\.json$/.test(f)).sort();
  requireReport(files.length <= 100);
  const events: ReportEvent[] = [];
  let bytes = 0;
  for (const [i, name] of files.entries()) {
    requireReport(name === "report-" + String(i + 1).padStart(6, "0") + ".json" && (i === 0 || events[i-1].progress));
    const path = join(dir, name), stat = lstatSync(path);
    requireReport(stat.isFile() && stat.size <= 200_000 && (bytes += stat.size) <= 2_000_000);
    const raw = readJobFile(path, 200_001);
    requireReport(raw && Buffer.byteLength(raw) === stat.size);
    let data;
    try { data = JSON.parse(raw); } catch { throw new InvalidReport(); }
    requireReport(data?.sequence === i + 1);
    events.push(parseEvent(data, c, ref));
  }
  return events;
}
