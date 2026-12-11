// Zeitleiste eines Issues für die Admin-Seite (#50): jeder Lauf mit Phase, Modus, Ergebnis, Dauer und Schritten, die
// Lücken dazwischen benannt, die Summen. Quellen: events.jsonl (Statuswechsel), metrics.jsonl (Läufe), runs/ (Grund
// eines Fehlschlags, Zusammenfassung) und eine lesende GraphQL-Abfrage (Titel, Links, PR; für Issues von vor
// events.jsonl auch die Label-Wechsel und Kommentare als Ersatz für die Statuswechsel).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gh } from "../runner/shell.ts";
import { readJobFile, redact } from "../runner/jobfiles.ts";
import { type Config } from "../runner/config.ts";
import {
  classify, completeHistory, dedupeFacts, eventsOf, headFacts, readJsonl, runSpan, totals,
  type Category, type Change, type HeadFact, type MetricRun, type StatusEvent, type Totals,
} from "./stats.ts";

const short = (s: unknown, max = 300) => redact(String(s ?? "")).replace(/\s+/g, " ").trim().slice(0, max);
const httpsUrl = (u: unknown): string | null => (typeof u === "string" && /^https:\/\//.test(u) ? u : null);
const nodes = (c: any): any[] => (Array.isArray(c?.nodes) ? c.nodes.filter(Boolean) : []);
const iso = (ms: number) => new Date(ms).toISOString();

export const metricsOf = (cfg: Config) => dedupeFacts(readJsonl<MetricRun>(join(cfg.dataDir, "metrics.jsonl")) ?? []);
export const eventsAll = (cfg: Config) => readJsonl<StatusEvent>(join(cfg.dataDir, "events.jsonl")) ?? [];

// ---------- Lauf-Zusammenfassungen (runs/) ----------

/** attempt: Schlüssel des Versuchs (#86); Zusammenfassungen von vor #86 haben keinen */
export type RunDetail = { at: number; phase: string; attempt?: string; summary?: string; question?: string; problem?: string; detail?: string };
const RUN_FILE = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z__(.+)__(\d+)__([a-z]+)\.json$/;

/** Zusammenfassungen eines Issues: Zeitpunkt aus dem Dateinamen, Grund und Ausschnitt eines Fehlschlags (bereinigt) */
export function runDetails(cfg: Config, repo: string, issue: number): RunDetail[] {
  const dir = join(cfg.dataDir, "runs");
  let files: string[] = [];
  try { files = readdirSync(dir); } catch { return []; }
  const slug = repo.replace("/", "__");
  const out: RunDetail[] = [];
  for (const f of files) {
    const m = f.match(RUN_FILE);
    if (!m || m[5] !== slug || Number(m[6]) !== issue) continue;
    try {
      const path = join(dir, f);
      if (statSync(path).size > 1_000_000) continue;
      const r = JSON.parse(readFileSync(path, "utf8"));
      const rep = r?.reported && typeof r.reported === "object" ? r.reported : {};
      const tail = (s: unknown) => (typeof s === "string" && s.trim() ? short(s.slice(-1500), 800) : "");
      const failed = r?.status === "failed" || !!r?.problem;
      out.push({
        at: Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`), phase: m[7],
        ...(typeof r?.attempt === "string" && /^[A-Za-z0-9._-]{1,200}$/.test(r.attempt) ? { attempt: r.attempt } : {}),
        ...(typeof rep.summary === "string" && rep.summary.trim() ? { summary: short(rep.summary, 600) } : {}),
        ...(typeof rep.question === "string" && rep.question.trim() ? { question: short(rep.question, 600) } : {}),
        ...(r?.problem ? { problem: short(r.problem, 600) } : {}),
        ...(failed ? { detail: tail(r?.result) || tail(r?.errTail) || tail(r?.containerLog) || undefined } : {}),
      });
    } catch {}
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Zusammenfassung zu einem Lauf aus metrics.jsonl. Seit #86 über den Schlüssel des Versuchs, genau eine (EC-5: zwei Läufe
 * derselben Phase kurz nacheinander). Ältere Läufe ohne Schlüssel: gleiche Phase, Datei höchstens 2 Minuten neben dem Ende,
 * nur unter den Zusammenfassungen ohne Schlüssel.
 */
export function detailFor(run: MetricRun, details: RunDetail[]): RunDetail | undefined {
  if (typeof run.attempt === "string" && run.attempt) return details.find((d) => d.attempt === run.attempt);
  const t = Date.parse(run.t);
  return details.filter((d) => !d.attempt && d.phase === run.phase && Math.abs(d.at - t) <= 120_000).sort((a, b) => Math.abs(a.at - t) - Math.abs(b.at - t))[0];
}

/** Fakten eines Versuchs für die Zeitleiste (#86); bei Läufen von vor #86 nur approximate */
export type RunFacts = {
  /** Spanne aus t − seconds abgeleitet (Zeilen ohne Docker-Zeiten): ungefähr (AK-14) */
  approximate?: boolean;
  attempt?: string; origin?: string; continues?: string; originMode?: string;
  startedAt?: string; endedAt?: string; reportedAt?: string;
  /** Zeitpunkt, zu dem der Runner den Lauf ausgewertet hat (t in metrics.jsonl) */
  evaluatedAt?: string;
  answerAt?: string; readyAt?: string;
  stepLog?: { step: string; at: string }[];
  buildCheck?: { result: string; sha: string | null; at: string };
  acceptance?: { decision: string; sha: string | null; at: string };
};
const isoOrNull = (s: unknown) => (typeof s === "string" && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : undefined);
const hex = (s: unknown) => (typeof s === "string" && /^[0-9a-f]{7,64}$/i.test(s) ? s.toLowerCase() : null);
const key = (s: unknown) => (typeof s === "string" && /^[A-Za-z0-9._-]{1,200}$/.test(s) ? s : undefined);
export function runFacts(r: MetricRun): RunFacts {
  if (runSpan(r).approximate) return { approximate: true };
  const out: RunFacts = { evaluatedAt: isoOrNull(r.t) };
  const put = <K extends keyof RunFacts>(k: K, v: RunFacts[K] | undefined) => { if (v !== undefined) out[k] = v; };
  put("attempt", key(r.attempt)); put("continues", key(r.continues));
  put("origin", typeof r.origin === "string" && /^[a-z]{1,20}$/.test(r.origin) ? r.origin : undefined);
  put("originMode", typeof r.originMode === "string" && /^[a-z-]{1,40}$/.test(r.originMode) ? r.originMode : undefined);
  put("startedAt", isoOrNull(r.startedAt)); put("endedAt", isoOrNull(r.endedAt)); put("reportedAt", isoOrNull(r.reportedAt));
  put("answerAt", isoOrNull(r.answerAt)); put("readyAt", isoOrNull(r.readyAt));
  if (Array.isArray(r.stepLog)) {
    const steps = r.stepLog.filter((s) => typeof s?.step === "string" && /^[a-z][a-z-]{0,39}$/.test(s.step) && isoOrNull(s.at))
      .map((s) => ({ step: s.step, at: isoOrNull(s.at)! }));
    if (steps.length) out.stepLog = steps;
  }
  if (r.buildCheck && typeof r.buildCheck === "object") {
    out.buildCheck = { result: short(r.buildCheck.result, 20), sha: hex(r.buildCheck.sha), at: isoOrNull(r.buildCheck.at) ?? out.evaluatedAt ?? "" };
  }
  if (r.acceptance && typeof r.acceptance === "object") {
    out.acceptance = { decision: short(r.acceptance.decision, 20), sha: hex(r.acceptance.sha), at: isoOrNull(r.acceptance.at) ?? out.evaluatedAt ?? "" };
  }
  return out;
}

// ---------- Zeitleiste ----------

export type Entry =
  | { kind: "start"; at: string }
  | ({ kind: "run"; at: string; ms: number; phase: string; mode: string; result: string; turns: number | null; summary?: string; question?: string; problem?: string; detail?: string } & RunFacts)
  | { kind: "gap"; at: string; ms: number; category: Category; status: string | null; needs?: number[] }
  | { kind: "comment"; at: string; login: string; url: string | null }
  /** Ergebnis des CI-Gates für einen Commit (#59); rebase: der Commit ist der Rebase, um den der Runner GitHub gebeten hat (#60) */
  /** head: voller SHA (#86; fehlt in Zeilen von vorher) */
  | { kind: "ci"; at: string; result: string; sha: string; rebase?: boolean; head?: string }
  | { kind: "end"; at: string };

export type Timeline = {
  repo: string; issue: number; title: string; url: string; status: string | null;
  /** events: aus events.jsonl; github: Issue älter als events.jsonl, Statuswechsel aus den Label-Wechseln auf GitHub */
  source: "events" | "github";
  open: boolean; start: string | null; end: string | null; totals: Totals; entries: Entry[];
  links: { pr?: string; checks?: string; preview?: string };
  /** Fakten je Head-Commit (#86): gebaut, CI-Gate, Abnahme, accepted nur mit beidem für denselben SHA. Leer vor #86. */
  heads: HeadFact[];
  error?: string;
};

export type IssueGraph = {
  title?: string; url?: string; createdAt?: string; closedAt?: string | null; labels?: string[];
  labelEvents: { at: string; label: string }[];
  comments: { at: string; login: string; url: string | null; marked: boolean; body: string }[];
  prs: { number: number; url: string; state: string; mergedAt: string | null }[];
};

const NEEDS_MARK = /<!-- software-factory-needs:([\d\s,]*)-->/;

/** Statuswechsel aus den Label-Wechseln auf GitHub (für Issues von vor events.jsonl). Beginn: Label der Factory. */
export function changesFromGithub(g: IssueGraph, label: string): { start: number | null; changes: Change[] } {
  const evs = [...g.labelEvents].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const handed = evs.find((e) => e.label === label) ?? evs.find((e) => e.label.startsWith("factory:"));
  const start = handed ? Date.parse(handed.at) : g.createdAt ? Date.parse(g.createdAt) : null;
  const changes: Change[] = [];
  for (const e of evs) {
    if (!e.label.startsWith("factory:")) continue;
    const to = e.label.slice("factory:".length);
    const at = Date.parse(e.at);
    let needs: number[] | undefined;
    if (to === "waiting") {
      const c = g.comments.find((c) => c.marked && Math.abs(Date.parse(c.at) - at) <= 5 * 60_000 && NEEDS_MARK.test(c.body));
      const m = c?.body.match(NEEDS_MARK);
      if (m) needs = m[1].split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
    }
    changes.push({ at, to, ...(needs?.length ? { needs } : {}) });
  }
  return { start, changes };
}

/**
 * Die Zeitleiste aus Statuswechseln und Läufen. Offenes Issue: bis `now`. Fertig: bis zum Wechsel auf done.
 * Die Summe der Abschnitte ist genau die Gesamtzeit (siehe classify in stats.ts).
 */
export function buildTimeline(input: {
  repo: string; issue: number; label: string; events: StatusEvent[]; runs: MetricRun[]; details: RunDetail[]; graph: IssueGraph | null;
  now?: number; preview?: string | null;
}): Timeline {
  const { repo, issue, graph } = input;
  const now = input.now ?? Date.now();
  const evs = eventsOf(input.events, repo, issue);
  let source: Timeline["source"] = "events";
  let start: number | null;
  let changes: Change[];
  if (completeHistory(evs)) {
    start = Date.parse(evs[0].t);
    changes = evs.map((e) => ({ at: Date.parse(e.t), to: e.to, ...(e.needs?.length ? { needs: e.needs } : {}) }));
  } else {
    source = "github";
    // Älter als events.jsonl: Die Label-Wechsel auf GitHub enthalten alle Statuswechsel, auch die späteren
    const fromGithub = graph ? changesFromGithub(graph, input.label) : { start: null, changes: [] as Change[] };
    start = fromGithub.start;
    changes = fromGithub.changes;
    // Label factory gesetzt, Status noch keiner: Der Runner setzt beim nächsten Durchlauf "new"
    if (start !== null && (!changes.length || changes[0].at > start)) changes = [{ at: start, to: "new" }, ...changes];
  }
  const runs = dedupeFacts(input.runs.filter((r) => r.repo === repo && r.issue === issue));
  if (start === null && runs.length) start = Math.min(...runs.map((r) => runSpan(r).start));
  const doneAt = changes.find((c) => c.to === "done")?.at
    ?? (graph?.prs.find((p) => p.mergedAt)?.mergedAt ? Date.parse(graph.prs.find((p) => p.mergedAt)!.mergedAt!) : undefined);
  const open = doneAt === undefined;
  const end = open ? now : doneAt!;
  const status = changes.length ? changes[changes.length - 1].to : graph?.labels?.find((l) => l.startsWith("factory:"))?.slice(8) ?? null;
  const segments = start !== null ? classify(changes, runs, start, end) : [];
  const entries: Entry[] = [];
  if (start !== null) entries.push({ kind: "start", at: iso(start) });
  for (const s of segments) {
    if (s.run) {
      const d = detailFor(s.run, input.details);
      entries.push({
        kind: "run", at: iso(s.start), ms: s.end - s.start, phase: s.run.phase, mode: s.run.mode ?? "new", result: s.run.status,
        turns: s.run.turns ?? null, ...runFacts(s.run),
        ...(d?.summary ? { summary: d.summary } : {}), ...(d?.question ? { question: d.question } : {}),
        ...(d?.problem ? { problem: d.problem } : {}), ...(d?.detail ? { detail: d.detail } : {}),
      });
    } else {
      entries.push({ kind: "gap", at: iso(s.start), ms: s.end - s.start, category: s.category, status: s.status, ...(s.needs ? { needs: s.needs } : {}) });
    }
  }
  // Kommentare von Menschen (nur aus GitHub, ohne Inhalt): wann geantwortet oder etwas gewünscht wurde
  for (const c of graph?.comments ?? []) {
    const at = Date.parse(c.at);
    if (c.marked || start === null || at < start || at > end) continue;
    entries.push({ kind: "comment", at: c.at, login: short(c.login, 60), url: httpsUrl(c.url) });
  }
  for (const w of runs.filter((r) => r.kind === "ci")) {
    const at = Date.parse(w.t);
    if (start === null || !(at >= start && at <= end)) continue;
    entries.push({ kind: "ci", at: w.t, result: short(w.result, 20), sha: short(w.sha, 12), ...((w as any).rebase ? { rebase: true } : {}),
      ...(hex(w.head) ? { head: hex(w.head)! } : {}) });
  }
  if (!open) entries.push({ kind: "end", at: iso(end) });
  const order = { start: 0, comment: 1, ci: 1, gap: 2, run: 2, end: 3 } as const;
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || order[a.kind] - order[b.kind]);
  const pr = graph?.prs.find((p) => p.state === "OPEN") ?? graph?.prs.find((p) => p.mergedAt) ?? graph?.prs[0];
  return {
    repo, issue, title: short(graph?.title ?? "", 200), url: httpsUrl(graph?.url) ?? `https://github.com/${repo}/issues/${issue}`,
    status, source, open, start: start !== null ? iso(start) : null, end: iso(end), totals: totals(segments), entries,
    links: {
      ...(pr && httpsUrl(pr.url) ? { pr: pr.url, checks: `${pr.url}/checks` } : {}),
      ...(input.preview ? { preview: input.preview } : {}),
    },
    heads: headFacts(runs, repo, issue),
  };
}

// ---------- GitHub (lesend) ----------

export const ISSUE_QUERY = `query($owner: String!, $name: String!, $number: Int!, $head: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      title url createdAt closedAt
      labels(first: 20) { nodes { name } }
      timelineItems(itemTypes: [LABELED_EVENT, ISSUE_COMMENT], first: 250) {
        nodes { __typename ... on LabeledEvent { createdAt label { name } } ... on IssueComment { createdAt url body author { login } } }
      }
    }
    pullRequests(headRefName: $head, first: 5, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number url state mergedAt } }
  }
}`;

export function parseIssueGraph(data: any): IssueGraph | null {
  const r = data?.data?.repository;
  const i = r?.issue;
  if (!i) return null;
  const items = nodes(i.timelineItems);
  return {
    title: i.title, url: i.url, createdAt: i.createdAt, closedAt: i.closedAt ?? null,
    labels: nodes(i.labels).map((l: any) => String(l.name ?? "")),
    labelEvents: items.filter((n) => n.__typename === "LabeledEvent" && n.label?.name).map((n) => ({ at: n.createdAt, label: String(n.label.name) })),
    comments: items.filter((n) => n.__typename === "IssueComment").map((n) => ({
      at: n.createdAt, login: String(n.author?.login ?? ""), url: n.url ?? null,
      marked: String(n.body ?? "").includes("<!-- software-factory"), body: String(n.body ?? "").slice(0, 20_000),
    })),
    prs: nodes(r.pullRequests).map((p: any) => ({ number: p.number, url: p.url, state: p.state, mergedAt: p.mergedAt ?? null })),
  };
}

const TIMELINE_TTL_MS = 60_000;
const graphCache = new Map<string, { at: number; graph: IssueGraph | null; error?: string }>();
export const resetTimelineCache = () => graphCache.clear();

/** Zeitleiste eines Issues. GitHub nicht erreichbar: aus den Dateien des Servers, mit Hinweis. */
export async function issueTimeline(cfg: Config, repo: string, issue: number, preview: string | null = null, now = Date.now()): Promise<Timeline> {
  const key = `${repo}#${issue}`;
  let hit = graphCache.get(key);
  if (!hit || now - hit.at >= TIMELINE_TTL_MS) {
    const [owner, name] = repo.split("/");
    try {
      const out = await gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${issue}`,
        "-f", `head=factory/${issue}`, "-f", `query=${ISSUE_QUERY}`]);
      const graph = parseIssueGraph(JSON.parse(out));
      hit = { at: now, graph, ...(graph ? {} : { error: "issue not found" }) };
    } catch (e) {
      hit = { at: now, graph: null, error: short(e instanceof Error ? e.message : e, 300) };
    }
    graphCache.set(key, hit);
  }
  const t = buildTimeline({ repo, issue, label: cfg.label, events: eventsAll(cfg), runs: metricsOf(cfg), details: runDetails(cfg, repo, issue),
    graph: hit.graph, now, preview });
  return hit.error ? { ...t, error: hit.error } : t;
}

// ---------- Live-Angaben für "In Arbeit" ----------

/** Schritt des laufenden Jobs (status.json im Job-Ordner; der Container schreibt sie, daher wie im Runner gelesen) */
export function currentStep(cfg: Config, repo: string, issue: number): string | null {
  const text = readJobFile(join(cfg.dataDir, "jobs", `${repo.replace("/", "__")}__${issue}`, "status.json"), 10_000);
  try { const s = JSON.parse(text ?? ""); return typeof s?.step === "string" && s.step.trim() ? short(s.step, 80) : null; } catch { return null; }
}

/**
 * Wartet der Runner auf CI (#59)? Aus dem Zustand des Runners je Issue (state/<repo>__<n>.json): ein CI-Gate ohne Ergebnis,
 * oder grün, während die bestandene Abnahme bzw. das Update noch auf den nächsten Durchlauf wartet.
 */
export function ciWaiting(cfg: Config, repo: string, issue: number): boolean {
  try {
    const s = JSON.parse(readFileSync(join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${issue}.json`), "utf8"));
    return !!s?.ci?.sha && !s.ci.result;
  } catch { return false; }
}

/** Abhängigkeiten eines wartenden Issues aus der letzten Zeile "waiting" in events.jsonl */
export function needsOf(events: StatusEvent[], repo: string, issue: number): number[] {
  const last = eventsOf(events, repo, issue).filter((e) => e.to === "waiting").pop();
  return Array.isArray(last?.needs) ? last!.needs.filter((n) => Number.isSafeInteger(n) && n > 0) : [];
}
