// Software Factory – Runner: Board (GitHub Projects): Spalten, Feld für den Schritt, Karten

import { BOARD } from "./strings.ts";
import type { Config } from "./config.ts";
import { legacyGate } from "./agent-gate.ts";
import { log, gh, repositoryFromUrl } from "./shell.ts";
import { appFor } from "./github-app.ts";
import { boardText } from "./language.ts";
import { updateRunnerState } from "./control.ts";

// Status eines Issues (Label factory:<status>) und die Spalte dazu auf dem Board. Namen in der Factory-Sprache (strings.ts).
const STATUS_COLORS: Record<string, string> = {
  new: "GRAY", checking: "BLUE", question: "YELLOW", rejected: "RED", waiting: "PURPLE", approved: "PURPLE", working: "ORANGE",
  accepting: "BLUE", review: "PINK", done: "GREEN", failed: "RED", paused: "GRAY",
};

// ---------- Board (GitHub Projects, optional, #77) ----------
// Spalten = Standardfeld "Status" des Boards. Zusatzfeld "Schritt" zeigt bei "In Arbeit" den genauen Schritt und bei
// jedem Status "Wartet auf CI", solange das CI-Gate offen ist (#59).
// Ohne `project` in der Config läuft die Factory ohne Board: Der Status steht in den Labels und auf der Admin-Seite.
// Ein eingetragenes Board, das mit dem Login der Factory nicht erreichbar ist, wird einmal gemeldet (Log und
// runner.json → board, die Admin-Seite zeigt es); danach arbeitet die Factory ohne Board weiter. Neu versucht wird erst,
// wenn sich `project` in der Config ändert, oder nach einem Neustart.

type BoardField = { id: string; options: Record<string, string> };
let board: { id: string; status: BoardField; step: BoardField } | null = null;
const boardItems = new Map<string, { itemId: string; key?: string }>();

/** Zustand des Boards für runner.json und die Admin-Seite */
export type BoardStatus = { state: "off" | "ready" | "unreachable"; project?: string; error?: string; at: string };
/** Board, für das der Zustand gilt ("owner/nummer"; "" = keins eingetragen). null: noch nicht eingerichtet. */
let boardFor: string | null = null;
let status: BoardStatus | null = null;
export const boardStatus = (): BoardStatus | null => status;
export const projectKey = (cfg: Pick<Config, "project">) => (cfg.project ? `${cfg.project.owner}/${cfg.project.number}` : "");

/** Fehler, an denen das Board mit dem Login der Factory nicht erreichbar ist (fehlender Scope, keine Rechte, unbekannt) */
export const BOARD_ACCESS = /INSUFFICIENT_SCOPES|required scopes|has not been granted|not have permission|Resource not accessible|Could not resolve to a ProjectV2|HTTP 40[13]/i;

function setStatus(cfg: Config, next: Omit<BoardStatus, "at">) {
  status = { ...next, at: new Date().toISOString() };
  updateRunnerState(cfg, { board: status });
}

/** Board nicht erreichbar: einmal melden, danach ohne Board weiter */
function unreachable(cfg: Config, error: unknown) {
  board = null;
  boardItems.clear();
  const text = String(error).slice(0, 500);
  if (status?.state === "unreachable" && status.project === projectKey(cfg)) return;
  log("board:error", { project: projectKey(cfg), error: text, unreachable: true,
    fix: "Board-Rechte der GitHub App oder des Legacy-Logins prüfen oder project aus der Config entfernen; die Factory arbeitet ohne Board weiter" });
  setStatus(cfg, { state: "unreachable", project: projectKey(cfg), error: text });
}

/**
 * Board einrichten, wenn es sich seit dem letzten Mal geändert hat (Start, neue Config mit anderem `project`). Bei jedem
 * Durchlauf aufgerufen; ohne Änderung tut es nichts, auch keinen Aufruf an GitHub.
 */
export async function ensureBoard(cfg: Config) {
  const key = projectKey(cfg);
  if (key === boardFor) return;
  boardFor = key;
  board = null;
  boardItems.clear();
  if (!key) {
    log("board:off", { note: "kein project in der Config: Status in den Labels und auf der Admin-Seite" });
    setStatus(cfg, { state: "off" });
    return;
  }
  await initBoard(cfg);
}

async function fieldList(owner: string, number: number) {
  return JSON.parse(await gh(["project", "field-list", String(number), "--owner", owner, "--format", "json"])).fields as any[];
}
const toField = (f: any): BoardField => ({ id: f.id, options: Object.fromEntries((f.options ?? []).map((o: any) => [o.name, o.id])) });

export async function initBoard(cfg: Config) {
  if (!cfg.project) return;
  const { owner, number } = cfg.project;
  try {
    const project = JSON.parse(await gh(["project", "view", String(number), "--owner", owner, "--format", "json"]));
    let fields = await fieldList(owner, number);

    // Spalten im Standardfeld "Status" einrichten (ersetzt Todo / In Progress / Done).
    // Wechselt die Factory-Sprache, werden die Spalten umbenannt; offene Issues bekommen ihre Spalte beim nächsten Durchlauf neu.
    const text = boardText(cfg);
    const status = fields.find((f) => f.name === "Status");
    const have = new Set((status?.options ?? []).map((o: any) => o.name));
    if (status && Object.values(text.status).some((s) => !have.has(s.name))) {
      // Die neuen Optionen ersetzen die alten samt IDs, dabei verlieren alle Karten ihre Spalte (auch fertige).
      // Deshalb vorher die Spalte jeder Karte merken und danach wieder setzen, über die Sprachen hinweg.
      let before: { id: string; status?: string }[] = [];
      try {
        const items = JSON.parse(await gh(["project", "item-list", String(number), "--owner", owner, "--format", "json", "--limit", "5000"])).items ?? [];
        before = items.map((i: any) => ({ id: i.id, status: i.status ?? i.Status })); // gh liefert Felder unter ihrem Namen
      } catch (e) { log("board:item-list-error", { error: String(e) }); }
      const options = Object.entries(text.status).map(([key, s]) => `{name: ${JSON.stringify(s.name)}, color: ${STATUS_COLORS[key]}, description: ${JSON.stringify(s.description)}}`).join(", ");
      await gh(["api", "graphql", "-f", `query=mutation { updateProjectV2Field(input: {fieldId: "${status.id}", singleSelectOptions: [${options}]}) { clientMutationId } }`], undefined, owner);
      log("board:columns", { columns: Object.values(text.status).map((s) => s.name) });
      const renewed = toField((await fieldList(owner, number)).find((f) => f.name === "Status"));
      let restored = 0;
      for (const item of boardStatusRestore(before, text)) {
        const optionId = renewed.options[item.name];
        if (!optionId) continue;
        try {
          await gh(["project", "item-edit", "--id", item.id, "--project-id", project.id, "--field-id", renewed.id, "--single-select-option-id", optionId], undefined, owner);
          restored++;
        } catch (e) { log("board:restore-error", { item: item.id, error: String(e) }); }
      }
      if (before.length) log("board:restored", { items: restored });
    }
    // Zusatzfeld für den Schritt: Feld der anderen Sprache und das alte Feld "Factory" der ersten Version entfernen,
    // ebenso ein Feld mit falschen Optionen (wird neu angelegt)
    const stepNames = Object.values(text.steps);
    for (const f of fields) {
      const otherLanguage = Object.values(BOARD).some((b) => b.stepField === f.name) && f.name !== text.stepField;
      const wrongOptions = f.name === text.stepField && stepNames.some((n) => !(f.options ?? []).some((o: any) => o.name === n));
      if (f.name === "Factory" || otherLanguage || wrongOptions) await gh(["project", "field-delete", "--id", f.id], undefined, owner);
    }
    fields = await fieldList(owner, number);
    if (!fields.find((f) => f.name === text.stepField)) {
      await gh(["project", "field-create", String(number), "--owner", owner, "--name", text.stepField,
        "--data-type", "SINGLE_SELECT", "--single-select-options", stepNames.join(",")]);
    }

    fields = await fieldList(owner, number);
    board = { id: project.id, status: toField(fields.find((f) => f.name === "Status")), step: toField(fields.find((f) => f.name === text.stepField)) };
    log("board:ready", { project: project.title });
    setStatus(cfg, { state: "ready", project: projectKey(cfg) });
  } catch (e) {
    unreachable(cfg, e);
  }
}

/**
 * Welche Karte nach dem Neuanlegen der Spalten wieder in welche Spalte kommt: alte Spaltennamen in irgendeiner Sprache
 * → Status → Spaltenname in der aktuellen Factory-Sprache. Karten ohne bekannte Spalte bleiben, wie sie sind.
 */
export function boardStatusRestore(items: { id: string; status?: string }[], text: (typeof BOARD)[keyof typeof BOARD]): { id: string; name: string }[] {
  const keyByName = new Map<string, string>();
  for (const b of Object.values(BOARD)) for (const [key, s] of Object.entries(b.status)) keyByName.set(s.name, key);
  return items.flatMap((item) => {
    const key = item.status ? keyByName.get(item.status) : undefined;
    const name = key ? text.status[key]?.name : undefined;
    return item.id && name ? [{ id: item.id, name }] : [];
  });
}

export async function syncBoard(cfg: Config, url: string, status: string, step?: string) {
  if (!board || !cfg.project) return;
  const repo = repositoryFromUrl(url);
  if (repo && !legacyGate(cfg, repo).allowed) return;
  if (repo && appFor(cfg, repo) && repo.split("/")[0].toLowerCase() !== cfg.project.owner.toLowerCase()) return;
  const text = boardText(cfg);
  const optionId = board.status.options[text.status[status]?.name];
  if (!optionId) return;
  const key = `${status}:${step ?? ""}`;
  let entry = boardItems.get(url);
  if (entry?.key === key) return;
  try {
    if (!entry) {
      const item = JSON.parse(await gh(["project", "item-add", String(cfg.project.number), "--owner", cfg.project.owner, "--url", url, "--format", "json"]));
      entry = { itemId: item.id };
      boardItems.set(url, entry);
    }
    await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.status.id, "--single-select-option-id", optionId], undefined, cfg.project.owner);
    // Schritt des Bau-Laufs bei "In Arbeit"; "Wartet auf CI" (Schritt ci) bei jedem Status, an dem das CI-Gate hängt
    const stepId = step && (status === "working" || step === "ci") ? board.step.options[text.steps[step]] : undefined;
    if (stepId) await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--single-select-option-id", stepId], undefined, cfg.project.owner);
    else await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--clear"], undefined, cfg.project.owner);
    entry.key = key;
  } catch (e) {
    // Rechte verloren (z. B. Scope entzogen): einmal melden und ohne Board weiter, statt bei jedem Durchlauf zu scheitern
    if (BOARD_ACCESS.test(String(e))) unreachable(cfg, e);
    else log("board:sync-error", { url, error: String(e) });
  }
}

/** Nur für Tests: Zustand des Boards zurücksetzen */
export function resetBoardForTests() { board = null; boardItems.clear(); boardFor = null; status = null; }
