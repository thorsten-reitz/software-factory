// Software Factory – Runner: Prüfung nach einem Bau (verify.json, geschützte Pfade, Merge-Commits)

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FACTORY_DIR } from "./config.ts";
import { configuredAppLogin, log, gh } from "./shell.ts";
import { readJobJson } from "./jobfiles.ts";
import { texts } from "./language.ts";

/** Name der Zeile, die factory-verify für den Secret-Scan in verify.json schreibt */
export const SECRET_SCAN_CHECK = "secret-scan";
/**
 * Was die Factory nie ändern darf: Spec, Konfiguration und Ausnahmen des Secret-Scans, Inline-Ausnahmen.
 * Eine Liste für beide Prüfungen (image/hooks/protected-paths): Die Git-Hooks im Job lehnen den Commit oder Push ab,
 * der Runner nach dem Bau den Pull Request.
 */
export type ProtectedRules = { spec: RegExp[]; scanner: RegExp[]; allow: RegExp[] };
export function parseProtectedRules(text: string): ProtectedRules {
  const rules: ProtectedRules = { spec: [], scanner: [], allow: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(spec|scanner|allow)\s+(\S.*)$/);
    if (!m) throw new Error(`image/hooks/protected-paths: unbekannte Zeile "${line}"`);
    rules[m[1] as keyof ProtectedRules].push(new RegExp(m[2]));
  }
  return rules;
}
export const PROTECTED_RULES_FILE = join(FACTORY_DIR, "image", "hooks", "protected-paths");
const PROTECTED = parseProtectedRules(readFileSync(PROTECTED_RULES_FILE, "utf8"));
/** Hinzugefügte Zeilen eines Patches, ohne die Kopfzeilen "+++ b/…" (wie im Hook) */
const addedLines = (patch: string) => patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++ ")).map((l) => l.slice(1));

/**
 * Braucht ein PR im Review ein Update? Konflikt mit dem Standard-Branch (mergeable CONFLICTING, Zustand DIRTY) oder
 * veraltet (BEHIND: meldet GitHub nur, wenn die Regeln einen aktuellen Branch verlangen). Sonst (auch UNKNOWN, das GitHub
 * kurz nach einer Änderung liefert): nichts tun, der nächste Durchlauf fragt erneut.
 */
export function reviewUpdateReason(pr: { mergeable?: string; mergeStateStatus?: string }): "conflict" | "behind" | null {
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return "conflict";
  if (pr.mergeStateStatus === "BEHIND") return "behind";
  return null;
}

/** Ein Commit, wie ihn die Compare-API liefert: kurzer SHA, Autor, erste Zeile der Nachricht */
export type BranchCommit = { sha: string; author: string; subject: string };
/** Commits der Factory tragen den Autor "<login> (Software Factory)" (entrypoint.sh). Alles andere kommt von anderen. */
export const isFactoryCommit = (c: BranchCommit, repo?: string) =>
  /\(Software Factory\)\s*$/.test(c.author) || (!!repo && c.author === configuredAppLogin(repo));
const COMMIT_JQ = `[.sha[0:7], .commit.author.name, (.commit.message | split("\\n")[0])] | @tsv`;
const parseCommits = (lines: string[]): BranchCommit[] =>
  lines.filter(Boolean).map((l) => { const [sha = "", author = "", subject = ""] = l.split("\t"); return { sha, author, subject }; });

/** Merge-Commits auf dem Factory-Branch gegenüber dem Standard-Branch. null, wenn sich das nicht prüfen lässt. */
export async function mergeCommitsOnBranch(repo: string, branch: string): Promise<BranchCommit[] | null> {
  try {
    const base = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
    if (!base) return null;
    const out = await gh(["api", `repos/${repo}/compare/${base}...${branch}`, "--jq", `.commits[] | select(.parents | length > 1) | ${COMMIT_JQ}`]);
    return parseCommits(out.split("\n"));
  } catch (e) {
    log("build:merge-check-error", { repo, branch, error: String(e) });
    return null;
  }
}

/** Commits von `from` bis `to`, wenn `to` auf `from` aufbaut (Compare-Status "ahead"). Sonst oder bei Fehlern null. */
async function commitsSince(repo: string, from: string, to: string): Promise<BranchCommit[] | null> {
  try {
    const out = (await gh(["api", `repos/${repo}/compare/${from}...${to}`, "--jq", `.status, (.commits[] | ${COMMIT_JQ})`])).split("\n");
    return out[0]?.trim() === "ahead" ? parseCommits(out.slice(1)) : null;
  } catch (e) {
    log("build:compare-error", { repo, from, to, error: String(e) });
    return null;
  }
}

/**
 * Ist `head` der Rebase, um den der Runner GitHub gebeten hat (#60)? Gegenüber dem Standard-Branch liegen auf dem Branch
 * nur Commits der Factory (GitHub behält beim Rebase den Autor). Sonst hat jemand anders gepusht. Fehler: nein.
 */
export async function isOwnRebase(repo: string, base: string, head: string): Promise<boolean> {
  try {
    const out = (await gh(["api", `repos/${repo}/compare/${base}...${head}`, "--jq", `.status, (.commits[] | ${COMMIT_JQ})`])).split("\n");
    const commits = parseCommits(out.slice(1));
    return ["ahead", "diverged"].includes(out[0]?.trim() ?? "") && commits.length > 0 && commits.every((c) => isFactoryCommit(c, repo));
  } catch (e) {
    log("review:rebase-compare-error", { repo, base, head, error: String(e) });
    return false;
  }
}

/** Ergebnis der Prüfung nach einem Bau: null (in Ordnung), ein Grund für den Fehlschlag, oder erneut prüfen (Commits anderer) */
export type BuildCheck = string | null | { reverify: BranchCommit[] };

/**
 * Nach einem Bau-Lauf: Checks grün auf genau dem gepushten Stand, Spec und Secret-Scan-Ausnahmen unverändert, keine
 * Merge-Commits? Haben andere nach der Prüfung auf den Branch gepusht (z. B. main hineingemergt), ist das kein
 * Fehlschlag: Ein kurzer Lauf rebased, prüft erneut und gibt den PR dann in die Abnahme.
 */
export async function checkBuild(repo: string, issue: number, dir: string, t: ReturnType<typeof texts>, prUrl?: string, strict = false): Promise<BuildCheck> {
  const verify = readJobJson(join(dir, "verify.json"));
  if (!verify || verify.ok !== true || !Array.isArray(verify.results) || verify.results.length === 0) return t.noVerify;
  // Ohne Secret-Scan zählt ein Ergebnis nicht (z. B. ein veraltetes Job-Image ohne gitleaks)
  if (!verify.results.some((r: any) => r?.name === SECRET_SCAN_CHECK && r?.exit === 0)) return t.noVerify;
  let head = "";
  try { head = (await gh(["api", `repos/${repo}/git/ref/heads/factory/${issue}`, "--jq", ".object.sha"])).trim(); } catch (e) { if (strict) throw e; }
  if (!head) return t.notPushed(`factory/${issue}`);
  if (verify.sha !== head) {
    // Nur Commits anderer seit der Prüfung: erneut prüfen. Eigene ungeprüfte Commits oder umgeschriebene Historie: Fehlschlag.
    const since = await commitsSince(repo, String(verify.sha), head);
    if (since?.length && since.every((c) => !isFactoryCommit(c, repo))) return { reverify: since };
    return t.shaMismatch(String(verify.sha).slice(0, 7), head.slice(0, 7));
  }
  return branchRules(repo, issue, t, prUrl, strict);
}

/**
 * Die Regeln für jeden Stand des Factory-Branches, auch den eigenen Rebase des Runners (#60): keine Merge-Commits
 * (die anderer: erneut prüfen), der PR ändert weder Spec noch Ausnahmen vom Secret-Scan.
 */
export async function branchRules(repo: string, issue: number, t: ReturnType<typeof texts>, prUrl?: string, strict = false): Promise<BuildCheck> {
  const merges = await mergeCommitsOnBranch(repo, `factory/${issue}`);
  if (strict && merges === null) throw Error("Cannot verify branch history");
  if (merges?.length) return merges.every((m) => !isFactoryCommit(m, repo)) ? { reverify: merges } : t.mergeCommits(merges.map((m) => m.sha));
  if (prUrl) {
    try {
      const files = (await gh(["pr", "diff", prUrl, "--name-only"])).split("\n").map((f) => f.trim());
      const spec = files.find((f) => PROTECTED.spec.some((r) => r.test(f)));
      if (spec) return t.specChanged(spec);
      const exception = files.find((f) => PROTECTED.scanner.some((r) => r.test(f)));
      if (exception) return t.scannerException(exception);
      if (addedLines(await gh(["pr", "diff", prUrl])).some((l) => PROTECTED.allow.some((r) => r.test(l)))) return t.scannerException("gitleaks:allow");
    } catch (e) { if (strict) throw e; }
  }
  return null;
}
