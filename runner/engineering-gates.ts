// #138 owns applicability and eligibility. The engineering service checks
// the decision against its own current subject and independently read proof.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { appendReceipt } from "./action-history.ts";
import { sessionKey } from "./agent-limits.ts";
import { currentConfig, isPaused } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { operations, type Change, type Decision, type EngineeringHost, type Execution, type GateInput, type Operation } from "./engineering-contract.ts";
import { engineeringFacts, evidenceItem } from "./engineering-evidence.ts";
import { trustedByRunner } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";

const service = fingerprint("factory-engineering-gate-recorder/v1");
const exact = (v: object, keys: string[]) => !!v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const codes = (items: string[]) => Array.isArray(items) && items.length <= 128 &&
  [...items].every(v => typeof v === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(v));

function input(host: EngineeringHost, operation: Operation): GateInput | undefined {
  const state = engineeringFacts(host);
  if (!state || !operations.includes(operation)) return;
  const { context, facts, revision } = state;
  const controls = host.controls?.();
  if (host.controls && (!controls || !/^[a-f0-9]{64}$/.test(controls))) return;
  const binding = [service, operation, revision, context];
  const scope = fingerprint(controls ? [...binding, controls] : binding);
  return { operation, context, scope, policy: context.policy, evidence: fingerprint(facts), facts };
}

export { input as engineeringInput };

function current(d: Decision, q: GateInput) {
  const now = Date.now();
  if (!exact(d, ["format", "operation", "scope", "policy", "evidence", "issuedAt", "expiresAt",
    "coverage", "outcome", "rules", "reasons", "actions"]) || d.format !== "factory-engineering-decision/v1" ||
      d.operation !== q.operation || d.scope !== q.scope || d.policy !== q.policy || d.evidence !== q.evidence ||
      !Number.isSafeInteger(d.issuedAt) || d.issuedAt <= 0 || d.issuedAt > now ||
      !Number.isSafeInteger(d.expiresAt) || d.expiresAt <= now || d.expiresAt > 8640000000000000 ||
      !["enforced", "observation-only"].includes(d.coverage) || !["allow", "hold"].includes(d.outcome) ||
      !codes(d.reasons) || !codes(d.actions) || d.outcome === "hold" && (!d.reasons.length || !d.actions.length) ||
      !Array.isArray(d.rules) || d.rules.length !== q.facts.length || ![...d.rules].every(r => r && typeof r === "object") ||
      new Set(d.rules.map(r => r.control)).size !== d.rules.length) return false;

  // Missing rules are not exclusions. A scoped exclusion must say why.
  // A stale success, unavailable source or skipped mandatory check cannot
  // become usable just because a cached decision says "allow".
  return d.rules.every(r => {
    const fact = q.facts.find(f => f.control === r.control);
    if (!fact) return false;
    if ("excluded" in r) return exact(r, ["control", "excluded", "scope"]) && r.scope === q.scope &&
      ["outside-change", "outside-transition", "outside-profile"].includes(r.excluded);
    return exact(r, ["control", "required"]) && typeof r.required === "boolean" &&
      (!r.required || d.outcome === "hold" || fact.result === "success" && !!fact.reference);
  });
}

function evaluate(host: EngineeringHost, operation: Operation) {
  const query = input(host, operation);
  if (!query) return;
  let decision: Decision | undefined;
  try { decision = structuredClone(host.decide(structuredClone(query))); }
  catch { return { query }; }
  if (!decision || !current(decision, query)) return { query };
  if (decision.outcome === "allow" && (query.context.change.origin.route !== "supervised" ||
      ["review", "tested", "merge"].includes(operation) && !query.context.change.pr)) return { query };
  return { query, decision };
}

// Host-side exchange only. A preview never reserves a transition.
export function engineeringDecision(host: EngineeringHost, operation: Operation) {
  try { return evaluate(host, operation)?.decision; }
  catch { return undefined; }
}

// A report rehearsal needs the same mandatory checks and expiry rules as
// #243. This returns only a digest for a recording receipt. It cannot issue
// a transition decision, reserve a live effect or upgrade a recording.
export function recordingReportApproval(host: EngineeringHost, change: Change, execution: Execution, payload: string) {
  const query = input(host, "publish"), { origin } = change;
  if (!query || origin.route !== "recording" || origin.installation.deployment === "production" ||
      fingerprint(query.context.change) !== fingerprint(change) ||
      fingerprint(query.context.execution) !== fingerprint(execution) ||
      query.context.actor !== origin.actor || query.policy !== origin.policy || query.context.effect !== payload) return;
  const decision = structuredClone(host.decide(structuredClone(query)));
  if (!decision || decision.coverage !== "enforced" || decision.outcome !== "allow" || !current(decision, query)) return;
  const latest = input(host, "publish");
  if (latest && current(decision, latest)) return { digest: fingerprint(decision), expiresAt: decision.expiresAt };
}

// Direct service boundary for the offline rehearsal. No publisher, merge
// token, job dispatch or deployment adapter is registered. One protected
// claim records permission to simulate the operation, never its completion.
export function recordTransition(host: EngineeringHost, operation: Operation, expected?: Decision):
    "held" | "unenforced" | "recorded" | "duplicate" {
  try {
    const result = evaluate(host, operation);
    if (!result) return "held";
    const { query, decision } = result;
    const { context, scope, policy, evidence } = query;
    const { origin } = context.change;
    const { issue, installation } = origin;
    // Re-read after the resolver returned. A push, withdrawal, policy edit
    // or lost check in the meantime invalidates this exact request.
    const latest = input(host, operation);
    const cfg = currentConfig(host.load());
    if (installation.deployment === "production" || isPaused(cfg, issue.repo)) return "held";
    const actor = workspacePrincipal(cfg, host.actor);
    const authorised = actor && fingerprint(actor.login.toLowerCase()) === context.actor &&
      actor.repositories.some(g => g.repo === issue.repo && g.answer && g.projects.includes(origin.project)) &&
      trustedByRunner(cfg, actor.login, issue.repo, readRunnerState(cfg).login);
    if (decision?.coverage === "observation-only") return "unenforced";
    const allowed = authorised && !!decision && decision.outcome === "allow" &&
      (!expected || fingerprint(expected) === fingerprint(decision)) && !!latest && current(decision, latest);
    const descriptor = fingerprint([operation, context.effect]);
    const item = evidenceItem(context.change);
    const effect = fingerprint([service, item, context.change, descriptor]);
    const initiator = fingerprint(host.actor.toLowerCase());
    const request = allowed ? effect : fingerprint([effect, initiator, scope, evidence, decision, "held"]);
    const row = {
      operation: "control", service, actor: initiator, policy, scope, evidence, descriptor,
      at: Date.now(), request, correlation: origin.handover, parent: origin.receipt,
      item, projects: origin.projects.map(fingerprint).sort(),
      session: sessionKey(context.execution.session), attempt: fingerprint(context.execution.attempt),
      target: fingerprint(issue), result: fingerprint(decision ?? "unavailable"),
      kind: allowed ? "allowed" : "blocked", reason: allowed ? "allowed" : decision ? "verification" : "unavailable",
    };
    const claimed = appendReceipt(cfg, row, request, effect);
    return !allowed ? "held" : claimed ? "recorded" : "duplicate";
  } catch { return "held"; }
}
