// Host contract with #137. The workspace can return only an opaque preview
// reference. This slice has a recording producer and no execution adapter.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { validSource } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import {
  handoverBinding, specificationPin, specifications,
  type Handover, type HandoverProvider, type SpecificationRef,
} from "../admin/workspace-handover.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { appendReceipt, hasReceipt, inspectHistory } from "./action-history.ts";
import { validExecution } from "./agent-mandates.ts";
import { currentConfig, isPaused, type Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { engineeringEligibility, fossEngineeringInputs } from "./engineering-eligibility.ts";
import { abortUnsent, handoverSpecHeld, reservation, reserveHandover, settleHandover } from "./handover-store.ts";
import { trustedByRunner } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Evidence } from "./security-evidence.ts";
import { localPolicy } from "./security-local.ts";
import { resolvePolicy } from "./security-policy.ts";
import { resolveProvenance, type SourceRef } from "./security-provenance.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import { engineeringStatus } from "./workbench-routing.ts";
import { supervisionMode, type Registry } from "./supervised-activation.ts";
import { queue } from "./supervised-queue.ts";

type Publication = { title: string; body: string; labels: string[] };
type Prerequisite = "dependency" | "clarification" | "review" | "validation";
type Plan = {
  ref: SpecificationRef; delivery?: string; defaultBranch: string; head: string; contentDigest: string;
  mode: "legacy" | "supervised"; pending: Prerequisite[];
  title: string; body: string; outgoing: SourceRef; audience: string;
  grantRevision: string; evidence: Evidence[];
};
type Observation = { request: string; payload: string; issue: NonNullable<Handover["issue"]> };
type Producer = {
  kind: "recording"; revision: string; deployment: "test" | "staging"; target: string; repoId: string; audience: string;
  // The receiver proves which numbers already existed before publication.
  existing(): number[];
  create(request: string, publication: Publication): Promise<void>;
  // Read the independently observed result by request, never by title or label.
  observe(request: string): Observation[];
};
export type HandoverHost = {
  registry?: Registry;
  load(): Config; actor: string;
  // Host-owned reviewed draft, target, disclosure evidence and source lookups.
  resolve(): Plan | undefined;
  sources: Pick<HandoverProvider, "list" | "provenance">;
  producer?: Producer;
};

const version = "factory-handover-route/v1";
const service = fingerprint(version);
export { service as handoverService };
type Confirmation = { format: typeof version; request: string };
type Reason = "access" | "stale" | "source" | "prerequisite" | "policy" | "approval" |
  "unavailable" | "paused" | "conflict" | "pending" | "confirmed" | "independent" | "ready";
type Preview = {
  format: typeof version; route: "held" | "legacy" | "supervised"; reason: Reason;
  pending: Prerequisite[]; approvals: { action: string; measure: string; verified: boolean }[];
  policyRevision?: string; scope?: string;
  producer?: "recording"; confirmation?: Confirmation;
};
const held = (reason: Reason): Preview => ({ format: version, route: "held", reason, pending: [], approvals: [] });
const text = (s: string) => typeof s === "string" && s.trim().length > 0 && s.isWellFormed();

function resolve(host: HandoverHost, beforeDispatch = false) {
  const cfg = currentConfig(host.load());
  const member = workspacePrincipal(cfg, host.actor);
  const plan = member && host.resolve();
  if (!member || !plan) return { preview: held("access") };
  const { ref, defaultBranch, head, contentDigest, mode, audience, outgoing, grantRevision } = plan;
  const { repo, project, generation, repoId, work, path } = ref;
  const grant = member.repositories.find(g => g.repo === repo && g.projects.includes(project));
  if (!grant?.answer || !trustedByRunner(cfg, member.login, repo, readRunnerState(cfg).login) ||
      projectGenerations(cfg, member.revision).get(project) !== generation)
    return { preview: held("access") };
  const actor = member.login.toLowerCase(), projects = grant.projects;
  const scope = { login: actor, project, generation, repo, projects };
  const pin = specificationPin(ref);
  const sources = host.sources;
  const provider: HandoverProvider = { list: (s, pins) => sources.list(s, pins), provenance: s => sources.provenance(s),
    records: () => [], history: () => undefined };
  if (!specifications(provider, scope, [pin], false).length ||
      !text(defaultBranch) || ref.commit !== head || contentDigest !== ref.source.fingerprint ||
      !text(grantRevision) || !text(audience)) return { preview: held("stale") };
  const delivery = plan.delivery === undefined ? undefined : deliveryStore(cfg.dataDir, project, generation).detail(plan.delivery);
  if (plan.delivery !== undefined && delivery?.state !== "planned") return { preview: held("stale") };
  if (isPaused(cfg, repo)) return { preview: held("paused") };
  if (!Array.isArray(plan.pending) || !plan.pending.every(p => ["dependency", "clarification", "review", "validation"].includes(p)))
    return { preview: held("unavailable") };

  // Never serialise a draft, a conversation, internal delivery attributes or
  // an arbitrary caller-supplied object into the outgoing issue.
  const publication: Publication = { title: plan.title, body: plan.body, labels: [cfg.label] };
  const payload = fingerprint(publication);
  if (!text(plan.title) || !text(plan.body) || !text(cfg.label) ||
      plan.body.split("\n", 1)[0] !== "Spec: " + path || outgoing.fingerprint !== payload)
    return { preview: held("source") };
  const provenance = resolveProvenance({
    ...sources.provenance(scope), scope: { repo, issue: work, projects },
    refs: [outgoing], audience, destination: "github-issues",
  });
  if (provenance.status !== "allow" || !provenance.refs.some(p => p.recordDigest === ref.source.recordDigest))
    return { preview: held("source") };

  // A specification has its own work-item namespace. It has no issue number
  // yet. Evaluate the same two actions as a handover in security-actions.ts.
  const { map, revision } = activeWorkspace(cfg);
  if (revision !== member.revision) return { preview: held("stale") };
  const policyScope = { ...issueScope(map, revision, repo, work), workItem: policyWorkItem(repo, "specification", work) };
  const placement = engineeringEligibility(cfg, policyScope, mode === "supervised" ? host.registry?.(repo) : undefined,
    provenance.refs, provenance.handling.deploymentRules);
  if (!placement.allowed) return { preview: held("policy") };
  const inputs = { operation: "handover", sourceRevision: head, payloadDigest: payload,
    destination: "github-issues", audience, resource: repo, grantRevision };
  const data = { ...localPolicy(cfg)(policyScope, "send"), author: actor, inputs, evidence: plan.evidence };
  const decisions = (["send", "review-access"] as const).map(action =>
    resolvePolicy(policyScope, action, data, cfg.securityProfiles, false, { usesModel: false, usesTool: false }));
  if (decisions.some(d => d.projects.some(p => p.mode === "foss")) && !fossEngineeringInputs(provenance.handling))
    return { preview: held("source") };
  const approvals = decisions.flatMap(d => d.checks.map(c => ({
    action: d.action, measure: c.measure.id, verified: c.verified,
  })));
  const policy = fingerprint([...decisions.map(d => d.policyRevision), ...(placement.revision ? [placement.revision] : [])]);
  const preview: Preview = { ...held("unavailable"), pending: [...plan.pending], approvals,
    policyRevision: policy, scope: fingerprint([project, generation, projects, pin, delivery?.id]) };
  if (plan.pending.length) return { preview: { ...preview, reason: "prerequisite" as const } };
  if (decisions.some(d => !d.ready))
    return { preview: { ...preview, reason: decisions.every(d => d.policyReady) ? "approval" as const : "policy" as const } };

  // An independent Legacy preview can never be confirmed on this endpoint.
  if (mode === "legacy") {
    if (handoverSpecHeld(cfg, repo, path)) return { preview: held("conflict") };
    if (engineeringStatus(cfg, repo).mode === "legacy")
      return { preview: { ...preview, route: "legacy" as const, reason: "independent" as const } };
    return { preview };
  }
  const producer = host.producer, installation = cfg.agentExecution;
  if (mode !== "supervised" || !installation || !validExecution(installation) ||
      !producer || producer.kind !== "recording" || !["test", "staging"].includes(installation.deployment) ||
      producer.target !== installation.target || producer.deployment !== installation.deployment ||
      producer.repoId !== repoId || producer.audience !== audience || !text(producer.revision)) return { preview };

  // A disabled or draining host may still observe an existing handover.
  // Admission of the actual job independently checks the current queue.
  const existing = reservation(cfg, repo, pin);
  const q = !existing || beforeDispatch ? queue(cfg) : undefined;
  const modeNow = q && supervisionMode(cfg, host, plan, q);
  if (modeNow !== "enabled" && !existing) return { preview };
  const currentActivation = q?.route(repo)?.review;
  const activation = existing ? existing.activation : currentActivation;
  const evidence = fingerprint(decisions.map(d => d.checks));
  const request = fingerprint({ version, actor, revision, projects, pin, defaultBranch, head, contentDigest,
    delivery: delivery && [delivery.id, delivery.revision], payload, audience, grantRevision, policy, evidence,
    sources: provenance.refs, handling: provenance.handling, mode, deployment: installation.deployment,
    target: installation.target, producer: producer.revision, activation });
  preview.route = "supervised";
  preview.reason = "ready";
  preview.producer = "recording";
  preview.confirmation = { format: version, request };
  return { preview, ready: { cfg, ref, request, pin, actor, projects, policy, evidence, payload,
    audience, publication, producer, modeNow, activation, currentActivation, existing } };
}

type Ready = NonNullable<ReturnType<typeof resolve>["ready"]>;
export function previewHandover(host: HandoverHost): Preview {
  try {
    const { preview, ready } = resolve(host);
    if (!ready) return preview;
    const { cfg, ref, request } = ready;
    const prior = ready.existing;
    if (prior) {
      if (prior.conflict || prior.request !== request) return held("conflict");
      return held(prior.issue && hasReceipt(cfg, once(request, "observed")) ? "confirmed" : "pending");
    }
    return handoverSpecHeld(cfg, ref.repo, ref.path) ? held("conflict") : preview;
  } catch { return held("unavailable"); }
}

// The #195 reader still checks the receipt, provenance and current reader
// permissions. A link lookup never calls the producer.
export function handoverRecords(cfg: Config, ref: SpecificationRef): Handover[] {
  const pin = specificationPin(ref), row = reservation(cfg, ref.repo, pin);
  if (!row) return [];
  const base = { format: "factory-handover/v1" as const, pin, request: row.request };
  return row.issue && !row.conflict && hasReceipt(cfg, once(row.request, "observed"))
    ? [{ ...base, status: "confirmed", issue: row.issue }] :
    [{ ...base, status: "unresolved" }];
}

export type HandoverReceiver = Pick<Producer, "kind" | "revision" | "deployment" | "target" | "repoId" | "audience">;
export function receiverKey(p: HandoverReceiver) {
  return fingerprint([p.kind, p.revision, p.deployment, p.target, p.repoId, p.audience]);
}
const once = (request: string, phase: "pending" | "observed") => fingerprint([version, request, phase]);

function pending(r: Ready) {
  const { cfg, ref, request, actor, projects, policy, evidence, payload, audience, pin, producer } = r;
  const { result, ...binding } = handoverBinding(ref, { format: "factory-handover/v1", pin, request,
    status: "pending" }, projects);
  const row = { ...binding, operation: "handover", service, actor: fingerprint(actor), policy, evidence,
    audience: fingerprint(audience), payload, correlation: request, attempt: request, at: Date.now(),
    kind: "pending", reason: "publication", grant: receiverKey(producer) };
  // Only the exclusive reservation winner can send. A previous, definitely
  // unsent attempt can have left the same immutable intent in history.
  const key = once(request, "pending");
  return appendReceipt(cfg, row, key, binding.descriptor) ||
    inspectHistory(cfg, binding.item).rows.some(r => r.request === request && r.service === service &&
      r.kind === "pending" && r.descriptor === binding.descriptor && r.grant === row.grant && r.payload === payload);
}

type Result = "confirmed" | "pending" | "conflict" | "stale" | "held" | "cancelled";

// Host-only recovery by #137. The reviewed head or member may since have
// changed. Use only the archived pin, original installation and witnessed
// intent. This operation cannot create, return issue data or grant access.
export function reconcileHandover(snapshot: Config, ref: SpecificationRef, producer: Producer):
    "held" | "pending" | "confirmed" | "conflict" {
  try {
    const cfg = currentConfig(snapshot), installation = cfg.agentExecution;
    if (!installation || !validExecution(installation) || installation.deployment === "production" ||
        producer.kind !== "recording" || producer.target !== installation.target ||
        producer.deployment !== installation.deployment || producer.repoId !== ref.repoId) return "held";
    const pin = specificationPin(ref), prior = reservation(cfg, ref.repo, pin);
    if (!prior) return "held";
    if (prior.conflict) return "conflict";
    const { request } = prior;
    const item = fingerprint(policyWorkItem(ref.repo, "specification", ref.work));
    const intent = inspectHistory(cfg, item).rows.find(r => r.request === request && r.service === service &&
      r.operation === "handover" && r.kind === "pending" && r.grant === receiverKey(producer));
    if (!intent || !intent.payload) return "held";
    const rows = producer.observe(request);
    if (!rows.length) return "pending";
    const issue = rows[0].issue;
    if (rows.some(row => row.request !== request || row.payload !== intent.payload ||
        fingerprint(row.issue) !== fingerprint(issue)) || !validSource(issue) || issue.type !== "issue" ||
        issue.repo !== ref.repo || issue.repoId !== ref.repoId ||
        Object.keys(issue).some(k => !["repo", "repoId", "type", "number", "sourceId"].includes(k))) {
      settleHandover(cfg, ref.repo, request);
      return "conflict";
    }
    // Bind the identity exclusively before claiming an observed result.
    // If interrupted between writes, replay completes the receipt only.
    if (!settleHandover(cfg, ref.repo, request, issue))
      return reservation(cfg, ref.repo, pin)?.conflict ? "conflict" : "pending";
    const { sequence, ...fields } = intent;
    const key = once(request, "observed"), result = fingerprint([intent.descriptor, issue]);
    const receipt = { ...fields, at: Date.now(), kind: "observed", reason: "observed", result };
    return appendReceipt(cfg, receipt, key, result) || hasReceipt(cfg, key, result) ? "confirmed" : "pending";
  } catch { return "held"; }
}

// Only the trusted #137 service calls this after explicit human confirmation.
// Reopening a reservation may reconcile a lost reply, never repeat creation.
export async function confirmHandover(host: HandoverHost, confirmation: Confirmation | null): Promise<Result> {
  if (confirmation === null) return "cancelled";
  try {
    const { ready } = resolve(host);
    if (!ready || fingerprint(confirmation) !== fingerprint({ format: version, request: ready.request }))
      return "stale";
    const { cfg, ref, request, pin, producer } = ready;
    const reopen = (): Result => {
      const prior = reservation(cfg, ref.repo, pin);
      if (!prior) return handoverSpecHeld(cfg, ref.repo, ref.path) ? "conflict" : "held";
      return prior.request === request ? reconcileHandover(cfg, ref, producer) : "conflict";
    };
    if (reservation(cfg, ref.repo, pin)) return reopen();
    if (ready.modeNow !== "enabled") return "held";
    if (!reserveHandover(cfg, { repo: ref.repo, request, pin, path: ref.path, existing: producer.existing(),
        activation: ready.activation }))
      return reopen();
    let sent = false;
    try {
      if (!pending(ready)) return "held";
      const current = resolve(host, true).ready;
      if (!current || current.modeNow !== "enabled" || current.currentActivation !== ready.activation ||
          current.request !== request ||
          current.cfg.dataDir !== cfg.dataDir) return "stale";
      sent = true;
      await current.producer.create(request, current.publication);
    } catch { return sent ? "pending" : "held"; }
    finally {
      if (!sent && !abortUnsent(cfg, ref.repo, request)) throw Error("Reservation held");
    }
    return reconcileHandover(cfg, ref, producer);
  } catch { return "held"; }
}
