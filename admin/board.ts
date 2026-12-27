// Board der Admin-Seite: eine Karte pro beobachtetem Repo mit dem Deploy-Stand und allem, was auf den Menschen wartet.
// Nichts wird gespeichert: Jeder Eintrag wird bei jedem Laden aus GitHub und den Lauf-Zusammenfassungen (runs/ im
// Datenordner) abgeleitet und pro Repo etwa 60 s zwischengespeichert. Nur lesende Aufrufe an GitHub.
//
// Aufrufe pro Repo und Laden (ohne Cache-Treffer):
//   1. GraphQL: Issues, Pull Requests, Deployments, features/INDEX.md (ein Aufruf)
//   2. REST: Workflow-Läufe, die auf eine Freigabe warten
//   3. nur wenn nötig: GraphQL für Plattform-Specs und Specs ohne Issue (Text bzw. Datum der letzten Änderung)
//   4. nur bei wartenden Läufen: pro Lauf die Umgebungen, auf die er wartet
//   5. Checkliste der Einrichtung (#49): Labels und Dateien stehen in Aufruf 1; Umgebungen, Variablen und die
//      Verknüpfung mit dem Board kommen aus repos.ts (setupExtras), dort SETUP_TTL_MS im Cache

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gh } from "../runner/shell.ts";
import { appFor } from "../runner/github-app.ts";
import { isFactoryComment, isIntakeComment } from "../runner/issues.ts";
import { redact } from "../runner/jobfiles.ts";
import { type Config } from "../runner/config.ts";
import { isDepBot, type TriageView } from "../runner/triage.ts";
import { SECRET_NAME } from "../runner/report.ts";
import { type IndexRow, parseIndex, specPath, titleHasId } from "../runner/feature-index.ts";
import type { ActionView, BoardAction } from "../runner/actions.ts";
import { latestRelease, pipelineCalls, pipelinesView, type PipelinesView } from "./health.ts";
import { setupCheck, setupExtras, type SetupCheck } from "./repos.ts";

/** Status der Factory-Issues, die einen Menschen brauchen (Label factory:<status>) */
export const ATTENTION = ["question", "rejected", "failed", "review", "paused"];
/** Status der Factory-Issues in Arbeit: Liste "In Arbeit" (#50) */
export const PROGRESS = ["new", "checking", "approved", "working", "accepting", "waiting"];
/** So lange stehen fertige Issues in der Liste "Fertig" */
export const DONE_DAYS = 7;
export const ENVIRONMENTS = ["staging", "production", "release"] as const;
/** Umgebungen, an denen ein wartender Lauf als Freigabe auf dem Board steht */
export const APPROVAL_ENVIRONMENTS = ["production", "release"];
export const INCIDENT_LABELS = ["incident", "deploy-failed"];
export const BOARD_TTL_MS = 60_000;
/** Status in INDEX.md, mit denen ein Feature fertig ist */
const INDEX_FINAL = new Set(["done", "deployed"]);
const MAX_SPEC_LOOKUPS = 40;

/** hold: nach einem Umzug angehalten (#126), ersetzt den Eintrag oder die Zeile des Issues. Live in main.ts ergänzt. */
export type Kind = "question" | "rejected" | "failed" | "paused" | "review" | "approval" | "incident" | "pr" | "todo" | "spec" | "hold";
export type Checks = { state: "success" | "failure" | "pending" | null; passed: number; total: number };
export type ReviewSummary = {
  assessment?: "safe" | "careful"; assessmentReason?: string; built?: string;
  criteria?: { passed: number; total: number }; assumptions?: string[]; acceptance?: { passed: boolean; round: number };
};
export type BoardItem = {
  kind: Kind;
  /** Seit wann der Eintrag wartet (ISO). null: unbekannt */
  since: string | null;
  title: string;
  url: string;
  number?: number;
  // Je nach Art
  question?: { text: string; options: string[]; recommend?: number };
  pr?: { number: number; url: string; checks: Checks; mergeable: string | null; mergeState: string | null; author?: string; draft?: boolean };
  summary?: ReviewSummary;
  preview?: string;
  environment?: string;
  /** Freigabe: Commit des wartenden Laufs (#88), damit das Detail sie dem Merge-Commit eines Issues zuordnen kann */
  sha?: string;
  label?: string;
  /** Incident, das schon das Label der Factory trägt: übergeben, kein Knopf "An die Factory übergeben" (#48) */
  handed?: boolean;
  spec?: string;
  secret?: { name: string; environments: string[] };
  /** Kommentar der Factory, auf den eine Aktion vom Board antwortet (#48): Rückfrage, Review, Fehlschlag */
  comment?: string;
  /** To-do einer Plattform-Spec: das Factory-Issue der Spec, das mit einer Rückfrage auf den Menschen wartet (#48) */
  issue?: { number: number; url: string; comment: string };
  /** Angehalten (hold): warum (restoreHold), und der Status, mit dem es nach der Freigabe weitergeht */
  hold?: string;
  stage?: string;
  /** Aktion vom Board (#48): gesendet, ausgeführt, abgewiesen. Live in main.ts ergänzt, nicht im Cache. */
  act?: ActionView;
};
/** Ergebnis einer Aktion, deren Eintrag das Board nicht mehr zeigt (z. B. übergebene Spec, weitergegangenes Issue) */
export type ActionNote = { action: BoardAction; target: string; view: ActionView };
export type DeployState = "ok" | "failed" | "running" | "waiting" | "unknown";
export type Deploy = {
  environment: string; state: DeployState; version: string | null; at: string | null; url: string | null;
  approval?: { since: string | null; url: string };
};
/** Factory-Issue in Arbeit oder kürzlich fertig (#50): eigene, eingeklappte Listen unter den Einträgen */
export type IssueRow = {
  number: number; title: string; url: string; status: string; since: string | null;
  // Live-Angaben, ergänzt in main.ts (nicht im Cache): laufender Lauf, Schritt, Abhängigkeiten
  run?: { n: number; startedAt: string; phase: string }; step?: string; needs?: number[];
  /** Der Runner wartet auf CI (CI-Gate offen, #59) */
  ci?: boolean;
};
/** Stufe einer Abhängigkeits-Aktualisierung, aus den Versionen im Titel (#79) */
export type DepLevel = "patch" | "minor" | "major" | "unknown";
/** PR eines Dependency-Bots (Dependabot, Renovate): eigene, eingeklappte Gruppe, zählt nicht als "braucht dich" (#79) */
export type DepUpdate = {
  number: number; url: string; title: string; since: string | null; checks: Checks; level: DepLevel;
  /** Nur bei bekannter Stufe: was aktualisiert wird, von (Renovate nennt oft nur das Ziel) und nach welcher Version */
  dependency?: string; from?: string; to?: string; draft?: boolean;
  /** Head-Commit: Ein Urteil über einen anderen Commit ist veraltet */
  head?: string;
  /** Triage (#79): Anfrage, Lauf, Urteil oder Fehlschlag. Live in main.ts ergänzt, nicht im Cache. */
  triage?: TriageView;
};
export type RepoCard = {
  execution?: "held" | "legacy";
  repo: string; url: string; error: string | null; deploys: Deploy[]; items: BoardItem[];
  progress: IssueRow[]; done: IssueRow[];
  /** Spec je Factory-Issue (Titel beginnt mit der ID einer Zeile in INDEX.md), für Planung und Spec auf der Zeitleiste */
  specs?: Record<number, { id: string; path: string }>;
  /** Abhängigkeits-Updates von Bots, älteste zuerst (#79). Nicht in items, nicht in der Zahl, nicht in der Reihenfolge. */
  deps: DepUpdate[];
  /** factory-pipelines: aufgerufene Version, neueste, offener Bump-PR (#51, #68). null: kein Aufruf */
  pipelines: PipelinesView | null;
  /** Aktionen vom Board, deren Eintrag nicht mehr da ist (#48). Live in main.ts ergänzt. */
  actions?: ActionNote[];
  /** Checkliste der Einrichtung (#49). null: Abfrage nicht lesbar */
  setup?: SetupCheck | null;
  /** Pausiert (#49): von wem, seit wann. Live in main.ts aus der Config ergänzt. */
  paused?: { by: string | null; at: string | null } | null;
  /** Projekte, die incidents.projects diesem Repo zuordnet (Hinweis beim Abhängen). Live in main.ts ergänzt. */
  incidentProjects?: string[];
};

const short = (s: unknown, max = 300) => redact(String(s ?? "")).replace(/\s+/g, " ").trim().slice(0, max);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const nodes = (c: any): any[] => (Array.isArray(c?.nodes) ? c.nodes.filter(Boolean) : []);
const labelNames = (i: any): string[] => nodes(i?.labels).map((l: any) => String(l.name ?? ""));
const httpsUrl = (u: unknown): string | null => (typeof u === "string" && /^https:\/\//.test(u) ? u : null);

// ---------- Felder aus den Lauf-Zusammenfassungen (#46) ----------

/**
 * Strukturierte Felder eines Laufs. #46 lässt factory-report sie in status.json schreiben; der Runner kopiert sie in die
 * Zusammenfassung unter runs/. Gelesen wird oben in der Zusammenfassung und unter `reported` (Inhalt von status.json).
 * Fehlt ein Feld oder passt es nicht, bleibt es weg: Die Seite fällt dann auf den Titel bzw. eine Zeile zurück.
 */
export type ReportFields = {
  status?: string; summary?: string; question?: string;
  options?: string[]; recommend?: number; assessment?: "safe" | "careful"; assessmentReason?: string;
  criteria?: { passed: number; total: number }; assumptions?: string[]; secrets?: string[];
};
export const REPORT_FIELDS = ["options", "recommend", "assessment", "assessmentReason", "criteria", "assumptions", "secrets"] as const;
/** Name eines Secrets: dasselbe Muster wie factory-report und der Runner (runner/report.ts) */
export { SECRET_NAME };

export function reportFields(run: any): ReportFields {
  const r = run && typeof run === "object" ? run : {};
  const rep = r.reported && typeof r.reported === "object" ? r.reported : {};
  const get = (k: string) => (r[k] !== undefined ? r[k] : rep[k]);
  const strings = (v: unknown, max: number) =>
    Array.isArray(v) && v.length ? v.filter(isStr).slice(0, 20).map((s) => short(s, max)) : undefined;
  const out: ReportFields = {};
  if (isStr(r.status)) out.status = r.status;
  if (isStr(rep.summary)) out.summary = short(rep.summary, 600);
  if (isStr(rep.question)) out.question = short(rep.question, 600);
  const options = strings(get("options"), 300);
  if (options && options.length) out.options = options;
  const rec = Number(get("recommend"));
  if (out.options && Number.isInteger(rec) && rec >= 1 && rec <= out.options.length) out.recommend = rec;
  const assessment = get("assessment");
  if (assessment === "safe" || assessment === "careful") out.assessment = assessment;
  if (isStr(get("assessmentReason"))) out.assessmentReason = short(get("assessmentReason"), 600);
  const c = get("criteria");
  if (c && typeof c === "object" && Number.isInteger(c.passed) && Number.isInteger(c.total) && c.passed >= 0 && c.passed <= c.total) {
    out.criteria = { passed: c.passed, total: c.total };
  }
  const assumptions = strings(get("assumptions"), 300);
  if (assumptions) out.assumptions = assumptions;
  const secrets = Array.isArray(get("secrets")) ? get("secrets").filter((s: unknown) => typeof s === "string" && SECRET_NAME.test(s)) : [];
  if (secrets.length) out.secrets = [...new Set<string>(secrets)];
  return out;
}

export type RunSummary = { file: string; issue: number; phase: string; fields: ReportFields };
const runsDir = (cfg: Config) => join(cfg.dataDir, "runs");
const RUN_FILE = /^(.+?)__(.+)__(\d+)__([a-z]+)\.json$/;

/** Zusammenfassungen der Läufe für `issues` eines Repos, neueste zuerst. Liest nur die Dateien dieser Issues. */
export function runSummaries(cfg: Config, repo: string, issues: Set<number>, perIssue = 30): Map<number, RunSummary[]> {
  const out = new Map<number, RunSummary[]>();
  if (!issues.size) return out;
  let files: string[] = [];
  try { files = readdirSync(runsDir(cfg)); } catch { return out; }
  const slug = repo.replace("/", "__");
  const matching: { file: string; issue: number; phase: string }[] = [];
  for (const file of files) {
    const m = file.match(RUN_FILE);
    if (!m || m[2] !== slug || !issues.has(Number(m[3]))) continue;
    matching.push({ file, issue: Number(m[3]), phase: m[4] });
  }
  matching.sort((a, b) => (a.file < b.file ? 1 : a.file > b.file ? -1 : 0));
  for (const f of matching) {
    const list = out.get(f.issue) ?? [];
    if (list.length >= perIssue) continue;
    try {
      const path = join(runsDir(cfg), f.file);
      if (statSync(path).size > 1_000_000) continue;
      list.push({ ...f, fields: reportFields(JSON.parse(readFileSync(path, "utf8"))) });
      out.set(f.issue, list);
    } catch {}
  }
  return out;
}

// ---------- features/INDEX.md und Specs ----------
// Tabellen von INDEX.md, Spec-Pfade und Feature-IDs in Titeln liest der Runner genauso (runner/feature-index.ts)
export { type IndexRow, parseIndex, specPath, titleHasId };

const isPlatform = (r: IndexRow) => /^(platform|plattform)$/i.test(r.type);
const isFinal = (r: IndexRow) => INDEX_FINAL.has(r.status.toLowerCase());

/** Nicht abgehakte Punkte unter "Prerequisites (human)" bzw. "Voraussetzungen (Mensch)" */
export function openPrerequisites(spec: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of spec.split(/\r?\n/)) {
    if (/^#{1,2}\s/.test(line)) { inside = /^##\s+(prerequisites \(human\)|voraussetzungen \(mensch\))\s*$/i.test(line.trim()); continue; }
    if (!inside) continue;
    const m = line.match(/^\s*[-*]\s+\[ \]\s+(.+?)\s*$/);
    if (m) out.push(short(m[1], 300));
  }
  return out;
}

// ---------- GitHub ----------

export const BOARD_QUERY = `query($owner: String!, $name: String!, $label: String!) {
  repository(owner: $owner, name: $name) {
    url
    defaultBranchRef { name }
    index: object(expression: "HEAD:features/INDEX.md") { ... on Blob { text } }
    workflows: object(expression: "HEAD:.github/workflows") { ... on Tree { entries { name object { ... on Blob { text } } } } }
    setupFile: object(expression: "HEAD:.factory/setup.json") { ... on Blob { text } }
    deliveryFile: object(expression: "HEAD:.factory/delivery.json") { ... on Blob { text } }
    operationsFile: object(expression: "HEAD:docs/operations.md") { ... on Blob { text } }
    codeowners: object(expression: "HEAD:.github/CODEOWNERS") { ... on Blob { text } }
    codeownersRoot: object(expression: "HEAD:CODEOWNERS") { ... on Blob { text } }
    codeownersDocs: object(expression: "HEAD:docs/CODEOWNERS") { ... on Blob { text } }
    repoLabels: labels(first: 100) { nodes { name } }
    factory: issues(states: OPEN, labels: [$label], first: 100) {
      nodes {
        number title url createdAt updatedAt
        labels(first: 20) { nodes { name } }
        timelineItems(itemTypes: [LABELED_EVENT], last: 10) { nodes { ... on LabeledEvent { createdAt label { name } } } }
        comments(last: 20) { nodes { url body createdAt updatedAt viewerDidAuthor author { login } } }
      }
    }
    closedFactory: issues(states: CLOSED, labels: [$label], first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { number title url closedAt labels(first: 20) { nodes { name } } }
    }
    incidents: issues(states: OPEN, labels: ["incident", "deploy-failed"], first: 50) {
      nodes { number title url createdAt labels(first: 20) { nodes { name } } }
    }
    prs: pullRequests(states: OPEN, first: 50, orderBy: {field: CREATED_AT, direction: ASC}) {
      nodes {
        number title url createdAt isDraft isCrossRepository headRefName headRefOid author { login } mergeable mergeStateStatus
        labels(first: 10) { nodes { name } }
        commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) {
          checkRunCount checkRunCountsByState { state count } statusContextCount statusContextCountsByState { state count } } } } } }
      }
    }
    merged: pullRequests(states: MERGED, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number url isCrossRepository headRefName mergedAt } }
    staging: deployments(environments: ["staging"], first: 10, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...D } }
    production: deployments(environments: ["production"], first: 10, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...D } }
    release: deployments(environments: ["release"], first: 10, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...D } }
  }
}
fragment D on Deployment { createdAt state commitOid ref { name } latestStatus { state createdAt logUrl } }`;

/** Abfrage für Specs: Text (nur Plattform-Specs) und Datum der letzten Änderung auf dem Standard-Branch. Pfade als Variablen. */
export function specQuery(paths: { path: string; text: boolean }[]): { query: string; vars: string[] } {
  const decl: string[] = ["$owner: String!", "$name: String!"];
  const vars: string[] = [];
  const blobs: string[] = [];
  const hist: string[] = [];
  paths.forEach((p, i) => {
    decl.push(`$p${i}: String!`);
    vars.push("-f", `p${i}=${p.path}`);
    if (p.text) { decl.push(`$e${i}: String!`); vars.push("-f", `e${i}=HEAD:${p.path}`); blobs.push(`s${i}: object(expression: $e${i}) { ... on Blob { text } }`); }
    hist.push(`h${i}: history(first: 1, path: $p${i}) { nodes { committedDate } }`);
  });
  const query = `query(${decl.join(", ")}) { repository(owner: $owner, name: $name) { ${blobs.join(" ")} ` +
    `defaultBranchRef { target { ... on Commit { ${hist.join(" ")} } } } } }`;
  return { query, vars };
}

export type SpecFiles = Record<string, { text: string | null; changedAt: string | null }>;
export type WaitingRun = { run: any; environments: string[] };
export type RepoInput = { graph: any; specs: SpecFiles; waiting: WaitingRun[]; summaries: Map<number, RunSummary[]>; config?: Config };

/** Welche Specs für Board-Einträge gelesen werden müssen (zweite Abfrage) */
export function specsToRead(graph: any): { path: string; text: boolean }[] {
  const rows = isStr(graph?.index?.text) ? parseIndex(graph.index.text) : [];
  const titles = [...nodes(graph?.factory), ...nodes(graph?.closedFactory)].map((i) => String(i.title ?? ""));
  const want = new Map<string, boolean>();
  for (const r of rows) {
    if (!r.folder) continue;
    if (isPlatform(r) && !isFinal(r)) want.set(r.folder, true);
    else if (r.status.toLowerCase() === "planned" && !titles.some((t) => titleHasId(t, r.id)) && !want.has(r.folder)) want.set(r.folder, false);
  }
  return [...want].slice(0, MAX_SPEC_LOOKUPS).map(([path, text]) => ({ path, text }));
}

// ---------- Ableitung (rein, ohne GitHub: Grundlage der Tests) ----------

const ROLLUP: Record<string, Checks["state"]> = { SUCCESS: "success", FAILURE: "failure", ERROR: "failure", PENDING: "pending", EXPECTED: "pending" };
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
export function checksOf(pr: any): Checks {
  const rollup = nodes(pr?.commits)[0]?.commit?.statusCheckRollup;
  const ctx = rollup?.contexts ?? {};
  const count = (list: any[]) => (Array.isArray(list) ? list : []).reduce((n, s) => n + (PASSED.has(s.state) ? s.count : 0), 0);
  return {
    state: rollup ? ROLLUP[rollup.state] ?? null : null,
    passed: count(ctx.checkRunCountsByState) + count(ctx.statusContextCountsByState),
    total: (ctx.checkRunCount ?? 0) + (ctx.statusContextCount ?? 0),
  };
}

const DEPLOY_STATE: Record<string, DeployState> = {
  SUCCESS: "ok", ACTIVE: "ok", INACTIVE: "ok", FAILURE: "failed", ERROR: "failed",
  PENDING: "running", QUEUED: "running", IN_PROGRESS: "running", WAITING: "waiting",
};
const isGreen = (d: any) => ["SUCCESS", "ACTIVE", "INACTIVE"].includes(d?.latestStatus?.state ?? d?.state);
const versionOf = (d: any): string | null => {
  const ref = d?.ref?.name;
  if (isStr(ref) && /^v?\d+\.\d+/.test(ref)) return short(ref, 40);
  return isStr(d?.commitOid) ? d.commitOid.slice(0, 7) : isStr(ref) ? short(ref, 40) : null;
};

/** Letzter Deploy je Umgebung, dazu der Zeitpunkt des letzten grünen Deploys (für die Secret-To-dos) */
export function deploysOf(graph: any, waiting: WaitingRun[]): { deploys: Deploy[]; lastGreen: Record<string, string | null> } {
  const deploys: Deploy[] = [];
  const lastGreen: Record<string, string | null> = {};
  for (const env of ENVIRONMENTS) {
    const list = nodes(graph?.[env]);
    const approval = waiting.find((w) => w.environments.includes(env));
    const appr = approval && httpsUrl(approval.run?.html_url)
      ? { since: approval.run.updated_at ?? approval.run.created_at ?? null, url: approval.run.html_url } : undefined;
    if (!list.length) {
      if (appr) deploys.push({ environment: env, state: "waiting", version: null, at: null, url: null, approval: appr });
      continue;
    }
    const d = list[0];
    lastGreen[env] = list.find(isGreen)?.createdAt ?? null;
    deploys.push({
      environment: env, state: DEPLOY_STATE[d.latestStatus?.state ?? d.state] ?? "unknown", version: versionOf(d),
      at: d.latestStatus?.createdAt ?? d.createdAt ?? null, url: httpsUrl(d.latestStatus?.logUrl),
      ...(appr ? { approval: appr } : {}),
    });
  }
  return { deploys, lastGreen };
}

// ---------- Auslieferung eines Issues (#88): nur mit Beleg ----------
// Der Deploy-Stand oben (deploysOf) gehört dem Repo, nicht einem Feature: "der letzte Deploy nach staging" kann der eines
// anderen Issues sein. Eine Zeile geht über den Merge hinaus nur, wenn ein Release oder Deploy nachweislich aus dieser
// Änderung kommt: derselbe SHA wie der Merge-Commit des PRs, oder Release, Tag bzw. Deployment nennen PR oder Feature
// ausdrücklich. Dass der Commit in der Geschichte eines späteren Sammel-Releases liegt, reicht nicht.

export type DeliveryLink = "sha" | "reference";
export type DeployResult = "success" | "failure" | "rolled-back" | "running" | "waiting" | "unknown";
export type DeployFact = {
  environment: string; startedAt: string | null; result: DeployResult; resultAt: string | null;
  /** Zeit des erfolgreichen Status; bleibt auch nach einem späteren Fehlschlag oder Rollback erkennbar (EC-6) */
  successAt: string | null; url: string | null; link: DeliveryLink;
};
export type ReleaseFact = { tag: string; at: string | null; url: string | null; link: DeliveryLink };
/** state unknown: nicht lesbar (Berechtigung, Fehler); die Seite sagt "unbekannt" und nennt die Lücke */
export type Delivery = { state: "read" | "unknown"; releases: ReleaseFact[]; deploys: DeployFact[]; incomplete: string[] };
export type MergeFacts = { commit: string; pr: number; mergedAt: string; feature: string | null };

export const DELIVERY_QUERY = `query($owner: String!, $name: String!, $oid: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    deliveries: object(oid: $oid) { ... on Commit {
      deployments(first: 30, orderBy: {field: CREATED_AT, direction: DESC}) { pageInfo { hasNextPage } nodes { ...DD } }
    } }
    recentDeployments: deployments(first: 30, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...DD } }
    releases(first: 30, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage } nodes { tagName name url publishedAt isDraft tagCommit { oid } description }
    }
  }
}
fragment DD on Deployment {
  databaseId environment createdAt description commitOid ref { name }
  statuses(first: 20) { pageInfo { hasNextPage } nodes { state createdAt description logUrl } }
}`;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Nennt der Text den PR (#12, …/pull/12) oder das Feature (PROJ-3) ausdrücklich? PROJ-30 und #120 zählen nicht. */
export function namesChange(text: unknown, m: Pick<MergeFacts, "pr" | "feature">): boolean {
  const t = String(text ?? "");
  if (new RegExp(`(^|[^\\w&])#${m.pr}(?!\\d)|/pull/${m.pr}(?!\\d)`).test(t)) return true;
  return !!m.feature && new RegExp(`(^|[^A-Za-z0-9])${escapeRe(m.feature)}(?!\\d)`, "i").test(t);
}

const ROLLBACK = /roll(?:ed)?[\s_-]?back/i;
/** Ergebnis eines Deployments aus seinen Status (älteste zuerst): nur was ein Status belegt */
export function deployResult(statuses: any[]): { result: DeployResult; resultAt: string | null; successAt: string | null } {
  const list = statuses.filter((s) => isStr(s?.state)).sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? ""));
  const success = list.find((s) => s.state === "SUCCESS");
  const successAt = success?.createdAt ?? null;
  const rolled = list.find((s) => ROLLBACK.test(String(s.description ?? "")));
  if (rolled) return { result: "rolled-back", resultAt: rolled.createdAt ?? null, successAt };
  const last = list[list.length - 1];
  const state = last?.state;
  if (!state) return { result: "unknown", resultAt: null, successAt };
  // INACTIVE: von einem späteren Deploy derselben Umgebung abgelöst; erfolgreich war er nur, wenn ein Status das belegt
  if (state === "INACTIVE") return success ? { result: "success", resultAt: successAt, successAt } : { result: "unknown", resultAt: null, successAt };
  const result: DeployResult = state === "SUCCESS" ? "success" : state === "FAILURE" || state === "ERROR" ? "failure"
    : state === "WAITING" ? "waiting" : ["PENDING", "QUEUED", "IN_PROGRESS"].includes(state) ? "running" : "unknown";
  return { result, resultAt: last.createdAt ?? null, successAt };
}

/** Releases und Deploys, die nachweislich aus dieser Änderung kommen. Rein, ohne GitHub. */
export function deliveryOf(data: any, m: MergeFacts, errors: any[] = []): Delivery {
  const incomplete: string[] = [];
  for (const e of errors) incomplete.push(Array.isArray(e?.path) && e.path.includes("releases") ? "releases-error" : "deployments-error");
  const commit = m.commit.toLowerCase();
  const own = nodes(data?.deliveries?.deployments);
  if (data?.deliveries?.deployments?.pageInfo?.hasNextPage) incomplete.push("deployments-truncated");
  const seen = new Set<number>();
  const deploys: DeployFact[] = [];
  const add = (d: any, link: DeliveryLink) => {
    if (Number.isSafeInteger(d?.databaseId)) { if (seen.has(d.databaseId)) return; seen.add(d.databaseId); }
    if (d?.statuses?.pageInfo?.hasNextPage) incomplete.push("deployments-truncated");
    const r = deployResult(nodes(d?.statuses));
    const log = [...nodes(d?.statuses)].reverse().map((s) => httpsUrl(s.logUrl)).find(Boolean) ?? null;
    deploys.push({ environment: short(d?.environment ?? "", 60) || "?", startedAt: d?.createdAt ?? null, ...r, url: log, link });
  };
  for (const d of own) if (String(d?.commitOid ?? "").toLowerCase() === commit) add(d, "sha");
  for (const d of nodes(data?.recentDeployments)) {
    if (String(d?.commitOid ?? "").toLowerCase() === commit) add(d, "sha");
    else if (namesChange(d?.description, m) || namesChange(d?.ref?.name, m)) add(d, "reference");
  }
  deploys.sort((a, b) => Date.parse(a.startedAt ?? "") - Date.parse(b.startedAt ?? ""));
  const releases: ReleaseFact[] = [];
  const rels = nodes(data?.releases);
  for (const r of rels) {
    if (r.isDraft || !isStr(r.tagName)) continue;
    const link: DeliveryLink | null = String(r.tagCommit?.oid ?? "").toLowerCase() === commit ? "sha"
      : [r.tagName, r.name, r.description].some((t) => namesChange(t, m)) ? "reference" : null;
    if (link) releases.push({ tag: short(r.tagName, 80), at: r.publishedAt ?? null, url: httpsUrl(r.url), link });
  }
  releases.sort((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""));
  // Weitere Seiten mit Releases, die nach dem Merge erschienen sein könnten: nicht gelesen
  const oldest = rels[rels.length - 1]?.publishedAt;
  if (data?.releases?.pageInfo?.hasNextPage && (!oldest || Date.parse(oldest) > Date.parse(m.mergedAt))) incomplete.push("releases-truncated");
  return { state: "read", releases, deploys, incomplete: [...new Set(incomplete)] };
}

/** Auslieferung eines gemergten PRs lesen: eine GraphQL-Abfrage. Nicht lesbar: unbekannt, mit Hinweis. */
export async function readDelivery(repo: string, m: MergeFacts): Promise<Delivery> {
  const [owner, name] = repo.split("/");
  try {
    const d = JSON.parse(await gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `oid=${m.commit}`, "-f", `query=${DELIVERY_QUERY}`]));
    if (!d?.data?.repository) return { state: "unknown", releases: [], deploys: [], incomplete: ["deployments-error"] };
    return deliveryOf(d.data.repository, m, Array.isArray(d.errors) ? d.errors : []);
  } catch {
    return { state: "unknown", releases: [], deploys: [], incomplete: ["deployments-error"] };
  }
}

// ---------- Abhängigkeits-Updates von Bots (#79) ----------

/** Dependabot oder Renovate (eine Quelle mit dem Runner, der eine Triage-Anfrage noch einmal prüft) */
export { isDepBot };
/**
 * Als Sicherheits-Update markiert: ein Label mit "security" bzw. "vulnerab" im Namen, oder der Bot sagt es im Titel
 * (Renovate hängt "[SECURITY]" an). Den Text des PRs liest die Abfrage nicht.
 */
export const isSecurityUpdate = (p: any) =>
  labelNames(p).some((n) => /security|vulnerab/i.test(n)) || /\[security\]/i.test(String(p?.title ?? ""));
const DIGEST = /^(sha256:)?[0-9a-f]{7,64}$/i;
const LEVELS: DepLevel[] = ["major", "minor", "patch"];

/** Stufe zwischen zwei Versionen: erste abweichende Stelle von major.minor.patch. Digests, Unlesbares, Gleiches: unknown. */
export function depLevel(from: string, to: string): DepLevel {
  if ([from, to].some((v) => DIGEST.test(v) && /[a-f]/i.test(v))) return "unknown";
  const num = (v: string) => v.replace(/^v/i, "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  const a = num(from), b = num(to);
  if (!a || !b) return "unknown";
  for (let i = 1; i <= 3; i++) if (Number(a[i] ?? 0) !== Number(b[i] ?? 0)) return LEVELS[i - 1];
  return "unknown";
}

/**
 * Abhängigkeit, Versionen und Stufe aus dem Titel eines Bot-PRs. Versteht "bump X from 1.2.3 to 1.2.4" mit Präfix
 * (build(deps): …) und Zusätzen ("in /web", "in the maven group") sowie Renovates "update X to v5" (nur die Hauptversion:
 * bei Renovate ein Major-Update). Gruppen ohne Versionen, Digests und Unlesbares: { level: "unknown" }.
 */
export function parseDepTitle(title: string): { level: DepLevel; dependency?: string; from?: string; to?: string } {
  const t = String(title ?? "").trim().replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, "").replace(/`/g, "");
  const name = t.match(/^(?:bump|update|upgrade)\s+(?:dependency\s+)?(\S+)/i)?.[1];
  if (!name || /^(the|all)$/i.test(name)) return { level: "unknown" };
  const clean = (v: string) => v.replace(/[,.;:]+$/, "");
  const ft = t.match(/\bfrom\s+(\S+)\s+to\s+(\S+)/i);
  if (ft) {
    const from = clean(ft[1]), to = clean(ft[2]);
    const level = depLevel(from, to);
    return level === "unknown" ? { level } : { level, dependency: name, from, to };
  }
  const to = t.replace(/\s*\[security\]\s*$/i, "").match(/\bto\s+(\S+)$/i)?.[1];
  return to && /^v?\d+$/i.test(clean(to)) ? { level: "major", dependency: name, to: clean(to) } : { level: "unknown" };
}

/** Ein offener PR als Abhängigkeits-Update der Gruppe, oder null, wenn er ein normaler Eintrag bleibt */
export function depUpdateOf(p: any): DepUpdate | null {
  const branch = String(p?.headRefName ?? "");
  if (!isDepBot(p?.author?.login) || branch.startsWith("factory/") || isSecurityUpdate(p)) return null;
  // Renovate-PRs für factory-pipelines (#68) tragen Upgrade-Schritte: bleiben normale Einträge
  if (/factory-pipelines/i.test(`${p?.title ?? ""} ${branch}`)) return null;
  if (!httpsUrl(p?.url) || !Number.isInteger(p?.number)) return null;
  const parsed = parseDepTitle(String(p.title ?? ""));
  return {
    number: p.number, url: p.url, title: short(p.title, 200), since: p.createdAt ?? null, checks: checksOf(p), level: parsed.level,
    ...(parsed.dependency ? { dependency: short(parsed.dependency, 120) } : {}),
    ...(parsed.from ? { from: short(parsed.from, 60) } : {}), ...(parsed.to ? { to: short(parsed.to, 60) } : {}),
    ...(p.isDraft ? { draft: true } : {}), ...(/^[0-9a-f]{40}$/.test(String(p.headRefOid ?? "")) ? { head: p.headRefOid } : {}),
  };
}

/** Issue of a factory pull request. One from a fork is somebody else's, even when its branch has the same name. */
const factoryIssue = (p: any): number | null => {
  const m = p?.isCrossRepository === false && /^factory\/(\d+)$/.exec(String(p.headRefName ?? ""));
  return m ? Number(m[1]) : null;
};
const statusOf = (i: any) => labelNames(i).find((n) => n.startsWith("factory:"))?.slice("factory:".length);

/**
 * Seit wann ein Factory-Issue seinen Status hat, und der Kommentar der Factory dazu: Er folgt gleich auf den Wechsel des
 * Labels. Gemeint ist der erste Kommentar des Logins der Seite (derselbe gh-Login wie der Runner) ab dem Wechsel; Kommentare
 * danach (auch die vom Board) ändern ihn nicht. Er ist der Zustand, auf den eine Aktion vom Board antwortet (#48).
 */
function statusComment(i: any, status: string, repo: string, cfg?: Config): { labelled: string | null; comment: any } {
  const labelled = nodes(i.timelineItems).filter((e) => e.label?.name === `factory:${status}`).pop()?.createdAt ?? null;
  const comments = labelled ? nodes(i.comments).filter((c) => Date.parse(c.createdAt) >= Date.parse(labelled) - 5_000) : [];
  const comment = cfg && appFor(cfg, repo)
    ? comments.findLast((c) => typeof c.body === "string" && isFactoryComment(c, cfg, repo) && !isIntakeComment(c))
    : comments.find((c) => c.viewerDidAuthor !== false);
  return { labelled, comment };
}
const before = (a: string | null, b: string | null) => (a ?? "") < (b ?? "");

/** Review-Zusammenfassung aus den Läufen eines Issues (neueste zuerst). Ohne Felder aus #46: undefined (eine Zeile). */
export function reviewSummary(runs: RunSummary[]): ReviewSummary | undefined {
  const pick = <K extends keyof ReportFields>(k: K) => runs.find((r) => r.fields[k] !== undefined)?.fields[k];
  const assessment = pick("assessment");
  const criteria = pick("criteria");
  const assumptions = pick("assumptions");
  if (!assessment && !criteria && !assumptions) return undefined;
  const accepts = runs.filter((r) => r.phase === "accept" && ["review", "unresolved", "working"].includes(r.fields.status ?? ""));
  const build = runs.find((r) => r.phase === "build" && ["accepting", "review"].includes(r.fields.status ?? ""));
  return {
    ...(assessment ? { assessment } : {}),
    ...(pick("assessmentReason") ? { assessmentReason: pick("assessmentReason") } : {}),
    ...(build?.fields.summary ? { built: build.fields.summary } : {}),
    ...(criteria ? { criteria } : {}),
    ...(assumptions ? { assumptions } : {}),
    ...(accepts.length ? { acceptance: { passed: accepts[0].fields.status === "review", round: accepts.length } } : {}),
  };
}

/** Alle Einträge und den Deploy-Stand eines Repos aus den Antworten von GitHub und den Lauf-Zusammenfassungen */
export function deriveRepo(repo: string, input: RepoInput, now = Date.now()): { deploys: Deploy[]; items: BoardItem[]; deps: DepUpdate[]; progress: IssueRow[]; done: IssueRow[] } {
  const { graph, specs, waiting, summaries } = input;
  const repoUrl = httpsUrl(graph?.url) ?? `https://github.com/${repo}`;
  const branch = isStr(graph?.defaultBranchRef?.name) ? graph.defaultBranchRef.name : "HEAD";
  const blob = (path: string) => `${repoUrl}/blob/${encodeURIComponent(branch)}/${path}`;
  const items: BoardItem[] = [];
  const { deploys, lastGreen } = deploysOf(graph, waiting);

  const openFactory = nodes(graph?.factory);
  const openFactoryNumbers = new Set(openFactory.map((i) => i.number));
  const prs = nodes(graph?.prs);
  const prOf = (n: number) => prs.find((p) => factoryIssue(p) === n);
  const prInfo = (p: any) => ({
    number: p.number, url: p.url, checks: checksOf(p), mergeable: p.mergeable ?? null, mergeState: p.mergeStateStatus ?? null,
    ...(p.author?.login ? { author: short(p.author.login, 60) } : {}), ...(p.isDraft ? { draft: true } : {}),
  });

  // Factory-Issues mit einem Status, der den Menschen braucht
  for (const i of openFactory) {
    const status = statusOf(i);
    if (!status || !ATTENTION.includes(status)) continue;
    const { labelled, comment: cmt } = statusComment(i, status, repo, input.config);
    const since = labelled ?? i.updatedAt ?? i.createdAt ?? null;
    // Der Kommentar der Factory folgt gleich auf den Wechsel des Labels: dorthin verlinken
    const item: BoardItem = { kind: status as Kind, since, title: short(i.title, 200), url: httpsUrl(cmt?.url) ?? i.url, number: i.number };
    if (httpsUrl(cmt?.url)) item.comment = cmt.url;
    const runs = summaries.get(i.number) ?? [];
    if (status === "question") {
      const q = runs.find((r) => r.fields.status === "question")?.fields;
      if (q?.options) item.question = { text: q.question ?? "", options: q.options, ...(q.recommend ? { recommend: q.recommend } : {}) };
    }
    if (status === "review") {
      const pr = prOf(i.number);
      if (pr) { item.pr = prInfo(pr); item.url = pr.url; }
      const summary = reviewSummary(runs);
      if (summary) item.summary = summary;
    }
    items.push(item);
  }

  // Freigaben für production und release
  for (const w of waiting) {
    for (const env of w.environments.filter((e) => APPROVAL_ENVIRONMENTS.includes(e))) {
      const url = httpsUrl(w.run?.html_url);
      if (!url) continue;
      const head = String(w.run?.head_sha ?? "").toLowerCase();
      items.push({ kind: "approval", since: w.run.updated_at ?? w.run.created_at ?? null, environment: env,
        title: short(w.run.display_title ?? w.run.name ?? "", 200), url, ...(/^[0-9a-f]{40}$/.test(head) ? { sha: head } : {}) });
    }
  }

  // Incidents und fehlgeschlagene Deploys (ein Issue, das schon als Factory-Eintrag dasteht, nur einmal)
  const listed = new Set(items.filter((i) => i.number).map((i) => i.number));
  for (const i of nodes(graph?.incidents)) {
    if (listed.has(i.number)) continue;
    const label = labelNames(i).find((n) => INCIDENT_LABELS.includes(n));
    if (!label) continue;
    listed.add(i.number);
    items.push({ kind: "incident", since: i.createdAt ?? null, title: short(i.title, 200), url: i.url, number: i.number, label,
      ...(openFactoryNumbers.has(i.number) ? { handed: true } : {}) });
  }

  // Andere offene PRs: alles außer den PRs der Factory zu offenen Factory-Issues. Updates von Dependency-Bots in die Gruppe.
  // Bump-PRs für factory-pipelines (factory/pipelines-…, #68) und der Docs-PR (factory/index-status) sind keine Issue-PRs:
  // factoryIssue passt nur auf factory/<nr>, sie bleiben normale Einträge. Ebenso PRs aus Forks.
  const deps: DepUpdate[] = [];
  for (const p of prs) {
    const issue = factoryIssue(p);
    if (issue !== null && openFactoryNumbers.has(issue)) continue;
    const dep = depUpdateOf(p);
    if (dep) { deps.push(dep); continue; }
    items.push({ kind: "pr", since: p.createdAt ?? null, title: short(p.title, 200), url: p.url, number: p.number, pr: prInfo(p) });
  }

  // To-dos aus Plattform-Specs, die nicht fertig sind. Wartet das Factory-Issue der Spec mit einer Rückfrage auf den
  // Menschen, lässt sich eine Voraussetzung dort bestätigen (#48).
  const rows = isStr(graph?.index?.text) ? parseIndex(graph.index.text) : [];
  for (const r of rows) {
    if (!isPlatform(r) || isFinal(r) || !r.folder) continue;
    const f = specs[r.folder];
    if (!f?.text) continue;
    const waitingIssue = openFactory.find((i) => statusOf(i) === "question" && titleHasId(String(i.title ?? ""), r.id) && httpsUrl(i.url));
    const wc = waitingIssue ? statusComment(waitingIssue, "question", repo, input.config).comment : null;
    const issue = waitingIssue && httpsUrl(wc?.url) ? { number: waitingIssue.number, url: waitingIssue.url, comment: wc.url } : undefined;
    for (const p of openPrerequisites(f.text)) items.push({ kind: "todo", since: f.changedAt, title: p, url: blob(r.folder), spec: r.id, ...(issue ? { issue } : {}) });
  }

  // To-dos aus Secret-Namen gemergter Builds: je Umgebung bis zu deren nächstem grünen Deploy
  const secrets = new Map<string, BoardItem>();
  for (const p of nodes(graph?.merged)) {
    const issue = factoryIssue(p);
    if (issue === null || !isStr(p.mergedAt)) continue;
    const names = (summaries.get(issue) ?? []).find((r) => r.phase === "build" && r.fields.secrets)?.fields.secrets ?? [];
    const envs = Object.keys(lastGreen).filter((env) => before(lastGreen[env], p.mergedAt));
    if (!envs.length) continue;
    for (const name of names) {
      const have = secrets.get(name);
      if (!have) { secrets.set(name, { kind: "todo", since: p.mergedAt, title: name, url: p.url, secret: { name, environments: envs } }); continue; }
      have.secret!.environments = ENVIRONMENTS.filter((e) => have.secret!.environments.includes(e) || envs.includes(e));
      if (before(p.mergedAt, have.since)) { have.since = p.mergedAt; have.url = p.url; }
    }
  }
  items.push(...secrets.values());

  // Specs mit Status Planned ohne Factory-Issue
  const titles = [...openFactory, ...nodes(graph?.closedFactory)].map((i) => String(i.title ?? ""));
  for (const r of rows) {
    if (r.status.toLowerCase() !== "planned" || titles.some((t) => titleHasId(t, r.id))) continue;
    items.push({ kind: "spec", since: r.folder ? specs[r.folder]?.changedAt ?? null : null, spec: r.id,
      title: short(`${r.id} ${r.name}`, 200), url: r.folder ? blob(r.folder) : blob("features/INDEX.md") });
  }

  items.sort(bySince);
  deps.sort(bySince);
  return { deploys, items, deps, ...issueLists(graph, now) };
}

/** Spec je Factory-Issue aus INDEX.md am Standard-Branch: Zeile, deren ID den Titel beginnt, mit Ordner */
export function issueSpecs(graph: any): Record<number, { id: string; path: string }> {
  const rows = isStr(graph?.index?.text) ? parseIndex(graph.index.text) : [];
  const out: Record<number, { id: string; path: string }> = {};
  if (!rows.length) return out;
  for (const i of [...nodes(graph?.factory), ...nodes(graph?.closedFactory)]) {
    if (!Number.isInteger(i?.number)) continue;
    const r = rows.find((r) => r.folder && titleHasId(String(i.title ?? ""), r.id));
    const path = r?.folder ? specPath(r.folder) : null;
    if (r && path) out[i.number] = { id: r.id, path };
  }
  return out;
}

/** Listen "In Arbeit" (Status aus PROGRESS, längste zuerst) und "Fertig in den letzten 7 Tagen" (neueste zuerst) */
export function issueLists(graph: any, now = Date.now()): { progress: IssueRow[]; done: IssueRow[] } {
  const progress: IssueRow[] = [];
  for (const i of nodes(graph?.factory)) {
    const status = statusOf(i);
    if (!status || !PROGRESS.includes(status)) continue;
    const labelled = nodes(i.timelineItems).filter((e) => e.label?.name === `factory:${status}`).pop()?.createdAt ?? null;
    progress.push({ number: i.number, title: short(i.title, 200), url: i.url, status, since: labelled ?? i.updatedAt ?? i.createdAt ?? null });
  }
  const done: IssueRow[] = [];
  for (const i of nodes(graph?.closedFactory)) {
    if (statusOf(i) !== "done" || !isStr(i.closedAt) || now - Date.parse(i.closedAt) > DONE_DAYS * 86400000) continue;
    if (!httpsUrl(i.url) || !Number.isInteger(i.number)) continue;
    done.push({ number: i.number, title: short(i.title, 200), url: i.url, status: "done", since: i.closedAt });
  }
  progress.sort(bySince);
  done.sort((a, b) => -bySince(a, b));
  return { progress, done };
}

/** Älteste zuerst, unbekannte Wartezeit zuletzt */
export function bySince(a: { since: string | null }, b: { since: string | null }): number {
  if (a.since && b.since) return Date.parse(a.since) - Date.parse(b.since);
  return a.since ? -1 : b.since ? 1 : 0;
}

/** Karten nach ihrem am längsten wartenden Eintrag; dann Repos mit Fehler, dann Repos ohne Einträge (eingeklappt) */
export function sortCards(cards: RepoCard[]): RepoCard[] {
  const oldest = (c: RepoCard) => [...c.items].sort(bySince)[0]?.since ?? null;
  const group = (c: RepoCard) => (c.items.length ? 0 : c.error ? 1 : 2);
  return [...cards].sort((a, b) => group(a) - group(b) || bySince({ since: oldest(a) }, { since: oldest(b) }) || a.repo.localeCompare(b.repo));
}

// ---------- Laden mit Cache ----------

const errorText = (e: unknown) => short(e instanceof Error ? e.message : e, 300);

/** Wartende Workflow-Läufe und die Umgebungen, auf die sie warten */
async function waitingRuns(repo: string): Promise<WaitingRun[]> {
  const runs = JSON.parse(await gh(["api", `repos/${repo}/actions/runs?status=waiting&per_page=20`])).workflow_runs ?? [];
  const out: WaitingRun[] = [];
  for (const run of runs) {
    let environments: string[] = [];
    try {
      environments = JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${Number(run.id)}/pending_deployments`]))
        .map((p: any) => String(p.environment?.name ?? "")).filter(Boolean);
    } catch {}
    out.push({ run, environments });
  }
  return out;
}

async function readSpecs(repo: string, wanted: { path: string; text: boolean }[]): Promise<SpecFiles> {
  if (!wanted.length) return {};
  const [owner, name] = repo.split("/");
  const { query, vars } = specQuery(wanted);
  const data = JSON.parse(await gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, ...vars, "-f", `query=${query}`]));
  const r = data?.data?.repository ?? {};
  const commit = r.defaultBranchRef?.target ?? {};
  const out: SpecFiles = {};
  wanted.forEach((w, i) => {
    out[w.path] = { text: typeof r[`s${i}`]?.text === "string" ? r[`s${i}`].text : null, changedAt: nodes(commit[`h${i}`])[0]?.committedDate ?? null };
  });
  return out;
}

/** Karte eines Repos. Fehler bleiben auf der Karte; was trotzdem lesbar ist, erscheint. */
export async function repoCard(cfg: Config, repo: string, now = Date.now()): Promise<RepoCard> {
  const errors: string[] = [];
  const [owner, name] = repo.split("/");
  const [graph, waiting] = await Promise.all([
    gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `label=${cfg.label}`, "-f", `query=${BOARD_QUERY}`])
      .then((s) => {
        const d = JSON.parse(s);
        if (!d?.data?.repository) throw new Error(d?.errors?.[0]?.message ?? "repository not found");
        return d.data.repository;
      })
      .catch((e) => { errors.push(errorText(e)); return null; }),
    waitingRuns(repo).catch((e) => { errors.push(errorText(e)); return [] as WaitingRun[]; }),
  ]);
  let specs: SpecFiles = {};
  if (graph) specs = await readSpecs(repo, specsToRead(graph)).catch((e) => { errors.push(errorText(e)); return {}; });
  // Lauf-Zusammenfassungen nur für Issues, die sie brauchen: Rückfragen, Reviews, gemergte Factory-PRs
  const wantRuns = new Set<number>();
  for (const i of nodes(graph?.factory)) if (["question", "review"].includes(statusOf(i) ?? "")) wantRuns.add(i.number);
  for (const p of nodes(graph?.merged)) { const issue = factoryIssue(p); if (issue !== null) wantRuns.add(issue); }
  const { deploys, items, deps, progress, done } = deriveRepo(repo, { graph, specs, waiting, summaries: runSummaries(cfg, repo, wantRuns), config: cfg });
  // factory-pipelines: Aufrufe aus den Workflows (in derselben Abfrage), neueste Version höchstens stündlich
  const calls = pipelineCalls(graph?.workflows);
  const pipelines = calls.length ? pipelinesView(calls, await latestRelease(calls[0].repo, now), nodes(graph?.prs)) : null;
  // Checkliste der Einrichtung (#49): Fehler der Zusatzabfragen bleiben in der Checkliste, nicht im Fehler der Karte
  const setup = graph ? setupCheck(cfg, repo, graph, await setupExtras(cfg, repo, graph, now), now) : null;
  return { repo, url: httpsUrl(graph?.url) ?? `https://github.com/${repo}`, error: errors.length ? errors.join(" · ") : null, deploys, items, deps, progress, done, pipelines, setup,
    specs: issueSpecs(graph) };
}

const cache = new Map<string, { at: number; card: RepoCard }>();
export const resetBoardCache = () => cache.clear();

/** Board über alle beobachteten Repos. Pro Repo höchstens einmal pro BOARD_TTL_MS von GitHub. */
export async function board(cfg: Config, now = Date.now()): Promise<{ total: number; repos: RepoCard[] }> {
  const cards = await Promise.all(cfg.repos.map(async (repo) => {
    const hit = cache.get(repo);
    if (hit && now - hit.at < BOARD_TTL_MS) return hit.card;
    const card = await repoCard(cfg, repo, now);
    cache.set(repo, { at: now, card });
    return card;
  }));
  for (const repo of cache.keys()) if (!cfg.repos.includes(repo)) cache.delete(repo);
  return { total: cards.reduce((n, c) => n + c.items.length, 0), repos: sortCards(cards) };
}
