// Projektion für die Zeitleiste der Admin-Seite (#85): eine Zeile je Factory-Issue und je nicht übergebener Spec, mit
// Phasen-Spannen und Gate-Marken. Nur aus Daten, die der Status schon hat (Board, events.jsonl, metrics.jsonl, laufende
// Läufe): kein Aufruf an GitHub, keine Anfrage pro Zeile. Wo eine Zeit fehlt, bleibt die Spanne leer oder "unknown";
// erfunden wird nichts. Neue Belege (Versuche, Freigaben, Deploys je PR) kommen mit #86 bis #88.

import type { RepoCard } from "./board.ts";
import { ATTENTION } from "./board.ts";
import { isRun, runSpan, type MetricRun, type StatusEvent } from "./stats.ts";
import type { FeatureGates } from "./timeline.ts";

export type LanePhase = "plan" | "spec" | "clar" | "build" | "accept" | "review" | "human" | "wait" | "fail" | "ship";
/** unknown: Zeitraum ohne Beleg, gestrichelt statt eines Balkens */
export type LaneSeg = { from: number; to: number; phase: LanePhase | "unknown" };
/** start/end: großer voller Kreis; head: Stand jetzt (hohl); tri: Übergang; gate: Gate mit Beleg; open: offenes Gate */
export type LaneMark = { at: number; type: "start" | "end" | "head" | "tri" | "gate" | "open"; phase: LanePhase };
export type Lane = {
  key: string; kind: "issue" | "spec"; number?: number; spec?: string; title: string; url: string;
  /** Status wie auf dem Board (factory:<status>, "spec" für eine nicht übergebene Spec) */
  status: string; since: string | null; open: boolean;
  /** events: Verlauf aus events.jsonl; label: nur der aktuelle Status seit dem Label-Wechsel; none: keine Zeit bekannt */
  history: "events" | "label" | "none";
  /** Statusgruppe für den Filter der Seite: closed (fertig), planned (noch nicht begonnen), active (alles dazwischen) */
  group: LaneGroup;
  segs: LaneSeg[]; marks: LaneMark[];
  needs?: number[]; run?: { n: number; startedAt: string; phase: string }; step?: string; ci?: boolean;
};

export type LaneGroup = "closed" | "planned" | "active";
/**
 * Jede Zeile in genau eine Gruppe: fertig (done, geschlossen) ist closed; eine nicht übergebene Spec und ein Issue mit
 * factory:new (noch nicht geprüft) sind planned; alles dazwischen ist active, auch was auf dich wartet (question,
 * rejected, failed, review, paused) und was auf Abhängigkeiten wartet (waiting: schon geprüft und freigegeben).
 */
export function laneGroup(kind: "issue" | "spec", status: string, open: boolean): LaneGroup {
  if (kind === "spec") return "planned";
  if (status === "done" || !open) return "closed";
  return status === "new" ? "planned" : "active";
}

const RUN_PHASE: Record<string, LanePhase> = { check: "clar", build: "build", accept: "accept" };
/** Phase eines Status ohne laufenden Agent: Arbeitsstatus ohne Lauf heißt warten (Platz, CI) */
const STATUS_PHASE: Record<string, LanePhase> = {
  question: "human", rejected: "human", hold: "human", failed: "fail", review: "review",
  new: "wait", checking: "wait", approved: "wait", working: "wait", accepting: "wait", waiting: "wait", paused: "wait",
};
/** Ergebnis eines Laufs → Gate: bestanden (mit Beleg) oder offen geblieben */
const GATE_PASSED: Record<string, string[]> = { check: ["approved", "waiting"], build: ["accepting"], accept: ["review"] };
const GATE_OPEN: Record<string, string[]> = {
  check: ["rejected", "question"], build: ["question", "failed"], accept: ["failed", "unresolved", "question"],
};

export type IssueData = { events: StatusEvent[]; runs: MetricRun[] };
/** events.jsonl und metrics.jsonl einmal nach "repo#issue" ordnen (statt je Zeile über alle Zeilen zu laufen) */
export function indexByIssue(events: StatusEvent[], metrics: MetricRun[]): Map<string, IssueData> {
  const out = new Map<string, IssueData>();
  const of = (repo: string, issue: number) => {
    const k = repo + "#" + issue;
    let d = out.get(k);
    if (!d) out.set(k, (d = { events: [], runs: [] }));
    return d;
  };
  for (const e of events) if (e && typeof e.t === "string" && Number.isInteger(e.issue)) of(e.repo, e.issue).events.push(e);
  for (const m of metrics) if (m && typeof m.t === "string" && Number.isInteger(m.issue) && isRun(m)) of(m.repo, m.issue).runs.push(m);
  for (const d of out.values()) { d.events.sort((a, b) => Date.parse(a.t) - Date.parse(b.t)); d.runs.sort((a, b) => Date.parse(a.t) - Date.parse(b.t)); }
  return out;
}

/** Spannen nach Zeit, gleiche Phasen zusammengefasst, leere entfernt */
function tidy(segs: LaneSeg[]): LaneSeg[] {
  const out: LaneSeg[] = [];
  for (const s of segs.filter((x) => x.to > x.from).sort((a, b) => a.from - b.from)) {
    const prev = out[out.length - 1];
    if (prev && prev.phase === s.phase && s.from <= prev.to) prev.to = Math.max(prev.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

/** Hintergrund aus den Statuswechseln, darüber die Läufe (Agent-Zeit schlägt Warten) */
function paint(intervals: { from: number; to: number; phase: LanePhase }[], runs: { from: number; to: number; phase: LanePhase }[]): LaneSeg[] {
  const cuts = new Set<number>();
  for (const x of [...intervals, ...runs]) { cuts.add(x.from); cuts.add(x.to); }
  const points = [...cuts].sort((a, b) => a - b);
  const segs: LaneSeg[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], mid = (a + b) / 2;
    const run = runs.find((r) => r.from <= mid && mid < r.to);
    const bg = intervals.find((r) => r.from <= mid && mid < r.to);
    const phase = run?.phase ?? bg?.phase;
    if (phase) segs.push({ from: a, to: b, phase });
  }
  return tidy(segs);
}

type Row = { number: number; title: string; url: string; status: string; since: string | null; open: boolean;
  needs?: number[]; run?: { n: number; startedAt: string; phase: string }; step?: string; ci?: boolean };

export function issueLane(repo: string, row: Row, data: IssueData | undefined, now: number, gates: FeatureGates | null = null): Lane {
  const lane: Lane = {
    key: repo + "#" + row.number, kind: "issue", number: row.number, title: row.title, url: row.url, status: row.status,
    since: row.since, open: row.open, history: "none", group: laneGroup("issue", row.status, row.open), segs: [], marks: [],
    ...(row.needs?.length ? { needs: row.needs } : {}), ...(row.run ? { run: row.run } : {}), ...(row.step ? { step: row.step } : {}), ...(row.ci ? { ci: true } : {}),
  };
  const live = row.run && Number.isFinite(Date.parse(row.run.startedAt))
    ? [{ from: Date.parse(row.run.startedAt), to: now, phase: RUN_PHASE[row.run.phase] ?? "build" }] : [];
  const current: LanePhase = live.length ? live[0].phase : row.status === "done" ? "ship" : STATUS_PHASE[row.status] ?? "wait";
  const events = data?.events ?? [];
  if (events.length) {
    lane.history = "events";
    const intervals: { from: number; to: number; phase: LanePhase }[] = [];
    let end: number | null = null;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const from = Date.parse(e.t);
      if (e.to === "done") { end = from; break; }
      const to = i + 1 < events.length ? Date.parse(events[i + 1].t) : row.open ? now : from;
      intervals.push({ from, to, phase: STATUS_PHASE[e.to] ?? "wait" });
    }
    const first = Date.parse(events[0].t);
    const runs = (data?.runs ?? []).map((r) => ({ ...runSpan(r), r })).filter((x) => x.end >= first && (end === null || x.start <= end));
    lane.segs = paint(intervals, [...runs.map((x) => ({ from: x.start, to: x.end, phase: RUN_PHASE[x.r.phase] ?? "build" })), ...live]);
    if (events[0].from === null) lane.marks.push({ at: first, type: "start", phase: "clar" });
    for (const x of runs) {
      const phase = RUN_PHASE[x.r.phase] ?? "build";
      if (GATE_PASSED[x.r.phase]?.includes(x.r.status)) lane.marks.push({ at: x.end, type: "gate", phase });
      else if (GATE_OPEN[x.r.phase]?.includes(x.r.status)) lane.marks.push({ at: x.end, type: "open", phase });
    }
    if (end !== null) lane.marks.push({ at: end, type: "end", phase: "ship" });
  } else if (row.since && Number.isFinite(Date.parse(row.since))) {
    // Älter als events.jsonl: nur der aktuelle Status, seit dem Label-Wechsel auf GitHub. Davor bleibt die Zeile leer.
    lane.history = "label";
    const since = Date.parse(row.since);
    if (row.open) lane.segs = paint([{ from: since, to: now, phase: STATUS_PHASE[row.status] ?? "wait" }], live);
    else lane.marks.push({ at: since, type: "end", phase: "ship" });
  }
  earlyPhases(lane, gates, events[0]?.from === null ? Date.parse(events[0].t) : null);
  // Übergang: ein Lauf beginnt direkt nach einer Wartezeit (z. B. ein Platz wurde frei)
  for (let i = 1; i < lane.segs.length; i++) {
    const a = lane.segs[i - 1], b = lane.segs[i];
    if (a.phase === "wait" && a.to === b.from && ["clar", "build", "accept"].includes(b.phase)) lane.marks.push({ at: b.from, type: "tri", phase: b.phase as LanePhase });
  }
  if (row.open) lane.marks.push({ at: now, type: "head", phase: current });
  lane.marks.sort((a, b) => a.at - b.at);
  return lane;
}

/**
 * Planung und Spec vor der Übergabe (#87), mit denselben Zeiten wie der Stufen-Verlauf: Planung vom Roadmap-Gate bis zum
 * Spec-Gate (ohne Spec-Gate bis zur Übergabe), Spec vom Spec-Gate bis zur Übergabe. Nur Gates mit Quellzeit; eine Spanne nur,
 * wenn beide Enden bekannt sind; ohne Übergabe (Issue älter als events.jsonl) keine Spec-Spanne, nur die Marke.
 */
function earlyPhases(lane: Lane, gates: FeatureGates | null, handover: number | null) {
  const at = (g: FeatureGates["planned"] | undefined) => (g && g.quality === "source" && g.at && Number.isFinite(Date.parse(g.at)) ? Date.parse(g.at) : null);
  const p = at(gates?.planned), s = at(gates?.specified);
  const h = handover !== null && Number.isFinite(handover) ? handover : null;
  const add: LaneSeg[] = [];
  const planEnd = s ?? h;
  if (p !== null && planEnd !== null && planEnd > p) add.push({ from: p, to: planEnd, phase: "plan" });
  if (s !== null && h !== null && h > s) add.push({ from: s, to: h, phase: "spec" });
  if (p !== null) lane.marks.push({ at: p, type: "gate", phase: "plan" });
  if (s !== null) lane.marks.push({ at: s, type: "gate", phase: "spec" });
  if (add.length) lane.segs = tidy([...add, ...lane.segs]);
}

/** Spec ohne Factory-Issue: Seit wann sie fertig ist, weiß der Status nicht (#87). Seit der letzten Änderung: gestrichelt. */
export function specLane(repo: string, spec: { spec: string; title: string; url: string; since: string | null }, now: number): Lane {
  const since = spec.since ? Date.parse(spec.since) : NaN;
  return {
    key: repo + ":" + spec.spec, kind: "spec", spec: spec.spec, title: spec.title, url: spec.url, status: "spec", since: spec.since, open: true,
    history: "none", group: "planned", segs: Number.isFinite(since) ? [{ from: since, to: now, phase: "unknown" }] : [],
    marks: [{ at: now, type: "head", phase: "human" }],
  };
}

/** Alle Zeilen eines Repos: Issues, die auf dich warten, in Arbeit, fertig; dann nicht übergebene Specs */
export function repoLanes(card: Pick<RepoCard, "repo" | "url" | "items" | "progress" | "done">, index: Map<string, IssueData>, now: number,
  gatesOf: (issue: number) => FeatureGates | null = () => null): Lane[] {
  const lanes: Lane[] = [];
  const seen = new Set<number>();
  const issueUrl = (n: number) => `${card.url}/issues/${n}`;
  const add = (row: Row) => {
    if (seen.has(row.number)) return;
    seen.add(row.number);
    lanes.push(issueLane(card.repo, row, index.get(card.repo + "#" + row.number), now, gatesOf(row.number)));
  };
  for (const i of card.items) {
    if (!(ATTENTION.includes(i.kind) || i.kind === "hold") || !i.number) continue;
    add({ number: i.number, title: i.title, url: issueUrl(i.number), status: i.kind, since: i.since, open: true });
  }
  for (const p of card.progress) add({ ...p, url: p.url, open: true });
  for (const p of card.done) add({ ...p, url: p.url, open: false });
  for (const i of card.items) {
    if (i.kind !== "spec" || !i.spec) continue;
    lanes.push(specLane(card.repo, { spec: i.spec, title: i.title, url: i.url, since: i.since }, now));
  }
  return lanes;
}
