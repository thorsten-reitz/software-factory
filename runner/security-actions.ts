// The only untrusted input to inspection is a locator. The runner reconstructs
// the request, capability, bytes, policy, evidence and acting identity locally.
// An inspection is neither a dispatch ticket nor a reservation.
import { expireReviews, requestReview, reviewDesk, reviewGrant, type ReviewAuthority, type Plan } from "./action-reviews.ts";
import { prepareReview } from "./action-review-scope.ts";
import { reviewStore } from "./action-review-store.ts";
import { randomUUID } from "node:crypto";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { permittedRepositories } from "../admin/workspace-map.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { currentConfig, type Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { deploymentEligibility, withSourceScopes } from "./deployment-eligibility.ts";
import { trustedByRunner } from "./issues.ts";
import { resolveProvenance, type ProvenanceRecord, type ProvenanceRequest, type SourceRef } from "./security-provenance.ts";
import { assistanceView, checkAssistance, fossReady, type FossAuthority } from "./foss-assistance.ts";
import { readFossAccess } from "./foss-access.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { digest } from "./security-manifest.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy, type PolicyAction } from "./security-policy.ts";
import type { Evidence } from "./security-evidence.ts";
import { verifyIntent } from "./action-history.ts";
import { actionJournal, fingerprint, type ActionEvent, type ModelRejection, type Result } from "./security-action-events.ts";
import { callContext, projectCalls, sessionDenial } from "./agent-limits.ts";
import { executionHeld } from "./execution-scope.ts";
import { isRecordingReceiver, type CallControl } from "./agent-calls.ts";
import { resolveMandate } from "./agent-mandates.ts";

const checks = {
  "source-read": ["review-access"], "tool-read": ["review-access"],
  "model": ["send"], "tool-write": ["send", "verify-change"],
  "transfer": ["send"], "handover": ["send", "review-access"], "export": ["send"],
  "continue": ["review-access", "send"], "edit-offline": ["edit-offline"],
} satisfies Record<string, PolicyAction[]>;
type Operation = keyof typeof checks;
type Authority = { user: string; job?: never } | { job: string; user?: never };
type Limits = {
  operations: Operation[]; models: string[]; tools: string[]; destinations: string[]; audiences: string[];
};
export type ActionRecord = {
  request: string; correlation: string; attempt: string; session: string; service: string;
  initiator: Authority; project: string; repo: string; issue: number; binding: string;
  sourceRevision: string; operation: Operation; payload: Uint8Array;
  provider?: string; model?: string; tool?: string; args?: Uint8Array;
  destination?: string; audience?: string;
};
export type ActionFacts = {
  record: ActionRecord; expiresAt: number;
  // The top-level pin covers the actual bytes, including generated prompts.
  root: SourceRef; argumentRoot?: SourceRef; phase: NonNullable<ProvenanceRequest["target"]> | "workbench";
  // Verified resource ACLs and workflow authority are separate from project roles.
  resourceAccess: boolean; workflow: boolean;
  inventory: Pick<Limits, "models" | "tools" | "destinations">;
  limits: Limits[]; evidence: Evidence[];
  // Absent for local operations. The target adapter supplies the real audience,
  // including the whole repository readership for a draft or unmerged branch.
  target?: { audience: string; routine: boolean; publication: boolean; visibility?: string; newAudience?: boolean };
};
export type ActionHost = {
  load: () => Config; now: () => number;
  control?: CallControl;
  // Trusted runner only. A session enrolled in execution recovery cannot
  // be sent through an older, unguarded dispatch path.
  execution?: {
    reference?: ActionEvent["execution"];
    check: (key: string, cfg: Config, facts: ActionFacts, basis: string, approval?: string, grant?: string) => boolean;
    claim: (key: string, request: string) => boolean;
    recorded: (key: string) => Promise<void>;
    // Live receivers verify the protected receipt before returning output.
    // Settle the corresponding effect only after the outcome is durable.
    settled?: (result: Result) => void;
  };
  review?: ReviewAuthority;
  assistance?: FossAuthority;
  // Trusted checkout adapter only. Reopen the reviewed worker and complete
  // inventory, including dependencies outside this single tool invocation.
  checkoutEligible?: (rules: string[]) => boolean;
  lookup: (key: string) => ActionFacts;
  lineage: (request: ActionRecord) => Pick<ProvenanceRequest, "lookup" | "current" | "review">;
  visible: (reader: string, ref: SourceRef) => boolean;
  receive: (request: ActionRecord) => Promise<"observed" | "changed" | "stopped" | { resultRef: string } | { response: ModelRejection }>;
};
const token = (v: string) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(v);
const list = (v: string[]) => Array.isArray(v) && v.every(token);
const choices = (v: ActionFacts["inventory"]) =>
  Array.isArray(v.models) && v.models.every(pair => typeof pair === "string" && pair.split("/").length === 2 &&
    pair.split("/").every(token)) && list(v.destinations) && list(v.tools);
const valid = (s: unknown): s is string => typeof s === "string" && !!s.trim();
const time = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
const sorted = (values: string[]) => [...new Set(values)].sort();
const next = (status: string, reasons: string[]) =>
  status === "allow" ? "proceed" : status === "review" ? "review" :
  reasons.some(r => ["claimed", "unknown"].includes(r)) ? "investigate" :
  reasons.some(r => ["unavailable", "changed", "verification", "expired", "source-unavailable", "source-changed"].includes(r)) ? "retry" : "change";

function scopeFor(cfg: Config, record: ActionRecord) {
  const { map, revision } = activeWorkspace(cfg);
  const { project, repo, issue, initiator, operation } = record;
  if (!cfg.admin?.workspace?.enabled || !cfg.repos.includes(repo) ||
      revision !== record.binding || !Number.isSafeInteger(issue) || issue < 1) return;
  const scope = issueScope(map, revision, repo, issue);
  if (!scope.projects.some(p => p.id === project)) return;
  if (valid(initiator.user)) {
    const grant = permittedRepositories(map, initiator.user, cfg.repos).find(g => g.repo === repo);
    const reading = operation === "source-read" || operation === "edit-offline";
    if (initiator.job !== undefined || !grant || (!reading && (!grant.answer ||
        !trustedByRunner(cfg, initiator.user, repo, readRunnerState(cfg).login)))) return;
  } else if (initiator.user !== undefined || !valid(initiator.job)) return;
  return scope;
}

function within(bounds: Limits, r: ActionRecord) {
  return choices(bounds) && list(bounds.audiences) && list(bounds.operations) && bounds.operations.includes(r.operation) &&
    (!r.model || bounds.models.includes(r.provider + "/" + r.model)) &&
    (!r.tool || bounds.tools.includes(r.tool)) && (!r.destination || bounds.destinations.includes(r.destination)) &&
    (!r.audience || bounds.audiences.includes(r.audience));
}

function assess(host: ActionHost, key: string, dispatching = false) {
  const facts = host.lookup(key);
  const { record: r, inventory, target } = facts;
  const workbench = facts.phase === "workbench" || r.service === "workbench-assistant";
  const cfg = workbench ? currentConfig(host.load()) : host.load();
  const now = host.now();
  const denied = new Set<string>(), review = new Set<string>();
  let deadline = facts.expiresAt;
  const cut = (end: number) => {
    if (!time(end) || end <= now) denied.add("expired");
    else deadline = Math.min(deadline, end);
  };
  cut(deadline);
  const { operation, provider, model, tool, args, destination, audience, sourceRevision } = r;
  if (!time(now) || ![r.request, r.attempt, r.correlation, r.session, r.service, sourceRevision].every(valid) ||
      !(r.payload instanceof Uint8Array) || !r.payload.length) denied.add("unavailable");
  const scope = scopeFor(cfg, r);
  if (!scope || facts.resourceAccess !== true) denied.add("authority");
  if (r.initiator.user !== undefined && facts.workflow !== true) denied.add("authority");
  if (!Array.isArray(facts.limits) || !facts.limits.every(limit => within(limit, r))) denied.add("session-limit");
  const supported = typeof operation === "string" && Object.hasOwn(checks, operation);
  const sends = supported && (checks[operation] as PolicyAction[]).includes("send");
  const usesModel = operation === "model" || operation === "continue";
  const usesTool = operation === "tool-read" || operation === "tool-write";
  if (!supported || (usesModel ? !token(model!) || !token(provider!) : model !== undefined || provider !== undefined) ||
      (usesTool ? !token(tool!) || !(args instanceof Uint8Array) || !args.length : tool !== undefined || args !== undefined) ||
      (sends ? !token(destination!) || !token(audience!) : [provider, destination, audience, target].some(v => v !== undefined)))
    denied.add("unsupported");

  if (!choices(inventory) || (model && !inventory.models.includes(provider + "/" + model)) ||
      (tool && !inventory.tools.includes(tool)) || (destination && !inventory.destinations.includes(destination)))
    denied.add("inventory");
  if (sends) {
    if (!target || !valid(target.audience) || target.audience !== audience) denied.add("audience");
    if (operation === "export" || target?.newAudience || target?.routine !== true || target.publication !== false ||
        workbench && target.visibility !== "private") review.add("publication");
  }

  const payloadDigest = digest(r.payload);
  // Recheck every original for the actual initiator on each inspection and
  // again under the claim. Only a complete, host-built graph can pass.
  const { root, argumentRoot, phase } = facts;
  if (!workbench && !["build", "check", "accept", "export"].includes(phase)) denied.add("source-session");
  const { lookup, current, review: verify } = host.lineage(r);
  const baseRule = host.review?.rule(r);
  const rule = workbench && baseRule ? { ...baseRule, independent: true,
    require: baseRule.require === "session" ? "exact" as const : baseRule.require } : baseRule;
  if ((workbench || host.review) && !rule) denied.add("unavailable");
  if (workbench && rule) cut(rule.expiresAt);
  const rows = new Map<string, ProvenanceRecord>();
  let redactionBinding: string | undefined;
  const sourceGrants: string[] = [];
  const sources = resolveProvenance({
    scope: { repo: r.repo, issue: r.issue, projects: scope?.projects.map(p => p.id) ?? [] },
    refs: scope && facts.resourceAccess === true ? [root, ...(argumentRoot ? [argumentRoot] : [])] : [],
    target: phase === "workbench" ? undefined : operation === "export" ? "export" : phase,
    lookup: workbench ? ref => {
      const row = lookup(ref);
      if (row) rows.set(ref.recordDigest, row);
      return row;
    } : lookup, current, review: workbench ? undefined : rule?.require === "redaction" ? input => {
      if (input.purpose === "redaction" && fingerprint(input.ref) === fingerprint(root)) redactionBinding = input.binding;
      return undefined;
    } : verify && (input => {
      const decision = verify(input);
      if (decision?.binding === input.binding) {
        if (decision.expiresAt !== undefined) cut(decision.expiresAt);
        if (decision.grant) sourceGrants.push(decision.grant);
      }
      return decision;
    }), ...(sends && { audience, destination }),
  });
  if (sessionDenial(cfg, r, sources.refs)) denied.add("session-limit");
  if (!workbench && scope) {
    const rules = sources.handling.deploymentRules ?? [];
    if (!(host.checkoutEligible ? host.checkoutEligible(rules) :
      deploymentEligibility(cfg, withSourceScopes(scope, sources.refs), undefined, now, rules).allowed))
      denied.add("authority");
  }
  const assistance = workbench && scope ? checkAssistance(cfg, host.assistance, scope, facts, sources, rows, now, denied) : undefined;
  if (assistance) cut(assistance.session.expiresAt);
  if (dispatching && assistance?.session.deployment === "test" && !isRecordingReceiver(host.receive))
    denied.add("unsupported");
  const control = host.control?.(key, cfg, facts);
  if (control?.reason) denied.add(control.reason);
  if (r.initiator.job !== undefined) {
    // The adapter can supply only a launch pin and the observed trigger.
    // Resolve the current mandate here from the actual request and host.
    const { job } = r.initiator, env = cfg.agentExecution;
    const mandate = control?.trigger && env && (job === "triage" || job === "improvement")
      ? resolveMandate(env.mandates, { job, trigger: control.trigger, deployment: env.deployment,
        target: env.target, projects: scope?.projects.map(p => p.id) ?? [], service: r.service,
        repo: r.repo, session: r.session }, now) : undefined;
    if (!mandate || fingerprint(mandate) !== control?.grant || !within(mandate, r) ||
        !sources.refs.length || !sources.refs.every(ref => mandate.reads.includes(ref.id))) denied.add("mandate");
    if (mandate) cut(mandate.expiresAt);
  }
  if (scope && facts.resourceAccess === true) {
    if (root?.fingerprint && root.fingerprint !== payloadDigest) denied.add("source-changed");
    if (args && !argumentRoot) denied.add("source-unavailable");
    if (argumentRoot && (!args || argumentRoot.fingerprint !== digest(args))) denied.add("source-changed");
    if (sources.status !== "allow")
      for (const reason of sources.reasons) (sources.status === "review" ? review : denied).add(reason);
  }
  const grantRevision = workbench ? scope && host.assistance?.grantRevision(r.repo) || "" :
    control?.grantRevision ?? r.binding;
  const inputs: Record<string, string> = {
    operation, sourceRevision, payloadDigest, artefactDigest: payloadDigest, resource: r.repo, grantRevision,
    ...(destination && { destination }), ...(audience && { audience }), ...(provider && { provider }),
    ...(model && { model }), ...(tool && { tool }), ...(args && { argumentDigest: digest(args) }),
  };
  // A more specific record never grants a broader operation, even if
  // the TOM only mandates a subset of its bindings.
  const evidence = facts.evidence.filter(row =>
    (!workbench || row.measure.id !== "FOSS-ACCESS") &&
    ["operation", "provider", "model", "tool", "argumentDigest", "audience"].every(name =>
      !Object.hasOwn(row.inputs, name) || row.inputs[name] === inputs[name]));
  if (workbench && scope) evidence.push(...readFossAccess(cfg, scope, grantRevision, now));
  if (workbench && scope && evidence.some(row => row.result === "failed" &&
      ["FOSS-DISCLOSURE", "FOSS-PUBLIC"].includes(row.measure.id) && row.measure.revision === 1 &&
      row.repo === r.repo && row.workItem === scope.workItem && row.bindingRevision === r.binding &&
      scope.projects.some(p => p.id === row.project) && row.projectRevision === "FOSS:1" &&
      ["sourceRevision", "payloadDigest", "destination", "audience"].every(key => row.inputs[key] === inputs[key])))
    denied.add("verification");
  const policies: ReturnType<typeof resolvePolicy>[] = [];
  if (scope && supported) {
    const data = localPolicy(cfg, { now: () => now })(scope, checks[operation][0]);
    for (const row of data.revisions ?? []) {
      cut(row.expiresAt);
      if (row.withdrawnAt !== undefined) cut(row.withdrawnAt);
    }
    for (const notice of data.notices ?? []) if (notice.effectiveAt > now) cut(notice.effectiveAt);
    const actions: PolicyAction[] = [...checks[operation]];
    if (operation === "tool-read") actions.push("send");
    if (workbench && operation === "model") actions.push("review-access");
    for (const action of actions) {
      const policy = resolvePolicy(scope, action, { ...data, inputs, evidence },
        cfg.securityProfiles, false, { usesModel, usesTool });
      policies.push(policy);
      if (workbench && !fossReady(policy)) denied.add("policy");
      if (policy.mode === "off" && !policy.reasons.length) continue;
      if (!policy.policyReady) denied.add(policy.reasons.some(reason =>
        /^(missing-|invalid-|ambiguous-|unresolved-|incomplete-)/.test(reason)) ? "unavailable" : "policy");
      // A local tool read must be on the signed tool list. It is not
      // disclosing bytes to a remote destination. Remote tools use transfer.
      if (operation === "tool-read" && action === "send") {
        if (policy.reasons.includes("excluded-tool")) denied.add("excluded-tool");
        continue;
      }
      for (const reason of policy.reasons) {
        if (reason === "unverified") continue;
        if (reason.startsWith("excluded-")) denied.add(reason);
        else if (reason.startsWith("missing-")) denied.add("unavailable");
        else if (policy.policyReady) denied.add("policy");
      }
      for (const check of policy.checks) {
        if (!check.verified) {
          // Only the pinned, routine disclosure has an alternate procedure.
          // Never synthesise FOSS-PUBLIC evidence or relax a managed measure.
          if (workbench && check.measure.id === "FOSS-ACCESS") denied.add("access-review");
          else if (assistance && operation === "model" && check.kind === "manual-review" &&
              check.measure.id === "FOSS-DISCLOSURE" && check.measure.revision === 1 &&
              !rule?.require && !review.size && !denied.size) continue;
          else if (check.kind === "manual-review") review.add("approval");
          else denied.add("verification");
        }
        for (const record of check.records) if (record.expiresAt !== undefined) cut(record.expiresAt);
      }
    }
  }
  const descriptor = {
    format: "factory-action/v1", operation, initiator: r.initiator, service: r.service,
    request: r.request, attempt: r.attempt, correlation: r.correlation, session: r.session,
    scope: { project: r.project, issue: r.issue, repo: r.repo, binding: r.binding,
      workItem: scope?.workItem, projects: scope?.projects.map(p => p.id) },
    sources, phase, inputs, expiresAt: deadline, target,
    authority: fingerprint([facts.workflow, facts.limits, control, inventory]),
    mandate: control?.grant, rule: rule && fingerprint(rule),
    policy: policies.map(p => ({ action: p.action, mode: p.mode, revision: p.policyRevision,
      ...(assistance && { assistance: assistance.pin }) })),
    evidence: fingerprint([evidence, sourceGrants, ...(assistance ? [assistance.screen] : [])]),
  };
  let plan: Plan | undefined, grant: string | undefined;
  if (rule && scope && !denied.size && (review.size || rule.require)) {
    if (sources.status !== "allow") denied.add("verification");
    else {
      const prepared = prepareReview({ host, key, facts, rule, scope, sources, policies, review,
        redactionBinding, deadline, now, policy: descriptor.policy, evidence: descriptor.evidence, sourceGrants,
        control: control && { grant: control.grant, trigger: control.trigger } });
      if ("reason" in prepared) denied.add(workbench && prepared.reason === "authority" ? "independent-owner" : prepared.reason);
      else {
        plan = prepared.plan;
        const decision = reviewGrant(host, plan);
        cut(decision.deadline);
        if (decision.reason) denied.add(decision.reason);
        else if (decision.grant) { grant = decision.grant; review.clear(); }
        else if (!review.size) review.add("approval");
      }
    }
  }
  if ((host.execution || workbench && !denied.size) && review.size && !plan) denied.add("unavailable");
  if (host.execution ? !host.execution.check(key, cfg, facts, fingerprint({ descriptor, approval: plan?.scope }), plan?.scope, grant)
      : executionHeld(cfg, r.session)) denied.add("authority");
  const status: "deny" | "review" | "allow" = denied.size ? "deny" : review.size ? "review" : "allow";
  const reasons = denied.size ? [...denied] : review.size ? [...review] : ["allowed"];
  const summary = {
    status, reasons: reasons.sort(), next: next(status, reasons), evaluatedAt: now,
    validUntil: new Date(time(deadline) ? deadline : now).toISOString(), pending: status === "review",
    inherited: sorted(policies.flatMap(p => p.checks.flatMap(c => c.origins.map(o => o.level)))),
    modes: sorted(policies.map(p => p.mode)),
  };
  return { cfg, descriptor: { ...descriptor, expiresAt: deadline,
    ...(plan && { approval: plan.scope, grant }) }, summary, record: r, plan, assistance };
}

const stopped = (reason: string) => ({
  status: "deny", reasons: [reason], next: next("deny", [reason]), pending: false,
});

export function actionService(host: ActionHost) {
  function inspection(key: string, readable?: ReadonlySet<string>) {
    try {
      const { cfg, descriptor, summary, assistance } = assess(host, key);
      const activity = actionJournal(cfg, host.now).activity(fingerprint(descriptor.scope.workItem ?? null), readable);
      return { view: { ...summary, ...activity }, descriptor, session: assistance?.session };
    } catch {
      return { view: { ...stopped("unavailable"), inherited: [], modes: [], evaluatedAt: 0, validUntil: new Date(0).toISOString() } };
    }
  }

  // An adapter supplies only reviewed display names and candidate locators
  // for this item. Re-evaluate each alternative without selecting it.
  function project(key: string, alternatives: string[], labels: ReadonlyMap<string, string>, reader: string,
                   item: { repo: string; workItem: string; revision: string }) {
    const member = workspacePrincipal(host.load(), reader);
    if (member?.revision !== item.revision || !member?.repositories.some(r => r.repo === item.repo)) return;
    const readable = new Set(member.memberships.map(m => fingerprint(m.id)));
    const { view, descriptor: current, session } = inspection(key, readable);
    if (current && (current.scope.repo !== item.repo || current.scope.binding !== item.revision ||
        policyWorkItem(current.scope.repo, "issue", current.scope.issue) !== item.workItem)) return;
    const label = (id?: string) => id && labels.get(id) || "—";
    const visible = (values: (string | undefined)[]) =>
      sorted(values.flatMap(id => id && labels.has(id) ? [labels.get(id)!] : []));
    const allowed = [];
    if (current) for (const candidate of new Set([key, ...alternatives])) {
      const { view: result, descriptor } = candidate === key ? { view, descriptor: current } : inspection(candidate, readable);
      if (descriptor && result.status === "allow" &&
          fingerprint([descriptor.scope, descriptor.initiator, descriptor.session, descriptor.service, descriptor.sources]) ===
          fingerprint([current.scope, current.initiator, current.session, current.service, current.sources]))
        allowed.push(descriptor);
    }
    // A scoped reader can see the decision without inheriting the actor's
    // document permissions. Never return private handles, names or paths.
    const disclose = current && current.sources.refs.every(ref => host.visible(reader, ref));
    const provenance = disclose ? current.sources.view : undefined;
    return {
      ...view, provenance, classification: provenance?.categories ?? [],
      ...(disclose && session && session.sources.every(ref => host.visible(reader, ref)) &&
        { assistance: assistanceView(session, label) }),
      calls: projectCalls(host, reader, item, labels, current?.sources.refs),
      user: label(current?.initiator.user), service: label(current?.service),
      provider: label(current?.inputs.provider), model: label(current?.inputs.model),
      sources: disclose ? visible(allowed.flatMap(d => d.sources.refs.map(r => r.id))) : [],
      models: visible(allowed.map(d => d.inputs.model)), tools: visible(allowed.map(d => d.inputs.tool)),
      writes: visible(allowed.filter(d => d.operation === "tool-write").map(d => d.inputs.tool)),
      destinations: visible(allowed.map(d => d.inputs.destination)),
    };
  }

  // Host-only entry point. Rebuild synchronously after the durable claim, with
  // no yield or caller-controlled step before handing over the exact bytes.
  async function dispatch(key: string) {
    let attempted = false;
    try {
      if (host.review) expireReviews(host, key);
      const { cfg, descriptor: d, summary, record: r, plan, assistance } = assess(host, key, true);
      // Even a revoked actor's denial belongs to the original work item.
      // Keep all audience projects, never a grant inferred from the denial.
      const projects = d.scope.projects ?? activeWorkspace(cfg).map.projects
        .filter(p => p.repositories.some(repo => repo.toLowerCase() === r.repo.toLowerCase())).map(p => p.id);
      const { append } = actionJournal(cfg, host.now);
      const references = {
        format: "factory-action-event/v1" as const, request: fingerprint(d.request),
        decision: randomUUID(), correlation: fingerprint(d.correlation),
        call: callContext(r, d.sources.refs, d.phase),
        detail: {
          attempt: fingerprint(r.attempt), projects: sorted([r.project, ...projects]).map(fingerprint),
          payload: d.inputs.payloadDigest, mandate: d.mandate, rule: d.rule,
          target: fingerprint([r.repo, r.issue, r.destination, r.provider, r.model, r.tool]),
          ...(r.audience && { audience: fingerprint(r.audience) }),
        },
        ...(host.execution?.reference && { execution: host.execution.reference }),
        ...(plan && { approval: plan.scope, grant: d.grant, exact: plan.kind === "exact" }),
        sources: d.sources.refs.map(ref => fingerprint(ref)),
        descriptor: fingerprint(d), actor: fingerprint(d.initiator), service: fingerprint(d.service),
        item: fingerprint(policyWorkItem(r.repo, "issue", r.issue)), scope: fingerprint(d.scope), policy: fingerprint(d.policy), evidence: d.evidence,
      };
      const at = summary.evaluatedAt;
      const { status, reasons } = summary;
      append({ ...references, at, type: "decision", status, reasons });
      if (status === "review") {
        append({ ...references, at, type: "review", status: "required" });
        if (plan) requestReview(host, plan);
      }
      if (status !== "allow") return summary;
      // A classification decision is evidence for the new derivative only.
      // It cannot be used as a publication or a call to a receiver.
      if (plan?.kind === "redaction") return summary;
      // The policy may allow a request while a separate one-use claim
      // prevents it. Record that denial without suggesting a second call.
      const claimed = () => {
        append({ ...references, decision: randomUUID(), at: host.now(), type: "decision",
          status: "deny", reasons: ["claimed"] });
        return stopped("claimed");
      };
      if (host.execution && !host.execution.claim(key, references.request)) return claimed();
      if (plan?.kind === "exact" && !reviewStore(cfg.dataDir).claim(plan.scope, references.request))
        return claimed();
      if (assistance && !assistance.usage.reserve()) return claimed();
      try { append({ ...references, at, type: "attempt" }); }
      catch (error) {
        return (error as NodeJS.ErrnoException).code === "EEXIST" ? claimed() : stopped("unavailable");
      }
      const fresh = assess(host, key, true);
      let result: Result = "stopped";
      let resultRef: string | undefined;
      let response: ModelRejection | undefined;
      if (fresh.cfg.dataDir === cfg.dataDir && fresh.summary.status === "allow" &&
          fingerprint(fresh.descriptor) === references.descriptor) {
        const record = structuredClone(fresh.record);
        const now = host.now();
        if (time(now) && fresh.summary.evaluatedAt <= now && now < fresh.descriptor.expiresAt &&
            verifyIntent(fresh.cfg, references.decision, references.descriptor, references.request, now)) {
          attempted = true;
          try {
            const outcome = await host.receive(record);
            if ((record.operation === "model" || record.operation === "source-read") && outcome && typeof outcome === "object") {
              if ("resultRef" in outcome && typeof outcome.resultRef === "string" && /^[a-f0-9]{64}$/.test(outcome.resultRef)) {
                resultRef = outcome.resultRef;
                result = "observed";
              } else if (record.operation === "model" && "response" in outcome && outcome.response) response = outcome.response;
              else result = "unknown";
            } else result = outcome === "observed" || outcome === "changed" ||
              (record.operation === "model" || record.operation === "source-read") && outcome === "stopped" ? outcome : "unknown";
          } catch { result = "unknown"; }
        }
      }
      append({ ...references, at: host.now(), type: "outcome", result,
        ...(resultRef && { resultRef }), ...(response && { response }) });
      host.execution?.settled?.(result);
      if (result === "unknown" || result === "stopped") return stopped(result === "unknown" ? "unknown" : "changed");
      return { ...summary, outcome: result };
    } catch { return stopped(attempted ? "unknown" : "unavailable"); }
  }
  function redaction(key: string): NonNullable<ProvenanceRequest["review"]> {
    return input => {
      if (input.purpose !== "redaction") return;
      const { plan, summary, descriptor } = assess(host, key);
      if (summary.status !== "allow" || plan?.kind !== "redaction" || !descriptor.grant ||
          input.binding !== plan.redactionBinding || !plan.rule.redaction ||
          input.scope.repo !== plan.record.repo || input.scope.issue !== plan.record.issue ||
          fingerprint([...input.scope.projects].sort()) !== fingerprint([...plan.projects].sort()) ||
          fingerprint(input.ref) !== fingerprint(plan.refs[0])) return;
      const now = host.now();
      if (!time(now) || now < summary.evaluatedAt || now >= descriptor.expiresAt) return;
      return { binding: input.binding, handling: structuredClone(plan.rule.redaction),
        grant: descriptor.grant, expiresAt: descriptor.expiresAt };
    };
  }
  return { inspect: (key: string) => inspection(key).view, project, dispatch, redaction,
    reviews: (keys: string[]) => reviewDesk(host, keys, key => assess(host, key)) };
}
