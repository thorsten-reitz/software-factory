// Software Factory – Runner: Bump-PRs für neue Veröffentlichungen von factory-pipelines (#68)
//
// Höchstens einmal pro Stunde fragt der Runner GitHub nach der neuesten Veröffentlichung von `pipelinesRepo`. Jedes
// beobachtete Repo, das die Pipelines in einer älteren Version aufruft, bekommt einen Pull Request auf dem Branch
// `factory/pipelines-<version>`: Er setzt jeden Verweis auf die Version (uses: in .github/workflows, Schema-URLs in
// .factory/*.json, im Factory-Repo conventions/pipelines-version) auf die neue und ändert sonst nichts. Kein Clone, kein
// Container, kein Agent: Der Runner liest die Dateien über die API, ersetzt rein mechanisch und schreibt einen Commit
// über die Git-Datenbank-API (Ausnahme in docs/decisions/runner-writes-no-code.md). Er merged nie, das CI-Gate und
// Agent-Läufe gelten nur für Issue-Branches factory/<nr>.

import { legacyEffects, legacyGate } from "./agent-gate.ts";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, isPaused } from "./config.ts";
import { appGitIdentity, gh, log } from "./shell.ts";
import { redact } from "./jobfiles.ts";
import { texts, projectLanguage } from "./language.ts";
import type { BumpInfo } from "./strings.ts";

export const DEFAULT_PIPELINES_REPO = "thorsten-reitz/factory-pipelines";
/** Repo der Pipelines aus der Config. Fehlt der Eintrag: der Standard. Leer: Funktion aus (""). */
export const pipelinesRepoOf = (cfg: Pick<Config, "pipelinesRepo">): string =>
  cfg.pipelinesRepo === undefined || cfg.pipelinesRepo === null ? DEFAULT_PIPELINES_REPO : String(cfg.pipelinesRepo).trim();

/** Branch eines Bump-PRs. Beginnt mit factory/, ist aber nie ein Issue-Branch (factory/<nr>). */
export const BUMP_PREFIX = "factory/pipelines-";
export const bumpBranch = (version: string) => `${BUMP_PREFIX}${version}`;
export const isBumpBranch = (branch: unknown) => String(branch ?? "").startsWith(BUMP_PREFIX);
/** Datei mit der Pipelines-Version im Factory-Repo (#67) */
export const VERSION_FILE = "conventions/pipelines-version";

const short = (s: unknown, max = 200) => redact(String(s ?? "")).replace(/\s+/g, " ").trim().slice(0, max);
const VERSION = /^v?\d+(?:\.\d+){0,2}$/;
/** Ein fester Release-Tag vX.Y.Z: nur solche Verweise ersetzt der Bump */
export const SEMVER = /^v\d+\.\d+\.\d+$/;

// ---------- Welche Version ein Repo aufruft (dieselbe Rechnung für Board und Bump) ----------

export type PipelineCall = { file: string; repo: string; ref: string; version: string | null };
const USES = /^\s*-?\s*uses:\s*["']?([A-Za-z0-9_.-]+\/factory-pipelines)\/[^@\s"']+@([^\s"'#]+)["']?(?:\s*#\s*(\S+))?/;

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

/** Vergleich zweier Versionen (v1.2.3, 1.2, v1). Nur die angegebenen Stellen zählen: v1 folgt jeder 1.x. null: keine Version. */
export function compareVersions(a: string | null, b: string | null): number | null {
  const parse = (v: string | null) => (v && VERSION.test(v) ? v.replace(/^v/, "").split(".").map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
const older = (v: string, than: string) => SEMVER.test(v) && SEMVER.test(than) && (compareVersions(v, than) ?? 0) < 0;

// ---------- Die Ersetzung (rein, ohne GitHub) ----------

export type BumpSkip = { path: string; line: number; ref: string };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Setzt in einem Text alle Verweise auf `pipelinesRepo` in einer älteren Version vX.Y.Z auf `to`: `uses: <repo>/…@vX.Y.Z`
 * (Workflows und Actions des Repos) und Schema-URLs `…/<repo>/vX.Y.Z/schema/…`. Verweise auf eine SHA, einen Branch oder
 * einen wandernden Haupt-Tag (@v0) bleiben und stehen in `skipped`. Andere Repos, neuere Versionen und alles andere am
 * Text (auch CRLF) bleiben unverändert.
 */
export function bumpText(text: string, pipelinesRepo: string, to: string, path = ""): { text: string; from: string[]; skipped: BumpSkip[] } {
  const [owner = "", name = ""] = pipelinesRepo.split("/");
  const repo = `${esc(owner)}\\/${esc(name)}`;
  const uses = new RegExp(`^(\\s*-?\\s*uses:\\s*["']?${repo}\\/[^@\\s"']+@)([^\\s"'#]+)`, "i");
  const url = new RegExp(`(\\/${repo}\\/)(v\\d+\\.\\d+\\.\\d+)(\\/schema\\/)`, "gi");
  const from = new Set<string>();
  const skipped: BumpSkip[] = [];
  const lines = text.split("\n").map((line, i) => {
    let out = line.replace(uses, (all, head: string, ref: string) => {
      if (!SEMVER.test(ref)) { skipped.push({ path, line: i + 1, ref: short(ref, 60) }); return all; }
      if (!older(ref, to)) return all;
      from.add(ref);
      return head + to;
    });
    out = out.replace(url, (all, head: string, v: string, tail: string) => {
      if (!older(v, to)) return all;
      from.add(v);
      return head + to + tail;
    });
    return out;
  });
  return { text: lines.join("\n"), from: [...from], skipped };
}

/** conventions/pipelines-version im Factory-Repo: eine Zeile vX.Y.Z, älter als `to` → `to` (Zeilenende bleibt) */
export function bumpVersionFile(text: string, to: string): { text: string; from: string[] } {
  const v = text.trim();
  return older(v, to) ? { text: text.replace(v, to), from: [v] } : { text, from: [] };
}

export type RepoFile = { path: string; text: string; mode?: string };
export type BumpPlan = {
  /** Ruft das Repo die Pipelines auf? (Workflows wie auf dem Board, im Factory-Repo die Versionsdatei) */
  calls: boolean;
  /** Versionen, die das Repo heute aufruft (wie das Board) */
  versions: string[];
  /** Geänderte Dateien mit neuem Inhalt; leer: nichts zu tun */
  changes: RepoFile[];
  /** Ersetzte alte Versionen */
  from: string[];
  skipped: BumpSkip[];
};

/**
 * Plan für ein Repo: `workflows` ist der Baum .github/workflows aus GitHub (Einträge mit name, object.text), `files` die
 * übrigen Kandidaten (.factory/*.json, im Factory-Repo conventions/pipelines-version). Nie eine ältere Version als die
 * vorhandene: Ersetzt wird nur, was älter ist als `to`.
 */
export function planBump(input: { workflows: any; files: RepoFile[] }, pipelinesRepo: string, to: string): BumpPlan {
  const lower = pipelinesRepo.toLowerCase();
  const calls = pipelineCalls(input.workflows).filter((c) => c.repo.toLowerCase() === lower);
  const versionFile = input.files.find((f) => f.path === VERSION_FILE && SEMVER.test(f.text.trim()));
  const versions = [...new Set([...calls.map((c) => c.version), versionFile?.text.trim()].filter((v): v is string => !!v))]
    .sort((a, b) => compareVersions(a, b) ?? 0);
  const plan: BumpPlan = { calls: calls.length > 0 || !!versionFile, versions, changes: [], from: [], skipped: [] };
  if (!plan.calls) return plan;
  const from = new Set<string>();
  const workflowFiles: RepoFile[] = (Array.isArray(input.workflows?.entries) ? input.workflows.entries : [])
    .filter((e: any) => /\.ya?ml$/.test(String(e?.name ?? "")) && typeof e?.object?.text === "string")
    .map((e: any) => ({ path: `.github/workflows/${e.name}`, text: e.object.text, ...(e.mode ? { mode: modeOf(e.mode) } : {}) }));
  for (const f of [...workflowFiles, ...input.files]) {
    const r = f.path === VERSION_FILE ? { ...bumpVersionFile(f.text, to), skipped: [] } : bumpText(f.text, pipelinesRepo, to, f.path);
    plan.skipped.push(...r.skipped);
    if (r.text === f.text) continue;
    r.from.forEach((v) => from.add(v));
    plan.changes.push({ ...f, text: r.text });
  }
  plan.from = [...from].sort((a, b) => compareVersions(a, b) ?? 0);
  return plan;
}
/** Dateimodus aus GraphQL (Zahl, z. B. 33188) oder REST ("100644") als Text für die Git-API */
const modeOf = (m: unknown) => (typeof m === "number" ? m.toString(8) : /^\d{6}$/.test(String(m)) ? String(m) : "100644");

// ---------- Upgrade-Schritte aus den Release Notes ----------

export type Release = { tag: string; url: string; body: string };
/** Steps of a release: "none", the section's text (a checklist), or null when the release names none (no section, empty). */
export function upgradeSteps(body: string | null | undefined): "none" | string | null {
  const lines = String(body ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Upgrade steps\s*$/i.test(l.trim()));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  const text = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  if (!text) return null;
  return /^none\.?$/i.test(text) ? "none" : text;
}

/** Veröffentlichungen nach `from` bis einschließlich `to`, die älteste zuerst (ohne Entwürfe und Vorabversionen) */
export function releasesBetween(list: any[], from: string | null, to: string): Release[] {
  return (Array.isArray(list) ? list : [])
    .filter((r) => !r?.draft && !r?.prerelease && SEMVER.test(String(r?.tag_name ?? "")))
    .filter((r) => (compareVersions(r.tag_name, to) ?? 1) <= 0 && (!from || (compareVersions(r.tag_name, from) ?? -1) > 0))
    .sort((a, b) => compareVersions(a.tag_name, b.tag_name) ?? 0)
    .map((r) => ({ tag: r.tag_name, url: /^https:\/\//.test(String(r.html_url ?? "")) ? r.html_url : "", body: String(r.body ?? "") }));
}

/** Brauchen die Schritte mehr als diese Änderung? (ein Schritt ungleich "none") */
export const needsMore = (info: Pick<BumpInfo, "steps">) => info.steps.some((s) => s.steps !== null && s.steps !== "none");
/** Unsichtbare Marke im Text des PRs: die Version, auf die er hebt (überlebt die Aktualisierung auf eine neuere) */
export const bumpMarker = (to: string) => `<!-- factory:pipelines-bump ${to} -->`;
export function bumpTarget(pr: { body?: string; branch?: string }): string | null {
  const m = String(pr.body ?? "").match(/<!-- factory:pipelines-bump (v\d+\.\d+\.\d+) -->/);
  if (m) return m[1];
  const b = String(pr.branch ?? "");
  return isBumpBranch(b) && SEMVER.test(b.slice(BUMP_PREFIX.length)) ? b.slice(BUMP_PREFIX.length) : null;
}

// ---------- Zustand im Datenordner ----------
// Je Repo: zuletzt erledigte Version und was geschah (opened, updated, closed, current). GitHub bleibt die Wahrheit: Vor
// jedem Anlegen sucht der Runner Branch und PR. Der Zustand verhindert nur doppelte Log-Zeilen und spart Abfragen.

export type BumpRecord = { version: string; status: "opened" | "updated" | "closed" | "current"; pr?: number; url?: string; at: string };
export type BumpState = { checkedAt?: string; latest?: string; repos: Record<string, BumpRecord>; logged: Record<string, string> };
const stateFile = (cfg: Config) => join(cfg.dataDir, "pipelines.json");
export function readBumpState(cfg: Config): BumpState {
  try {
    const s = JSON.parse(readFileSync(stateFile(cfg), "utf8"));
    return { ...s, repos: s?.repos && typeof s.repos === "object" ? s.repos : {}, logged: s?.logged && typeof s.logged === "object" ? s.logged : {} };
  } catch { return { repos: {}, logged: {} }; }
}
function writeBumpState(cfg: Config, s: BumpState) {
  const file = stateFile(cfg);
  writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${file}.tmp`, file);
}

// ---------- GitHub ----------

export type BumpPr = { number: number; url: string; state: "open" | "closed" | "merged"; branch: string; body: string };
export type Snapshot = { base: string; oid: string; tree: string; workflows: any; files: RepoFile[] };
/** Alles, was der Bump bei GitHub tut. In Tests eine Attrappe. */
export type Hub = {
  latest(pipelinesRepo: string): Promise<string | null>;
  releases(pipelinesRepo: string): Promise<any[]>;
  snapshot(repo: string, withVersionFile: boolean): Promise<Snapshot>;
  bumpPrs(repo: string): Promise<BumpPr[]>;
  /** Ein Commit auf `parent` mit diesen Dateien; Rückgabe: SHA */
  commit(repo: string, snap: Snapshot, files: RepoFile[], message: string): Promise<string>;
  /** Branch auf den Commit setzen (anlegen oder hart umsetzen) */
  setBranch(repo: string, branch: string, sha: string): Promise<void>;
  createPr(repo: string, base: string, branch: string, title: string, body: string): Promise<{ number: number; url: string }>;
  editPr(repo: string, number: number, title: string, body: string): Promise<void>;
  language(repo: string): Promise<string>;
};

const SNAPSHOT_HEAD = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
  defaultBranchRef{name target{... on Commit{oid tree{oid}}}}}}`;
const SNAPSHOT_FILES = `query($owner:String!,$name:String!,$wf:String!,$fd:String!,$vf:String!){repository(owner:$owner,name:$name){
  workflows:object(expression:$wf){... on Tree{entries{name mode object{... on Blob{text}}}}}
  factoryDir:object(expression:$fd){... on Tree{entries{name mode object{... on Blob{text}}}}}
  versionFile:object(expression:$vf){... on Blob{text}}}}`;

async function graphql(repo: string, query: string, vars: Record<string, string> = {}) {
  const [owner, name] = repo.split("/");
  const args = ["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, ...Object.entries(vars).flatMap(([k, v]) => ["-f", `${k}=${v}`]), "-f", `query=${query}`];
  const d = JSON.parse(await gh(args));
  if (!d?.data?.repository) throw new Error(d?.errors?.[0]?.message ?? "repository not found");
  return d.data.repository;
}

export const ghHub: Hub = {
  async latest(src) {
    const out = (await gh(["api", `repos/${src}/releases/latest`, "--jq", ".tag_name"])).trim();
    return SEMVER.test(out) ? out : null;
  },
  async releases(src) { return JSON.parse(await gh(["api", `repos/${src}/releases?per_page=100`]) || "[]"); },
  async snapshot(repo, withVersionFile) {
    // Erst der Stand des Standard-Branches, dann die Dateien genau dieses Commits: Der Bump-Commit baut auf ihm auf
    const head = await graphql(repo, SNAPSHOT_HEAD);
    const base = head?.defaultBranchRef?.name, oid = head?.defaultBranchRef?.target?.oid, tree = head?.defaultBranchRef?.target?.tree?.oid;
    if (!base || !oid || !tree) throw new Error("default branch not readable");
    const r = await graphql(repo, SNAPSHOT_FILES, { wf: `${oid}:.github/workflows`, fd: `${oid}:.factory`, vf: `${oid}:${VERSION_FILE}` });
    const files: RepoFile[] = (Array.isArray(r?.factoryDir?.entries) ? r.factoryDir.entries : [])
      .filter((e: any) => /\.json$/.test(String(e?.name ?? "")) && typeof e?.object?.text === "string")
      .map((e: any) => ({ path: `.factory/${e.name}`, text: e.object.text, mode: modeOf(e.mode) }));
    if (withVersionFile && typeof r?.versionFile?.text === "string") files.push({ path: VERSION_FILE, text: r.versionFile.text, mode: "100644" });
    return { base, oid, tree, workflows: r?.workflows ?? null, files };
  },
  async bumpPrs(repo) {
    const list = JSON.parse(await gh(["api", `repos/${repo}/pulls?state=all&per_page=100`]) || "[]");
    return (Array.isArray(list) ? list : [])
      .filter((p: any) => isBumpBranch(p?.head?.ref) && String(p?.head?.repo?.full_name ?? "").toLowerCase() === repo.toLowerCase())
      .map((p: any) => ({ number: p.number, url: p.html_url, state: p.state === "open" ? "open" : p.merged_at ? "merged" : "closed",
        branch: p.head.ref, body: String(p.body ?? "") }));
  },
  async commit(repo, snap, files, message) {
    const tree = (await gh(["api", "-X", "POST", `repos/${repo}/git/trees`, "--jq", ".sha", "--input", "-"], JSON.stringify({
      base_tree: snap.tree, tree: files.map((f) => ({ path: f.path, mode: f.mode ?? "100644", type: "blob", content: f.text })),
    }))).trim();
    const identity = await appGitIdentity(repo);
    return (await gh(["api", "-X", "POST", `repos/${repo}/git/commits`, "--jq", ".sha", "--input", "-"],
      JSON.stringify({ message, tree, parents: [snap.oid], ...identity }))).trim();
  },
  async setBranch(repo, branch, sha) {
    let exists = true;
    try { await gh(["api", `repos/${repo}/git/ref/heads/${branch}`, "--jq", ".object.sha"]); }
    catch (e) { if (!/not found|404/i.test(String(e))) throw e; exists = false; }
    if (exists) await gh(["api", "-X", "PATCH", `repos/${repo}/git/refs/heads/${branch}`, "--input", "-"], JSON.stringify({ sha, force: true }));
    else await gh(["api", "-X", "POST", `repos/${repo}/git/refs`, "--input", "-"], JSON.stringify({ ref: `refs/heads/${branch}`, sha }));
  },
  async createPr(repo, base, branch, title, body) {
    const url = (await gh(["pr", "create", "-R", repo, "--base", base, "--head", branch, "--title", title, "--body-file", "-"], body)).trim();
    return { number: Number(url.match(/\/pull\/(\d+)/)?.[1] ?? 0), url };
  },
  async editPr(repo, number, title, body) { await gh(["pr", "edit", String(number), "-R", repo, "--title", title, "--body-file", "-"], body); },
  language: projectLanguage,
};

// ---------- Ein Durchlauf ----------

/** So oft fragt der Runner nach einer neuen Veröffentlichung */
export const BUMP_CHECK_MS = 60 * 60_000;
let checkedAt = 0;
export const resetBumpCheck = () => { checkedAt = 0; };

export type BumpOutcome = "held" | "off" | "none" | "current" | "pinned" | "closed" | "open" | "opened" | "updated" | "paused" | "error";

/**
 * Bump-PRs für alle beobachteten Repos und das Factory-Repo. Höchstens einmal pro Stunde (`force`: sofort). Ein Repo, das
 * der Runner nicht lesen oder beschreiben kann, wird übersprungen: eine Log-Zeile je Repo und Version, nicht je Durchlauf.
 */
export async function pipelinesPass(cfg: Config, hub: Hub = ghHub, now = Date.now(), force = false): Promise<Record<string, BumpOutcome>> {
  const src = pipelinesRepoOf(cfg);
  if (!src || !legacyGate(cfg, src).allowed) return {};
  if (!force && now - checkedAt < BUMP_CHECK_MS) return {};
  checkedAt = now;
  const state = readBumpState(cfg);
  const once = (key: string, value: string, event: string, data: Record<string, unknown>) => {
    if (state.logged[key] === value) return;
    state.logged[key] = value;
    log(event, data);
  };
  let latest: string | null = null;
  try { latest = await hub.latest(src); }
  catch (e) { once(src, "error", "pipelines:release-error", { repo: src, error: short(e, 300) }); }
  const out: Record<string, BumpOutcome> = {};
  if (latest) {
    if (state.latest !== latest) log("pipelines:release", { repo: src, version: latest });
    state.latest = latest;
    const repos = [...new Set([...cfg.repos, ...(cfg.factoryRepo ? [cfg.factoryRepo] : [])])];
    let releases: any[] | null = null;
    const releaseList = async () => (releases ??= await hub.releases(src).catch(() => []));
    for (const repo of repos) {
      if (!legacyGate(cfg, repo).allowed || !legacyGate(cfg, src).allowed) { out[repo] = "held"; continue; }
      if (isPaused(cfg, repo)) { out[repo] = "paused"; continue; }
      try {
        out[repo] = await legacyEffects(cfg, repo, undefined, () => bumpRepo(cfg, hub, src, latest!, repo, state, releaseList));
        delete state.logged[repo];
        if (["opened", "updated"].includes(out[repo])) log(`pipelines:${out[repo]}`, { repo, version: latest, pr: state.repos[repo]?.url });
      } catch (e) {
        out[repo] = "error";
        once(repo, `${latest}:error`, "pipelines:skipped", { repo, version: latest, error: short(e, 300) });
      }
    }
  }
  state.checkedAt = new Date(now).toISOString();
  try { writeBumpState(cfg, state); } catch (e) { log("pipelines:state-error", { error: short(e, 300) }); }
  return out;
}

async function bumpRepo(cfg: Config, hub: Hub, src: string, latest: string, repo: string, state: BumpState, releaseList: () => Promise<any[]>): Promise<BumpOutcome> {
  const at = new Date().toISOString();
  const rec = state.repos[repo];
  if (rec?.version === latest && rec.status === "closed") return "closed";
  const snap = await hub.snapshot(repo, repo === cfg.factoryRepo);
  const plan = planBump(snap, src, latest);
  if (!plan.calls) return "none";
  if (!plan.changes.length) {
    if (plan.skipped.length && plan.versions.some((v) => older(v, latest))) return "pinned";
    return "current";
  }
  // GitHub ist die Wahrheit: offene und geschlossene Bump-PRs (Branch factory/pipelines-…) des Repos
  const prs = await hub.bumpPrs(repo);
  if (prs.some((p) => p.state === "closed" && bumpTarget(p) === latest)) {
    state.repos[repo] = { version: latest, status: "closed", at };
    return "closed";
  }
  const open = prs.filter((p) => p.state === "open").sort((a, b) => b.number - a.number)[0];
  const openTarget = open ? bumpTarget(open) : null;
  // Schon auf dieser (oder einer neueren) Version: nichts tun, nie zurück
  if (open && openTarget && !older(openTarget, latest)) {
    state.repos[repo] = { version: latest, status: "opened", pr: open.number, url: open.url, at: rec?.at ?? at };
    return "open";
  }
  const from = plan.from[0] ?? null;
  const info: BumpInfo = {
    pipelinesRepo: src, from: plan.from, to: latest, releaseUrl: `https://github.com/${src}/releases/tag/${latest}`,
    steps: releasesBetween(await releaseList(), from, latest).map((r) => ({ tag: r.tag, url: r.url, steps: upgradeSteps(r.body) })),
    files: plan.changes.map((f) => f.path), skipped: plan.skipped,
  };
  if (!info.steps.some((s) => s.tag === latest)) info.steps.push({ tag: latest, url: info.releaseUrl, steps: null });
  const t = texts(await hub.language(repo)).pipelinesBump(info);
  const body = `${bumpMarker(latest)}\n${t.body}`.slice(0, 60_000);
  const sha = await hub.commit(repo, snap, plan.changes, t.commit);
  if (open) {
    // Eine neuere Veröffentlichung vor dem Merge: derselbe PR auf dem neuen Stand (der Branch behält seinen Namen)
    await hub.setBranch(repo, open.branch, sha);
    await hub.editPr(repo, open.number, t.title, body);
    state.repos[repo] = { version: latest, status: "updated", pr: open.number, url: open.url, at };
    return "updated";
  }
  const branch = bumpBranch(latest);
  await hub.setBranch(repo, branch, sha);
  const pr = await hub.createPr(repo, snap.base, branch, t.title, body);
  state.repos[repo] = { version: latest, status: "opened", pr: pr.number, url: pr.url, at };
  return "opened";
}
