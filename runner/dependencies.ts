// Software Factory – Runner: Warten auf Abhängigkeiten (Status waiting)

import type { Config, Issue } from "./config.ts";
import { gh } from "./shell.ts";
import { MARK, findPr, isFactoryComment, isIntakeComment } from "./issues.ts";

// ---------- Warten auf Abhängigkeiten (Status "waiting") ----------
// Die Prüfung meldet `factory-report waiting … --needs "12 15"`. Der Kommentar trägt neben dem Status-Marker
// `<!-- software-factory-needs: 12 15 -->`. Der Runner liest ihn nur aus Kommentaren der Factory selbst.

const NEEDS_MARK = /<!-- software-factory-needs:([\d\s,]*)-->/;

/**
 * Issues (im selben Repo), auf die ein wartendes Issue wartet: aus dem letzten Kommentar der Factory, wenn er ein
 * Warte-Kommentar ist. Leer, wenn keiner da ist (z. B. ein altes factory:waiting): Dann wartet das Issue auf einen Menschen.
 */
export function waitingFor(issue: Issue, cfg?: Config, repo?: string): number[] {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    const c = issue.comments[i];
    if (!isFactoryComment(c, cfg, repo) || isIntakeComment(c)) continue;
    if (!c.body.includes(`${MARK}waiting:`)) return [];
    const m = c.body.match(NEEDS_MARK);
    if (!m) return [];
    const numbers = m[1].split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0 && n !== issue.number);
    return [...new Set(numbers)];
  }
  return [];
}

/**
 * Stand einer Abhängigkeit: done (factory:done, also gemergt), pending (offen, oder gerade geschlossen und noch auf
 * factory:review: der Runner setzt done im selben Durchlauf), closed (ohne Merge geschlossen), missing (gibt es nicht).
 */
export type DependencyState = "done" | "pending" | "closed" | "missing";
export function dependencyState(view: { state?: string; labels?: { name: string }[] } | null): DependencyState {
  if (!view) return "missing";
  const labels = (view.labels ?? []).map((l) => l.name);
  if (labels.includes("factory:done")) return "done";
  if (String(view.state).toUpperCase() === "CLOSED" && !labels.includes("factory:review")) return "closed";
  return "pending";
}

export async function dependencyStates(repo: string, needs: number[]): Promise<Record<number, DependencyState>> {
  const result: Record<number, DependencyState> = {};
  for (const n of needs) {
    let view: any = null;
    try {
      view = JSON.parse(await gh(["issue", "view", String(n), "-R", repo, "--json", "number,state,labels"]));
    } catch (e) {
      // Nur "gibt es nicht" zählt als fehlend. Andere Fehler (Netz, Rate-Limit): beim nächsten Durchlauf erneut
      if (!/not found|could not resolve/i.test(String(e))) throw e;
    }
    // Eine Nummer, die ein Pull Request ist, zählt wie eine fehlende Abhängigkeit
    result[n] = view && view.number === n ? dependencyState(view) : "missing";
    // Ein Merge zählt auch, wenn der Status des Issues ihm nicht gefolgt ist (z. B. vor dem Ende der Abnahme gemergt)
    if (result[n] === "closed" && await findPr(repo, n, "merged")) result[n] = "done";
  }
  return result;
}
