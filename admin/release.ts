// Versionen der Factory für die Admin-Seite (#69): laufende Version, neueste Veröffentlichung, Notizen dazwischen,
// Ziel für den Weg zurück und die Abschnitte "Not reversible", die er nicht zurücknimmt.
//
// Eine Version ist ein Tag vX.Y.Z, angelegt vom Workflow release (.github/workflows/release.yml). Was installiert ist,
// schreibt factory-rollout (ops/rollout.sh) nach <dataDir>/release.json; welcher Commit läuft, schreibt der Runner nach
// runner.json. Die Notizen kommen über die GitHub-API mit dem gh-Login der Factory, zwischengespeichert, und erscheinen
// auf der Seite nur als Text.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gh } from "../runner/shell.ts";
import { redact } from "../runner/jobfiles.ts";
import { type Config } from "../runner/config.ts";
import { compareVersions } from "./health.ts";

export const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;
/** Längere Notizen werden gekürzt: Die Seite zeigt sie als Text, der Rest steht auf GitHub */
export const NOTES_MAX = 6000;

export type Release = { tag: string; name: string; url: string; publishedAt: string; body: string; notReversible: string | null };
/** Inhalt von release.json, geschrieben von factory-rollout */
export type ReleaseState = { mode?: "release" | "main"; version?: string | null; previous?: string | null; commit?: string; at?: string };

export const releaseStateFile = (cfg: Config) => join(cfg.dataDir, "release.json");
export function readReleaseState(cfg: Config): ReleaseState {
  try {
    const s = JSON.parse(readFileSync(releaseStateFile(cfg), "utf8"));
    const tag = (v: unknown) => (typeof v === "string" && RELEASE_TAG.test(v) ? v : null);
    return {
      mode: s.mode === "main" ? "main" : s.mode === "release" ? "release" : undefined,
      version: tag(s.version), previous: tag(s.previous),
      ...(typeof s.commit === "string" ? { commit: s.commit.slice(0, 40) } : {}),
      ...(typeof s.at === "string" ? { at: s.at } : {}),
    };
  } catch { return {}; }
}

/** Aufsteigend nach Version; nur Tags der Form vX.Y.Z (v1.10.0 nach v1.9.0) */
export function sortReleases<T extends { tag: string }>(list: T[]): T[] {
  return list.filter((r) => RELEASE_TAG.test(r.tag)).sort((a, b) => compareVersions(a.tag, b.tag) ?? 0);
}

/** Höchste Version unter den Tags (z. B. mehrere Tags auf einem Commit) oder null */
export function highestTag(tags: string[]): string | null {
  return sortReleases(tags.map((tag) => ({ tag }))).at(-1)?.tag ?? null;
}

/**
 * Abschnitt unter der Überschrift "Not reversible" (jede Ebene, Groß-/Kleinschreibung egal) bis zur nächsten Überschrift
 * derselben oder einer höheren Ebene. null: kein solcher Abschnitt. Leerer Text: Überschrift ohne Inhalt, zählt trotzdem.
 */
export function notReversible(body: string): string | null {
  let level = 0;
  const out: string[] = [];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (level) {
      if (h && h[1].length <= level) break;
      out.push(line);
    } else if (h && /^not reversible\b/i.test(h[2])) level = h[1].length;
  }
  return level ? out.join("\n").trim() : null;
}

/** owner/repo aus der URL von origin (https, ssh oder git@github.com:), sonst null */
export function repoFromRemote(url: string): string | null {
  const m = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/*$/.exec(url.trim());
  return m ? m[1] : null;
}

/** Antwort von GET repos/{repo}/releases: veröffentlichte Versionen ohne Entwürfe und Vorabversionen */
export function parseReleases(list: unknown): Release[] {
  if (!Array.isArray(list)) return [];
  const out: Release[] = [];
  for (const r of list) {
    if (!r || r.draft || r.prerelease || typeof r.tag_name !== "string" || !RELEASE_TAG.test(r.tag_name)) continue;
    const body = redact(String(r.body ?? "")).replace(/\r\n/g, "\n");
    out.push({
      tag: r.tag_name,
      name: redact(String(r.name || r.tag_name)).slice(0, 200),
      url: /^https:\/\//.test(String(r.html_url ?? "")) ? String(r.html_url) : "",
      publishedAt: String(r.published_at ?? ""),
      body: body.length > NOTES_MAX ? body.slice(0, NOTES_MAX) + "\n…" : body,
      notReversible: notReversible(body),
    });
  }
  return sortReleases(out);
}

/**
 * Ziel für "Zurück zur vorigen Version": die Version, die vor der installierten lief (release.json → previous),
 * nur wenn sie älter ist. Nach einem Weg zurück ist die gemerkte Version neuer, dann ist Rollout der Weg nach vorn.
 * Läuft main (factory-rollout --main), führt der Weg zurück zur zuletzt installierten Veröffentlichung.
 */
export function rollbackTarget(state: ReleaseState): string | null {
  const prev = state.previous;
  if (!prev || !RELEASE_TAG.test(prev)) return null;
  if (state.mode === "main") return prev;
  if (state.mode === "release" && state.version && RELEASE_TAG.test(state.version)) {
    return (compareVersions(prev, state.version) ?? 0) < 0 ? prev : null;
  }
  return null;
}

/** Versionen nach `from` bis einschließlich `to` (aufsteigend). from null: alle bis `to`; to null: alle nach `from`. */
export function releasesBetween(releases: Release[], from: string | null, to: string | null): Release[] {
  return sortReleases(releases).filter((r) =>
    (!from || (compareVersions(r.tag, from) ?? 0) > 0) && (!to || (compareVersions(r.tag, to) ?? 0) <= 0));
}

export type VersionView = {
  mode: "release" | "main" | null;
  /** Installierte Version laut factory-rollout bzw. Version des laufenden Commits */
  current: string | null;
  latest: Release | null;
  /** Notizen von der laufenden bis zur neuesten Version (das bringt ein Rollout) */
  between: Release[];
  back: { target: string; notReversible: { tag: string; url: string; text: string }[] } | null;
  releasesError: string | null;
};

/** Alles für den Abschnitt Version, ohne Ein- und Ausgabe (getestet) */
export function versionView(state: ReleaseState, runningTag: string | null, releases: Release[], releasesError: string | null = null): VersionView {
  const sorted = sortReleases(releases);
  const current = (state.mode === "release" ? state.version : null) ?? runningTag;
  const latest = sorted.at(-1) ?? null;
  const target = rollbackTarget(state);
  // Was der Weg zurück zurücknimmt: alles nach dem Ziel bis zur installierten Version (bei main: alles danach)
  const undone = target ? releasesBetween(sorted, target, state.mode === "main" ? null : current) : [];
  return {
    mode: state.mode ?? null, current, latest,
    between: current ? releasesBetween(sorted, current, latest?.tag ?? null) : [],
    back: target ? {
      target,
      notReversible: undone.filter((r) => r.notReversible !== null).map((r) => ({ tag: r.tag, url: r.url, text: r.notReversible ?? "" })),
    } : null,
    releasesError,
  };
}

// ---------- GitHub (zwischengespeichert) ----------

export const RELEASES_TTL_MS = 10 * 60_000;
let cache: { repo: string; at: number; releases: Release[]; error: string | null } | null = null;
export const resetReleasesCache = () => { cache = null; };

/** Veröffentlichungen des Factory-Repos, höchstens alle 10 Minuten von GitHub. Fehler: die letzte gute Liste und der Fehler. */
export async function fetchReleases(repo: string, now = Date.now()): Promise<{ releases: Release[]; error: string | null }> {
  if (cache && cache.repo === repo && now - cache.at < RELEASES_TTL_MS) return cache;
  let releases = cache?.repo === repo ? cache.releases : [];
  let error: string | null = null;
  try {
    releases = parseReleases(JSON.parse(await gh(["api", `repos/${repo}/releases?per_page=50`])));
  } catch (e) {
    error = redact(String(e)).replace(/\s+/g, " ").slice(0, 300);
  }
  cache = { repo, at: now, releases, error };
  return cache;
}
