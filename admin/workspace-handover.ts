// Read-only boundary for #134 and #137. All lookups belong to the host.
// An incoming handover is a claim. Only independently verified history can
// establish the result, which still needs a current GitHub identity check.
import type { HistoryView } from "../runner/action-history.ts";
import { REPO_NAME } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { resolveProvenance, type ProvenanceRequest, type SourceRef } from "../runner/security-provenance.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import { uuid, validSource } from "./workspace-contribution-store.ts";

export type HandoverScope = { login: string; project: string; generation: string; repo: string; projects: string[] };
export type SpecificationRef = {
  format: "factory-spec/v1"; project: string; generation: string; repo: string; repoId: string;
  work: number; source: SourceRef; commit: string; path: string; title: string;
};
type Issue = { repo: string; repoId: string; type: "issue"; number: number; sourceId: string };
export type Handover = {
  format: "factory-handover/v1"; pin: string; request: string;
  status: "pending" | "cancelled" | "failed" | "unresolved" | "confirmed"; issue?: Issue;
};
export type Specification = {
  pin: string; repo: string; repoId: string; revision: string; title: string; issue?: Issue;
};
export type HandoverProvider = {
  // Bounded picker or exact archived versions, including superseded work.
  list(scope: HandoverScope, pins?: string[]): SpecificationRef[];
  provenance(scope: HandoverScope): Pick<ProvenanceRequest, "current" | "lookup">;
  // The producer reconciles by request globally. Include conflicting claims
  // on a request even when they point at a different specification pin.
  records(scope: HandoverScope, pin: string): Handover[];
  // Independently authorize the decision for this reader. Never take receipt
  // data or an access decision from an incoming record.
  history(scope: HandoverScope, item: string): HistoryView | undefined;
};

const hash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const node = (s: unknown) => typeof s === "string" && /^[^\s\x00-\x1f\x7f]{1,256}$/.test(s);
const fields = (value: object, allowed: string[]) => value && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).every(k => allowed.includes(k));

// A work item exists before any destination issue. Its key is in the
// specification namespace. Neither the display title nor a grant is identity.
export function specificationPin(ref: SpecificationRef) {
  const { format, project, generation, repo, repoId, work, source, commit, path } = ref;
  return fingerprint([format, project, generation, repo.toLowerCase(), repoId, work, source, commit, path]);
}
const workKey = (ref: SpecificationRef) => fingerprint(policyWorkItem(ref.repo, "specification", ref.work));

// The producer can record these fields in an observed #183 receipt. The
// descriptor binds the reviewed inputs and request, the result binds the
// observed typed object. No source text or delivery data enters the receipt.
export function handoverBinding(ref: SpecificationRef, record: Handover, projects: string[]) {
  const item = workKey(ref);
  const target = fingerprint([ref.repo.toLowerCase(), ref.repoId]);
  const scope = fingerprint([ref.project, ref.generation, item, target]);
  const descriptor = fingerprint([record.format, specificationPin(ref), record.request]);
  return {
    item, projects: projects.map(fingerprint).sort(), scope, request: record.request, descriptor,
    source: fingerprint([fingerprint(ref.source)]), target, result: fingerprint([descriptor, record.issue]),
  };
}

function confirmed(provider: HandoverProvider, scope: HandoverScope, ref: SpecificationRef, pin: string) {
  const records = provider.records(scope, pin);
  const results = records.filter(r => r.status === "confirmed");
  if (!results.length) return;
  const first = results[0], issue = first.issue;
  if (!issue || !fields(issue, ["repo", "repoId", "type", "number", "sourceId"]) ||
      issue.repo !== ref.repo || issue.repoId !== ref.repoId || issue.type !== "issue" || !validSource(issue)) return;
  // Duplicate responses are harmless. A contradictory result, reused request
  // or terminal failure cannot be resolved by choosing the newest response.
  for (const r of records) {
    if (!fields(r, ["format", "pin", "request", "status", "issue"]) ||
        r.format !== "factory-handover/v1" || r.pin !== pin || !hash(r.request)) return;
    if (r.status === "confirmed") {
      if (!r.issue || r.request !== first.request || fingerprint(r.issue) !== fingerprint(issue)) return;
    } else if (r.request === first.request && r.status !== "pending" && r.status !== "unresolved") return;
  }
  const binding = handoverBinding(ref, first, scope.projects);
  const history = provider.history(scope, binding.item);
  if (!history || !["verified", "pruned"].includes(history.status) ||
      (history.expiresAt !== undefined && history.expiresAt <= Date.now())) return;
  const rows = history.rows.filter(r => r.request === binding.request);
  let observed = false;
  for (const r of rows) {
    if (!hash(r.evidence) || !hash(r.policy) || r.operation !== "handover" || r.item !== binding.item || r.scope !== binding.scope ||
        r.descriptor !== binding.descriptor || r.source !== binding.source || r.target !== binding.target ||
        r.projects.length !== binding.projects.length || [...r.projects].sort().some((p, i) => p !== binding.projects[i])) return;
    if (r.kind === "observed" || r.kind === "reconciled") {
      if (r.reason !== "observed" || r.result !== binding.result) return;
      observed = true;
    } else if (!["pending", "allowed", "approved", "review", "dispatch", "unknown"].includes(r.kind)) return;
  }
  if (observed) return { ...issue };
}

export function specifications(provider: HandoverProvider, scope: HandoverScope, pins?: string[],
                               includeHandover = true): Specification[] {
  if (!scope.projects.includes(scope.project) || !uuid(scope.generation) ||
      !REPO_NAME.test(scope.repo) || pins?.length === 0) return [];
  const requested = pins && new Set(pins);
  const rows = new Map<string, Specification>();
  for (const ref of provider.list(scope, pins)) {
    if (!fields(ref, ["format", "project", "generation", "repo", "repoId", "work", "source", "commit", "path", "title"]) ||
        ref.format !== "factory-spec/v1" || ref.project !== scope.project || ref.generation !== scope.generation ||
        ref.repo !== scope.repo || !node(ref.repoId) || !Number.isSafeInteger(ref.work) || ref.work <= 0 ||
        typeof ref.commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref.commit) ||
        typeof ref.path !== "string" || !/^features\/[a-zA-Z0-9][a-zA-Z0-9._-]*\/spec\.md$/.test(ref.path) ||
        typeof ref.title !== "string") continue;
    const pin = specificationPin(ref);
    if ((requested && !requested.has(pin)) || rows.has(pin)) continue;
    const { current, lookup } = provider.provenance(scope);
    const access = resolveProvenance({
      current, lookup, scope: { repo: scope.repo, issue: ref.work, projects: scope.projects },
      refs: [ref.source], audience: "workspace", destination: "delivery",
    });
    if (access.status !== "allow") continue;
    const row: Specification = {
      pin, repo: ref.repo, repoId: ref.repoId, revision: ref.source.revision, title: ref.title,
    };
    if (includeHandover) {
      try {
        const issue = confirmed(provider, scope, ref, pin);
        if (issue) row.issue = issue;
      } catch { /* A missing proof leaves the permitted specification usable. */ }
    }
    rows.set(pin, row);
    if (!requested && rows.size === 25) break;
  }
  return [...rows.values()];
}
