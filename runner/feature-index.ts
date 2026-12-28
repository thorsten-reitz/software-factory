// Software Factory – Runner: Feature-Status in features/INDEX.md nach dem Merge

import type { Config } from "./config.ts";
import { legacyGate } from "./agent-gate.ts";
import { handoverFilter } from "./handover-store.ts";
import { ownPrs } from "./issues.ts";
import { appGitIdentity, log, gh } from "./shell.ts";
import { texts, projectLanguage } from "./language.ts";

// ---------- Feature-Status in features/INDEX.md, nach dem Merge ----------
// Factory-PRs ändern INDEX.md nicht (zwei parallele PRs kollidierten in der Tabelle). Der Runner setzt den Status
// gemergter Features auf dem Standard-Branch auf "Done": direkt, wenn die Regeln des Repos das erlauben, sonst über
// einen einzigen Docs-PR (Branch factory/index-status), den er bei jedem Abgleich auf den neuen Stand bringt.
// Abgleich nach jedem Merge und sonst alle 30 Minuten; er rechnet alles neu aus Standard-Branch und Issues factory:done.

const INDEX_PATH = "features/INDEX.md";
export const INDEX_BRANCH = "factory/index-status";
const INDEX_DONE = "Done";
/** Status, die der Runner nicht überschreibt: endgültig ("Deployed" setzt der Mensch, wenn das Projekt ihn führt) */
const INDEX_FINAL = new Set(["done", "deployed"]);
const INDEX_SYNC_MS = 30 * 60_000;
const indexSync = new Map<string, { at: number; direct: boolean }>();

/** Feature-ID eines Issues aus der Zeile "Spec: features/<ID>-…/spec.md", z. B. PROJ-3. Ohne Spec (Bug): null. */
export function featureIdOf(issue: { body?: string }): string | null {
  const folder = (issue.body ?? "").match(/Spec:\s*`?features\/([^/\s`]+)\/spec\.md/)?.[1];
  return folder?.match(/^([A-Za-z][A-Za-z0-9]*-\d+)(?:-|$)/)?.[1] ?? null;
}

/** Trennzeile einer Markdown-Tabelle: |---|:---:| */
const TABLE_RULE = /^\s*\|?\s*:?-{3,}/;

/**
 * Setzt in den Tabellen von INDEX.md den Status der Features `ids` auf "Done": Spalte mit der Überschrift "Status",
 * Zeile über die ID in der ersten Spalte. Endgültige Status bleiben, ebenso alles andere am Text (auch CRLF).
 */
export function markIndexDone(text: string, ids: Set<string>): { text: string; changed: string[] } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const changed: string[] = [];
  let statusCol = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith("|")) { statusCol = -1; continue; }
    const parts = lines[i].split(/(?<!\\)\|/);
    if (statusCol < 0) {
      // Kopfzeile einer Tabelle: die nächste Zeile ist die Trennzeile
      if (TABLE_RULE.test(lines[i + 1] ?? "")) statusCol = parts.findIndex((p) => p.trim().toLowerCase() === "status");
      continue;
    }
    if (TABLE_RULE.test(lines[i])) continue;
    const id = parts[1]?.trim().replace(/^\[([^\]]+)\]\([^)]*\)$/, "$1");
    if (!id || !ids.has(id) || statusCol >= parts.length - 1) continue;
    if (INDEX_FINAL.has(parts[statusCol].trim().toLowerCase())) continue;
    parts[statusCol] = ` ${INDEX_DONE} `;
    lines[i] = parts.join("|");
    changed.push(id);
  }
  return { text: lines.join(eol), changed };
}

// ---------- Tabellen lesen (auch für das Board der Admin-Seite und die Übergabe vom Board, #48) ----------

export type IndexRow = { id: string; name: string; type: string; status: string; folder: string | null };
const cellText = (s: string) => s.trim().replace(/^\[([^\]]*)\]\([^)]*\)$/, "$1").replace(/`/g, "").trim();

/** Spec-Datei aus der Spalte Ordner/Folder, z. B. features/PROJ-3-x/ → features/PROJ-3-x/spec.md. Unsicheres: null. */
export function specPath(cell: string): string | null {
  let f = cell.trim().replace(/^\[([^\]]*)\]\(([^)]*)\)$/, "$2").replace(/`/g, "").trim().replace(/^\.\//, "");
  if (!f) return null;
  if (!f.startsWith("features/")) f = `features/${f}`;
  if (!f.endsWith(".md")) f = `${f.replace(/\/+$/, "")}/spec.md`;
  return /^[A-Za-z0-9._\/-]+$/.test(f) && !f.includes("..") ? f : null;
}

/** Zeilen der Tabellen in INDEX.md. Spalten über die Kopfzeile (ID zuerst, Status, Typ/Type, Ordner/Folder, Feature). */
export function parseIndex(text: string): IndexRow[] {
  const rows: IndexRow[] = [];
  const lines = text.split(/\r?\n/);
  let cols: { status: number; type: number; folder: number; name: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim().startsWith("|")) { cols = null; continue; }
    const parts = line.split(/(?<!\\)\|/);
    if (!cols) {
      if (!TABLE_RULE.test(lines[i + 1] ?? "")) continue;
      const head = parts.map((p) => p.trim().toLowerCase());
      cols = {
        status: head.indexOf("status"), type: head.findIndex((h) => h === "type" || h === "typ"),
        folder: head.findIndex((h) => h === "folder" || h === "ordner"), name: head.indexOf("feature"),
      };
      i++; // Trennzeile
      continue;
    }
    const id = cellText(parts[1] ?? "");
    if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id) || cols.status < 0) continue;
    rows.push({
      id, status: cellText(parts[cols.status] ?? ""),
      name: cols.name > 0 ? cellText(parts[cols.name] ?? "") : "",
      type: cols.type > 0 ? cellText(parts[cols.type] ?? "") : "",
      folder: cols.folder > 0 ? specPath(parts[cols.folder] ?? "") : null,
    });
  }
  return rows;
}

/**
 * Die eine Spec eines Issues (#87): Pfad und Feature-ID aus der Zeile "Spec: features/<ID>-…/spec.md". Nennt der Text
 * keine oder mehrere verschiedene Specs, gibt es keine eindeutige Verbindung: null bzw. "ambiguous".
 */
export function specRefOf(body: string | undefined): { id: string; path: string } | "ambiguous" | null {
  const paths = new Set<string>();
  for (const m of (body ?? "").matchAll(/Spec:\s*`?(features\/[^/\s`]+\/spec\.md)/g)) paths.add(m[1]);
  if (paths.size > 1) return "ambiguous";
  const path = [...paths][0];
  const id = path?.match(/^features\/([A-Za-z][A-Za-z0-9]*-\d+)(?:-[^/]*)?\/spec\.md$/)?.[1];
  return path && id && /^[A-Za-z0-9._\/-]+$/.test(path) ? { id, path } : null;
}

/** Zeile eines Features in INDEX.md, über die ID in der ersten Spalte */
export const indexRowOf = (text: string, id: string): IndexRow | null => parseIndex(text).find((r) => r.id === id) ?? null;
/** Spec vollständig im Sinne der Schreibkonvention (#87): Zeile mit einem Status nach "Roadmap" (Planned, Done, …) */
export const specListed = (row: IndexRow | null) => !!row && !!row.status && row.status.toLowerCase() !== "roadmap";

/** Hat die Factory ein Issue, dessen Titel mit der Feature-ID beginnt? (PROJ-2 passt nicht zu "PROJ-27 …") */
export const titleHasId = (title: string, id: string) =>
  title.trim().toLowerCase().startsWith(id.toLowerCase()) && !/^\d/.test(title.trim().slice(id.length));

async function readRepoFile(repo: string, path: string, ref: string): Promise<{ text: string; sha: string } | null> {
  try {
    const f = JSON.parse(await gh(["api", `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`]));
    return { text: Buffer.from(f.content ?? "", "base64").toString("utf8"), sha: f.sha };
  } catch (e) {
    if (/not found|404/i.test(String(e))) return null;
    throw e;
  }
}

/**
 * Nachricht für den direkten Status-Commit auf dem Standard-Branch: mit `[skip ci]` in der ersten Zeile. Der Commit
 * ändert nur Status-Zellen in INDEX.md, die Commits davor hat die CI schon geprüft (PR und Merge auf dem Standard-Branch).
 * Ohne den Vermerk lief die volle CI noch einmal, bei kompilierten Stacks samt Tests und Image. Nicht für den Docs-PR:
 * Dort stünden Pflicht-Checks ohne Lauf für immer auf "ausstehend", und der PR ließe sich nicht mergen.
 */
export function skipCi(message: string): string {
  const [subject, ...rest] = message.split("\n");
  return [`${subject} [skip ci]`, ...rest].join("\n");
}

/** Ein einziger Docs-PR mit genau diesem Inhalt, auf dem aktuellen Stand des Standard-Branches */
async function indexPullRequest(repo: string, base: string, text: string, message: string, pr: { title: string; body: string }) {
  const baseSha = (await gh(["api", `repos/${repo}/git/ref/heads/${base}`, "--jq", ".object.sha"])).trim();
  let exists = true;
  let fresh = false;
  try {
    const parent = (await gh(["api", `repos/${repo}/commits/${INDEX_BRANCH}`, "--jq", ".parents[0].sha"])).trim();
    // Schon auf dem aktuellen Stand und mit genau diesem Inhalt: nichts pushen (kein erneuter CI-Lauf)
    if (parent === baseSha) fresh = (await readRepoFile(repo, INDEX_PATH, INDEX_BRANCH))?.text === text;
  } catch (e) {
    if (!/not found|404|no commit found/i.test(String(e))) throw e;
    exists = false;
  }
  if (!fresh) {
    // Neuer Commit direkt auf dem Stand des Standard-Branches, dann der Branch in einem Schritt darauf. Ein Zwischenstand
    // mit dem Branch auf dem Standard-Branch würde GitHub den offenen PR als gemergt werten lassen.
    const baseTree = (await gh(["api", `repos/${repo}/git/commits/${baseSha}`, "--jq", ".tree.sha"])).trim();
    const tree = (await gh(["api", "-X", "POST", `repos/${repo}/git/trees`, "--jq", ".sha", "--input", "-"],
      JSON.stringify({ base_tree: baseTree, tree: [{ path: INDEX_PATH, mode: "100644", type: "blob", content: text }] }))).trim();
    const identity = await appGitIdentity(repo);
    const commit = (await gh(["api", "-X", "POST", `repos/${repo}/git/commits`, "--jq", ".sha", "--input", "-"],
      JSON.stringify({ message, tree, parents: [baseSha], ...identity }))).trim();
    if (exists) await gh(["api", "-X", "PATCH", `repos/${repo}/git/refs/heads/${INDEX_BRANCH}`, "--input", "-"], JSON.stringify({ sha: commit, force: true }));
    else await gh(["api", "-X", "POST", `repos/${repo}/git/refs`, "--input", "-"], JSON.stringify({ ref: `refs/heads/${INDEX_BRANCH}`, sha: commit }));
  }
  const open = await ownPrs(repo, INDEX_BRANCH, "open", "number");
  if (!open.length) await gh(["pr", "create", "-R", repo, "--base", base, "--head", INDEX_BRANCH, "--title", pr.title, "--body-file", "-"], pr.body);
}

/**
 * Abgleich des Status in INDEX.md mit den gemergten Issues. `merged`: in diesem Durchlauf gemergt, dann gleich
 * (sonst höchstens alle 30 Minuten). Sie zählen auch, wenn die Liste nach Label sie noch nicht führt: GitHub zeigt
 * ein gerade gesetztes Label dort mit Verzögerung, und der Commit kam sonst erst 30 Minuten später, mitten in den
 * nächsten Bau (off-engine#56).
 */
export async function syncIndex(cfg: Config, repo: string, merged: { number: number; body?: string }[] = []) {
  if (!legacyGate(cfg, repo).allowed) return;
  const state = indexSync.get(repo) ?? { at: 0, direct: true };
  if (!merged.length && Date.now() - state.at < INDEX_SYNC_MS) return;
  indexSync.set(repo, { ...state, at: Date.now() });
  const done: { number: number; body: string }[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", "factory:done", "--state", "all",
    "--json", "number,body", "--limit", "500"]) || "[]");
  if (!merged.length && !done.length) return;
  const issueOf = new Map<string, number>(), held = handoverFilter(cfg, repo);
  for (const i of [...merged, ...done]) {
    const id = featureIdOf(i);
    if (id && !issueOf.has(id) && !held(i.number)) issueOf.set(id, i.number);
  }
  if (!issueOf.size) return;
  const base = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  const file = await readRepoFile(repo, INDEX_PATH, base);
  if (!file) return;                                                                            // Projekt ohne INDEX.md
  const { text, changed } = markIndexDone(file.text, new Set(issueOf.keys()));
  if (!changed.length) return;
  const features = changed.map((id) => ({ id, issue: issueOf.get(id)! }));
  const t = texts(await projectLanguage(repo));
  if (state.direct) {
    try {
      const identity = await appGitIdentity(repo);
      await gh(["api", "-X", "PUT", `repos/${repo}/contents/${INDEX_PATH}`, "--input", "-"],
        JSON.stringify({ message: skipCi(t.indexCommit(features)), content: Buffer.from(text, "utf8").toString("base64"), sha: file.sha, branch: base, ...identity }));
      log("index:updated", { repo, features: changed, via: "commit" });
      return;
    } catch (e) {
      // Regeln des Repos (PR und Checks Pflicht): ab jetzt bis zum Neustart nur noch über den Docs-PR
      if (!/rule violation|protected branch|pull request|status check|not permitted|forbidden|\b403\b/i.test(String(e))) throw e;
      indexSync.set(repo, { at: Date.now(), direct: false });
      log("index:direct-refused", { repo, error: String(e).slice(0, 300) });
    }
  }
  await indexPullRequest(repo, base, text, t.indexCommit(features), t.indexPr(features)); // ohne [skip ci], s. skipCi
  log("index:updated", { repo, features: changed, via: "pr" });
}
