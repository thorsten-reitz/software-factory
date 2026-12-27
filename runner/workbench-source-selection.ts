// Reopen the saved working version on the host. Detached contributors remain
// part of its identity. A pin identifies bytes and never authorises their use.
import { isDeepStrictEqual } from "node:util";
import { validNote } from "../admin/workspace-context-store.ts";
import { uuid, validRevision, validSource } from "../admin/workspace-contribution-store.ts";
import { validDocumentText } from "../admin/workspace-document-store.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { validRef, type SourceRef } from "./security-provenance.ts";
import type { AssistantItem } from "./workbench-routing.ts";

export type SavedSelection = { item: AssistantItem; kind: "saved"; text: string; contributors: SourceRef[] };
export type SelectionRequest = { start: number; end: number; selection: string; instruction: string };

const exact = (value: object, keys: string[]) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function validItem(item: AssistantItem) {
  if (!item || typeof item.project !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(item.project) ||
      !uuid(item.generation) || typeof item.revision !== "string" || !/^[a-f0-9]{64}$/.test(item.revision)) return false;
  if (item.type === "draft")
    return exact(item, ["type", "project", "generation", "owner", "id", "revision"]) &&
      uuid(item.id) && typeof item.owner === "string" && GITHUB_LOGIN.test(item.owner);
  return item.type === "issue" && validSource(item) && validRevision(item.type, item.sourceRevision) &&
    exact(item, ["type", "project", "generation", "repo", "repoId", "number", "sourceId", "sourceRevision", "revision"]);
}

export function selectionPins(item: AssistantItem, saved: SavedSelection, input: SelectionRequest) {
  if (!validItem(item) || !exact(saved, ["item", "kind", "text", "contributors"]) || saved.kind !== "saved" ||
      !isDeepStrictEqual(item, saved.item) || !validDocumentText(saved.text) ||
      !Array.isArray(saved.contributors) || saved.contributors.length > 256 ||
      ![...saved.contributors].every(ref => exact(ref, ["id", "revision", "fingerprint", "recordDigest"]) && validRef(ref)) ||
      new Set(saved.contributors.map(ref => fingerprint([ref.id, ref.revision]))).size !== saved.contributors.length ||
      !exact(input, ["start", "end", "selection", "instruction"]) ||
      !Number.isSafeInteger(input.start) || !Number.isSafeInteger(input.end) || input.start < 0 ||
      input.end <= input.start || input.end > saved.text.length || input.end - input.start > 16000 ||
      saved.text.slice(input.start, input.end) !== input.selection || !input.selection.isWellFormed() ||
      !input.selection.trim() || !validNote(input.instruction) || !input.instruction.trim())
    throw Error("Selection unavailable");

  // The editor counts UTF-16 code units. Keep the exact UTF-8 span, without
  // normalising newlines or Unicode and without returning the rest of the draft.
  const { selection, instruction } = input;
  const start = Buffer.byteLength(saved.text.slice(0, input.start)), end = start + Buffer.byteLength(selection);
  const contributors = structuredClone(saved.contributors);
  const selectionPin = fingerprint(["workbench-selection/v1", item, digest(saved.text), start, end, digest(selection), contributors]);
  const instructionPin = fingerprint(["workbench-instruction/v1", item, digest(instruction)]);
  return { selection, instruction, selectionPin, instructionPin, contributors, start, end };
}
