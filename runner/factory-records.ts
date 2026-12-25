import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FACTORY_HISTORY_DAYS, type Snapshot } from "./archive-capture.ts";
import { requireValid } from "./archive-envelope.ts";
import { directory } from "./archive-files.ts";
import { REPO_NAME } from "./config.ts";
import type { IssueState } from "./issues.ts";

type Row = Record<string, any>;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const attempt = /^[a-zA-Z0-9_.-]{1,200}$/;
const revision = /^[a-f0-9]{64}$/;
const sha = /^[a-f0-9]{7,64}$/i;
const word = /^[\w.-]{1,100}$/;
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;
const time = (s: unknown) => typeof s === "string" && Number.isFinite(Date.parse(s));
const text = (s: unknown, re: RegExp) => typeof s === "string" && re.test(s);
const line = (s: unknown, max: number) => typeof s === "string" && s.length <= max && /^[^\x00-\x1f\x7f]+$/.test(s);
const slug = (repo: string) => repo.replace("/", "__");
function check(valid: unknown): asserts valid {
  requireValid(valid, "Invalid factory record or repository mismatch");
}
function row(value: unknown): asserts value is Row {
  check(value && typeof value === "object" && !Array.isArray(value));
}

// Evidence for reconciliation only. No commands, active reservations or waiting starts are written to state/.
function evidence(v: Row): IssueState {
  const out: IssueState = {};
  if (v.restoreHold !== undefined) {
    check(text(v.restoreHold, /^[a-z][a-z_]{0,79}$/));
    out.restoreHold = v.restoreHold;
  }
  for (const key of ["lastSession", "verification"] as const) {
    if (v[key] !== undefined) { check(text(v[key], uuid)); out[key] = v[key]; }
  }
  if (v.scenarios !== undefined) {
    const s = v.scenarios;
    check(text(s?.sessionId, uuid) && text(s.revision, revision));
    out.scenarios = { sessionId: s.sessionId, revision: s.revision };
  }
  if (v.active !== undefined) {
    const a = v.active;
    check(text(a?.sessionId, uuid) && text(a.attempt, attempt) && text(a.revision, revision) &&
      (a.head === undefined || text(a.head, sha)) && (a.stop === undefined || typeof a.stop === "boolean"));
    out.active = { sessionId: a.sessionId, attempt: a.attempt, revision: a.revision, head: a.head, ...(a.stop ? { stop: true } : {}) };
  }
  if (v.resume !== undefined) {
    const r = v.resume;
    check(time(r?.at) && positive(r.count) && ["build", "check", "accept"].includes(r.phase) &&
      (r.sessionId === undefined || text(r.sessionId, uuid)) && (r.attempt === undefined || text(r.attempt, attempt)) &&
      (r.revision === undefined || text(r.revision, revision)) && (r.cause === undefined || text(r.cause, word)) &&
      (r.head === undefined || text(r.head, sha)));
    out.resume = { at: r.at, count: r.count, phase: r.phase, attempt: r.attempt, sessionId: r.sessionId,
      revision: r.revision, cause: r.cause, head: r.head };
  }
  if (v.delivery !== undefined) {
    const d = v.delivery;
    check(text(d?.attempt, attempt) && text(d.stage, word) && text(d.marker, /^[\w:-]{1,100}$/));
    out.delivery = { attempt: d.attempt, stage: d.stage, marker: d.marker, text: "" };
  }
  return { ...out, ...progress(v) };
}

/**
 * What lets an issue go on where it stopped: for which commits the factory already acted, and the finished CI result.
 * Bound to commit IDs, so a stale value never applies to newer work. Anything malformed is only left out: the runner
 * then works it out again. A CI wait without a result starts over, because its clock ran while nobody was looking.
 */
function progress(v: Row): IssueState {
  const out: IssueState = {};
  for (const key of ["updatedFor", "noRebaseFor"] as const) if (text(v[key], sha)) out[key] = v[key];
  if (typeof v.platform === "boolean") out.platform = v.platform;
  if (positive(v.lostRetries)) out.lostRetries = v.lostRetries;
  const r = v.rebased;
  if (text(r?.from, sha) && text(r.base, sha) && time(r.at)) out.rebased = { from: r.from, base: r.base, at: r.at,
    ...(text(r.sha, sha) ? { sha: r.sha, ...(typeof r.verified === "boolean" ? { verified: r.verified } : {}) } : {}) };
  const ci = v.ci;
  if (text(ci?.sha, sha) && time(ci.since) && ["green", "red", "none"].includes(ci.result)) out.ci = {
    sha: ci.sha, since: ci.since, result: ci.result, ...(time(ci.at) ? { at: ci.at } : {}), ...(ci.rebase === true ? { rebase: true } : {}),
    ...(Array.isArray(ci.failing) ? { failing: ci.failing.slice(0, 50).filter(c => line(c?.name, 300) && text(c.state, word)).map(c => ({
      name: c.name, state: c.state, url: typeof c.url === "string" && /^https:\/\/\S{1,500}$/.test(c.url) ? c.url : null,
      ...(line(c.app, 100) ? { app: c.app } : {}), ...(positive(c.id) ? { id: c.id } : {}),
      ...(typeof c.summary === "string" ? { summary: c.summary.slice(0, 4000) } : {}) })) } : {}) };
  return out;
}

// Project history again on read. Job-reported objects can have additional, untrusted properties even in a signed v1 archive.
function history(v: Row): Row {
  const out: Row = { repo: v.repo };
  if (v.issue !== undefined) { check(positive(v.issue)); out.issue = v.issue; }
  if (v.phase === "triage" && v.prs !== undefined) {
    check(Array.isArray(v.prs) && v.prs.every(positive));
    out.prs = v.prs;
  }
  if (v.sessionId !== undefined) { check(text(v.sessionId, uuid)); out.sessionId = v.sessionId; }
  for (const k of ["attempt", "continues"]) if (v[k] !== undefined) { check(text(v[k], attempt)); out[k] = v[k]; }
  for (const k of ["phase", "mode", "status", "effort", "origin", "originMode", "kind", "result", "checks"])
    if (text(v[k], word)) out[k] = v[k];
  if (text(v.model, /^[\w][\w.:/+@\[\]-]{0,199}$/)) out.model = v.model;
  if (v.effort === null) out.effort = null;
  for (const k of ["exitCode", "seconds", "turns", "costUsd"]) if (v[k] === null || Number.isFinite(v[k])) out[k] = v[k];
  for (const k of ["startedAt", "endedAt", "reportedAt", "answerAt", "readyAt"]) if (v[k] === null || time(v[k])) out[k] = v[k];
  if (typeof v.slotWait === "boolean") out.slotWait = v.slotWait;
  for (const k of ["head", "sha"]) if (text(v[k], sha)) out[k] = v[k];
  if (Array.isArray(v.stepLog)) out.stepLog = v.stepLog.slice(0, 500).filter(s => text(s?.step, word) && time(s.at))
    .map(s => ({ step: s.step, at: s.at }));
  if (v.steps) {
    row(v.steps);
    out.steps = Object.fromEntries(Object.entries(v.steps).filter(([k, n]) => /^[a-z][a-z-]{0,39}$/.test(k) && Number.isFinite(n)));
  }
  for (const [key, kind] of [["buildCheck", "result"], ["acceptance", "decision"]]) {
    const c = v[key];
    if (text(c?.[kind], word)) out[key] = { [kind]: c[kind], sha: text(c.sha, sha) ? c.sha : null, at: time(c.at) ? c.at : undefined };
  }
  const prefix = "https://github.com/" + v.repo + "/pull/";
  const pr = (url: unknown) => typeof url === "string" && url.startsWith(prefix) && /^\d+$/.test(url.slice(prefix.length));
  if (pr(v.pr)) out.pr = v.pr;
  if (v.reported) {
    const r = v.reported;
    row(r);
    const report: Row = {};
    for (const k of ["status", "step", "assessment"]) if (text(r[k], word)) report[k] = r[k];
    for (const k of ["unresolved", "update"]) if (typeof r[k] === "boolean") report[k] = r[k];
    if (time(r.at)) report.at = r.at;
    if (pr(r.pr)) report.pr = r.pr;
    if (text(r.attempt, attempt) && r.attempt === out.attempt) report.attempt = r.attempt;
    if (positive(r.criteria?.total) && Number.isSafeInteger(r.criteria.passed) && r.criteria.passed >= 0 && r.criteria.passed <= r.criteria.total)
      report.criteria = { passed: r.criteria.passed, total: r.criteria.total };
    out.reported = report;
  }
  return out;
}

function checkRunName(name: string, v: Row) {
  check(text(name, /^[\w-][\w.-]*\.json$/));
  // A legacy summary with an opaque filename is visible as history only, never matched to a board issue by filename.
  if (!name.includes("__")) {
    check(text(v.attempt, attempt) || positive(v.issue) && text(v.phase, word));
    return;
  }
  const [, stamp, suffix] = name.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)__(.+)\.json$/) ?? [];
  check(stamp && time(stamp.replace(/T(\d+)-(\d+)-(\d+)-/, "T$1:$2:$3.")));
  const prefix = slug(v.repo) + "__";
  check(suffix.startsWith(prefix));
  const rest = suffix.slice(prefix.length);
  if (v.phase === "triage") {
    check(v.issue === undefined && /^triage-\d+(?:-\d+)*$/.test(rest) &&
      (v.prs === undefined || Array.isArray(v.prs) && v.prs.every(positive) && rest === "triage-" + v.prs.join("-")));
  } else check(positive(v.issue) && text(v.phase, word) && rest === v.issue + "__" + v.phase);
}

/** Consume verifyArchive's bounded, authenticated factory snapshot. Validate even excluded repos before any writes. */
export function restoreRecords(snapshot: Snapshot, repos: string[], dest?: string, liveRepos = repos) {
  const now = Date.parse(snapshot.createdAt);
  check(snapshot.version === 1 && snapshot.kind === "factory" && Number.isFinite(now));
  const slugs = new Map(repos.map(repo => [slug(repo), repo]));
  check(slugs.size === repos.length && repos.every(repo => REPO_NAME.test(repo)));
  const live = new Set(liveRepos);
  const issues: { repo: string; issue: number; state: IssueState }[] = [];
  const runs = new Map<string, string>(), historyLines = { events: [] as string[], metrics: [] as string[] };
  let release: string | undefined;
  const names = new Set<string>();
  for (const e of [...snapshot.entries].sort((a, b) => a.path.localeCompare(b.path))) {
    check(!e.executable && !names.has(e.path));
    names.add(e.path);
    if (e.path === "factory/config.json") continue; // independently reviewed against current configuration
    const data = Buffer.from(e.data, "base64").toString("utf8");
    const daily = e.path.match(/^factory\/(metrics|events)\/(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (daily) {
      for (const line of data.trimEnd().split("\n")) {
        const v = JSON.parse(line);
        row(v);
        const stamp = v.t ?? v.at, ms = Date.parse(stamp);
        check(time(stamp) && new Date(ms).toISOString().slice(0, 10) === daily[2] &&
          ms >= now - FACTORY_HISTORY_DAYS * 86400000 && ms <= now + 86400000 && repos.includes(v.repo));
        const record = history(v);
        if (daily[1] === "events") {
          check(positive(v.issue) && (v.from == null || text(v.from, word)) && text(v.to, word));
          record.from = v.from ?? null;
          record.to = v.to;
          if (Array.isArray(v.needs) && v.needs.every(positive)) record.needs = v.needs;
        }
        if (live.has(v.repo)) historyLines[daily[1] as "events" | "metrics"].push(JSON.stringify({ ...record, t: stamp }));
      }
      continue;
    }
    const v = JSON.parse(data);
    row(v);
    if (e.path === "factory/version.json") {
      requireValid(v.sessionSchema === 1 && v.archiveSchema === 1 && text(v.release, word), "Unsupported factory version");
      release = v.release;
    } else if (e.path.startsWith("factory/runs/")) {
      const name = e.path.slice("factory/runs/".length);
      check(repos.includes(v.repo));
      checkRunName(name, v);
      const record = history(v);
      if (live.has(v.repo)) runs.set(name, JSON.stringify(record, null, 2) + "\n");
    } else {
      const match = e.path.match(/^factory\/state\/([\w.-]+)__([1-9]\d*)\.json$/);
      const repo = match && slugs.get(match[1]), issue = Number(match?.[2]);
      check(repo && positive(issue) && (v.repo === undefined || v.repo === repo) && (v.issue === undefined || v.issue === issue));
      const state = evidence(v);
      if (live.has(repo)) issues.push({ repo, issue, state });
    }
  }
  requireValid(release && names.has("factory/config.json"), "Incomplete factory snapshot");
  if (dest !== undefined) {
    directory(dest);
    for (const path of ["runs", "metrics.jsonl", "events.jsonl"]) check(!lstatSync(join(dest, path), { throwIfNoEntry: false }));
    const options = { mode: 0o600, flag: "wx" };
    if (runs.size) mkdirSync(join(dest, "runs"), { mode: 0o700 });
    for (const [name, data] of runs) writeFileSync(join(dest, "runs", name), data, options);
    for (const [key, lines] of Object.entries(historyLines))
      if (lines.length) writeFileSync(join(dest, key + ".jsonl"), lines.join("\n") + "\n", options);
  }
  return { release, issues, runs: runs.size, metrics: historyLines.metrics.length, events: historyLines.events.length };
}
