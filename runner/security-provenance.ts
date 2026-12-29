// Private host metadata only. Capture the complete set of contributors when
// preparing bytes, independently of the mutable list of visible attachments.
// A work-item grant cannot substitute for current access to each contributor.
import { isUtf8 } from "node:buffer";
import type { PolicyFacts } from "../admin/workspace-map.ts";
import { REPO_NAME } from "./config.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import { eligibleFor } from "./sessions.ts";

export type DataClass = PolicyFacts["data"];
// A private draft is bound to its owner, project lifetime and saved version
// by the host. It has no remote repository or synthetic issue number.
export type SourceScope = { projects: string[] } & (
  { repo: string; issue: number; draft?: never } | { draft: string; repo?: never; issue?: never }
);
export type Handling = {
  // Host-assigned deployment restrictions survive every transformation,
  // including a reviewed redaction. Never project these identifiers.
  deploymentRules?: string[];
  categories: DataClass[]; // empty means unclassified, never public
  obligations: string[];
  audiences: string[];
  destinations: string[];
};
const kinds = [
  "source", "excerpt", "prompt", "summary", "model-output", "tool-output", "attachment",
  "note", "copy", "branch", "session", "export", "redaction",
] as const;
export type SourceKind = typeof kinds[number];
export type SourceRef = { id: string; revision: string; fingerprint: string; recordDigest: string };
type Artifact = Parameters<typeof eligibleFor>[1];
type Selection = { start: number; end: number }; // UTF-8 bytes, [start, end)
type Metadata = {
  id: string; revision: string; scope: SourceScope; authority: string; handling: Handling; artifact?: Artifact;
};
export type ProvenanceRecord = Metadata & {
  format: "factory-source/v1"; kind: SourceKind; fingerprint: string;
  inputs: SourceRef[]; selection?: Selection;
};
export type CurrentSource = {
  access: boolean; authority: string; revision: string; fingerprint: string; handling: Handling;
  /** A stricter handling flag can only add obligations or remove options. */
  flags?: Partial<Handling>;
};
export type ProvenanceReason = "source-access" | "source-changed" | "source-review" | "source-unavailable"
  | "source-session" | "source-audience" | "source-destination";
export type ProvenanceView = {
  status: "allow" | "review" | "deny"; reasons: ProvenanceReason[]; categories: DataClass[];
  sources: { kind: SourceKind; categories: DataClass[] }[]; unresolved: boolean;
};
export type ProvenanceRequest = {
  scope: SourceScope; refs: SourceRef[];
  /** Immutable host registry, including detached and superseded versions. */
  lookup: (ref: SourceRef) => ProvenanceRecord | undefined;
  /** Live check for the actual principal and acting service, on every use. */
  current: (record: ProvenanceRecord) => CurrentSource | undefined;
  target?: Parameters<typeof eligibleFor>[0]; audience?: string; destination?: string;
  /** Trusted verifier only. The review service rechecks policy, independent reviewers and expiry.
   * Never accept a review from an imported record or an action request. */
  review?: (input: { purpose: "classify" | "redaction"; binding: string; scope: SourceScope; ref: SourceRef })
    => { binding: string; handling: Handling; grant?: string; expiresAt?: number } | undefined;
};

const classes = ["public", "synthetic", "internal", "customer", "sensitive"];
const sessionKinds: Artifact[] = ["task", "summary", "decisions", "verification", "scenarios", "native", "handover", "prompt", "log"];
const token = (value: string) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
const hash = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fields = (value: object, names: string[]) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every(key => names.includes(key));
const list = (values: string[]) => Array.isArray(values) && values.length <= 256 && [...values].every(token)
  && new Set(values).size === values.length;
const validScope = (s: SourceScope) => s && list(s.projects) && s.projects.length > 0 &&
  (s.draft !== undefined ? fields(s, ["draft", "projects"]) && hash(s.draft) :
    fields(s, ["repo", "issue", "projects"]) && typeof s.repo === "string" && REPO_NAME.test(s.repo) &&
      Number.isSafeInteger(s.issue) && s.issue > 0);
export const validRef = (r: SourceRef) => fields(r, ["id", "revision", "fingerprint", "recordDigest"])
  && token(r.id) && token(r.revision) && hash(r.fingerprint) && hash(r.recordDigest);
export const validHandling = (h: Handling) => fields(h, ["categories", "obligations", "destinations", "audiences", "deploymentRules"])
  && (h.deploymentRules === undefined || list(h.deploymentRules))
  && list(h.categories) && h.categories.every(c => classes.includes(c))
  && list(h.obligations) && list(h.destinations) && list(h.audiences);
const validSelection = (s?: Selection) => s && fields(s, ["start", "end"])
  && Number.isSafeInteger(s.start) && Number.isSafeInteger(s.end) && s.start >= 0 && s.end > s.start;
function validRecord(r: ProvenanceRecord) {
  return r.format === "factory-source/v1" && token(r.id) && token(r.revision) && token(r.authority)
    && hash(r.fingerprint) && validScope(r.scope) && validHandling(r.handling) && kinds.includes(r.kind)
    && (r.artifact === undefined || sessionKinds.includes(r.artifact))
    && Array.isArray(r.inputs) && r.inputs.length <= 256 && [...r.inputs].every(validRef)
    && (r.kind === "source" ? r.inputs.length === 0 : r.inputs.length > 0)
    && (r.kind === "excerpt" ? r.inputs.length === 1 && validSelection(r.selection) : r.selection === undefined)
    && fields(r, [
      "format", "kind", "id", "revision", "authority", "scope", "fingerprint", "inputs", "selection", "artifact", "handling",
    ]);
}

export function sourceRef(record: ProvenanceRecord): SourceRef {
  const { id, revision, fingerprint } = record;
  return { id, revision, fingerprint, recordDigest: digest(canonicalJSON(record)) };
}

type Source = Metadata & { content: string };
type Derivative = Source & { inputs: SourceRef[] } & (
  { kind: "excerpt"; selection: Selection; parentContent: string } | { kind: Exclude<SourceKind, "excerpt" | "source"> }
);

function capture(input: Source, kind: SourceKind, inputs: SourceRef[], selection?: Selection) {
  const { id, revision, authority, scope, handling, content, artifact } = input;
  if (typeof content !== "string" || !content.isWellFormed()) throw new Error("Invalid source content");
  const record: ProvenanceRecord = {
    format: "factory-source/v1", id, revision, kind, authority, scope, handling, fingerprint: digest(content), inputs,
    ...(artifact !== undefined && { artifact }), ...(selection && { selection }),
  };
  if (!validRecord(record)) throw new Error("Invalid provenance record");
  // Never persist text or retain aliases to mutable documents, attachments or flags.
  return structuredClone(record);
}

export function sourceRecord(input: Source) {
  return capture(input, "source", []);
}

export function derivativeRecord(input: Derivative) {
  if (input.kind === "excerpt") {
    const { selection, parentContent, content, inputs } = input;
    if (!validSelection(selection) || typeof parentContent !== "string" || !parentContent.isWellFormed()
        || digest(parentContent) !== inputs[0]?.fingerprint) throw new Error("Invalid excerpt parent");
    const bytes = Buffer.from(parentContent);
    const selected = bytes.subarray(selection.start, selection.end);
    if (selection.end > bytes.length || !isUtf8(selected) || selected.toString() !== content)
      throw new Error("Invalid excerpt selection");
    return capture(input, input.kind, inputs, selection);
  }
  return capture(input, input.kind, input.inputs);
}

const union = <T extends string>(a: T[], b: T[]) => [...new Set([...a, ...b])].sort();
const intersect = (a: string[], b: string[]) => a.filter(x => b.includes(x)).sort();
function combine(a: Handling, b: Handling): Handling {
  const rules = union(a.deploymentRules ?? [], b.deploymentRules ?? []);
  return {
    ...(rules.length && { deploymentRules: rules }),
    categories: union(a.categories, b.categories), obligations: union(a.obligations, b.obligations),
    audiences: intersect(a.audiences, b.audiences), destinations: intersect(a.destinations, b.destinations),
  };
}

// Only view may cross into a workspace response. The host additionally gets
// all transitive pins and private constraints for the exact action descriptor.
export function resolveProvenance(request: ProvenanceRequest) {
  const { scope, refs, lookup, current, target, audience, destination, review } = request;
  const reasons = new Set<ProvenanceReason>();
  const pins = new Map<string, SourceRef>();
  const sources: ProvenanceView["sources"] = [];
  type Contribution = { handling: Handling; artifacts: Artifact[]; binding: string };
  const completed = new Map<string, Contribution>();
  const visiting = new Set<string>();
  let unresolved = false;

  function hold(reason: ProvenanceReason = "source-review"): undefined {
    unresolved = true;
    reasons.add(reason);
    return undefined;
  }

  function visit(ref: SourceRef): Contribution | undefined {
    if (!validRef(ref)) return hold();
    const key = canonicalJSON([ref.id, ref.revision]);
    if (visiting.has(key)) return hold();
    const previous = pins.get(key);
    if (previous) {
      if (previous.recordDigest !== ref.recordDigest || previous.fingerprint !== ref.fingerprint) return hold();
      return completed.get(key);
    }
    if (pins.size >= 512 || visiting.size >= 64) return hold();
    pins.set(key, { id: ref.id, revision: ref.revision, fingerprint: ref.fingerprint, recordDigest: ref.recordDigest });
    const row = lookup(ref);
    if (!row || !validRecord(row)) return hold();
    if (row.id !== ref.id || row.revision !== ref.revision || row.fingerprint !== ref.fingerprint ||
        sourceRef(row).recordDigest !== ref.recordDigest) return hold("source-changed");
    if (row.scope.draft !== scope.draft || row.scope.repo !== scope.repo || row.scope.issue !== scope.issue ||
        row.scope.projects.length !== scope.projects.length || row.scope.projects.some(id => !scope.projects.includes(id)))
      return hold("source-access");
    const live = current(row);
    if (!live) return hold("source-unavailable");
    if (live.access !== true) return hold("source-access");
    if (live.authority !== row.authority || live.revision !== row.revision || live.fingerprint !== row.fingerprint)
      return hold("source-changed");
    if (!validHandling(live.handling)) return hold();
    let own = combine(row.handling, live.handling);
    if (live.flags !== undefined) {
      const flagged = { ...own, ...live.flags };
      if (!live.flags || !validHandling(flagged)) return hold();
      // A user flag cannot supply a public or synthetic classification.
      flagged.categories = flagged.categories.filter(c => c !== "public" && c !== "synthetic");
      own = combine(own, flagged);
    }

    // Each edge is a protected revision pin. A repeated input is checked once
    // per call, never memoised across calls or across principals.
    visiting.add(key);
    const parents = row.inputs.map(visit).filter(parent => parent !== undefined);
    visiting.delete(key);
    if (parents.length !== row.inputs.length) return undefined;
    const ancestors = parents.flatMap(parent => parent.artifacts);
    const artifacts = union(ancestors, row.artifact === undefined ? [] : [row.artifact]);
    if (artifacts.some(artifact => !target || !eligibleFor(target, artifact)) ||
        (artifacts.includes("scenarios") && (row.kind === "summary" || row.kind === "export")))
      reasons.add("source-session");

    // Bind each contributor before intersection. Otherwise a new restriction
    // on a parent could be masked by an already empty intersection.
    const context = { ref, own, inputs: parents.map(parent => parent.binding) };
    let handling = parents.reduce((result, parent) => combine(result, parent.handling), own);
    const unknown = !row.handling.categories.length || !live.handling.categories.length;
    if (unknown || row.kind === "redaction") {
      const purpose = unknown ? "classify" : "redaction";
      const binding = digest(canonicalJSON({ purpose, context }));
      const decision = review?.({ purpose, binding, scope, ref });
      if (decision && decision.binding === binding && validHandling(decision.handling) && decision.handling.categories.length) {
        // Classification only adds restrictions. A separately reviewed new
        // redaction may replace its inherited limits, never its own, and it
        // cannot override revoked access or the phase rules on the ancestry.
        const basis = unknown ? handling : { ...own, deploymentRules: handling.deploymentRules };
        handling = combine(basis, decision.handling);
        own = combine(own, decision.handling);
      } else if (unknown) {
        hold();
      }
    }

    const result = { handling, artifacts, binding: digest(canonicalJSON({ context, handling })) };
    completed.set(key, result);
    sources.push({ kind: row.kind, categories: own.categories });
    return result;
  }

  let effective: Handling | undefined;
  try {
    if (!validScope(scope) || !Array.isArray(refs) || !refs.length || refs.length > 256) hold();
    else for (const ref of refs) {
      const result = visit(ref);
      if (result) effective = effective ? combine(effective, result.handling) : result.handling;
    }
  } catch {
    // Lookup failures may contain private paths, text, IDs or credentials.
    hold("source-unavailable");
  }
  if (effective && (target === "export" || audience !== undefined || destination !== undefined)) {
    if (!effective.audiences.length || (audience !== undefined && !effective.audiences.includes(audience)))
      reasons.add("source-audience");
    if (!effective.destinations.length || (destination !== undefined && !effective.destinations.includes(destination)))
      reasons.add("source-destination");
  }
  const codes = [...reasons].sort();
  const status: ProvenanceView["status"] = codes.some(reason => reason !== "source-review") ? "deny"
    : unresolved ? "review" : "allow";
  const handling = effective ?? { categories: [], obligations: [], audiences: [], destinations: [] };
  const view: ProvenanceView = { status, reasons: codes, categories: handling.categories, sources, unresolved };
  return { status, reasons: codes, handling, refs: [...pins.values()], view };
}
