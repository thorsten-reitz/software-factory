// Zeitleiste eines Issues für die Admin-Seite (#50): jeder Lauf mit Phase, Modus, Ergebnis, Dauer und Schritten, die
// Lücken dazwischen benannt, die Summen. Quellen: events.jsonl (Statuswechsel), metrics.jsonl (Läufe), runs/ (Grund
// eines Fehlschlags, Zusammenfassung) und eine lesende GraphQL-Abfrage (Titel, Links, PR; für Issues von vor
// events.jsonl auch die Label-Wechsel und Kommentare als Ersatz für die Statuswechsel).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gh } from "../runner/shell.ts";
import { readJobFile, redact } from "../runner/jobfiles.ts";
import { type Config } from "../runner/config.ts";
import { indexRowOf, parseIndex, specListed, specRefOf, type IndexRow } from "../runner/feature-index.ts";
import { readDelivery, type Delivery, type MergeFacts } from "./board.ts";
import {
  ABSORB_MS, classify, completeHistory, dedupeFacts, eventsOf, headFacts, readJsonl, runSpan, totals,
  type Category, type Change, type HeadFact, type Segment, type MetricRun, type StatusEvent, type Totals,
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

/** Laufender Container (Labels des Versuchs, #86) */
export type LiveRun = { phase: string; mode: string; startedAt: string; attempt?: string; readyAt?: string; slotWait?: boolean };

/**
 * Wartete ein Lauf vor dem Start auf einen freien Platz? Seit sf.slot-wait steht es im Lauf. Ältere Zeilen: nur wenn readyAt
 * deutlich (ABSORB_MS) vor dem Start liegt; so früh schreibt es nur markReady. Sonst unbekannt (null), kein Grund.
 */
export function slotWaitOf(r: MetricRun): boolean | null {
  if (typeof r.slotWait === "boolean") return r.slotWait;
  const ready = Date.parse(r.readyAt ?? ""), start = Date.parse(r.startedAt ?? "");
  return Number.isFinite(ready) && Number.isFinite(start) && start - ready >= ABSORB_MS ? true : null;
}

export type Entry =
  | { kind: "start"; at: string }
  | ({ kind: "run"; at: string; ms: number; phase: string; mode: string; result: string; turns: number | null; summary?: string; question?: string; problem?: string; detail?: string } & RunFacts)
  /** until: die Wartezeit ist zu Ende (fehlt: sie dauert an); reason "slot": belegt, dass kein Platz frei war (#86) */
  | { kind: "gap"; at: string; ms: number; category: Category; status: string | null; needs?: number[]; until?: string; reason?: "slot" }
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
  /** Belege aus git und GitHub (#87): Roadmap- und Spec-Gate, Reviews, Freigabe getrennt vom Merge */
  evidence: Evidence;
  error?: string;
};

export type GraphReview = { id: number | null; login: string; state: string; at: string | null; url: string | null; commit: string | null };
export type GraphPr = {
  number: number; url: string; state: string; mergedAt: string | null;
  head?: string | null; base?: string | null; mergeCommit?: string | null; reviews?: GraphReview[]; reviewsTruncated?: boolean;
};
export type IssueGraph = {
  title?: string; url?: string; createdAt?: string; closedAt?: string | null; labels?: string[];
  labelEvents: { at: string; label: string }[];
  comments: { at: string; login: string; url: string | null; marked: boolean; body: string }[];
  prs: GraphPr[];
  /** Seit #87: Text des Issues (für die Zeile "Spec:"), Login der Seite, Standard-Branch, Lücken der Antwort */
  body?: string; viewer?: string | null; defaultBranch?: string | null;
  timelineTruncated?: boolean; partial?: string[];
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
  /** Roadmap- und Spec-Gate (#87), schon gelesen; fehlt: unbekannt */
  gates?: FeatureGates | null;
  /** Releases und Deploys dieses Merges (#88), schon gelesen */
  delivery?: Delivery | null;
  /** Darf dieser Login freigeben? (Entscheidung "only trusted comments count": Login der Factory oder allowedUsers) */
  trusted?: (login: string) => boolean;
  /** Laufender Container dieses Issues: zählt als Lauf bis jetzt (sonst stünde die Zeit als Warten da) */
  live?: LiveRun | null;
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
  const live = input.live && Number.isFinite(Date.parse(input.live.startedAt)) && Date.parse(input.live.startedAt) <= now ? input.live : null;
  if (live) runs.push({ t: iso(now), repo, issue, phase: live.phase, mode: live.mode, status: "running", seconds: (now - Date.parse(live.startedAt)) / 1000,
    startedAt: iso(Date.parse(live.startedAt)), endedAt: iso(now), ...(live.attempt ? { attempt: live.attempt } : {}),
    ...(live.readyAt ? { readyAt: live.readyAt } : {}), ...(live.slotWait !== undefined ? { slotWait: live.slotWait } : {}) } as MetricRun);
  if (start === null && runs.length) start = Math.min(...runs.map((r) => runSpan(r).start));
  const doneAt = changes.find((c) => c.to === "done")?.at
    ?? (graph?.prs.find((p) => p.mergedAt)?.mergedAt ? Date.parse(graph.prs.find((p) => p.mergedAt)!.mergedAt!) : undefined);
  const open = doneAt === undefined;
  const end = open ? now : doneAt!;
  const status = changes.length ? changes[changes.length - 1].to : graph?.labels?.find((l) => l.startsWith("factory:"))?.slice(8) ?? null;
  const segments = start !== null ? classify(changes, runs, start, end) : [];
  const entries: Entry[] = [];
  if (start !== null) entries.push({ kind: "start", at: iso(start) });
  // Eine Wartezeit ist eine Zeile: aufeinanderfolgende Wartezeiten auf einen Platz (z. B. new, dann checking) zusammen
  const lines: Segment[] = [];
  for (const s of segments) {
    const p = lines[lines.length - 1];
    if (p && !p.run && !s.run && p.category === "queued" && s.category === "queued") p.end = s.end;
    else lines.push({ ...s });
  }
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i], next = lines[i + 1];
    if (s.run) {
      const d = detailFor(s.run, input.details);
      entries.push({
        kind: "run", at: iso(s.start), ms: s.end - s.start, phase: s.run.phase, mode: s.run.mode ?? "new", result: s.run.status,
        turns: s.run.turns ?? null, ...runFacts(s.run),
        ...(d?.summary ? { summary: d.summary } : {}), ...(d?.question ? { question: d.question } : {}),
        ...(d?.problem ? { problem: d.problem } : {}), ...(d?.detail ? { detail: d.detail } : {}),
      });
    } else {
      const ended = !!next || !open;
      const slot = s.category === "queued" && next?.run && slotWaitOf(next.run);
      entries.push({ kind: "gap", at: iso(s.start), ms: s.end - s.start, category: s.category, status: s.status, ...(s.needs ? { needs: s.needs } : {}),
        ...(ended ? { until: iso(s.end) } : {}), ...(slot ? { reason: "slot" as const } : {}) });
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
    evidence: evidenceOf(graph, input.gates ?? null, input.trusted ?? (() => false), input.delivery ?? null),
  };
}

// ---------- Belege aus git und GitHub (#87) ----------
// Für die Phasen, die der Runner nicht sieht: wann ein Feature in die Roadmap kam (erster Commit auf dem Standard-Branch
// mit der ID in features/INDEX.md), wann seine Spec zum ersten Mal vollständig war (Zeile nach "Roadmap" und Spec-Datei
// vorhanden), wann ein Mensch den PR freigegeben hat, und getrennt davon der Merge. Ohne Beleg: unbekannt, nie geschätzt.
// Datum im Kopf der Spec und Dateizeiten zählen nie.

/** Güte einer Zeit (AK-13): Quellzeit, beobachtet, ungefähr, unbekannt */
export type Quality = "source" | "observed" | "approx" | "unknown";
/** commit: Commit-Zeit; pr-merge: Merge des PRs, mit dem der Commit auf den Standard-Branch kam; review, pr: GitHub */
export type GateSource = "commit" | "pr-merge" | "review" | "pr" | "none";
/** Ein Gate mit Beleg. at null: Zeit unbekannt (die Seite zeichnet nichts). firstObserved: lag schon vor dem ältesten gelesenen Commit vor. */
export type Gate = { at: string | null; quality: Quality; source: GateSource; url: string | null; commit?: string; firstObserved?: boolean };
export type FeatureGates = { planned: Gate; specified: Gate; incomplete: string[] };
/** Ein Review in der Geschichte. counts: zählt als Freigabe; sonst why (zurückgezogen, veraltet, …) */
export type ReviewFact = {
  id: number | null; login: string; state: "approved" | "changes" | "dismissed" | "pending"; at: string | null; url: string | null;
  commit: string | null; counts: boolean; why?: "outdated" | "withdrawn" | "untrusted" | "dismissed" | "pending" | "closed";
};
export type Evidence = {
  /** Die eine Spec aus der Zeile "Spec:" im Issue; null: keine (z. B. Bug) */
  spec: { id: string; path: string } | null;
  planned: Gate; specified: Gate;
  /** PR der Zeile: gemergt vor offen vor neuestem */
  pr: { number: number; url: string | null; state: string; head: string | null } | null;
  reviews: ReviewFact[];
  /** Wirksame Freigabe eines vertrauenswürdigen Menschen für den Head des PRs; null: nicht belegt */
  approved: (Gate & { review: number | null; login: string }) | null;
  /** Merge als eigene Tatsache (mergedAt) */
  merged: { at: string; url: string | null; commit: string | null; pr: number } | null;
  /** Issue geschlossen ohne Merge: weder freigegeben noch ausgeliefert (EC-2) */
  closedUnmerged: boolean;
  /** Releases und Deploys mit Beleg (#88); null: kein Merge, nichts nach dem Merge */
  delivery: Delivery | null;
  /** Was fehlt (AK-14): Codes, die Seite nennt sie als "unvollständig" */
  incomplete: string[];
};

export const UNKNOWN_GATE: Gate = { at: null, quality: "unknown", source: "none", url: null };
const sha = (s: unknown) => (typeof s === "string" && /^[0-9a-f]{40}$/i.test(s) ? s.toLowerCase() : null);
const REVIEW_STATE: Record<string, ReviewFact["state"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", DISMISSED: "dismissed", PENDING: "pending" };

/** PR der Zeile: der gemergte, sonst der offene, sonst der neueste */
const prOf = (g: IssueGraph | null) => g?.prs.find((p) => p.mergedAt) ?? g?.prs.find((p) => p.state === "OPEN") ?? g?.prs[0] ?? null;

/**
 * Reviews eines PRs (AK-11). Eine Freigabe zählt nur, wenn ein vertrauenswürdiger Mensch sie für den Head des PRs gegeben
 * hat (beim gemergten PR: der Head beim Merge), sie nicht verworfen ist und derselbe Mensch sie nicht später mit "Änderungen
 * gewünscht" zurückgenommen hat. Kommentare ohne Urteil stehen nicht in der Geschichte; ein begonnenes Review (PENDING) zählt nie.
 */
export function reviewFacts(pr: GraphPr | null, trusted: (login: string) => boolean, closedUnmerged = false): ReviewFact[] {
  const head = sha(pr?.head);
  const list = [...(pr?.reviews ?? [])].filter((r) => REVIEW_STATE[r.state])
    .sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
  return list.map((r, i) => {
    const state = REVIEW_STATE[r.state];
    const fact: ReviewFact = { id: r.id, login: short(r.login, 60), state, at: r.at, url: httpsUrl(r.url), commit: sha(r.commit), counts: false };
    if (state === "pending") fact.why = "pending";
    else if (state === "dismissed") fact.why = "dismissed";
    else if (state === "approved") {
      const later = list.slice(i + 1).some((x) => x.login.toLowerCase() === r.login.toLowerCase() && x.state === "CHANGES_REQUESTED");
      if (!trusted(r.login)) fact.why = "untrusted";
      else if (later) fact.why = "withdrawn";
      else if (!head || fact.commit !== head) fact.why = "outdated";
      else if (closedUnmerged) fact.why = "closed";
      else fact.counts = true;
    }
    return fact;
  });
}

/** Alle Belege einer Zeile aus der Antwort von GitHub und den gelesenen Gates. Rein, ohne GitHub. */
export function evidenceOf(graph: IssueGraph | null, gates: FeatureGates | null, trusted: (login: string) => boolean, delivery: Delivery | null = null): Evidence {
  const ref = specRefOf(graph?.body);
  const pr = prOf(graph);
  const mergedPr = graph?.prs.find((p) => p.mergedAt) ?? null;
  const closedUnmerged = !!graph?.closedAt && !mergedPr;
  const reviews = reviewFacts(pr, trusted, closedUnmerged);
  const first = reviews.find((r) => r.counts);
  const incomplete = [...(graph?.partial ?? [])];
  if (graph?.timelineTruncated) incomplete.push("timeline-truncated");
  if (pr?.reviewsTruncated) incomplete.push("reviews-truncated");
  if (ref === "ambiguous") incomplete.push("spec-ambiguous");
  incomplete.push(...(gates?.incomplete ?? []));
  if (mergedPr) incomplete.push(...(delivery?.incomplete ?? []));
  return {
    spec: ref && ref !== "ambiguous" ? ref : null,
    planned: gates?.planned ?? UNKNOWN_GATE, specified: gates?.specified ?? UNKNOWN_GATE,
    pr: pr ? { number: pr.number, url: httpsUrl(pr.url), state: short(pr.state, 20), head: sha(pr.head) } : null,
    reviews,
    approved: first ? { at: first.at, quality: first.at ? "source" : "unknown", source: "review", url: first.url, review: first.id, login: first.login,
      ...(first.commit ? { commit: first.commit } : {}) } : null,
    merged: mergedPr ? { at: mergedPr.mergedAt!, url: httpsUrl(mergedPr.url), commit: sha(mergedPr.mergeCommit), pr: mergedPr.number } : null,
    closedUnmerged,
    delivery: mergedPr ? delivery : null,
    incomplete: [...new Set(incomplete)],
  };
}

// ---------- Gates aus der Geschichte des Standard-Branches (lesend, gecacht) ----------

const INDEX_PATH = "features/INDEX.md";
/** Seiten zu je 100 Commits je Pfad; mehr: Geschichte abgeschnitten (AK-14) */
const HISTORY_PAGES = 3;
/** Commits je Runde der Suche; die Bedingung "steht im Index" bzw. "Spec vollständig" gilt ab einem Commit dauerhaft */
const PROBES = 10;
const PROBE_ROUNDS = 4;

export const HISTORY_QUERY = `query($owner: String!, $name: String!, $idx: String!, $spec: String!, $ci: String, $cs: String, $mi: Boolean!, $ms: Boolean!) {
  repository(owner: $owner, name: $name) { defaultBranchRef { name target { ... on Commit {
    indexHistory: history(first: 100, path: $idx, after: $ci) @include(if: $mi) { pageInfo { hasNextPage endCursor } nodes { oid committedDate url } }
    specHistory: history(first: 100, path: $spec, after: $cs) @include(if: $ms) { pageInfo { hasNextPage endCursor } nodes { oid committedDate url } }
  } } } }
}`;

/** Abfrage für INDEX.md und die Spec-Datei an einzelnen Commits. Ausdrücke als Variablen. */
export function probeQuery(oids: string[], specPath: string): { query: string; vars: string[] } {
  const decl = ["$owner: String!", "$name: String!"];
  const vars: string[] = [];
  const fields: string[] = [];
  oids.forEach((oid, i) => {
    decl.push(`$i${i}: String!`, `$s${i}: String!`);
    vars.push("-f", `i${i}=${oid}:${INDEX_PATH}`, "-f", `s${i}=${oid}:${specPath}`);
    fields.push(`probeIndex${i}: object(expression: $i${i}) { ... on Blob { text } } probeSpec${i}: object(expression: $s${i}) { ... on Blob { byteSize } }`);
  });
  return { query: `query(${decl.join(", ")}) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`, vars };
}

export function landingQuery(oids: string[]): { query: string; vars: string[] } {
  const decl = ["$owner: String!", "$name: String!"];
  const vars: string[] = [];
  const fields = oids.map((oid, i) => {
    decl.push(`$o${i}: GitObjectID!`);
    vars.push("-f", `o${i}=${oid}`);
    return `landing${i}: object(oid: $o${i}) { ... on Commit { associatedPullRequests(first: 5) { nodes { number url mergedAt baseRefName } } } }`;
  });
  return { query: `query(${decl.join(", ")}) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`, vars };
}

type Commit = { oid: string; at: string; url: string | null };
type Probe = { listed: boolean; complete: boolean };

/**
 * Erster Index, ab dem `pred` gilt, in einer Liste, in der die Bedingung ab einem Punkt dauerhaft gilt. Je Runde werden
 * höchstens PROBES Punkte gelesen (eine Abfrage für beide Suchen). n: keiner; undefined: nach PROBE_ROUNDS nicht entschieden.
 */
async function firstWhere(n: number, preds: ((p: Probe) => boolean)[], read: (idx: number[]) => Promise<Map<number, Probe>>): Promise<(number | undefined)[]> {
  const known = new Map<number, Probe>();
  const ranges = preds.map(() => ({ lo: 0, hi: n }));
  for (let round = 0; round < PROBE_ROUNDS && ranges.some((r) => r.lo < r.hi); round++) {
    const want = new Set<number>();
    for (const r of ranges) {
      if (r.lo >= r.hi) continue;
      if (r.hi === n) want.add(n - 1);
      if (r.hi - r.lo <= PROBES) for (let i = r.lo; i < r.hi; i++) want.add(i);
      else for (let j = 1; j <= PROBES; j++) want.add(r.lo + Math.floor((j * (r.hi - r.lo)) / (PROBES + 1)));
    }
    const fresh = [...want].filter((i) => !known.has(i));
    for (const [i, p] of await read(fresh)) known.set(i, p);
    preds.forEach((pred, k) => {
      const r = ranges[k];
      const pts = [...known.keys()].filter((i) => i >= r.lo && i < r.hi).sort((a, b) => a - b);
      const t = pts.find((i) => pred(known.get(i)!));
      if (t !== undefined) r.hi = t;
      const f = pts.filter((i) => i < r.hi && !pred(known.get(i)!)).pop();
      if (f !== undefined) r.lo = f + 1;
    });
  }
  return ranges.map((r) => (r.lo >= r.hi ? r.lo : undefined));
}

async function graphql(repo: string, query: string, vars: string[]): Promise<any> {
  const [owner, name] = repo.split("/");
  const d = JSON.parse(await gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, ...vars, "-f", `query=${query}`]));
  if (!d?.data?.repository) throw new Error(short(d?.errors?.[0]?.message ?? "repository not found", 200));
  return d.data.repository;
}

/**
 * Roadmap- und Spec-Gate einer Spec (AK-8). Liest die Geschichte von INDEX.md und der Spec-Datei auf dem Standard-Branch
 * (höchstens HISTORY_PAGES Seiten), sucht den ersten Commit, an dem die ID im Index steht bzw. die Spec vollständig ist,
 * und für diese Commits den PR, mit dem sie auf den Standard-Branch kamen (Zeit = dessen Merge). Spätere Textänderungen
 * verschieben nichts. Lag die Zeile schon vor dem ältesten gelesenen Commit vor: "zuerst gesehen" und unvollständig.
 */
export async function featureGates(repo: string, spec: { id: string; path: string }): Promise<FeatureGates> {
  const incomplete: string[] = [];
  const commits = new Map<string, Commit>();
  let branch: string | null = null;
  let truncated = false;
  try {
    let ci: string | null = null, cs: string | null = null, mi = true, ms = true;
    for (let page = 0; page < HISTORY_PAGES && (mi || ms); page++) {
      const r = await graphql(repo, HISTORY_QUERY, ["-f", `idx=${INDEX_PATH}`, "-f", `spec=${spec.path}`,
        ...(ci ? ["-f", `ci=${ci}`] : ["-F", "ci=null"]), ...(cs ? ["-f", `cs=${cs}`] : ["-F", "cs=null"]), "-F", `mi=${mi}`, "-F", `ms=${ms}`]);
      branch = typeof r.defaultBranchRef?.name === "string" ? r.defaultBranchRef.name : branch;
      const t = r.defaultBranchRef?.target ?? {};
      for (const h of [t.indexHistory, t.specHistory]) {
        for (const c of nodes(h)) if (sha(c.oid) && isoOrNull(c.committedDate)) commits.set(c.oid, { oid: sha(c.oid)!, at: isoOrNull(c.committedDate)!, url: httpsUrl(c.url) });
      }
      mi = mi && !!t.indexHistory?.pageInfo?.hasNextPage; ci = t.indexHistory?.pageInfo?.endCursor ?? null;
      ms = ms && !!t.specHistory?.pageInfo?.hasNextPage; cs = t.specHistory?.pageInfo?.endCursor ?? null;
    }
    truncated = mi || ms;
  } catch {
    return { planned: UNKNOWN_GATE, specified: UNKNOWN_GATE, incomplete: ["history-error"] };
  }
  // Älteste zuerst (bei gleicher Zeit bleibt die Reihenfolge von GitHub, umgekehrt)
  const list = [...commits.values()].reverse().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!list.length) return { planned: UNKNOWN_GATE, specified: UNKNOWN_GATE, incomplete: truncated ? ["history-truncated"] : [] };
  let found: (number | undefined)[];
  try {
    found = await firstWhere(list.length, [(p) => p.listed, (p) => p.complete], async (idx) => {
      const out = new Map<number, Probe>();
      if (!idx.length) return out;
      const { query, vars } = probeQuery(idx.map((i) => list[i].oid), spec.path);
      const r = await graphql(repo, query, vars);
      idx.forEach((i, k) => {
        const text = typeof r[`probeIndex${k}`]?.text === "string" ? r[`probeIndex${k}`].text : "";
        const row = text ? indexRowOf(text, spec.id) : null;
        out.set(i, { listed: !!row, complete: specListed(row) && Number.isInteger(r[`probeSpec${k}`]?.byteSize) });
      });
      return out;
    });
  } catch {
    return { planned: UNKNOWN_GATE, specified: UNKNOWN_GATE, incomplete: ["history-error"] };
  }
  // Mit welchem PR kam der Commit auf den Standard-Branch? Dessen Merge ist die Zeit des Gates.
  const hits = [...new Set(found.filter((i): i is number => i !== undefined && i < list.length && !(i === 0 && truncated)))];
  const landing = new Map<number, { at: string; url: string | null } | null>();
  if (hits.length) {
    try {
      const { query, vars } = landingQuery(hits.map((i) => list[i].oid));
      const r = await graphql(repo, query, vars);
      hits.forEach((i, k) => {
        const p = nodes(r[`landing${k}`]?.associatedPullRequests)
          .find((x) => isoOrNull(x.mergedAt) && (!branch || x.baseRefName === branch) && Date.parse(x.mergedAt) >= Date.parse(list[i].at));
        landing.set(i, p ? { at: isoOrNull(p.mergedAt)!, url: httpsUrl(p.url) } : null);
      });
    } catch { /* ohne Merge-Zeit: Commit-Zeit, ungefähr */ }
  }
  const gate = (i: number | undefined): Gate => {
    if (i === undefined) { incomplete.push("history-search"); return UNKNOWN_GATE; }
    if (i >= list.length) return UNKNOWN_GATE;
    const c = list[i];
    if (i === 0 && truncated) { incomplete.push("history-truncated"); return { at: c.at, quality: "observed", source: "commit", url: c.url, commit: c.oid, firstObserved: true }; }
    const l = landing.get(i);
    if (l) return { at: l.at, quality: "source", source: "pr-merge", url: l.url, commit: c.oid };
    // Kein PR: direkt auf dem Standard-Branch (Commit-Zeit). Abfrage gescheitert: ungefähr.
    return { at: c.at, quality: landing.has(i) ? "source" : "approx", source: "commit", url: c.url, commit: c.oid };
  };
  const planned = gate(found[0]);
  const specified = gate(found[1]);
  return { planned, specified, incomplete: [...new Set(incomplete)] };
}

/** Gates je Spec: gefunden und vollständig bleiben sie bis zum Neustart (sie ändern sich nicht mehr), sonst 10 Minuten */
const GATES_TTL_MS = 10 * 60_000;
const gatesCache = new Map<string, { at: number; gates: FeatureGates }>();
async function cachedGates(repo: string, spec: { id: string; path: string }, now: number): Promise<FeatureGates> {
  const k = `${repo}|${spec.path}`;
  const hit = gatesCache.get(k);
  const final = (g: FeatureGates) => !g.incomplete.length && g.planned.at !== null && g.specified.at !== null;
  if (hit && (final(hit.gates) || now - hit.at < (hit.gates.incomplete.includes("history-error") ? TIMELINE_TTL_MS : GATES_TTL_MS))) return hit.gates;
  const gates = await featureGates(repo, spec);
  gatesCache.set(k, { at: now, gates });
  return gates;
}

// ---------- Gates für die Zeilen der Übersicht: einmal je Repo, nicht je Issue ----------
// Die Zeitleiste der Seite zeigt Planung und Spec mit denselben Zeiten wie der Stufen-Verlauf. Dafür liest der Server die
// Geschichte von INDEX.md und der Spec-Dateien eines Repos auf einmal (im Hintergrund, nicht beim Laden des Status) und leitet
// die Gates aller seiner Features daraus ab. Was die Detailansicht schon gelesen hat (gatesCache), geht vor. Unbekannt: nichts.

export type SpecRef = { id: string; path: string };
/** Höchstens so viele Spec-Dateien je Abfrage der Geschichte, so viele INDEX.md-Stände je Abfrage der Texte */
const REPO_SPECS = 40;
const TEXTS_PER_QUERY = 40;

export function repoHistoryQuery(specs: string[], first: boolean): { query: string; vars: string[] } {
  const decl = ["$owner: String!", "$name: String!", "$idx: String!", "$ci: String"];
  const vars: string[] = [];
  const fields = [`indexHistory: history(first: 100, path: $idx, after: $ci) { pageInfo { hasNextPage endCursor } nodes { oid committedDate url } }`];
  if (first) specs.forEach((path, k) => {
    decl.push(`$p${k}: String!`);
    vars.push("-f", `p${k}=${path}`);
    fields.push(`specHistory${k}: history(first: 100, path: $p${k}) { pageInfo { hasNextPage } nodes { oid committedDate url } }`);
  });
  return { query: `query(${decl.join(", ")}) { repository(owner: $owner, name: $name) { defaultBranchRef { name target { ... on Commit { ${fields.join(" ")} } } } } }`, vars };
}
export function indexTextsQuery(oids: string[]): { query: string; vars: string[] } {
  const decl = ["$owner: String!", "$name: String!"];
  const vars: string[] = [];
  const fields = oids.map((oid, i) => {
    decl.push(`$t${i}: String!`);
    vars.push("-f", `t${i}=${oid}:${INDEX_PATH}`);
    return `indexText${i}: object(expression: $t${i}) { ... on Blob { text } }`;
  });
  return { query: `query(${decl.join(", ")}) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`, vars };
}

/**
 * Roadmap- und Spec-Gate aller `specs` eines Repos, nach denselben Regeln wie featureGates: Roadmap = erster Commit, an dem die
 * ID im Index steht; Spec = erster Commit, an dem die Zeile nach "Roadmap" steht und die Spec-Datei da ist (beides gilt danach
 * dauerhaft, also der spätere der beiden ersten Commits); Zeit = Merge des PRs, mit dem er kam, sonst Commit-Zeit.
 * Abfragen: 1 bis HISTORY_PAGES für die Geschichte, je TEXTS_PER_QUERY Stände von INDEX.md eine, 1 für die PRs. Unabhängig von
 * der Zahl der Issues.
 */
export async function repoGates(repo: string, specs: SpecRef[]): Promise<Map<string, FeatureGates>> {
  const out = new Map<string, FeatureGates>();
  const list = [...new Map(specs.map((s) => [s.path, s])).values()].slice(0, REPO_SPECS);
  if (!list.length) return out;
  const failed = (code: string) => { for (const s of list) out.set(s.path, { planned: UNKNOWN_GATE, specified: UNKNOWN_GATE, incomplete: [code] }); return out; };
  const index: Commit[] = [];
  const specFirst = new Map<string, { c: Commit; truncated: boolean } | null>();
  let branch: string | null = null, truncated = false;
  try {
    let ci: string | null = null, more = true;
    for (let page = 0; page < HISTORY_PAGES && more; page++) {
      const { query, vars } = repoHistoryQuery(list.map((s) => s.path), page === 0);
      const r = await graphql(repo, query, ["-f", `idx=${INDEX_PATH}`, ...(ci ? ["-f", `ci=${ci}`] : ["-F", "ci=null"]), ...vars]);
      branch = typeof r.defaultBranchRef?.name === "string" ? r.defaultBranchRef.name : branch;
      const t = r.defaultBranchRef?.target ?? {};
      for (const c of nodes(t.indexHistory)) if (sha(c.oid) && isoOrNull(c.committedDate)) index.push({ oid: sha(c.oid)!, at: isoOrNull(c.committedDate)!, url: httpsUrl(c.url) });
      if (page === 0) list.forEach((s, k) => {
        const h = t[`specHistory${k}`];
        const cs = nodes(h).filter((c) => sha(c.oid) && isoOrNull(c.committedDate)).map((c) => ({ oid: sha(c.oid)!, at: isoOrNull(c.committedDate)!, url: httpsUrl(c.url) }));
        const oldest = cs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
        specFirst.set(s.path, oldest ? { c: oldest, truncated: !!h?.pageInfo?.hasNextPage } : null);
      });
      more = !!t.indexHistory?.pageInfo?.hasNextPage; ci = t.indexHistory?.pageInfo?.endCursor ?? null;
    }
    truncated = more;
  } catch { return failed("history-error"); }
  // Älteste zuerst (bei gleicher Zeit bleibt die Reihenfolge von GitHub, umgekehrt), wie in featureGates
  const commits = [...new Map(index.map((c) => [c.oid, c])).values()].reverse().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const rows = new Map<string, IndexRow[]>();
  try {
    for (let i = 0; i < commits.length; i += TEXTS_PER_QUERY) {
      const part = commits.slice(i, i + TEXTS_PER_QUERY);
      const { query, vars } = indexTextsQuery(part.map((c) => c.oid));
      const r = await graphql(repo, query, vars);
      part.forEach((c, k) => rows.set(c.oid, typeof r[`indexText${k}`]?.text === "string" ? parseIndex(r[`indexText${k}`].text) : []));
    }
  } catch { return failed("history-error"); }
  type Hit = { c: Commit; first: boolean } | "unknown" | null;
  const found = list.map((s) => {
    const row = (c: Commit) => rows.get(c.oid)?.find((r) => r.id === s.id) ?? null;
    const li = commits.findIndex((c) => !!row(c));
    const listed: Hit = li < 0 ? null : { c: commits[li], first: li === 0 && truncated };
    const ci = commits.findIndex((c) => specListed(row(c)));
    const file = specFirst.get(s.path);
    let complete: Hit = null;
    if (ci >= 0 && file) {
      // Die Datei kam später als die Zeile: deren erster Commit; früher: der der Zeile. Datei-Geschichte abgeschnitten: unbekannt.
      const later = Date.parse(file.c.at) > Date.parse(commits[ci].at) ? file.c : commits[ci];
      complete = later === file.c && file.truncated ? "unknown" : { c: later, first: later === commits[ci] && ci === 0 && truncated };
    } else if (ci >= 0 && !file) complete = null;
    return { s, listed, complete };
  });
  const hits = [...new Map(found.flatMap((f) => [f.listed, f.complete]).filter((h): h is { c: Commit; first: boolean } => !!h && h !== "unknown" && !h.first)
    .map((h) => [h.c.oid, h.c])).values()];
  const landing = new Map<string, { at: string; url: string | null } | null>();
  if (hits.length) {
    try {
      const { query, vars } = landingQuery(hits.map((c) => c.oid));
      const r = await graphql(repo, query, vars);
      hits.forEach((c, k) => {
        const p = nodes(r[`landing${k}`]?.associatedPullRequests)
          .find((x) => isoOrNull(x.mergedAt) && (!branch || x.baseRefName === branch) && Date.parse(x.mergedAt) >= Date.parse(c.at));
        landing.set(c.oid, p ? { at: isoOrNull(p.mergedAt)!, url: httpsUrl(p.url) } : null);
      });
    } catch { /* ohne Merge-Zeit: Commit-Zeit, ungefähr */ }
  }
  for (const f of found) {
    const incomplete: string[] = [];
    const gate = (h: Hit): Gate => {
      if (h === "unknown") { incomplete.push("history-truncated"); return UNKNOWN_GATE; }
      if (!h) return UNKNOWN_GATE;
      if (h.first) { incomplete.push("history-truncated"); return { at: h.c.at, quality: "observed", source: "commit", url: h.c.url, commit: h.c.oid, firstObserved: true }; }
      const l = landing.get(h.c.oid);
      if (l) return { at: l.at, quality: "source", source: "pr-merge", url: l.url, commit: h.c.oid };
      return { at: h.c.at, quality: landing.has(h.c.oid) ? "source" : "approx", source: "commit", url: h.c.url, commit: h.c.oid };
    };
    out.set(f.s.path, { planned: gate(f.listed), specified: gate(f.complete), incomplete: [...new Set(incomplete)] });
  }
  return out;
}

const finalGates = (g: FeatureGates) => !g.incomplete.length && g.planned.at !== null && g.specified.at !== null;
/** Gates je Repo: Spec-Pfad → Gates; at: Zeit der Abfrage; pending: läuft gerade */
const repoGatesCache = new Map<string, { at: number; byPath: Map<string, FeatureGates>; pending: boolean }>();

/** Bekannte Gates einer Spec, ohne Abfrage: zuerst, was die Detailansicht gelesen hat, sonst die Abfrage je Repo */
export function knownGates(repo: string, path: string): FeatureGates | null {
  return gatesCache.get(`${repo}|${path}`)?.gates ?? repoGatesCache.get(repo)?.byPath.get(path) ?? null;
}

/**
 * Gates eines Repos im Hintergrund auffrischen, wenn für eine der Specs noch keine endgültigen bekannt sind: höchstens alle
 * GATES_TTL_MS (nach einem Fehler TIMELINE_TTL_MS), sofort nur für eine Spec, die noch nie gelesen wurde. Gibt das Versprechen
 * zurück (für Tests), sonst null. Fehler bleiben in den Gates ("history-error"), nie als Ausnahme.
 */
export function refreshRepoGates(repo: string, specs: SpecRef[], now = Date.now()): Promise<void> | null {
  const open = specs.filter((s) => { const g = knownGates(repo, s.path); return !g || !finalGates(g); });
  if (!open.length) return null;
  const hit = repoGatesCache.get(repo);
  if (hit?.pending) return null;
  if (hit) {
    const error = [...hit.byPath.values()].some((g) => g.incomplete.includes("history-error"));
    const unseen = open.some((s) => !hit.byPath.has(s.path));
    if (!unseen && now - hit.at < (error ? TIMELINE_TTL_MS : GATES_TTL_MS)) return null;
    if (unseen && !error && now - hit.at < TIMELINE_TTL_MS) return null;
  }
  const entry = { at: now, byPath: hit?.byPath ?? new Map<string, FeatureGates>(), pending: true };
  repoGatesCache.set(repo, entry);
  return repoGates(repo, open).then((m) => {
    for (const [p, g] of m) if (!(entry.byPath.get(p) && finalGates(entry.byPath.get(p)!) && !finalGates(g))) entry.byPath.set(p, g);
  }).catch(() => {}).finally(() => { entry.pending = false; });
}

// ---------- GitHub (lesend) ----------

export const ISSUE_QUERY = `query($owner: String!, $name: String!, $number: Int!, $head: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    issue(number: $number) {
      title url createdAt closedAt body
      labels(first: 20) { nodes { name } }
      timelineItems(itemTypes: [LABELED_EVENT, ISSUE_COMMENT], first: 250) {
        pageInfo { hasNextPage }
        nodes { __typename ... on LabeledEvent { createdAt label { name } } ... on IssueComment { createdAt url body author { login } } }
      }
    }
    pullRequests(headRefName: $head, first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        isCrossRepository number url state mergedAt headRefOid baseRefName mergeCommit { oid }
        reviews(first: 100) { pageInfo { hasNextPage } nodes { databaseId state submittedAt url author { login } commit { oid } } }
      }
    }
  }
}`;

export function parseIssueGraph(data: any): IssueGraph | null {
  const r = data?.data?.repository;
  const i = r?.issue;
  if (!i) return null;
  const items = nodes(i.timelineItems);
  // Teilantwort (z. B. Reviews ohne Berechtigung): was da ist, zählt; die Lücke wird genannt
  const partial = (Array.isArray(data?.errors) ? data.errors : []).map((e: any) =>
    (Array.isArray(e?.path) && e.path.includes("reviews") ? "reviews-error" : "github-partial"));
  return {
    title: i.title, url: i.url, createdAt: i.createdAt, closedAt: i.closedAt ?? null,
    labels: nodes(i.labels).map((l: any) => String(l.name ?? "")),
    labelEvents: items.filter((n) => n.__typename === "LabeledEvent" && n.label?.name).map((n) => ({ at: n.createdAt, label: String(n.label.name) })),
    comments: items.filter((n) => n.__typename === "IssueComment").map((n) => ({
      at: n.createdAt, login: String(n.author?.login ?? ""), url: n.url ?? null,
      marked: String(n.body ?? "").includes("<!-- software-factory"), body: String(n.body ?? "").slice(0, 20_000),
    })),
    // GitHub also finds pull requests from forks whose branch has the same name: not the factory's
    prs: nodes(r.pullRequests).filter((p: any) => p.isCrossRepository === false).map((p: any) => ({
      number: p.number, url: p.url, state: p.state, mergedAt: p.mergedAt ?? null,
      head: p.headRefOid ?? null, base: p.baseRefName ?? null, mergeCommit: p.mergeCommit?.oid ?? null,
      reviews: nodes(p.reviews).map((v: any) => ({
        id: Number.isSafeInteger(v.databaseId) ? v.databaseId : null, login: String(v.author?.login ?? ""), state: String(v.state ?? ""),
        at: isoOrNull(v.submittedAt) ?? null, url: v.url ?? null, commit: v.commit?.oid ?? null,
      })),
      reviewsTruncated: !!p.reviews?.pageInfo?.hasNextPage,
    })),
    body: typeof i.body === "string" ? i.body.slice(0, 50_000) : "",
    viewer: typeof data?.data?.viewer?.login === "string" ? data.data.viewer.login : null,
    defaultBranch: typeof r.defaultBranchRef?.name === "string" ? r.defaultBranchRef.name : null,
    timelineTruncated: !!i.timelineItems?.pageInfo?.hasNextPage,
    partial: [...new Set<string>(partial)],
  };
}

const TIMELINE_TTL_MS = 60_000;
const graphCache = new Map<string, { at: number; graph: IssueGraph | null; error?: string }>();
export const resetTimelineCache = () => { graphCache.clear(); gatesCache.clear(); deliveryCache.clear(); repoGatesCache.clear(); };

/** Auslieferung je Merge-Commit (#88): Status von Deploys ändern sich, daher 5 Minuten; nicht lesbar: 60 s */
const DELIVERY_TTL_MS = 5 * 60_000;
const deliveryCache = new Map<string, { at: number; delivery: Delivery }>();
async function cachedDelivery(repo: string, m: MergeFacts, now: number): Promise<Delivery> {
  const k = `${repo}@${m.commit}`;
  const hit = deliveryCache.get(k);
  if (hit && now - hit.at < (hit.delivery.state === "read" ? DELIVERY_TTL_MS : TIMELINE_TTL_MS)) return hit.delivery;
  const delivery = await readDelivery(repo, m);
  deliveryCache.set(k, { at: now, delivery });
  return delivery;
}

/**
 * Zeitleiste eines Issues. GitHub nicht erreichbar: aus den Dateien des Servers, mit Hinweis.
 * Aufrufe an GitHub (nur lesend, nur für das gewählte Issue): 1 Abfrage für Issue, PR und Reviews (60 s im Cache); mit einer
 * Spec dazu die Gates: 1 bis HISTORY_PAGES für die Geschichte, bis PROBE_ROUNDS für die Suche, 1 für den Merge der Funde
 * (gefunden: bis zum Neustart im Cache). Gemergt (#88): 1 Abfrage für Deployments und Releases des Merge-Commits (5 min im Cache).
 */
export async function issueTimeline(cfg: Config, repo: string, issue: number, preview: string | null = null, now = Date.now(), live: LiveRun | null = null): Promise<Timeline> {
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
  const ref = specRefOf(hit.graph?.body);
  const gates = ref && ref !== "ambiguous" ? await cachedGates(repo, ref, now) : null;
  const merged = hit.graph?.prs.find((p) => p.mergedAt && sha(p.mergeCommit));
  const delivery = merged ? await cachedDelivery(repo, { commit: sha(merged.mergeCommit)!, pr: merged.number, mergedAt: merged.mergedAt!,
    feature: ref && ref !== "ambiguous" ? ref.id : null }, now) : null;
  const viewer = hit.graph?.viewer ?? "";
  const trusted = (login: string) => !!login && (login === viewer || (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === login.toLowerCase()));
  const t = buildTimeline({ repo, issue, label: cfg.label, events: eventsAll(cfg), runs: metricsOf(cfg), details: runDetails(cfg, repo, issue),
    graph: hit.graph, now, preview, gates, trusted, delivery, live });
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
