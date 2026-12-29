// A separate, opt-in rule for routine Workbench disclosure. A FOSS profile,
// repository role or successful route inspection alone cannot activate it.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { validRevision, validSource } from "../admin/workspace-contribution-store.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { appendReceipt, hasReceipt } from "./action-history.ts";
import { owns, registration, sessionKey } from "./agent-limits.ts";
import { validExecution } from "./agent-mandates.ts";
import { currentConfig, type Config } from "./config.ts";
import { deploymentEligibility, withSourceScopes } from "./deployment-eligibility.ts";
import { fossUsage } from "./foss-usage.ts";
import type { ActionFacts, ActionRecord } from "./security-actions.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy, type PolicyScope } from "./security-policy.ts";
import { validRef, type ProvenanceRecord, type SourceRef, type resolveProvenance } from "./security-provenance.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { assistantPlan, type AssistantCatalogue, type AssistantItem } from "./workbench-routing.ts";

export const assistanceRevision = "FOSS-ASSISTANT:1";
// The installed pilot has an additional owner decision for free questions
// and selected text. Never reinterpret a v1 approval as this permission.
export const installedAssistanceRevision = "FOSS-ASSISTANT:2";
const operations = ["model", "source-read", "tool-read"] as const;
const service = "workbench-assistant";
export type FossSession = {
  eligibility?: string; eligibleAction?: "ask" | "edit";
  revision: typeof assistanceRevision | typeof installedAssistanceRevision;
  approval?: string; purpose: "workbench"; service: typeof service;
  actor: string; binding: string; session: string;
  item: Exclude<AssistantItem, { type: "draft" }> & { type: "issue" };
  deployment: "test" | "staging" | "production"; installation: string; registration: string;
  catalogueDigest?: string;
  provider: string; model: string; destination: string; audience: string;
  operations: (typeof operations)[number][]; classifications: ("public" | "synthetic")[];
  sources: SourceRef[]; maxCalls: number; maxBytes: number; expiresAt: number;
};

// All three lookups are private runner dependencies. The independent content
// checker records a binding only after inspecting the actual composed bytes.
// No boolean, approval or evidence supplied with an action replaces it.
export type FossAuthority = {
  eligible?: (revision: string | undefined, sourceRules: string[]) => boolean;
  session: (record: ActionRecord) => FossSession | undefined;
  resolve: () => AssistantItem | undefined;
  grantRevision: (repo: string) => string | undefined;
  catalogue?: AssistantCatalogue;
  screened: (request: string) => string | undefined;
};
export function screeningBinding(session: FossSession, facts: ActionFacts) {
  const { payload, args, ...identity } = facts.record;
  return fingerprint([session, identity, facts.root, facts.argumentRoot, facts.target,
    digest(payload), args && digest(args)]);
}

const token = (s: string) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(s);
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const unique = (list: string[], options: readonly string[]) => Array.isArray(list) && list.length &&
  new Set(list).size === list.length && [...list].every(o => options.includes(o));
const adoption = (session: string, project: string) => fingerprint(["foss-adoption", sessionKey(session), project]);
const revocation = (session: string) => fingerprint(["foss-revocation", sessionKey(session)]);
export const fossSessionRevoked = (cfg: Config, session: string) => hasReceipt(cfg, revocation(session));

function currentScope(cfg: Config, s: FossSession) {
  const { item, actor, binding } = s;
  const root = registration(cfg, sessionKey(s.session));
  const version = s.revision === installedAssistanceRevision
    ? s.deployment !== "test" && typeof s.approval === "string" && /^[a-f0-9]{64}$/.test(s.approval)
    : s.revision === assistanceRevision && s.approval === undefined;
  if (!version || s.purpose !== "workbench" || s.service !== service ||
      (s.eligibility !== undefined && (!/^[a-f0-9]{64}$/.test(s.eligibility) ||
        (s.eligibleAction !== "ask" && s.eligibleAction !== "edit"))) ||
      !root || root.parent || root.owner !== actor || root.repo !== item.repo || root.issue !== item.number ||
      !owns(cfg, root, actor, binding) ||
      item.type !== "issue" || !validSource(item) || !validRevision(item.type, item.sourceRevision) ||
      !/^[a-f0-9]{64}$/.test(item.revision) || projectGenerations(cfg, binding).get(item.project) !== item.generation ||
      !["test", "staging", "production"].includes(s.deployment) ||
      (s.deployment === "test" ? s.catalogueDigest !== undefined : !/^[a-f0-9]{64}$/.test(s.catalogueDigest!)) ||
      ![s.installation, s.registration, s.provider, s.model, s.destination, s.audience].every(token) ||
      !positive(s.maxCalls) || !positive(s.maxBytes) || !positive(s.expiresAt) || s.expiresAt > 8640000000000000 ||
      !unique(s.operations, operations) || !unique(s.classifications, ["public", "synthetic"]) ||
      !Array.isArray(s.sources) || !s.sources.length || s.sources.length > 512 ||
      ![...s.sources].every(validRef) || new Set(s.sources.map(fingerprint)).size !== s.sources.length) return false;
  return true;
}

export function fossReady(policy: ReturnType<typeof resolvePolicy>) {
  return policy.policyReady && policy.projects.length > 0 &&
    policy.projects.every(p => p.mode === "foss" && p.revision === "FOSS:1");
}

// The host authenticates the deciding owner and presents the full immutable
// boundary. Each linked project must adopt the same pin. A stop is permanent
// for the root, even after pruning or a later change to membership.
export function decideFossSession(snapshot: Config, reviewer: string, project: string, s: FossSession,
    choice: "adopt" | "revoke", now = Date.now()) {
  const cfg = currentConfig(snapshot), member = workspacePrincipal(cfg, reviewer);
  const root = registration(cfg, sessionKey(s.session));
  const grant = member?.repositories.find(r => r.repo === root?.repo && r.projects.includes(project) && r.answer);
  if (!root || root.parent || !grant || !member?.memberships.some(m => m.id === project && m.role === "owner") ||
      (choice !== "adopt" && choice !== "revoke") || choice === "adopt" &&
      (!currentScope(cfg, s) || !grant.projects.includes(s.item.project) ||
        now >= s.expiresAt || fossSessionRevoked(cfg, s.session)))
    throw Error("Invalid assistance decision");
  if (choice === "adopt") {
    const { map, revision } = activeWorkspace(cfg);
    const scope = issueScope(map, revision, root.repo, root.issue);
    const data = localPolicy(cfg, { now: () => now })(scope, "review-access");
    if (revision !== s.binding || !(["send", "review-access"] as const).every(action =>
      fossReady(resolvePolicy(scope, action, data, cfg.securityProfiles))))
      throw Error("FOSS assistance requires an active FOSS:1 policy in every project");
  }
  const request = choice === "adopt" ? adoption(s.session, project) : revocation(s.session);
  const descriptor = choice === "adopt" ? fingerprint(s) : request;
  const actor = fingerprint(reviewer.toLowerCase());
  appendReceipt(cfg, {
    at: now, item: fingerprint(policyWorkItem(root.repo, "issue", root.issue)), projects: grant.projects.map(fingerprint),
    kind: choice === "adopt" ? "approved" : "restricted", reason: choice === "adopt" ? "approved" : "revoked",
    operation: "control", actor, reviewer: actor, service: fingerprint(service), session: root.key,
    request, correlation: request, attempt: request, scope: fingerprint([project, member.revision]),
    policy: fingerprint(s.revision), evidence: fingerprint([actor, choice, descriptor]), descriptor,
  }, request, descriptor);
}

function descendant(cfg: Config, s: FossSession, id: string) {
  let row = registration(cfg, sessionKey(id));
  for (let depth = 0; row && depth <= 128; depth++) {
    if (row.owner !== s.actor || row.repo !== s.item.repo || row.issue !== s.item.number) return false;
    if (!row.parent) return row.key === sessionKey(s.session);
    row = registration(cfg, row.parent);
  }
  return false;
}

function routeMatches(cfg: Config, host: FossAuthority, s: FossSession, r: ActionRecord) {
  if (s.deployment === "test") {
    const env = cfg.agentExecution;
    return env && validExecution(env) && env.deployment === "test" && env.target === s.installation &&
      fingerprint(host.resolve() ?? null) === fingerprint(s.item);
  }
  // Pin every advertised receiver, including the local readers. Inspect the
  // same catalogue snapshot whose exact digest the owners reviewed.
  const catalogue = host.catalogue?.();
  if (!catalogue || fingerprint(catalogue) !== s.catalogueDigest ||
      catalogue.routes.model?.destination !== s.destination || catalogue.routes.model.audience !== s.audience) return false;
  const route = r.operation === "model" ? "model" : r.operation === "source-read" ? "source" : "read-issue";
  const plan = assistantPlan({ load: () => cfg, actor: s.actor, project: s.item.project, binding: s.binding,
    catalogue: () => catalogue, resolve: host.resolve }, route).scope;
  return plan && plan.deployment === s.deployment && plan.installation === s.installation &&
    plan.registration === s.registration && plan.operation === r.operation && plan.provider === s.provider &&
    plan.model === s.model && fingerprint(plan.item) === fingerprint(s.item);
}

export function checkAssistance(cfg: Config, host: FossAuthority | undefined, scope: PolicyScope,
    facts: ActionFacts, sources: ReturnType<typeof resolveProvenance>, rows: Map<string, ProvenanceRecord>,
    now: number, denied: Set<string>) {
  const r = facts.record, s = host?.session(r);
  if (!host || !s || facts.phase !== "workbench" || !currentScope(cfg, s) || s.actor !== r.initiator.user ||
      s.service !== r.service || s.binding !== r.binding || s.item.project !== r.project || s.item.repo !== r.repo ||
      s.item.number !== r.issue || s.item.sourceRevision !== r.sourceRevision || !descendant(cfg, s, r.session) ||
      !s.operations.some(op => op === r.operation) || !routeMatches(cfg, host, s, r) ||
      r.operation === "model" && (s.provider !== r.provider || s.model !== r.model ||
        s.destination !== r.destination || s.audience !== r.audience) ||
      r.operation === "tool-read" && (r.tool !== "read-issue" || facts.root.id !== s.item.sourceId || !r.args ||
        !Buffer.from(r.args).equals(Buffer.from(JSON.stringify({ number: s.item.number }))))) {
    denied.add("assistance-scope");
    return;
  }
  const rules = sources.handling.deploymentRules ?? [];
  const eligible = host.eligible ? host.eligible(s.eligibility, rules) :
    !s.eligibility && deploymentEligibility(cfg, withSourceScopes(scope, sources.refs), undefined, now, rules).allowed;
  if (!eligible) {
    denied.add("assistance-scope");
    return;
  }
  const binding = fingerprint(s);
  if (fossSessionRevoked(cfg, s.session)) denied.add("revoked");
  if (!scope.projects.every(p => hasReceipt(cfg, adoption(s.session, p.id), binding))) {
    denied.add("assistance-scope");
    return;
  }
  const allowed = new Set(s.sources.map(fingerprint));
  const { categories, obligations, destinations, audiences } = sources.handling;
  const kind = rows.get(facts.root.recordDigest)?.kind;
  if (sources.status !== "allow" || !categories.length || obligations.length ||
      !categories.every(c => s.classifications.some(approved => approved === c)) ||
      !destinations.includes(s.destination) || !audiences.includes(s.audience) ||
      (r.operation === "model" ? kind !== "prompt" : kind !== "source") ||
      facts.argumentRoot && rows.get(facts.argumentRoot.recordDigest)?.kind !== "source" ||
      !sources.refs.every(ref => {
        const row = rows.get(ref.recordDigest);
        return row && (row.kind === "source" ? allowed.has(fingerprint(ref)) :
          ["excerpt", "prompt", "summary", "model-output", "tool-output"].includes(row.kind));
      })) denied.add("assistance-content");
  const screen = host.screened(r.request);
  if (screen !== screeningBinding(s, facts)) denied.add("verification");
  const usage = fossUsage(cfg, s.session, r.request, r.payload.byteLength + (r.args?.byteLength ?? 0), s, now);
  if (!usage.available) denied.add("budget");
  return { pin: { revision: s.revision, binding }, screen, usage, session: s };
}

export function assistanceView(s: FossSession, label: (id: string) => string) {
  return {
    revision: s.revision, purpose: s.purpose, provider: label(s.provider), model: label(s.model),
    destination: label(s.destination), audience: label(s.audience), operations: [...s.operations],
    classifications: [...s.classifications], sources: s.sources.length, maxCalls: s.maxCalls, maxBytes: s.maxBytes,
    expiresAt: s.expiresAt, exclusions: ["writes", "publication", "restricted", "unclassified"],
  };
}
