// Each actor submits independently. This format never enters the
// operator action directory or its dispatcher.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";
import type { Clarification } from "./clarification.ts";
import { answerChoice, cleanText, MAX_TEXT } from "./actions.ts";
import { boardMarker, factoryLoginFor, REQUEST_ID } from "./issues.ts";
import { readRunnerState } from "./control.ts";
import { OPTION_LETTERS } from "./report.ts";
import { textLang } from "./strings.ts";

export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const sign = (key: string, purpose: string, value: unknown) =>
  createHmac("sha256", key).update(JSON.stringify(["workspace/answer/v1", purpose, value])).digest("hex");
export function authentic(key: string, purpose: string, value: unknown, proof: unknown) {
  return typeof proof === "string" && /^[0-9a-f]{64}$/.test(proof) &&
    timingSafeEqual(Buffer.from(sign(key, purpose, value)), Buffer.from(proof));
}

export function answerTarget(cfg: Config, actor: { login: string; revision: string }, project: string, repo: string,
                             issue: number, question: Clarification) {
  const details = question.details;
  if (!details) return null;
  const { sourceId, sourceRevision, text, comment } = question;
  const { repoId, visibility, options, recommend, fingerprint } = details;
  const publisher = factoryLoginFor(cfg, repo, readRunnerState(cfg).login ?? "");
  const snapshot = digest(JSON.stringify([cfg.label, publisher, textLang(cfg.language), sourceRevision,
    fingerprint, text, options, recommend]));
  return {
    surface: "workspace" as const, action: "answer" as const, login: actor.login, revision: actor.revision,
    project, repo, issue, sourceId, repoId, visibility, comment, snapshot,
  };
}
export type AnswerTarget = NonNullable<ReturnType<typeof answerTarget>>;

export function buildAnswer(cfg: Config, target: AnswerTarget, options: string[], id: string, option: string, text: string) {
  const raw = text.replace(/\r\n?/g, "\n").trim();
  if (raw.length > MAX_TEXT) return { error: "length" } as const;
  const index = OPTION_LETTERS.findIndex(letter => letter === option);
  if (option && (index < 0 || !options[index])) return { error: "option" } as const;
  const note = cleanText(raw);
  if (!option && !note) return { error: "blank" } as const;
  const content = option ? answerChoice(option, options[index], note) : note;
  const by = textLang(cfg.language) === "de"
    ? "_Im Arbeitsbereich gesendet von `" + target.login + "`._"
    : "_Sent from the workspace by `" + target.login + "`._";
  const body = boardMarker(target.login, id) + "\n" + content + "\n\n" + by;
  return { body, request: { ...target, id, option, text: note, bodyHash: digest(body) } };
}

export type Answer = NonNullable<ReturnType<typeof buildAnswer>["request"]>;
type Decision = { at: string; status: "requested" | "refused" | "unknown" | "posted"; reason: string };
export type RecordEntry = Omit<Answer, "text" | "option"> & {
  text?: string; option?: string; decisions: Decision[]; url?: string;
};
export const decision = (status: Decision["status"], reason: string): Decision =>
  ({ at: new Date().toISOString(), status, reason });

// Separate submissions by actor across project views and reloaded bookmarks.
// Only the runner coordinates publication, with one durable claim per question.
const questionKey = (a: AnswerTarget) => digest(JSON.stringify([a.repoId, a.sourceId, a.comment.split("#").pop()]));
export const slotFor = (a: AnswerTarget) => digest(JSON.stringify([questionKey(a), a.login.toLowerCase()]));
export const claimFile = (cfg: Config, a: AnswerTarget) => join(cfg.dataDir, "workspace-answers", "claims", questionKey(a) + ".json");
export const pendingDir = (cfg: Config) => join(cfg.dataDir, "workspace-answers", "pending");
export const pendingFile = (cfg: Config, slot: string) => join(pendingDir(cfg), slot + ".json");
export const recordFile = (cfg: Config, id: string) => join(cfg.dataDir, "workspace-answers", "records", id + ".json");

export function entryAt(file: string, key: string): RecordEntry | null {
  let raw: string;
  try { raw = readFileSync(file, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  const { entry, seal } = JSON.parse(raw);
  if (!authentic(key, "record", entry, seal) || entry.surface !== "workspace" || entry.action !== "answer" ||
      !REQUEST_ID.test(entry.id)) throw new Error("Invalid workspace record");
  return entry;
}

// Publish only complete private files. Exclusive creation is atomic even when
// two service processes race. Never use a browser-supplied path component.
export function saveEntry(file: string, key: string, entry: RecordEntry, exclusive = false) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify({ entry, seal: sign(key, "record", entry) }),
      { flag: "wx", mode: 0o600, flush: true });
    if (!exclusive) renameSync(tmp, file);
    else {
      try { linkSync(tmp, file); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return false; throw e; }
    }
    return true;
  } finally { rmSync(tmp, { force: true }); }
}

export function reserve(cfg: Config, key: string, request: Answer) {
  const file = pendingFile(cfg, slotFor(request));
  const prior = entryAt(recordFile(cfg, request.id), key);
  if (prior) return prior;
  const entry = { ...request, decisions: [decision("requested", "confirmed")] };
  if (saveEntry(file, key, entry, true)) return entry;
  return entryAt(file, key);
}
