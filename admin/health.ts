// Gesundheit auf dem Board (#51): Checks von healthchecks.io je Repo, factory-pipelines-Version je Repo, Kapazität des
// Factory-Servers, Links nach Grafana. Die Admin-Seite liest keinen Schlüssel: Die Checks schreibt der Runner beim
// Incident-Intake in seinen Zustand (runner.json), die Seite liest sie dort. Eine Quelle, die fehlt oder nicht
// erreichbar ist, blendet nur ihre eigene Zeile aus bzw. markiert sie.

import { statfsSync } from "node:fs";
import { totalmem } from "node:os";
import { gh, run } from "../runner/shell.ts";
import { projectForCheck } from "../runner/incidents.ts";
import { redact } from "../runner/jobfiles.ts";
import { type Config } from "../runner/config.ts";
import { type HealthcheckState, type RunnerState } from "../runner/control.ts";

const short = (s: unknown, max = 200) => redact(String(s ?? "")).replace(/\s+/g, " ").trim().slice(0, max);
const GB = 1024 ** 3;

// ---------- Checks von healthchecks.io ----------

export type CheckState = "up" | "late" | "down" | "paused" | "never" | "unknown";
export type CheckView = { name: string; state: CheckState; lastPing: string | null; project: string; repo: string | null };
export type ChecksView = {
  at: string | null; error: string | null; errorAt: string | null;
  byRepo: Record<string, CheckView[]>;
  /** Checks ohne Repo auf dem Board: kein Projekt, oder ein Projekt, dessen Repo nicht beobachtet wird */
  unassigned: CheckView[];
};
/** Status von healthchecks.io → Anzeige. grace = überfällig, new = noch nie gepingt, started = läuft gerade (ok). */
const STATE: Record<string, CheckState> = { up: "up", started: "up", grace: "late", down: "down", paused: "paused", new: "never" };
const ORDER: CheckState[] = ["down", "late", "unknown", "never", "paused", "up"];

/**
 * Checks den Repos zuordnen, wie der Incident-Intake: Tag mit dem Projektnamen, sonst Name/Slug = Projekt oder beginnt
 * mit "<projekt>-" (incidents.projects: Projekt → Repo). null: ohne Intake oder ohne Stand (kein Schlüssel) ausblenden.
 */
export function checksView(cfg: Config, state: RunnerState): ChecksView | null {
  const hc = state.healthchecks;
  if (!cfg.incidents?.enabled || !hc || !Array.isArray(hc.checks)) return null;
  const projects = cfg.incidents.projects ?? {};
  const byRepo: Record<string, CheckView[]> = {};
  const unassigned: CheckView[] = [];
  for (const c of hc.checks as HealthcheckState[]) {
    const project = projectForCheck(c, projects);
    const repo = (project && projects[project]) || null;
    const view: CheckView = {
      name: short(c.name || c.slug, 120), state: STATE[c.status] ?? "unknown",
      lastPing: typeof c.lastPing === "string" && Number.isFinite(Date.parse(c.lastPing)) ? c.lastPing : null, project, repo,
    };
    if (repo && cfg.repos.includes(repo)) (byRepo[repo] ??= []).push(view);
    else unassigned.push(view);
  }
  const sort = (list: CheckView[]) => list.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name));
  for (const list of Object.values(byRepo)) sort(list);
  sort(unassigned);
  return { at: hc.at ?? null, error: hc.error ? short(hc.error, 300) : null, errorAt: hc.errorAt ?? null, byRepo, unassigned };
}

// ---------- factory-pipelines ----------

export type PipelineCall = { file: string; repo: string; ref: string; version: string | null };
const USES = /^\s*-?\s*uses:\s*["']?([A-Za-z0-9_.-]+\/factory-pipelines)\/[^@\s"']+@([^\s"'#]+)["']?(?:\s*#\s*(\S+))?/;
const VERSION = /^v?\d+(?:\.\d+){0,2}$/;

/** Aufrufe von factory-pipelines in den Workflows des Standard-Branches. Eine SHA mit Kommentar (Renovate) zählt als dessen Version. */
export function pipelineCalls(tree: any): PipelineCall[] {
  const entries = Array.isArray(tree?.entries) ? tree.entries : [];
  const out: PipelineCall[] = [];
  for (const e of entries) {
    const name = String(e?.name ?? "");
    const text = e?.object?.text;
    if (!/\.ya?ml$/.test(name) || typeof text !== "string") continue;
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(USES);
      if (!m) continue;
      const ref = m[2];
      const version = VERSION.test(ref) ? ref : m[3] && VERSION.test(m[3]) ? m[3] : null;
      out.push({ file: short(name, 100), repo: m[1], ref: short(ref, 60), version });
    }
  }
  return out;
}

/** Vergleich zweier Versionen (v0.4.2, 0.4, v1). Nur die angegebenen Stellen zählen: v1 folgt jeder 1.x. null: keine Version. */
export function compareVersions(a: string | null, b: string | null): number | null {
  const parse = (v: string | null) => (v && VERSION.test(v) ? v.replace(/^v/, "").split(".").map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export type PipelinesView = {
  repo: string; versions: string[]; latest: string | null; outdated: boolean;
  renovate?: { number: number; url: string; title: string };
  /** Aufrufe ohne lesbare Version (Branch, SHA ohne Kommentar) */
  unknown?: string[];
};

const isRenovate = (p: any) => /renovate/i.test(String(p?.author?.login ?? "")) || String(p?.headRefName ?? "").startsWith("renovate/");

/** Stand je Repo. Ohne Aufruf von factory-pipelines: null (die Karte zeigt nichts). */
export function pipelinesView(calls: PipelineCall[], latest: string | null, prs: any[]): PipelinesView | null {
  if (!calls.length) return null;
  const versions = [...new Set(calls.map((c) => c.version).filter((v): v is string => !!v))]
    .sort((a, b) => compareVersions(a, b) ?? 0);
  const unknown = [...new Set(calls.filter((c) => !c.version).map((c) => c.ref))];
  const outdated = versions.some((v) => (compareVersions(v, latest) ?? 0) < 0);
  const pr = prs.find((p) => isRenovate(p) && /factory-pipelines/i.test(`${p?.title ?? ""} ${p?.headRefName ?? ""}`) && /^https:\/\//.test(String(p?.url ?? "")));
  return {
    repo: calls[0].repo, versions, latest, outdated,
    ...(pr ? { renovate: { number: pr.number, url: pr.url, title: short(pr.title, 200) } } : {}),
    ...(unknown.length ? { unknown } : {}),
  };
}

/** Neueste Veröffentlichung von factory-pipelines: höchstens einmal pro Stunde von GitHub */
export const RELEASE_TTL_MS = 60 * 60_000;
const releases = new Map<string, { at: number; tag: string | null }>();
export const resetReleaseCache = () => releases.clear();
export async function latestRelease(repo: string, now = Date.now()): Promise<string | null> {
  const hit = releases.get(repo);
  if (hit && now - hit.at < RELEASE_TTL_MS) return hit.tag;
  let tag: string | null = null;
  try {
    const out = (await gh(["api", `repos/${repo}/releases/latest`, "--jq", ".tag_name"])).trim();
    tag = VERSION.test(out) ? out : null;
  } catch {}
  releases.set(repo, { at: now, tag });
  return tag;
}

// ---------- Kapazität des Factory-Servers ----------
// Rechnung aus conventions/README.md (Kapazitätsrechnung für den Factory-Server):
//   frei = RAM − maxParallel × Speicher je Lauf − 1,5 GB Observability − 1 GB System, Runner, Caddy
//          − 0,5 GB je offene Vorschau − Summe der Speicherlimits der Umgebungen, die dort laufen

export const OBSERVABILITY_BYTES = 1.5 * GB;
export const SYSTEM_BYTES = 1 * GB;
export const PREVIEW_BYTES = 0.5 * GB;
/** Unter dieser Reserve gehört eine Umgebung auf eine eigene VM (conventions/README.md) */
export const MIN_RESERVE_BYTES = 1 * GB;
export const DISK_WARN_PCT = 85;
/** Compose-Projekte auf dem Server, die keine Umgebung eines Projekts sind */
const OWN_PROJECTS = new Set(["factory-observability"]);

/** "3g", "1500m", "768M", "1.5GB", "512MiB" → Bytes. null: unlesbar. */
export function parseSize(s: unknown): number | null {
  const m = String(s ?? "").trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)(i?b)?$/i);
  if (!m) return null;
  const unit = { "": 1, k: 1024, m: 1024 ** 2, g: GB, t: 1024 ** 4 }[m[2].toLowerCase() as "" | "k" | "m" | "g" | "t"];
  return Math.round(Number(m[1]) * unit);
}
/** Größen aus `docker system df` ("38.2GB", "1.5kB", "0B") in Bytes, dezimal wie Docker sie ausgibt */
export function parseDockerSize(s: unknown): number | null {
  const m = String(s ?? "").trim().match(/^(\d+(?:\.\d+)?)\s*([kKMGT]?)B$/);
  if (!m) return null;
  return Math.round(Number(m[1]) * ({ "": 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 } as Record<string, number>)[m[2]]);
}

export type Environment = { name: string; bytes: number; unlimited: number };
export type CapacityInput = {
  totalBytes: number; maxParallel: number; containerMemory: string; observability: boolean; previews: number;
  environments: Environment[];
  disk: { usedPct: number; dataBytes: number | null; dockerBytes: number | null } | null;
};
export type CapacityLine = { key: "agents" | "observability" | "system" | "previews" | "environments"; bytes: number; n?: number; per?: number; detail?: Environment[] };
export type Capacity = {
  totalBytes: number; lines: CapacityLine[]; reserveBytes: number;
  disk: CapacityInput["disk"];
  warnings: ("reserve" | "disk" | "unlimited")[];
};

/** Budget nach den Konventionen. Die Zeilen und die Reserve ergeben zusammen den Arbeitsspeicher des Servers. */
export function capacity(input: CapacityInput): Capacity {
  const per = parseSize(input.containerMemory) ?? 3 * GB;
  const lines: CapacityLine[] = [{ key: "agents", bytes: input.maxParallel * per, n: input.maxParallel, per }];
  if (input.observability) lines.push({ key: "observability", bytes: OBSERVABILITY_BYTES });
  lines.push({ key: "system", bytes: SYSTEM_BYTES });
  lines.push({ key: "previews", bytes: input.previews * PREVIEW_BYTES, n: input.previews });
  const envs = [...input.environments].sort((a, b) => a.name.localeCompare(b.name));
  lines.push({ key: "environments", bytes: envs.reduce((n, e) => n + e.bytes, 0), detail: envs });
  const reserveBytes = input.totalBytes - lines.reduce((n, l) => n + l.bytes, 0);
  const warnings: Capacity["warnings"] = [];
  if (reserveBytes < MIN_RESERVE_BYTES) warnings.push("reserve");
  if (input.disk && input.disk.usedPct > DISK_WARN_PCT) warnings.push("disk");
  if (envs.some((e) => e.unlimited > 0)) warnings.push("unlimited");
  return { totalBytes: input.totalBytes, lines, reserveBytes, disk: input.disk, warnings };
}

/** Speicherlimits der laufenden Container je Compose-Projekt (<projekt>-<umgebung>, so startet factory-host die Apps) */
export function environmentsFrom(rows: { project: string; memory: number }[]): Environment[] {
  const map = new Map<string, Environment>();
  for (const r of rows) {
    if (!r.project || OWN_PROJECTS.has(r.project)) continue;
    const e = map.get(r.project) ?? { name: short(r.project, 80), bytes: 0, unlimited: 0 };
    if (r.memory > 0) e.bytes += r.memory; else e.unlimited++;
    map.set(r.project, e);
  }
  return [...map.values()];
}

async function hostedEnvironments(): Promise<Environment[]> {
  const ids = (await run(["docker", "ps", "-q", "--filter", "label=com.docker.compose.project"])).split("\n").map((s) => s.trim()).filter(Boolean);
  if (!ids.length) return [];
  const out = await run(["docker", "inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}\t{{.HostConfig.Memory}}', ...ids]);
  return environmentsFrom(out.split("\n").filter(Boolean).map((l) => { const [project = "", memory = "0"] = l.split("\t"); return { project, memory: Number(memory) || 0 }; }));
}

/** Belegung des Dateisystems mit dem Datenordner in Prozent (wie df). null: nicht lesbar. */
function diskPct(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    const used = (s.blocks - s.bfree) * s.bsize;
    return Math.round((used / (used + s.bavail * s.bsize)) * 100);
  } catch { return null; }
}

/** Größe des Datenordners und von Docker. Kann dauern: läuft im Hintergrund, die Seite zeigt bis dahin "?". */
async function diskSizes(cfg: Config): Promise<{ dataBytes: number | null; dockerBytes: number | null }> {
  const dataBytes = await run(["du", "-sb", cfg.dataDir], { timeoutMs: 120_000 }).then((o) => Number(o.split(/\s/)[0]) || null).catch(() => null);
  const dockerBytes = await run(["docker", "system", "df", "--format", "{{.Size}}"], { timeoutMs: 120_000 })
    .then((o) => o.split("\n").filter(Boolean).map(parseDockerSize).reduce<number>((n, x) => n + (x ?? 0), 0)).catch(() => null);
  return { dataBytes, dockerBytes };
}

const CAPACITY_TTL_MS = 60_000;
const SIZES_TTL_MS = 10 * 60_000;
let envCache: { at: number; envs: Environment[] | null } | null = null;
let sizes: { at: number; dataBytes: number | null; dockerBytes: number | null; running?: boolean } = { at: 0, dataBytes: null, dockerBytes: null };
export const resetCapacityCache = () => { envCache = null; sizes = { at: 0, dataBytes: null, dockerBytes: null }; };

/** Kapazität mit den offenen Vorschauen (aus status()). Ohne Docker fehlen die Umgebungen: dann markiert. */
export async function serverCapacity(cfg: Config, openPreviews: number, now = Date.now()): Promise<Capacity & { environmentsUnknown: boolean }> {
  if (!envCache || now - envCache.at >= CAPACITY_TTL_MS) envCache = { at: now, envs: await hostedEnvironments().catch(() => null) };
  if (!sizes.running && now - sizes.at >= SIZES_TTL_MS) {
    sizes.running = true;
    diskSizes(cfg).then((s) => { sizes = { at: Date.now(), ...s }; }).catch(() => { sizes = { ...sizes, at: Date.now(), running: false }; });
  }
  const usedPct = diskPct(cfg.dataDir);
  const c = capacity({
    totalBytes: totalmem(), maxParallel: cfg.maxParallel, containerMemory: cfg.containerMemory, observability: !!cfg.observability?.domain,
    previews: openPreviews, environments: envCache.envs ?? [],
    disk: usedPct === null ? null : { usedPct, dataBytes: sizes.dataBytes, dockerBytes: sizes.dockerBytes },
  });
  return { ...c, environmentsUnknown: envCache.envs === null };
}

// ---------- Grafana ----------

/** Projektname eines Repos für Grafana (Label projekt): aus incidents.projects, sonst der Name des Repos */
export function projectOf(cfg: Config, repo: string): string {
  const hit = Object.entries(cfg.incidents?.projects ?? {}).find(([, r]) => r === repo)?.[0];
  return hit ?? repo.split("/")[1] ?? repo;
}

/** Links nach Grafana (Dashboard "Projekt", uid factory-projekt), nur wenn observability.domain gesetzt ist */
export function grafanaLinks(cfg: Config): { project: (repo: string) => string; host: string } | null {
  const domain = cfg.observability?.domain?.trim();
  if (!domain || !/^[A-Za-z0-9.-]+$/.test(domain)) return null;
  const base = `https://${domain}/d/factory-projekt/projekt`;
  return { project: (repo) => `${base}?var-projekt=${encodeURIComponent(projectOf(cfg, repo))}`, host: base };
}
