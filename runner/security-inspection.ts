// A read-only projection for a scope the host has already authorised in full.
// Never serialise a catalogue, evidence object, assignment path or arbitrary
// host string. The workspace translates the fixed action and check vocabulary.
import { createHmac, randomBytes } from "node:crypto";
import type { SecurityProfiles } from "./config.ts";
import type { Level, Parameters } from "./security-catalogue.ts";
import { safeWording } from "./security-payload.ts";
import { noticeStatus } from "./security-revisions.ts";
import { resolvePolicy, type PolicyAction, type PolicyInputs, type PolicyScope } from "./security-policy.ts";

// A public digest would let a reader test likely short private IDs offline.
// These labels are for comparison within this server process only.
const displayKey = randomBytes(32);
const publicMeasures = new Set([
  "FOSS-PUBLIC", "FOSS-DISCLOSURE", "FOSS-ACCESS", "FOSS-CHANGE", "FOSS-RELEASE",
  "TOM-TRANSFER", "TOM-ACCESS-REVIEW", "TOM-CHANGE", "TOM-RELEASE",
]);
const standardInputs = new Set([
  "sourceRevision", "artefactDigest", "payloadDigest", "destination", "audience",
  "resource", "grantRevision", "changeVerification", "provider", "tool",
]);
const examples = new Set([
  "example-assistant", "example-review-space", "example-public-forum", "review", "build", "publish",
]);
type Origin = { project: string; level: Level };
function origins(rows: Origin[]) {
  const unique = new Map<string, Origin>();
  for (const { project, level } of rows) unique.set(project + "/" + level, { project, level });
  return [...unique.values()];
}

const instant = (n?: number): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15;
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const digest = /^(?:sha256:)?[a-f0-9]{64}$/i;
export type PolicyInspection = ReturnType<typeof inspectPolicy>;

const unavailable = new Set([
  "missing-revision", "ambiguous-revision", "wrong-source", "stale-binding", "invalid-revision",
  "invalid-validity", "invalid-notice", "invalid-profile", "missing-baseline", "incomplete-scope",
  "missing-requirement", "unresolved-binding", "incompatible-sources",
]);
// Distinguish lack of information from a prohibition or a missing record.
// A preview can explain a restriction but cannot claim a successful check.
function summary(result: ReturnType<typeof resolvePolicy>) {
  const { mode, reasons, checks, policyReady, preview, ready, conflicts } = result;
  if (mode === "off") return "off";
  if (reasons.some(r => unavailable.has(r))) return "unavailable";
  if (conflicts.length || reasons.some(r => r.startsWith("excluded-") ||
      ["expired", "withdrawn", "update-required", "conflicting-notices", "not-yet-effective"].includes(r))) return "blocked";
  if (!checks.length) return "unavailable";
  if (preview) return "preview";
  if (!policyReady) return "blocked";
  return ready ? "verified" : "unverified";
}

// Only specifically approved display text may cross this boundary. Every
// project contributing this check must attest the same words for the pin.
// Never fall back to the catalogue's title, procedure or source.
type Result = ReturnType<typeof resolvePolicy>;
function wording(result: Result, check: Result["checks"][number], data: PolicyInputs) {
  if (result.conflicts.some(c => c.reason === "incompatible-measures")) return;
  let agreed: { en: string; de: string } | undefined;
  for (const id of new Set(check.origins.map(o => o.project))) {
    const selected = result.projects.find(p => p.id === id);
    if (selected?.mode !== "managed" || !selected.revision) return;
    const row = data.revisions?.find(r => r.project === id && r.revision === selected.revision);
    if (row?.ismsApproved !== true || selected.reasons.some(reason => !result.preview ||
        !["owner-approval-required", "inactive", "not-yet-effective"].includes(reason))) return;
    const matches = row.display?.filter(d => d.measure.id === check.measure.id && d.measure.revision === check.measure.revision);
    if (matches?.length !== 1) return;
    const { en, de } = matches[0];
    if (!safeWording(en) || !safeWording(de) || (agreed && (en !== agreed.en || de !== agreed.de))) return;
    agreed = { en, de };
  }
  return agreed;
}

export function inspectPolicy(scope: PolicyScope, action: PolicyAction, data: PolicyInputs,
                              host?: SecurityProfiles, preview = false) {
  const result = resolvePolicy(scope, action, data, host, preview);
  const alternative = !preview && action !== "edit-offline" && resolvePolicy(scope, "edit-offline", data, host).ready;
  return inspectResolved(scope, data, result, alternative);
}

// For host callers that have already resolved the same scope and inputs.
// A comparison can project its exact answers without evaluating them again.
export function inspectResolved(scope: PolicyScope, data: PolicyInputs, result: Result, alternative: boolean) {
  const { mode, evaluatedAt, policyRevision, policyReady, ready, reasons, action, preview } = result;
  // Scope private display references to the effective policy. They convey no
  // lookup, browsing or mutation authority.
  const ref = (kind: string, value: string) => kind + "-" + createHmac("sha256", displayKey)
    .update(JSON.stringify([policyRevision, kind, value])).digest("hex").slice(0, 16);
  const input = (key: string) => standardInputs.has(key) ? key : ref("input", key);

  const constraints: Parameters = {};
  const constraintOrigins: Partial<Record<keyof Parameters, Origin[]>> = {};
  for (const key of ["allowedProviders", "allowedTools", "allowedDestinations", "maxApprovalMinutes"] as const) {
    if (result.constraints[key] === undefined) continue;
    if (key === "maxApprovalMinutes") constraints[key] = result.constraints[key];
    else constraints[key] = result.constraints[key]!.map(value => examples.has(value) ? value : ref("ref", value));
    constraintOrigins[key] = origins(result.constraintOrigins[key]);
  }
  const conflicts = result.conflicts.map(({ reason, projects, origins: rows }) =>
    ({ reason, projects, origins: origins(rows) }));

  let next = Infinity;
  const watch = (time?: number) => {
    if (instant(time) && time > evaluatedAt) next = Math.min(time, next);
  };
  const checks = result.checks.map(c => ({
    measure: {
      id: publicMeasures.has(c.measure.id) ? c.measure.id : ref("TOM", c.measure.id),
      revision: c.measure.revision,
    },
    action: c.action, kind: c.kind, responsibleRole: "owner" as const,
    display: wording(result, c, data),
    ...(c.reviewerRole && { reviewerRole: c.reviewerRole }),
    expected: c.kind === "manual-review" ? "approved" as const : "passed" as const,
    inputs: c.inputs.map(input),
    validity: {
      boundTo: c.validity.boundTo.map(input),
      ...(c.validity.maxAgeMinutes !== undefined && { maxAgeMinutes: c.validity.maxAgeMinutes }),
    },
    origins: origins(c.origins), verified: c.verified, unverified: c.unverified,
    records: c.records.filter(r => instant(r.at)).map(({ project, at, expiresAt }) => {
      watch(expiresAt);
      return { project, at, ...(instant(expiresAt) && { expiresAt }) };
    }),
  }));

  const notices: ReturnType<typeof noticeStatus>["notices"] = [];
  const projects = result.projects.map(({ id, mode, revision, reasons }) => {
    const row = mode === "managed" && revision !== null
      ? data.revisions?.find(r => r.project === id && r.revision === revision) : undefined;
    if (mode === "managed") {
      for (const n of noticeStatus(scope, action, data, id, revision).notices) {
        if (instant(n.effectiveAt)) notices.push(n);
      }
      if (instant(row?.withdrawnAt)) notices.push({ project: id, type: "withdraw", effectiveAt: row.withdrawnAt });
      if (!preview && action !== "edit-offline") {
        for (const n of noticeStatus(scope, "edit-offline", data, id, revision).notices) watch(n.effectiveAt);
      }
    }
    watch(row?.effectiveAt);
    watch(row?.expiresAt);
    return {
      id, mode, reasons,
      current: !preview && revision !== null && !reasons.length,
      ...(row?.automatic === true && row.ismsApproved === true && { automatic: true }),
      revision: !revision || mode === "foss" || sha.test(revision) ? revision : ref("revision", revision),
      ...(instant(row?.effectiveAt) && { effectiveAt: row.effectiveAt }),
      ...(instant(row?.expiresAt) && { expiresAt: row.expiresAt }),
    };
  });
  notices.sort((a, b) => a.effectiveAt - b.effectiveAt);
  for (const n of notices) watch(n.effectiveAt);

  // Only show exact digest/commit inputs actually bound to these checks.
  const bindings: Partial<Record<"sourceRevision" | "artefactDigest" | "payloadDigest", string>> = {};
  for (const key of ["sourceRevision", "artefactDigest", "payloadDigest"] as const) {
    const value = data.inputs?.[key];
    if (typeof value === "string" && (key === "sourceRevision" ? sha : digest).test(value) &&
        checks.some(c => c.validity.boundTo.includes(key))) bindings[key] = value;
  }
  // An alternative needs its own policy decision, including action-specific
  // notices. A preview never conveys permission to proceed.
  const offline = !preview && action !== "edit-offline" && alternative;
  const sharedHold = projects.length > 1 && (reasons.includes("shared-approval-required") || projects.some(p => p.mode === "managed" && p.reasons.length) ||
    conflicts.some(c => c.reason.startsWith("incompatible-")));
  return {
    status: summary(result), sharedHold, mode, preview, action, evaluatedAt, policyRevision, policyReady, ready, reasons, projects, checks,
    constraints, constraintOrigins, conflicts, bindings, notices, offline,
    ...(Number.isFinite(next) && { refreshAt: next }),
  };
}
