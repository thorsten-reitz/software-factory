// Offline security catalogue v1. This module accepts policy descriptions.
// No grants, evidence or live action decisions are produced here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CatalogueError, checkShape } from "./security-catalogue/shape.ts";

export { CatalogueError };
const schema = JSON.parse(readFileSync(new URL("./security-catalogue/v1.schema.json", import.meta.url), "utf8"));

export type Pin = { id: string; revision: number };
export type Level = "organisation" | "offering" | "project" | "work-item";
export const choiceSets = ["allowedProviders", "allowedModels", "allowedTools", "allowedDestinations"] as const;
export type Parameters = Partial<Record<typeof choiceSets[number], string[]>> & { maxApprovalMinutes?: number };
type Rule =
  | { type: "manual-review"; procedure: string; reviewerRole: "owner"; parameters?: Parameters }
  | { type: "machine-check"; check: string; parameters?: Parameters };
export type Measure = Pin & {
  ownerRef: string; purpose: string; source: Pin;
  applicability: { type: "general" | "customer-specific"; levels: Level[] };
  riskRefs: string[]; soaRefs?: string[]; exceptionsPermitted: boolean;
  action: "send" | "review-access" | "verify-change" | "release";
  inputs: string[]; rule: Rule; expectedResult: string;
  verification: {
    method: string; evidenceSource: string;
    validity: { boundTo: string[]; maxAgeMinutes?: number };
  };
  enforcementPoint: string;
};
export type Catalogue = {
  format: "security-catalogue/v1";
  usage: "example-only" | "proposal";
  measures: Measure[];
  profile: Pin & { name: string; description: string; measures: Pin[] };
};

type RevisionContext = { format: Catalogue["format"] | "security-composition/v1"; usage: Catalogue["usage"] };

// For these closed records (strings, booleans and bounded integers), sorting
// object keys recursively is sufficient. List order is part of a revision.
export function canonicalJSON(input: unknown) {
  return JSON.stringify(input, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
}

function digest(doc: RevisionContext, kind: "measure" | "profile", record: Pin) {
  const canonical = canonicalJSON([doc.format, doc.usage, kind, record]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function validateBindings(m: Measure, path: string) {
  const bound = m.verification.validity.boundTo;
  for (const [i, key] of bound.entries()) {
    if (!m.inputs.includes(key))
      throw new CatalogueError(path + ".verification.validity.boundTo[" + i + "]", "not a declared input");
  }
  const requireBinding = (name: string) => {
    if (!bound.includes(name))
      throw new CatalogueError(path + ".verification.validity.boundTo", "must bind " + name);
  };
  if (m.action === "verify-change") requireBinding("sourceRevision");
  if (m.action === "release") requireBinding("artefactDigest");
  if (m.action !== "send" && m.rule.parameters !== undefined)
    throw new CatalogueError(path + ".rule.parameters", "only available for sending content");
}

// A trusted importer supplies lookups from its existing revision history.
// An absent entry means the revision is new. A failed lookup is not absence.
export type RevisionLookup = (kind: "measure" | "profile", id: string, revision: number) => string | undefined;

export function checkRevision(
  catalogue: RevisionContext, kind: "measure" | "profile", record: Pin, at: string, lookup?: RevisionLookup,
) {
  const current = digest(catalogue, kind, record);
  let known: string | undefined;
  try { known = lookup?.(kind, record.id, record.revision); }
  catch { throw new CatalogueError(at + ".revision", "revision history unavailable"); }
  if (known !== undefined && known !== current)
    throw new CatalogueError(at + ".revision", "known " + kind + " revision changed");
  return current;
}

export function validateCatalogue(raw: unknown, lookup?: RevisionLookup) {
  const path = "bundle";
  checkShape(schema, raw, path);
  // Keep resolved references and digests independent of later draft edits.
  const catalogue = structuredClone(raw) as Catalogue;
  const byId = new Map<string, Measure>();
  const measures = catalogue.measures.map((m, i) => {
    const at = path + ".measures[" + i + "]";
    const prior = byId.get(m.id);
    if (prior) throw new CatalogueError(at + ".id", prior.revision === m.revision
      ? "duplicate measure revision" : "conflicting measure revisions");
    validateBindings(m, at);
    byId.set(m.id, m);
    return checkRevision(catalogue, "measure", m, at, lookup);
  });
  const seen = new Set<string>();
  const resolved = catalogue.profile.measures.map((pin, i) => {
    const at = path + ".profile.measures[" + i + "]";
    const target = byId.get(pin.id);
    if (!target) throw new CatalogueError(at + ".id", "measure missing from this catalogue");
    if (target.revision !== pin.revision) throw new CatalogueError(at + ".revision", "pinned revision unavailable");
    if (seen.has(pin.id)) throw new CatalogueError(at + ".id", "duplicate measure reference");
    seen.add(pin.id);
    return target;
  });
  const profile = checkRevision(catalogue, "profile", catalogue.profile, path + ".profile", lookup);
  return { catalogue, resolved, digests: { profile, measures } };
}

// JSON.parse can silently collapse duplicate names and round a fractional
// number to an integer. Check the original tokens after syntax validation.
// Whole string tokens keep braces, digits and escaped quotes in text inert.
function checkTokens(text: string, path: string) {
  const stack: Set<string>[] = [];
  for (const token of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*(:)?|(-?\d[\d.eE+-]*)/g)) {
    if (token[0] === "{") stack.push(new Set());
    else if (token[0] === "}") stack.pop();
    else if (token[2]) {
      const names = stack.at(-1)!;
      const name = JSON.parse(token[1]);
      if (names.has(name)) throw new CatalogueError(path, "duplicate JSON field");
      names.add(name);
    } else if (token[3] && Number.isInteger(Number(token[3]))) {
      const [mantissa, exponent = "0"] = token[3].split(/[eE]/);
      const [whole, fraction = ""] = mantissa.split(".");
      const places = fraction.length - Number(exponent);
      if (places > 0 && /[1-9]/.test((whole + fraction).slice(-places)))
        throw new CatalogueError(path, "inexact integer in JSON");
    }
  }
}

export function parseCatalogueJSON(bytes: Uint8Array, path = "bundle"): unknown {
  let text: string, raw: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    raw = JSON.parse(text);
  } catch {
    throw new CatalogueError(path, "invalid UTF-8 or JSON");
  }
  checkTokens(text, path);
  return raw;
}

function readInput(file: string) {
  let bytes: Buffer;
  try { bytes = readFileSync(file); }
  catch { throw new CatalogueError("bundle", "cannot read file"); }
  return parseCatalogueJSON(bytes);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0].startsWith("-")) {
    console.error("Usage: node runner/security-catalogue.ts <bundle.json>");
    process.exitCode = 2;
  } else {
    try {
      const { resolved } = validateCatalogue(readInput(args[0]));
      // The summary never includes names, input paths, policy text or revision history.
      console.log(JSON.stringify({ valid: true, resolved: resolved.length }));
    } catch (error) {
      console.error(error instanceof CatalogueError ? error.message : "bundle: validation failed");
      process.exitCode = 1;
    }
  }
}
