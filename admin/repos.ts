import { appFor } from "../runner/github-app.ts";
// Admin-Seite: Repos anbinden, pausieren, abhängen und die Checkliste der Einrichtung je Repo (#49).
//
// Die Seite ändert die Config nie selbst. Anbinden und Reparieren starten scripts/add-repo.sh, Pausieren, Fortsetzen
// und Abhängen scripts/repo-control.sh, jeweils als eigene systemd-Unit wie der Rollout (main.ts, startRepoAction).
// Der Name des Repos geht nur als eigenes Argument an das Skript, nie in einen Shell-Text, und nur, wenn er
// 1. dem strengen Muster REPO_NAME entspricht und 2. in der Liste steht, die die Seite selbst angeboten hat (Anbinden:
// die Liste von GitHub für bekannte Besitzer; alles andere: `repos` in der Config).
//
// Die Checkliste liest nur. Was sie braucht, kommt zum größten Teil aus der Abfrage des Boards (board.ts, ein Aufruf
// pro Repo, 60 s im Cache): Labels, Dateien, Workflows. Dazu kommen höchstens vier REST-/GraphQL-Aufrufe je Repo
// (Umgebungen, ihre Branch-Regeln, Variablen, Board-Verknüpfung), nur wenn sie für die Betriebsart zählen, und
// SETUP_TTL_MS im Cache.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gh } from "../runner/shell.ts";
import { redact } from "../runner/jobfiles.ts";
import { REPO_NAME, type Config } from "../runner/config.ts";
import { pipelineCalls } from "./health.ts";

const FACTORY_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ADD_REPO_SCRIPT = join(FACTORY_DIR, "scripts", "add-repo.sh");
export const REPO_CONTROL_SCRIPT = join(FACTORY_DIR, "scripts", "repo-control.sh");
/** GitHub-Login bzw. Besitzer: Buchstaben, Ziffern, Bindestrich, höchstens 39 Zeichen */
export const LOGIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
export const ATTACH_TTL_MS = 5 * 60_000;
export const SETUP_TTL_MS = 10 * 60_000;

export type RepoActionKind = "attach" | "repair" | "pause" | "resume" | "detach";
export const REPO_ACTIONS: RepoActionKind[] = ["attach", "repair", "pause", "resume", "detach"];

/**
 * Befehl einer Repo-Aktion als Liste von Argumenten (kein Shell-Text). Das Repo ist schon geprüft (REPO_NAME und
 * angeboten); der Login kommt aus admin.users und geht nur mit, wenn er wie ein GitHub-Login aussieht.
 */
export function repoCommand(kind: RepoActionKind, repo: string, login: string): string[] {
  if (!REPO_NAME.test(repo)) throw new Error("bad repo name");
  switch (kind) {
    case "attach": case "repair": return [ADD_REPO_SCRIPT, repo];
    case "pause": return [REPO_CONTROL_SCRIPT, "pause", repo, ...(LOGIN_NAME.test(login) ? [login] : [])];
    case "resume": return [REPO_CONTROL_SCRIPT, "resume", repo];
    case "detach": return [REPO_CONTROL_SCRIPT, "detach", repo];
  }
}

// ---------- Anbinden: welche Repos die Seite anbietet ----------

/**
 * Bekannte Besitzer (klein geschrieben): der Login der Factory, die Besitzer der beobachteten Repos und
 * `admin.repoOwners`. Nur ihre Repos bietet die Seite zum Anbinden an.
 */
export function knownOwners(cfg: Config, factoryLogin: string | undefined | null): string[] {
  const owners = new Set<string>();
  const add = (o: unknown) => { if (typeof o === "string" && LOGIN_NAME.test(o)) owners.add(o.toLowerCase()); };
  add(factoryLogin);
  for (const owner of Object.keys(cfg.githubApps ?? {})) add(owner);
  for (const r of cfg.repos) add(r.split("/")[0]);
  for (const o of cfg.admin?.repoOwners ?? []) add(o);
  return [...owners].sort();
}

export type Attachable = { repo: string; private: boolean; description?: string };
export type AttachList = { owners: string[]; repos: Attachable[]; errors: { owner: string; error: string }[]; at: number };

/** Aus der Antwort von `gh repo list`: nicht archiviert, gültiger Name, bekannter Besitzer, noch nicht angebunden */
export function attachableFrom(cfg: Config, owners: string[], listed: any[]): Attachable[] {
  const watched = new Set(cfg.repos.map((r) => r.toLowerCase()));
  for (const { repo } of Object.values(cfg.policySources ?? {})) watched.add(repo.toLowerCase());
  const out = new Map<string, Attachable>();
  for (const r of listed) {
    const name = String(r?.nameWithOwner ?? "");
    if (!REPO_NAME.test(name) || r?.isArchived) continue;
    if (!owners.includes(name.split("/")[0].toLowerCase()) || watched.has(name.toLowerCase())) continue;
    out.set(name.toLowerCase(), { repo: name, private: r?.visibility ? String(r.visibility).toUpperCase() !== "PUBLIC" : !!r?.isPrivate,
      ...(typeof r?.description === "string" && r.description ? { description: redact(r.description).slice(0, 200) } : {}) });
  }
  return [...out.values()].sort((a, b) => a.repo.localeCompare(b.repo));
}

let attachCache: { key: string; list: AttachList } | null = null;

/** Repos, die die Seite zum Anbinden anbietet. Lesbar heißt: der gh-Login des Servers (= der Factory) sieht sie. */
export async function attachableRepos(cfg: Config, factoryLogin: string | undefined | null, now = Date.now()): Promise<AttachList> {
  const owners = knownOwners(cfg, factoryLogin);
  const excluded = Object.values(cfg.policySources ?? {}).map(s => s.repo.toLowerCase()).sort();
  const key = JSON.stringify([owners, cfg.repos, cfg.githubApps, excluded]);
  if (attachCache && attachCache.key === key && now - attachCache.list.at < ATTACH_TTL_MS) return attachCache.list;
  const listed: any[] = [];
  const errors: { owner: string; error: string }[] = [];
  await Promise.all(owners.map(async (owner) => {
    try {
      if (appFor(cfg, owner)) {
        const pages = JSON.parse(await gh(["api", "--paginate", "--slurp", "installation/repositories?per_page=100"], undefined, owner));
        listed.push(...pages.flatMap((page: any) => page.repositories.map((repo: any) => ({
          nameWithOwner: repo.full_name, isArchived: repo.archived, isPrivate: repo.private, description: repo.description,
        }))));
      } else {
        listed.push(...JSON.parse(await gh(["repo", "list", owner, "--no-archived", "--limit", "200", "--json", "nameWithOwner,isArchived,visibility,description"])));
      }
    } catch (e) { errors.push({ owner, error: redact(String(e)).slice(0, 300) }); }
  }));
  const list = { owners, repos: attachableFrom(cfg, owners, listed), errors, at: now };
  attachCache = { key, list };
  return list;
}

// ---------- Checkliste der Einrichtung ----------

export type SetupKey = "labels" | "environments" | "board" | "setup" | "delivery" | "workflow" | "codeowners" | "infisical" | "incidents" | "operations";
export const SETUP_KEYS: SetupKey[] = ["labels", "environments", "board", "setup", "delivery", "workflow", "codeowners", "infisical", "incidents", "operations"];
/** ok: erledigt · open: fehlt · na: gilt für diese Betriebsart oder diesen Server nicht · unknown: nicht lesbar */
export type SetupState = "ok" | "open" | "na" | "unknown";
export type SetupItem = {
  key: SetupKey; state: SetupState;
  /** Was fehlt bzw. warum es nicht gilt (kurz, Text) */
  detail?: string;
  /** Wer es behebt: "repair" (die Schritte von add-repo.sh) oder der Mensch, mit Befehl, wo es einen gibt */
  fix?: "repair" | "human"; command?: string;
};
export type OperatingMode = "operated" | "delivered" | "none" | "unknown";
export type SetupCheck = { complete: boolean; mode: OperatingMode; items: SetupItem[]; at: string };

/** Labels, die add-repo.sh anlegt, gelesen aus dem Skript selbst (eine Quelle) */
let scriptLabels: string[] | null = null;
export function addRepoLabels(text?: string): string[] {
  if (text === undefined && scriptLabels) return scriptLabels;
  let src = text;
  if (src === undefined) { try { src = readFileSync(ADD_REPO_SCRIPT, "utf8"); } catch { src = ""; } }
  const labels = [...src.matchAll(/^[ \t]*label "([^"]+)"/gm)].map((m) => m[1]);
  if (text === undefined) scriptLabels = labels;
  return labels;
}

/** Betriebsart aus docs/operations.md ("**Betriebsart:** …" bzw. "**Operating mode:** …"), conventions/README.md */
export function operatingMode(operations: string | null | undefined): OperatingMode {
  if (typeof operations !== "string") return "unknown";
  const m = operations.match(/\*\*(?:Betriebsart|Operating mode):\*\*\s*([^\n.,;]+)/i);
  if (!m) return "unknown";
  const v = m[1].trim().toLowerCase();
  if (/^(betrieben|deployed|operated)/.test(v)) return "operated";
  if (/^(ausgeliefert|delivered)/.test(v)) return "delivered";
  if (/^(kein dienst|no service|not a service)/.test(v)) return "none";
  return "unknown";
}

/**
 * Läuft laut docs/operations.md eine Umgebung (staging, production) auf diesem Server? Spalte "Host" der Tabelle der
 * Umgebungen nennt den Factory-Server oder die Adresse dieses Servers (preview.host).
 */
export function plannedHere(cfg: Config, operations: string | null | undefined): boolean {
  if (typeof operations !== "string") return false;
  const host = cfg.preview?.host && cfg.preview.host !== "AUTO" ? cfg.preview.host.toLowerCase() : null;
  for (const line of operations.split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 4 || !/^(staging|production)$/i.test(cells[1])) continue;
    const h = cells[2].toLowerCase();
    if (/factory[- ]?server|factory server/.test(h) || (host && h.includes(host))) return true;
  }
  return false;
}

/** .factory/setup.json gültig und mit mindestens einem Check (dieselbe Regel wie factory-verify) */
export function setupFileOk(text: string | null | undefined): { ok: boolean; detail?: string } {
  if (typeof text !== "string") return { ok: false, detail: "missing" };
  let j: any;
  try { j = JSON.parse(text); } catch { return { ok: false, detail: "invalid" }; }
  const checks = j && typeof j.checks === "object" && !Array.isArray(j.checks) ? Object.values(j.checks).filter((v) => typeof v === "string" && v.length > 0) : [];
  return checks.length ? { ok: true } : { ok: false, detail: "no-checks" };
}

/** Pfadmuster aus CODEOWNERS als RegExp (gitignore-ähnlich: /, *, **, ?, Verzeichnis mit / am Ende) */
function ownerPattern(pattern: string): RegExp {
  let p = pattern;
  const anchored = p.startsWith("/") || p.slice(0, -1).includes("/");
  p = p.replace(/^\//, "");
  const dir = p.endsWith("/");
  if (dir) p = p.slice(0, -1);
  const body = p.split("").map((ch, i, all) => {
    if (ch === "*") return all[i + 1] === "*" ? "" : all[i - 1] === "*" ? ".*" : "[^/]*";
    if (ch === "?") return "[^/]";
    return ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }).join("");
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}(?:/.*)?$`);
}

/** Deckt CODEOWNERS den Pfad ab? Die letzte passende Regel zählt, und sie muss einen Besitzer nennen. */
export function codeownersCovers(text: string, path: string): boolean {
  let covered = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    if (pattern === "*" || ownerPattern(pattern).test(path)) covered = owners.some((o) => /^@|@/.test(o));
  }
  return covered;
}
export const CODEOWNERS_PATHS = [".github/workflows/delivery.yml", ".factory/delivery.json", "deploy/compose.yml"];
const CODEOWNERS_SHOWN = [".github/", ".factory/delivery.json", "deploy/"];

/** Was die Checkliste über die Abfrage des Boards hinaus liest (REST/GraphQL, gecacht) */
export type SetupExtras = {
  environments?: { name: string; protection_rules?: { type: string }[]; deployment_branch_policy?: { custom_branch_policies?: boolean } | null }[] | null;
  branchPolicies?: Record<string, string[]>;
  variables?: string[] | null;
  boardLinked?: boolean | null;
  errors: Partial<Record<"environments" | "variables" | "board", string>>;
};

/** Checkliste eines Repos aus der Abfrage des Boards (graph) und den Zusatzangaben. Rein, für Tests. */
export function setupCheck(cfg: Config, repo: string, graph: any, extras: SetupExtras, now = Date.now()): SetupCheck {
  const items: SetupItem[] = [];
  const text = (o: any): string | null => (typeof o?.text === "string" ? o.text : null);
  const operations = text(graph?.operationsFile);
  const mode = operatingMode(operations);
  const operated = mode === "operated" || mode === "unknown";
  const defaultBranch = String(graph?.defaultBranchRef?.name ?? "main");
  const na = (key: SetupKey, detail: string) => items.push({ key, state: "na", detail });

  // Labels von add-repo.sh
  const have = Array.isArray(graph?.repoLabels?.nodes) ? new Set(graph.repoLabels.nodes.map((l: any) => String(l?.name ?? ""))) : null;
  if (!have) items.push({ key: "labels", state: "unknown" });
  else {
    const missing = addRepoLabels().filter((l) => !have.has(l));
    items.push(missing.length ? { key: "labels", state: "open", detail: missing.join(", "), fix: "repair" } : { key: "labels", state: "ok" });
  }

  // GitHub-Umgebungen staging und production, nur Standard-Branch, production mit Pflicht-Prüfer
  if (!operated) na("environments", mode);
  else if (!extras.environments) items.push({ key: "environments", state: "unknown", detail: extras.errors.environments });
  else {
    const problems: string[] = [];
    let repairable = false;
    for (const env of ["staging", "production"]) {
      const e = extras.environments.find((x) => x.name === env);
      if (!e) { problems.push(`${env}: missing`); repairable = true; continue; }
      const branches = extras.branchPolicies?.[env];
      if (!e.deployment_branch_policy?.custom_branch_policies || (branches && !branches.includes(defaultBranch))) {
        problems.push(`${env}: not limited to ${defaultBranch}`); repairable = true;
      }
      if (env === "production" && !(e.protection_rules ?? []).some((r) => r.type === "required_reviewers")) problems.push("production: no required reviewer");
    }
    items.push(problems.length ? { key: "environments", state: "open", detail: problems.join("; "), fix: repairable && !appFor(cfg, repo) ? "repair" : "human" } : { key: "environments", state: "ok" });
  }

  // Board (#77: optional)
  if (!cfg.project) na("board", "no-board");
  else if (extras.boardLinked === true) items.push({ key: "board", state: "ok" });
  else if (extras.boardLinked === false) items.push({ key: "board", state: "open", detail: `${cfg.project.owner}/${cfg.project.number}`, fix: "repair" });
  else items.push({ key: "board", state: "unknown", detail: extras.errors.board });

  // .factory/setup.json und .factory/delivery.json
  const setup = setupFileOk(text(graph?.setupFile));
  items.push(setup.ok ? { key: "setup", state: "ok" } : { key: "setup", state: "open", detail: setup.detail, fix: "human", command: "/init" });
  if (mode === "none") na("delivery", mode);
  else {
    const d = text(graph?.deliveryFile);
    let valid = false;
    try { valid = d !== null && typeof JSON.parse(d) === "object"; } catch {}
    items.push(valid ? { key: "delivery", state: "ok" } : { key: "delivery", state: "open", detail: d === null ? "missing" : "invalid", fix: "human", command: "/init" });
  }

  // Aufruf-Workflow: ein Workflow ruft factory-pipelines auf (delivery.yml oder ein Workflow nur mit den Checks)
  const calls = pipelineCalls(graph?.workflows);
  items.push(calls.length ? { key: "workflow", state: "ok", detail: [...new Set(calls.map((c) => c.file))].join(", ") }
    : { key: "workflow", state: "open", detail: ".github/workflows/delivery.yml", fix: "human", command: "/init" });

  // CODEOWNERS deckt .github/, .factory/delivery.json und deploy/ ab
  const owners = text(graph?.codeowners) ?? text(graph?.codeownersRoot) ?? text(graph?.codeownersDocs);
  if (owners === null) items.push({ key: "codeowners", state: "open", detail: "missing", fix: "human", command: "/init" });
  else {
    const uncovered = CODEOWNERS_PATHS.map((p, i) => (codeownersCovers(owners, p) ? null : CODEOWNERS_SHOWN[i])).filter(Boolean);
    items.push(uncovered.length ? { key: "codeowners", state: "open", detail: uncovered.join(", "), fix: "human" } : { key: "codeowners", state: "ok" });
  }

  // Infisical-Variablen im Repo
  if (!operated) na("infisical", mode);
  else if (!extras.variables) items.push({ key: "infisical", state: "unknown", detail: extras.errors.variables });
  else {
    const missing = ["INFISICAL_PROJECT_ID", "INFISICAL_IDENTITY_ID"].filter((v) => !extras.variables!.includes(v));
    items.push(missing.length ? { key: "infisical", state: "open", detail: missing.join(", "), fix: "human" } : { key: "infisical", state: "ok" });
  }

  // Zuordnung im Incident-Intake, wenn er an ist
  const mapped = Object.entries(cfg.incidents?.projects ?? {}).filter(([, r]) => r === repo).map(([p]) => p);
  if (!operated) na("incidents", mode);
  else if (!cfg.incidents?.enabled) na("incidents", "intake-off");
  else items.push(mapped.length ? { key: "incidents", state: "ok", detail: mapped.join(", ") }
    : { key: "incidents", state: "open", fix: "human", command: `./scripts/enable-operations.sh --repo ${repo}` });

  // Betrieb auf diesem Server: nur wenn eine Umgebung hier geplant ist; erledigt, sobald enable-operations.sh das Projekt
  // dem Intake zugeordnet hat (sein Schritt pro Projekt)
  if (!operated) na("operations", mode);
  else if (!plannedHere(cfg, operations)) na("operations", "not-here");
  else items.push(mapped.length && cfg.incidents?.enabled ? { key: "operations", state: "ok" }
    : { key: "operations", state: "open", fix: "human", command: `./scripts/enable-operations.sh --repo ${repo}` });

  return { complete: items.every((i) => i.state === "ok" || i.state === "na"), mode, items, at: new Date(now).toISOString() };
}

const extrasCache = new Map<string, { at: number; key: string; extras: SetupExtras }>();
export const resetRepoCaches = () => { extrasCache.clear(); attachCache = null; };

/** Zusatzangaben der Checkliste, je Repo höchstens alle SETUP_TTL_MS von GitHub */
export async function setupExtras(cfg: Config, repo: string, graph: any, now = Date.now()): Promise<SetupExtras> {
  const mode = operatingMode(typeof graph?.operationsFile?.text === "string" ? graph.operationsFile.text : null);
  const operated = mode === "operated" || mode === "unknown";
  const project = cfg.project ? `${cfg.project.owner}/${cfg.project.number}` : "";
  const key = `${operated}|${project}`;
  const hit = extrasCache.get(repo);
  if (hit && hit.key === key && now - hit.at < SETUP_TTL_MS) return hit.extras;
  const extras: SetupExtras = { errors: {} };
  const err = (e: unknown) => redact(String(e instanceof Error ? e.message : e)).slice(0, 200);
  if (operated) {
    try {
      extras.environments = JSON.parse(await gh(["api", `repos/${repo}/environments?per_page=100`])).environments ?? [];
      extras.branchPolicies = {};
      for (const env of ["staging", "production"]) {
        if (!extras.environments!.some((e) => e.name === env)) continue;
        const r = JSON.parse(await gh(["api", `repos/${repo}/environments/${env}/deployment-branch-policies?per_page=100`]));
        extras.branchPolicies[env] = (r.branch_policies ?? []).filter((p: any) => p?.type !== "tag").map((p: any) => String(p?.name ?? ""));
      }
    } catch (e) { extras.environments = null; extras.errors.environments = err(e); }
    try { extras.variables = (JSON.parse(await gh(["api", `repos/${repo}/actions/variables?per_page=100`])).variables ?? []).map((v: any) => String(v?.name ?? "")); }
    catch (e) { extras.variables = null; extras.errors.variables = err(e); }
  }
  if (cfg.project) {
    const [owner, name] = repo.split("/");
    try {
      const d = JSON.parse(await gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f",
        "query=query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { projectsV2(first: 50) { nodes { number owner { ... on User { login } ... on Organization { login } } } } } }"]));
      const nodes: any[] = d?.data?.repository?.projectsV2?.nodes ?? [];
      if (!d?.data?.repository) throw new Error(d?.errors?.[0]?.message ?? "not readable");
      extras.boardLinked = nodes.some((n) => Number(n?.number) === cfg.project!.number && String(n?.owner?.login ?? "").toLowerCase() === cfg.project!.owner.toLowerCase());
    } catch (e) { extras.boardLinked = null; extras.errors.board = err(e); }
  }
  extrasCache.set(repo, { at: now, key, extras });
  return extras;
}
