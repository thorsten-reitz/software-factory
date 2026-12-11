// Auswertung der Factory-Läufe: eine Rechnung für factory-stats (scripts/factory-stats.ts) und die Admin-Seite.
// Quellen im Datenordner: metrics.jsonl (eine Zeile je Lauf, vom Runner nach jedem Lauf) und events.jsonl (eine Zeile
// je Statuswechsel eines Issues, vom Runner seit #50). Nur node:fs, damit factory-stats ohne den Runner auskommt.
//
// Zeitabschnitte eines Issues (classify): Jede Zeit zwischen Übergabe und Ende gehört zu genau einer Art. Ein Lauf ist
// Agent-Zeit; sonst entscheidet der Status: Rückfrage, abgelehnt, fehlgeschlagen, Review und Warten ohne Abhängigkeiten
// warten auf dich; neu, freigegeben und die Arbeitsstatus ohne laufenden Container warten auf einen freien Platz
// (Warteschlange), außer der letzte Lauf hat bestanden (Abnahme oder Update) und der Runner wartet nur noch auf CI
// (Zeilen "kind":"ci" in metrics.jsonl, #59): dann Warten auf CI;
// Warten mit Abhängigkeiten und pausiert (Nutzungslimit) sind anderes Warten. Die Teile ergeben die Summe.
//
// metrics.jsonl hat drei Arten von Zeilen: Läufe (ohne "kind", eine je Agent-Lauf, bei Bau-Läufen mit "steps": Sekunden je
// Schritt), Wartezeiten auf CI ("kind":"ci", eine je Commit und Ergebnis des Gates, "seconds" vom Push bis zum Ergebnis) und
// Triage-Läufe ("kind":"triage", Phase "triage", #79): Sie gehören zu keinem Issue und zählen nur in ihrem eigenen Abschnitt.
//
// Fakten je Versuch und je Head-Commit (#86): Lauf-Zeilen seit #86 tragen "attempt" (Schlüssel des Versuchs) und die Zeiten
// der Quellen (Docker-Start und -Ende, Meldung des Agents), die Schrittwechsel, die Bauprüfung und die Entscheidung der Abnahme;
// CI-Zeilen tragen "head" (voller SHA). Ältere Zeilen haben das nicht: Ihre Spanne kommt aus t − seconds und gilt als ungefähr.
// Doppelte Fakten (derselbe Versuch, dasselbe Ergebnis für denselben Head zweimal geschrieben) zählen einmal (dedupeFacts).

import { readFileSync } from "node:fs";

export type Phase = "check" | "build" | "accept";
export type MetricRun = {
  t: string; repo: string; issue: number; phase: Phase; mode?: string;
  status: string; seconds: number | null; turns: number | null; costUsd: number | null; model?: string;
  /** Aufwand (claude --effort), null: Standard von Claude Code (#61) */
  effort?: string | null;
  /** Bau-Läufe: Sekunden je Schritt (architecture, implementing, verifying) */
  steps?: Record<string, number>;
  /** "ci": Wartezeit auf CI statt eines Laufs (dann result, sha, checks statt Phase und Ergebnis); "triage": Triage-Lauf */
  kind?: string; result?: string; sha?: string; checks?: string;
  /** Triage-Läufe: die eingeschätzten Pull Requests (statt issue) */
  prs?: number[];
  // ----- seit #86 (fehlen in älteren Zeilen) -----
  /** Schlüssel des Versuchs: verbindet die Zeile mit runs/ und events.jsonl */
  attempt?: string;
  /** Phase, aus der der Versuch kommt (bei resume die des unterbrochenen Laufs); continues/originMode: dessen Versuch und Modus */
  origin?: string; continues?: string; originMode?: string;
  /** Container-Start und -Ende laut Docker, Zeit der Meldung des Agents (status.json → at); t bleibt die Auswertung durch den Runner */
  startedAt?: string | null; endedAt?: string | null; reportedAt?: string | null;
  /** Zeit der berechtigten Antwort (letzter Kommentar vor dem Start) und seit wann der Lauf nur noch auf einen Platz wartete */
  answerAt?: string; readyAt?: string;
  /** Seit dem Label sf.slot-wait: Der Lauf wartete vor dem Start auf einen freien Platz (readyAt von markReady). Fehlt: unbekannt. */
  slotWait?: boolean;
  /** Schrittwechsel in Reihenfolge, wiederholte einzeln */
  stepLog?: { step: string; at: string }[];
  /** Bauprüfung nach einem Bau-Lauf: Ergebnis, geprüfter voller SHA, Zeitpunkt der Bestätigung */
  buildCheck?: { result: string; sha: string | null; at: string };
  /** Abnahme: Entscheidung (passed, unresolved, rework) für genau diesen Head */
  acceptance?: { decision: string; sha: string | null; at: string };
  /** CI-Zeilen: voller SHA des Head-Commits */
  head?: string;
};
/** Ein Agent-Lauf (keine Wartezeit auf CI) */
export const isRun = (r: MetricRun) => !r.kind;
/** Eine Wartezeit auf CI */
export const isCiWait = (r: MetricRun) => r.kind === "ci";
/** Ein Triage-Lauf für Abhängigkeits-Updates (#79): eigene Phase, nicht in den Zahlen der Issues */
export const isTriage = (r: MetricRun) => r.kind === "triage";
export type StatusEvent = { t: string; repo: string; issue: number; from: string | null; to: string; needs?: number[] };

/** JSON-Zeilen einer Datei; kaputte Zeilen fallen weg. Fehlt die Datei: null. */
export function readJsonl<T>(path: string): T[] | null {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { return null; }
  const out: T[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}

// ---------- Zeitabschnitte eines Issues ----------

export type Category = "agent" | "you" | "queued" | "ci" | "dependencies" | "paused" | "other";
const YOU = new Set(["question", "rejected", "failed", "review"]);
const QUEUED = new Set(["new", "approved", "checking", "working", "accepting"]);
/** Lücken unter dieser Länge direkt vor oder nach einem Lauf gehören zum Lauf (Takt des Runners, kein echtes Warten) */
export const ABSORB_MS = 120_000;

export function categoryOf(status: string | null, needs?: number[]): Category {
  if (!status) return "other";
  if (YOU.has(status)) return "you";
  if (QUEUED.has(status)) return "queued";
  if (status === "waiting") return needs?.length ? "dependencies" : "you";
  if (status === "paused") return "paused";
  return "other";
}

/** Anfang und Ende eines Laufs: seit #86 Start und Ende laut Docker; ältere Zeilen nur das Ende (t) und die Dauer: ungefähr */
export const runSpan = (r: MetricRun) => {
  const s = Date.parse(r.startedAt ?? ""), e = Date.parse(r.endedAt ?? "");
  if (isRun(r) && Number.isFinite(s) && Number.isFinite(e) && e >= s) return { start: s, end: e, approximate: false };
  const end = Date.parse(r.t);
  return { start: end - (r.seconds ?? 0) * 1000, end, approximate: true };
};

/**
 * Jeder Fakt einmal (#86): Läufe mit demselben Versuch und CI-Ergebnisse mit demselben Repo, Issue, Head und Ergebnis zählen nur
 * mit ihrer ersten Zeile (ein Neustart oder wiederholter Durchlauf kann eine Zeile erneut schreiben). Zeilen ohne diese Schlüssel
 * (vor #86) bleiben alle, auch zwei mit derselben Zeit.
 */
export function dedupeFacts<T extends MetricRun>(lines: T[]): T[] {
  const seen = new Set<string>();
  return lines.filter((r) => {
    const key = isRun(r) && typeof r.attempt === "string" && r.attempt ? `run:${r.attempt}`
      : isCiWait(r) && typeof r.head === "string" && r.head ? `ci:${r.repo}#${r.issue}:${r.head}:${r.result}` : null;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Was je Head-Commit eines Issues feststeht (#86). Ein Ergebnis gilt nur für genau seinen SHA, nie für einen späteren Head. */
export type HeadFact = {
  sha: string;
  /** Bauprüfung bestanden für genau diesen Commit */
  built: boolean; builtAt?: string;
  ci?: { result: string; at: string; checks?: string; rebase?: boolean };
  acceptance?: { decision: string; at: string };
  /** Abnahme bestanden und gültiges CI-Gate (grün oder keine Checks) für denselben Head; unresolved nie */
  accepted: boolean;
  /** Erster Fakt zu diesem Head (für die Reihenfolge) */
  firstAt: string;
};
const sameSha = (a: string, b: string) => a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));
/** Fakten je Head aus metrics.jsonl (nur Zeilen seit #86 mit vollem SHA), ältester Head zuerst; jeweils das letzte Ergebnis zählt */
export function headFacts(lines: MetricRun[], repo: string, issue: number): HeadFact[] {
  const heads: HeadFact[] = [];
  const at = (sha: string, t: string) => {
    let h = heads.find((x) => sameSha(x.sha, sha));
    if (!h) { h = { sha, built: false, accepted: false, firstAt: t }; heads.push(h); }
    else if (sha.length > h.sha.length) h.sha = sha;
    return h;
  };
  const mine = dedupeFacts(lines).filter((r) => r.repo === repo && r.issue === issue)
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  for (const r of mine) {
    if (isCiWait(r) && typeof r.head === "string" && /^[0-9a-f]{7,64}$/i.test(r.head)) {
      at(r.head.toLowerCase(), r.t).ci = { result: String(r.result ?? ""), at: r.t, ...(r.checks ? { checks: r.checks } : {}), ...((r as any).rebase ? { rebase: true } : {}) };
    }
    if (!isRun(r)) continue;
    const b = r.buildCheck;
    if (b?.result === "passed" && typeof b.sha === "string" && /^[0-9a-f]{7,64}$/i.test(b.sha)) {
      const h = at(b.sha.toLowerCase(), b.at ?? r.t);
      h.built = true; h.builtAt = b.at ?? r.t;
    }
    const a = r.acceptance;
    if (a && typeof a.sha === "string" && /^[0-9a-f]{7,64}$/i.test(a.sha) && ["passed", "unresolved", "rework"].includes(a.decision)) {
      at(a.sha.toLowerCase(), a.at ?? r.t).acceptance = { decision: a.decision, at: a.at ?? r.t };
    }
  }
  for (const h of heads) h.accepted = h.acceptance?.decision === "passed" && (h.ci?.result === "green" || h.ci?.result === "none");
  return heads.sort((a, b) => Date.parse(a.firstAt) - Date.parse(b.firstAt));
}

export type Change = { at: number; to: string; needs?: number[] };
export type Segment = { start: number; end: number; category: Category; status: string | null; needs?: number[]; run?: MetricRun };

/**
 * Teilt [from, to] lückenlos in Abschnitte: Lauf (Agent-Zeit) oder der Status zu der Zeit. Aufeinanderfolgende gleiche
 * Abschnitte werden zusammengelegt; kurze Lücken an einem Lauf zählen zum Lauf. Die Längen ergeben genau to − from.
 */
export function classify(changes: Change[], lines: MetricRun[], from: number, to: number): Segment[] {
  if (!(to > from)) return [];
  const sorted = [...changes].sort((a, b) => a.at - b.at);
  const spans = lines.filter(isRun).map((run) => ({ ...runSpan(run), run })).filter((s) => s.end > s.start && s.end > from && s.start < to)
    .sort((a, b) => a.start - b.start);
  // Wartezeiten auf CI: nur nach einem bestandenen Lauf (Abnahme bestanden oder Update fertig), wo das Issue sonst als
  // Warteschlange gälte. Ein Lauf geht vor, Review bleibt "du". Vor der Abnahme wartet das Issue auf einen Platz, nicht auf CI.
  const ciSpans = lines.filter(isCiWait).map(runSpan).filter((s) => s.end > s.start && s.end > from && s.start < to);
  const cuts = new Set<number>([from, to]);
  for (const c of sorted) if (c.at > from && c.at < to) cuts.add(c.at);
  for (const s of [...spans, ...ciSpans]) for (const x of [s.start, s.end]) if (x > from && x < to) cuts.add(x);
  const points = [...cuts].sort((a, b) => a - b);
  const pieces: Segment[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const start = points[i], end = points[i + 1];
    const mid = (start + end) / 2;
    const span = spans.find((s) => s.start <= mid && mid < s.end);
    if (span) { pieces.push({ start, end, category: "agent", status: null, run: span.run }); continue; }
    const change = sorted.filter((c) => c.at <= mid).pop();
    const status = change?.to ?? null;
    let category = categoryOf(status, change?.needs);
    const before = spans.filter((s) => s.end <= mid).pop();
    if (category === "queued" && ciSpans.some((s) => s.start <= mid && mid < s.end) && ["review", "unresolved"].includes(before?.run.status ?? "")) category = "ci";
    pieces.push({ start, end, category, status, ...(change?.needs?.length ? { needs: change.needs } : {}) });
  }
  // Kurze Lücken an einem Lauf: Takt des Runners (Start nach dem Label, Auswertung beim nächsten Durchlauf)
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.category === "agent" || p.end - p.start >= ABSORB_MS) continue;
    const prev = pieces[i - 1], next = pieces[i + 1];
    const run = prev?.category === "agent" ? prev : next?.category === "agent" ? next : null;
    if (run) pieces[i] = { ...p, category: "agent", status: null, needs: undefined, run: run.run };
  }
  const merged: Segment[] = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.category === p.category && last.run === p.run && last.status === p.status) last.end = p.end;
    else merged.push({ ...p });
  }
  return merged;
}

export type Totals = { total: number; agent: number; you: number; queued: number; ci: number; other: number };
/** Summen in Millisekunden. other = Abhängigkeiten, pausiert und Unbekanntes. agent + you + queued + ci + other = total. */
export function totals(segments: Segment[]): Totals {
  const t: Totals = { total: 0, agent: 0, you: 0, queued: 0, ci: 0, other: 0 };
  for (const s of segments) {
    const d = s.end - s.start;
    t.total += d;
    if (s.category === "agent" || s.category === "you" || s.category === "queued" || s.category === "ci") t[s.category] += d;
    else t.other += d;
  }
  return t;
}

/** Statuswechsel eines Issues aus events.jsonl, ältester zuerst */
export const eventsOf = (events: StatusEvent[], repo: string, issue: number) =>
  events.filter((e) => e.repo === repo && e.issue === issue).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));

/** Vollständig erfasst: Die erste Zeile ist die Übergabe (kein Status davor). Sonst ist das Issue älter als die Datei. */
export const completeHistory = (evs: StatusEvent[]) => evs.length > 0 && evs[0].from === null;

// ---------- Auswertung (factory-stats und Admin-Seite) ----------

/**
 * Zeitraum wie die Optionen von factory-stats: --tage, --repo, --seit, --bis; dazu --modell <phase>=<modell> und
 * --aufwand <phase>=<aufwand> (#61): nur Issues, deren Läufe dieser Phase mit diesem Modell bzw. Aufwand liefen
 * (Phase check, build, accept oder update; update = Bau-Läufe im Modus update oder reverify, wie in config.json → models).
 */
export type Filter = { days?: number; repo?: string; since?: string; until?: string; model?: string; effort?: string };

/** Schlüssel in config.json → models für einen Lauf (wie modelPhaseOf im Runner) */
export const modelPhase = (r: MetricRun) => (r.phase === "build" && (r.mode === "update" || r.mode === "reverify") ? "update" : r.phase);
/** "build=sonnet" → { phase, value }; ungültig: null */
export function phaseValue(spec: string | undefined): { phase: string; value: string } | null {
  const m = String(spec ?? "").match(/^(check|build|accept|update)=(\S+)$/);
  return m ? { phase: m[1], value: m[2] } : null;
}
/** Issues (repo#issue), deren Läufe der Phase zum Modell- bzw. Aufwand-Filter passen (beide: beides); null: kein solcher Filter */
function modelTasks(runs: MetricRun[], f: Filter): Set<string> | null {
  const matching = (spec: { phase: string; value: string }, field: (r: MetricRun) => string) =>
    new Set(runs.filter((r) => isRun(r) && modelPhase(r) === spec.phase && field(r) === spec.value).map((r) => `${r.repo}#${r.issue}`));
  const model = phaseValue(f.model), effort = phaseValue(f.effort);
  const sets = [
    ...(model ? [matching(model, (r) => r.model ?? "")] : []),
    ...(effort ? [matching(effort, (r) => r.effort ?? "default")] : []),
  ];
  if (!sets.length) return null;
  return new Set([...sets[0]].filter((t) => sets.every((x) => x.has(t))));
}

/** Die Läufe des Zeitraums, genau wie factory-stats sie immer gefiltert hat */
export function filterRuns(runs: MetricRun[], f: Filter, now = Date.now()): MetricRun[] {
  let out = dedupeFacts(runs);
  const tasks = modelTasks(runs, f);
  if (tasks) out = out.filter((r) => tasks.has(`${r.repo}#${r.issue}`));
  if (f.days && f.days > 0) out = out.filter((r) => now - Date.parse(r.t) <= f.days! * 86400000);
  if (f.repo) out = out.filter((r) => String(r.repo).includes(f.repo!));
  if (f.since) out = out.filter((r) => r.t >= f.since!);
  if (f.until) out = out.filter((r) => r.t < f.until!);
  return out;
}

/** Anfang und Ende des Zeitraums in ms (ohne Anfang: -Infinity) */
export function window(f: Filter, now = Date.now()): { from: number; to: number } {
  let from = -Infinity;
  if (f.days && f.days > 0) from = now - f.days * 86400000;
  if (f.since) from = Math.max(from, Date.parse(f.since));
  const to = f.until ? Math.min(now, Date.parse(f.until)) : now;
  return { from, to };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);
export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Kennzahlen aus events.jsonl. null, wenn der Zeitraum vor dem Beginn der Datei anfängt oder es keine Ereignisse gibt. */
export type EventFigures = {
  /** Issues, die im Zeitraum fertig wurden (gemergt) und ganz erfasst sind */
  issues: number;
  durchlaufzeitMedianSek: number | null; wartetAufDichMedianSek: number | null; warteschlangeMedianSek: number | null;
  /** Teil der Durchlaufzeit, in dem der Runner auf CI wartete (ohne laufenden Agent) */
  wartetAufCiMedianSek: number | null;
  /** Beginn der Ereignis-Datei */
  seit: string;
} | null;

export type Summary = {
  laeufe: number; aufgabenBisReview: number; laufzeitProAufgabeMedianSek: number; laufzeitProAufgabeSchnittSek: number;
  pruefung: { laeufe: number; freigegeben: number; wartet: number; rueckfrage: number; abgelehnt: number };
  entwicklung: { laeufe: number; schnittSek: number; schnittSchritte: number; aenderungswuensche: number; rueckgabenAusAbnahme: number; aktualisierungen: number };
  abnahme: { laeufe: number; bestanden: number; zurueckgegeben: number; nichtBestandenMensch: number; beimErstenMalBestanden: number; mitAbnahme: number };
  fehlgeschlagen: number; kostenGegenwertUsd: number;
  /** Läufe je Phase (Schlüssel von models) und Modell[/Aufwand], z. B. { build: { "opus/high": 3, "sonnet": 1 } } (#61) */
  modelle: Record<string, Record<string, number>>;
  /** Wartezeit auf CI je Commit (Push bis Ergebnis des Gates, #59) */
  ci: { commits: number; medianSek: number | null; schnittSek: number | null; rot: number; ohneErgebnis: number };
  /** Zeit je Schritt der Bau-Läufe (aus den Meldungen von factory-report), Median über die Läufe mit diesem Schritt */
  schritte: Record<string, { laeufe: number; medianSek: number }>;
  /** Triage von Abhängigkeits-Updates (#79): eigene Läufe, nicht in laeufe, fehlgeschlagen oder kostenGegenwertUsd */
  triage: { laeufe: number; prs: number; fehlgeschlagen: number; kostenGegenwertUsd: number; modelle: Record<string, number> };
  ereignisse: EventFigures;
};

/** Reihenfolge der Bau-Schritte (Meldungen von factory-report) */
export const BUILD_STEPS = ["architecture", "implementing", "verifying"];

/** Die Kennzahlen eines Zeitraums. `allRuns` und `events` ungefiltert; gefiltert wird hier. */
export function computeStats(allRuns: MetricRun[], events: StatusEvent[] | null, f: Filter, now = Date.now()): Summary {
  const lines = filterRuns(allRuns, f, now);
  const runs = lines.filter(isRun);
  const waits = lines.filter(isCiWait).map((w) => w.seconds ?? 0);
  const ciLines = lines.filter(isCiWait);
  const schritte: Summary["schritte"] = {};
  for (const step of BUILD_STEPS) {
    const xs = runs.filter((r) => r.phase === "build" && typeof r.steps?.[step] === "number").map((r) => r.steps![step]);
    if (xs.length) schritte[step] = { laeufe: xs.length, medianSek: median(xs) };
  }
  const byPhase = (p: Phase) => runs.filter((r) => r.phase === p);
  const checks = byPhase("check"), builds = byPhase("build"), accepts = byPhase("accept");
  // Pro Aufgabe (Repo + Issue): reine Laufzeit aller Läufe, bis Review erreicht wurde (mit oder ohne bestandene Abnahme)
  const tasks = new Map<string, MetricRun[]>();
  for (const r of runs) tasks.set(`${r.repo}#${r.issue}`, [...(tasks.get(`${r.repo}#${r.issue}`) ?? []), r]);
  const finished = [...tasks.values()].filter((rs) => rs.some((r) => r.status === "review" || r.status === "unresolved"));
  const taskSeconds = finished.map((rs) => sum(rs.map((r) => r.seconds ?? 0)));
  // Abnahme: beim ersten Versuch bestanden?
  const firstAccept = [...tasks.values()].map((rs) => rs.find((r) => r.phase === "accept")).filter(Boolean) as MetricRun[];
  const firstPass = firstAccept.filter((r) => r.status === "review").length;
  const triage = lines.filter(isTriage);
  return {
    laeufe: runs.length,
    aufgabenBisReview: finished.length,
    laufzeitProAufgabeMedianSek: median(taskSeconds),
    laufzeitProAufgabeSchnittSek: avg(taskSeconds),
    pruefung: { laeufe: checks.length, freigegeben: checks.filter((r) => r.status === "approved").length, wartet: checks.filter((r) => r.status === "waiting").length, rueckfrage: checks.filter((r) => r.status === "question").length, abgelehnt: checks.filter((r) => r.status === "rejected").length },
    entwicklung: { laeufe: builds.length, schnittSek: avg(builds.map((r) => r.seconds ?? 0)), schnittSchritte: avg(builds.map((r) => r.turns ?? 0)), aenderungswuensche: builds.filter((r) => r.mode === "change-request").length, rueckgabenAusAbnahme: builds.filter((r) => r.mode === "rework").length, aktualisierungen: builds.filter((r) => r.mode === "update" || r.mode === "reverify").length },
    abnahme: { laeufe: accepts.length, bestanden: accepts.filter((r) => r.status === "review").length, zurueckgegeben: accepts.filter((r) => r.status === "working").length, nichtBestandenMensch: accepts.filter((r) => r.status === "unresolved").length, beimErstenMalBestanden: firstPass, mitAbnahme: firstAccept.length },
    fehlgeschlagen: runs.filter((r) => r.status === "failed").length,
    kostenGegenwertUsd: sum(runs.map((r) => r.costUsd ?? 0)),
    modelle: runs.reduce((m, r) => {
      const key = `${r.model ?? "?"}${r.effort ? `/${r.effort}` : ""}`;
      const p = (m[modelPhase(r)] ??= {});
      p[key] = (p[key] ?? 0) + 1;
      return m;
    }, {} as Record<string, Record<string, number>>),
    ci: {
      commits: waits.length, medianSek: waits.length ? median(waits) : null, schnittSek: waits.length ? avg(waits) : null,
      rot: ciLines.filter((w) => w.result === "red").length, ohneErgebnis: ciLines.filter((w) => w.result === "timeout").length,
    },
    schritte,
    triage: {
      laeufe: triage.length, prs: sum(triage.map((r) => (Array.isArray(r.prs) ? r.prs.length : 0))),
      fehlgeschlagen: triage.filter((r) => r.status === "failed").length, kostenGegenwertUsd: sum(triage.map((r) => r.costUsd ?? 0)),
      modelle: triage.reduce((m, r) => { const k = `${r.model ?? "?"}${r.effort ? `/${r.effort}` : ""}`; m[k] = (m[k] ?? 0) + 1; return m; }, {} as Record<string, number>),
    },
    ereignisse: eventFigures(allRuns, events, f, now),
  };
}

/**
 * Durchlaufzeit (Übergabe bis Merge) und ihre Teile "wartet auf dich" und "Warteschlange", Median über die Issues, die
 * im Zeitraum fertig wurden. Nur Issues, deren ganzer Verlauf in events.jsonl steht; Zeiträume, die vor der ersten
 * Zeile der Datei beginnen, haben keine Zahl.
 */
export function eventFigures(allRuns: MetricRun[], events: StatusEvent[] | null, f: Filter, now = Date.now()): EventFigures {
  if (!events?.length) return null;
  const first = events.reduce((m, e) => { const t = Date.parse(e.t); return Number.isFinite(t) && t < m ? t : m; }, Infinity);
  const { from, to } = window(f, now);
  if (!(from >= first)) return null;
  const lead: number[] = [], you: number[] = [], queued: number[] = [], ci: number[] = [];
  const tasks = modelTasks(allRuns, f);
  const done = events.filter((e) => e.to === "done" && (!f.repo || String(e.repo).includes(f.repo)) && (!tasks || tasks.has(`${e.repo}#${e.issue}`)));
  const seen = new Set<string>();
  for (const d of done) {
    const at = Date.parse(d.t);
    const key = `${d.repo}#${d.issue}`;
    if (at < from || at >= to || seen.has(key)) continue;
    seen.add(key);
    const evs = eventsOf(events, d.repo, d.issue).filter((e) => Date.parse(e.t) <= at);
    if (!completeHistory(evs)) continue;
    const start = Date.parse(evs[0].t);
    const runs = dedupeFacts(allRuns.filter((r) => r.repo === d.repo && r.issue === d.issue));
    const t = totals(classify(evs.map((e) => ({ at: Date.parse(e.t), to: e.to, needs: e.needs })), runs, start, at));
    lead.push(t.total / 1000); you.push(t.you / 1000); queued.push(t.queued / 1000); ci.push(t.ci / 1000);
  }
  return {
    issues: lead.length,
    durchlaufzeitMedianSek: lead.length ? median(lead) : null,
    wartetAufDichMedianSek: lead.length ? median(you) : null,
    warteschlangeMedianSek: lead.length ? median(queued) : null,
    wartetAufCiMedianSek: lead.length ? median(ci) : null,
    seit: new Date(first).toISOString(),
  };
}

// ---------- Vergleich zweier Zeiträume ----------

/** Zeiträume für den Vergleich: die letzten `days` Tage gegen die `days` Tage davor, oder je `days` Tage vor und ab `split` */
export function comparePeriods(days: number, split: string | null, now = Date.now()): { current: Filter; previous: Filter } {
  const day = 86400000;
  if (split) {
    const at = Date.parse(split);
    return {
      current: { since: new Date(at).toISOString(), until: new Date(at + days * day).toISOString() },
      previous: { since: new Date(at - days * day).toISOString(), until: new Date(at).toISOString() },
    };
  }
  return { current: { days }, previous: { since: new Date(now - 2 * days * day).toISOString(), until: new Date(now - days * day).toISOString() } };
}

/** Der Aufruf von factory-stats, der dieselben Zahlen liefert */
export function statsCommand(f: Filter): string {
  return ["factory-stats", ...(f.days ? ["--tage", String(f.days)] : []), ...(f.repo ? ["--repo", f.repo] : []),
    ...(f.since ? ["--seit", f.since] : []), ...(f.until ? ["--bis", f.until] : []),
    ...(f.model ? ["--modell", f.model] : []), ...(f.effort ? ["--aufwand", f.effort] : [])].join(" ");
}

// ---------- Darstellung (gleich in factory-stats und auf der Seite) ----------

export type Lang = "de" | "en";
const decimal = (x: number, digits: number, lang: Lang) => (lang === "de" ? x.toFixed(digits).replace(".", ",") : x.toFixed(digits));
export const fmtMinutes = (sec: number, lang: Lang = "de") => `${decimal(sec / 60, 1, lang)} ${lang === "de" ? "Min." : "min"}`;
export const fmtPct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)} %` : "–");
export const fmtUsd = (x: number, lang: Lang = "de") => `${decimal(x, 2, lang)} $`;
/** Längere Dauer: "3 h 05 min", "41 min"; null: "–" */
export function fmtDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "–";
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  if (m >= 2880) return `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** Eine Zeile der Statistik: Schlüssel (Text in admin/strings.ts: stat_<key>), Zahl und Text wie in factory-stats */
export type StatRow = { key: string; value: number | null; text: string; indent?: boolean };

export function statRows(s: Summary, lang: Lang = "de"): StatRow[] {
  const e = s.ereignisse;
  const row = (key: string, value: number | null, text: string, indent = false): StatRow => ({ key, value, text, ...(indent ? { indent } : {}) });
  const count = (key: string, n: number, indent = false) => row(key, n, String(n), indent);
  return [
    count("runs", s.laeufe),
    count("toReview", s.aufgabenBisReview),
    row("agentMedian", s.laufzeitProAufgabeMedianSek, fmtMinutes(s.laufzeitProAufgabeMedianSek, lang)),
    row("agentAvg", s.laufzeitProAufgabeSchnittSek, fmtMinutes(s.laufzeitProAufgabeSchnittSek, lang), true),
    row("leadMedian", e?.durchlaufzeitMedianSek ?? null, fmtDuration(e?.durchlaufzeitMedianSek ?? null)),
    row("youMedian", e?.wartetAufDichMedianSek ?? null, fmtDuration(e?.wartetAufDichMedianSek ?? null), true),
    row("queuedMedian", e?.warteschlangeMedianSek ?? null, fmtDuration(e?.warteschlangeMedianSek ?? null), true),
    row("ciPartMedian", e?.wartetAufCiMedianSek ?? null, fmtDuration(e?.wartetAufCiMedianSek ?? null), true),
    row("leadIssues", e ? e.issues : null, e ? String(e.issues) : "–", true),
    count("checks", s.pruefung.laeufe),
    row("questionsPct", s.pruefung.laeufe ? s.pruefung.rueckfrage / s.pruefung.laeufe : null, `${s.pruefung.rueckfrage} (${fmtPct(s.pruefung.rueckfrage, s.pruefung.laeufe)})`, true),
    row("rejected", s.pruefung.abgelehnt, `${s.pruefung.abgelehnt} (${fmtPct(s.pruefung.abgelehnt, s.pruefung.laeufe)})`, true),
    count("builds", s.entwicklung.laeufe),
    row("buildAvg", s.entwicklung.schnittSek, `${fmtMinutes(s.entwicklung.schnittSek, lang)} · ${Math.round(s.entwicklung.schnittSchritte)}`, true),
    count("changeRequests", s.entwicklung.aenderungswuensche, true),
    count("reworks", s.entwicklung.rueckgabenAusAbnahme, true),
    count("updates", s.entwicklung.aktualisierungen, true),
    ...BUILD_STEPS.map((step) => row(`step_${step}`, s.schritte[step]?.medianSek ?? null,
      s.schritte[step] ? `${fmtMinutes(s.schritte[step].medianSek, lang)} (${s.schritte[step].laeufe})` : "–", true)),
    row("ciWaitMedian", s.ci.medianSek, s.ci.medianSek === null ? "–" : `${fmtDuration(s.ci.medianSek)} (${s.ci.commits})`),
    count("ciRed", s.ci.rot, true),
    count("ciTimeout", s.ci.ohneErgebnis, true),
    count("accepts", s.abnahme.laeufe),
    row("firstPass", s.abnahme.mitAbnahme ? s.abnahme.beimErstenMalBestanden / s.abnahme.mitAbnahme : null,
      `${s.abnahme.beimErstenMalBestanden} / ${s.abnahme.mitAbnahme} (${fmtPct(s.abnahme.beimErstenMalBestanden, s.abnahme.mitAbnahme)})`, true),
    count("returned", s.abnahme.zurueckgegeben, true),
    count("unresolved", s.abnahme.nichtBestandenMensch, true),
    count("failed", s.fehlgeschlagen),
    row("cost", s.kostenGegenwertUsd, fmtUsd(s.kostenGegenwertUsd, lang)),
    count("triageRuns", s.triage.laeufe),
    count("triagePrs", s.triage.prs, true),
    count("triageFailed", s.triage.fehlgeschlagen, true),
    row("triageCost", s.triage.kostenGegenwertUsd, fmtUsd(s.triage.kostenGegenwertUsd, lang), true),
  ];
}
