// The authority owns the resolver, operation and target. The client supplies
// only a deliberate request ID and the subject it intends to change.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { appendReceipt, hasReceipt, inspectHistory, type Receipt } from "./action-history.ts";
import { sessionKey } from "./agent-limits.ts";
import { currentConfig, isPaused, type Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import type { Binding, Context, EngineeringHost, Operation } from "./engineering-contract.ts";
import { evidenceItem } from "./engineering-evidence.ts";
import { engineeringDecision, engineeringInput } from "./engineering-gates.ts";
import { trustedByRunner } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";

export const transitionService = fingerprint("factory-transition-boundary/v1");
type Target = { observe(): string | undefined; apply(): void };
type Request = { id: string; subject: string };
type Result = "held" | "uncertain" | "applied" | "duplicate";
type Row = Omit<Receipt, "sequence" | "at">;
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

export function transitionSubject(c: Context, operation: Operation) {
  return fingerprint([transitionService, operation, c.change, c.actor, c.policy, c.effect]);
}

function bound(a: Binding, b?: Binding) {
  return !!b && a.scope === b.scope && a.operation === b.operation && a.policy === b.policy && a.evidence === b.evidence;
}

function authorised(cfg: Config, login: string, c: Context) {
  const { origin } = c.change, { repo } = origin.issue;
  const actor = workspacePrincipal(cfg, login);
  return actor && origin.route === "supervised" && origin.installation.deployment !== "production" &&
    cfg.agentExecution?.deployment === origin.installation.deployment && cfg.agentExecution.target === origin.installation.target &&
    !isPaused(cfg, repo) && fingerprint(actor.login.toLowerCase()) === c.actor && c.policy === origin.policy &&
    actor.repositories.some(r => r.repo === repo && r.answer && r.projects.includes(origin.project)) &&
    trustedByRunner(cfg, actor.login, repo, readRunnerState(cfg).login);
}

function rows(cfg: Config, item: string) {
  const history = inspectHistory(cfg, item);
  if (history.status === "damaged" || history.status === "unavailable") throw Error("Missing transition history");
  return history.rows.filter(r => r.service === transitionService);
}

// The same single-use witness key survives pruning. No retained attempt
// means we cannot reconstruct a result or reissue an uncertain effect.
function retained(cfg: Config, row: Row, once: string) {
  const binding = fingerprint(row);
  return hasReceipt(cfg, once, binding) && rows(cfg, row.item).some(({ sequence, at, ...r }) => fingerprint(r) === binding);
}

function reconcile(cfg: Config, claim: Row, target: Target): Result {
  const found = target.observe();
  if (found !== claim.payload) return "uncertain";
  const observation = { ...claim, kind: "observed", reason: "observed", result: found };
  const key = fingerprint([claim.effect,"observed"]);
  appendReceipt(cfg, { ...observation, at: Date.now() }, key, fingerprint(observation));
  return retained(cfg, observation, key) ? "duplicate" : "uncertain";
}

export function performTransition(resolve: () => EngineeringHost | undefined, operation: Operation,
    request: Request, target: Target): Result {
  let pending = false;
  try {
    if (!request || Object.getPrototypeOf(request) !== Object.prototype || Object.keys(request).length !== 2 ||
        !digest(request.id) || !digest(request.subject)) return "held";
    const host = resolve(), query = host && engineeringInput(host, operation);
    if (!host || !query) return "held";
    const cfg = currentConfig(host.load()), { context, policy, scope, evidence } = query;
    const { origin } = context.change, { installation, issue } = origin;
    const item = evidenceItem(context.change), service = transitionService;
    const descriptor = transitionSubject(context, operation), id = fingerprint([service,request.id]);
    // Keep the claim stable across changes to the request, check attempt
    // or approver for this exact operation and target.
    const effect = fingerprint([service,installation,operation,context.effect]);
    const prior = rows(cfg, item);
    const permitted = request.subject === descriptor && authorised(cfg, host.actor, context);
    const previous = prior.filter(r => r.request === id);
    if (previous.some(r => r.kind === "blocked" || r.descriptor !== descriptor)) return "held";
    if (hasReceipt(cfg, effect)) {
      if (!permitted) return "held";
      pending = true;
      const dispatch = prior.find(r => r.effect === effect && r.kind === "dispatch");
      if (!dispatch || dispatch.descriptor !== descriptor) return "uncertain";
      const { sequence, at, ...claim } = dispatch;
      const allowed = { ...claim, kind: "allowed", reason: "allowed" };
      if (!hasReceipt(cfg, effect, fingerprint(claim)) || !retained(cfg, allowed, claim.request)) return "uncertain";
      return reconcile(cfg, claim, target);
    }
    // An interrupted decision without a claim requires a new request.
    if (hasReceipt(cfg, id)) return "held";
    const decision = permitted ? engineeringDecision(host, operation) : undefined;
    const allow = decision?.outcome === "allow" && decision.coverage === "enforced" && bound(query, decision);
    // Installing a gate is no proof that it prevented a disallowed change.
    // Require a genuine failed requirement for the observed rejection.
    const denied = decision?.outcome === "hold" && bound(query, decision) &&
      decision.reasons.some(reason => reason !== "enforcement-unverified");
    const row: Row = {
      operation: "control", service, actor: fingerprint(host.actor.toLowerCase()), item, request: id, descriptor,
      scope, policy, evidence, payload: context.effect, effect, result: fingerprint(decision ?? null),
      target: fingerprint(issue), rule: fingerprint([operation,installation]),
      correlation: origin.handover, parent: origin.receipt, source: request.subject,
      projects: origin.projects.map(fingerprint).sort(), session: sessionKey(context.execution.session),
      attempt: fingerprint(context.execution.attempt), kind: allow ? "allowed" : "blocked",
      reason: allow ? "allowed" : !permitted ? "authority" : denied ? "verification" : "unavailable",
    };
    if (!appendReceipt(cfg, { ...row, at: Date.now() }, id, fingerprint(row)) || !allow) return "held";

    // Resolve again after the decision is durable. Independently reread
    // originals after the resolver returns, including any withdrawal.
    const absent = target.observe() === undefined;
    const fresh = resolve(), current = fresh && engineeringDecision(fresh, operation);
    const final = resolve(), latest = final && engineeringInput(final, operation);
    const live = final && currentConfig(final.load());
    if (!absent || !fresh || !final || !live || live.dataDir !== cfg.dataDir || fresh.actor !== final.actor ||
        current?.outcome !== "allow" || current.coverage !== "enforced" || !bound(query, current) ||
        fingerprint(current.rules) !== fingerprint(decision.rules) || !bound(query, latest) ||
        !authorised(live, final.actor, context) || Date.now() >= Math.min(decision.expiresAt,current.expiresAt)) {
      appendReceipt(cfg, { ...row, kind: "blocked", reason: "changed", at: Date.now() }, fingerprint([id,"changed"]));
      return "held";
    }
    const claim = { ...row, kind: "dispatch", reason: "claimed" };
    if (!appendReceipt(cfg, { ...claim, at: Date.now() }, effect, fingerprint(claim))) return "held";
    pending = true;
    if (!retained(cfg, claim, effect) || Date.now() >= Math.min(decision.expiresAt,current.expiresAt))
      return "uncertain";
    target.apply();
    return reconcile(cfg, claim, target) === "duplicate" ? "applied" : "uncertain";
  } catch { return pending ? "uncertain" : "held"; }
}
