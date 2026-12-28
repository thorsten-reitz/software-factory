// Supervised publication has no live receiver. The host owns every input,
// from the verified candidate through the exact recorded PR revision.
import { checkoutAuthority, type CheckoutHost } from "./checkout-scope.ts";
import type { Observation } from "./engineering-contract.ts";
import type { Lease } from "./pickup-scope.ts";
import { publicationAuthority, type PublicationPolicy } from "./publication-authority.ts";
import { publicationEffects, pullRevision, type PublicationEffect, type PublicationPlan } from "./publication-effects.ts";
import { observedCommit, writeCommit } from "./publication-git.ts";
import { archivePublication, observePublication, pendingImplementation } from "./publication-observation.ts";
import { canPublish, readPublication, sendPublication, type PublicationReceiver } from "./publication-receiver.ts";
import { previousPublication, publicationStore, type PublicationRecord } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { bindCandidate, boundCandidate, verifiedCandidate } from "./supervised-build.ts";
import { supervisedDispatch } from "./supervised-pickup.ts";
import { observationLease } from "./supervised-reconciliation.ts";
import { reportStore } from "./supervised-report-store.ts";

export type PublicationHost = {
  checkout: CheckoutHost; receiver: PublicationReceiver; policy: PublicationPolicy;
  resolve(): PublicationPlan | undefined;
  // Offline fault injection. No data or capability is passed to the hook.
  afterCommit?(): void;
};

function hold(reason: "ownership" | "candidate" | "target" | "changed" | "verification" |
    "policy" | "reconcile" | "evidence" | "recovery", effect?: PublicationEffect["kind"]) {
  return { status: "held" as const, reason, effect, next: reason === "policy" ? "reviewer" :
    reason === "candidate" || reason === "verification" ? "builder" : "operator" };
}

async function publish(host: PublicationHost, lease: Lease, reconcileOnly = false) {
  const { checkout, receiver } = host, { execution } = lease;
  const a = checkoutAuthority(checkout, lease);
  if (!a || execution.phase !== "build") return hold("ownership");
  const { cfg, origin, repository } = a;
  const plan = structuredClone(host.resolve());
  if (!plan || plan.baseRef !== checkout.pickup.handover.resolve()?.defaultBranch) return hold("target");
  const { issue, revision, identities, audience, board } = plan.report;
  const recipient = fingerprint([issue, revision, identities, audience, board]);
  const journal = publicationStore(cfg, execution), previous = journal.read();
  if (reconcileOnly && !previous) return hold("reconcile");
  let version = previous?.version ?? 0;
  const candidate = verifiedCandidate(checkout, lease, previous?.value.head);
  if (!candidate) return hold("candidate");
  const { parent, tree } = candidate.frozen;
  const prior = previousPublication(a)?.pull;
  const prepared = publicationEffects(origin, plan, execution, parent, tree, candidate.changes, prior);
  if (!prepared) return hold("target");
  const { target, input, commit, push, pull } = prepared, { head } = commit;
  const binding = fingerprint([origin, execution, a.worker, candidate.reference, plan, commit, push, pull]);
  const record: PublicationRecord = previous?.value ?? {
    origin: fingerprint(origin), binding, execution, target, parent, tree, head, recipient,
    assessor: identities.accept, checked: candidate.frozen.checked, priorPull: prior && fingerprint(pullRevision(prior)),
    rows: [commit, push, pull].map(e => ({ kind: e.kind, key: e.key, payload: fingerprint(e) })),
  };
  if (record.binding !== binding) return hold("changed");
  const reporting = () => {
    const report = reportStore(cfg, execution).read()?.value;
    if (!report) return true;
    if (report.recipient !== recipient) return false;
    if (report.state === "answered" || report.progress && report.state === "published")
      return !report.pull || report.pull === record.priorPull;
    return !!record.reference && !!record.pull && report.state === "published" &&
      ["built", "updated"].includes(report.stage) && report.pull === fingerprint(pullRevision(record.pull));
  };
  if (!reporting()) return hold("target");
  const save = () => {
    if (!journal.append(version, record, Date.now())) throw Error("Publication checkpoint unavailable");
    version++;
  };
  const live = () => {
    const now = checkoutAuthority(checkout, lease);
    return !!now && now.worker === a.worker && now.repository === repository && now.cfg.dataDir === cfg.dataDir &&
      fingerprint(now.origin) === record.origin && host.receiver === receiver && host.checkout === checkout &&
      fingerprint([host.resolve()]) === fingerprint([plan]) && reporting() &&
      checkout.pickup.handover.resolve()?.defaultBranch === target.baseRef;
  };
  function available(effect: PublicationEffect) {
    const remote = readPublication(receiver);
    if (!remote || !canPublish(remote, effect.kind === "commit" ? push : effect)) return false;
    return effect.kind === "commit" || observedCommit(repository, input) &&
      (effect.kind === "push" || !!observePublication(remote, record, 1));
  }

  // The exclusive journal append consumes exactly one approved request.
  // If interrupted, a subsequent owner may observe it but never resend it.
  function apply(index: 0 | 1 | 2, effect: PublicationEffect, checks: Observation[]) {
    const { kind } = effect, row = record.rows[index];
    const uncertain = () => {
      if (!row.observed && !row.unknown) {
        row.unknown = true;
        save();
      }
      return hold("reconcile", kind);
    };
    if (row.payload !== fingerprint(effect) || !live()) return hold("changed", kind);
    if (!row.intent) {
      if (reconcileOnly || !supervisedDispatch(checkout.pickup)) return hold("reconcile", kind);
      if (!available(effect)) return hold("target", kind);
      const proof = publicationAuthority(checkout, lease, host.policy, effect, checks);
      if (!proof || !live() || !supervisedDispatch(checkout.pickup)) return hold("policy", kind);
      row.intent = { ...proof, at: Date.now() };
      save();
      function guard() {
        if (!available(effect)) return false;
        const current = publicationAuthority(checkout, lease, host.policy, effect, checks);
        return !!current && fingerprint(proof) === fingerprint(current) && live() && supervisedDispatch(checkout.pickup);
      }
      try {
        if (index === 0) {
          writeCommit(repository, input, guard);
          host.afterCommit?.();
        } else sendPublication(receiver, effect, guard);
      } catch { return uncertain(); }
    } else {
      // Retain the original claim. A later owner needs the same valid
      // disclosure and scope before relying on the receiver's result.
      const current = publicationAuthority(checkout, lease, host.policy, effect, checks);
      if (!current || fingerprint({ ...current, at: row.intent.at }) !== fingerprint(row.intent))
        return hold("policy", kind);
    }

    if (!live()) return hold("ownership", kind);
    let reference: string;
    if (index === 0) {
      if (!observedCommit(repository, input)) return uncertain();
      reference = head;
    } else {
      const observed = observePublication(readPublication(receiver), record, index);
      if (!observed) return uncertain();
      reference = observed.reference;
      if (index === 2) record.pull = observed.pull;
    }
    if (!row.observed) {
      delete row.unknown;
      row.observed = { reference, at: Date.now() };
      save();
    }
    if (row.observed.reference !== reference || !archivePublication(a, record, row)) return hold("evidence", kind);
  }

  const local = apply(0, commit, candidate.checks);
  if (local) return local;
  if (!record.rows[1].intent && (reconcileOnly || !supervisedDispatch(checkout.pickup))) return hold("reconcile", "push");
  if (!record.rows[1].intent && (await bindCandidate(checkout, lease, head)).status !== "bound")
    return hold("verification", "commit");
  const bound = boundCandidate(checkout, lease, head);
  if (!bound || bound.frozen.tree !== tree || !live()) return hold("verification", "push");
  const branch = apply(1, push, bound.checks);
  if (branch) return branch;
  const implementation = apply(2, pull, bound.checks);
  if (implementation) return implementation;
  if (!record.reference) {
    if (!live() || !observePublication(readPublication(receiver), record, 2)) return hold("changed");
    record.reference = fingerprint([binding, bound.reference, record.rows, record.pull]);
    save();
  }
  return pendingImplementation(a, record, readPublication(receiver)) ?? hold("evidence");
}

export async function publishCandidate(host: PublicationHost, lease: Lease) {
  try { return await publish(host, structuredClone(lease)); }
  catch { return hold("recovery"); }
}

// Observe only. In particular, recovering the push must not create a PR,
// and observing the commit must not launch another verification job.
export async function reconcilePublication(host: PublicationHost, lease: Lease) {
  try { return await publish(host, observationLease(lease), true); }
  catch { return hold("recovery"); }
}

// Supply #247 and #249 with an observed revision, never a builder URL.
// A moved head, competing pull or edited body invalidates the projection.
export function implementationHead(host: Pick<PublicationHost, "checkout" | "receiver">, lease: Lease) {
  try {
    const accept = lease.execution.phase === "accept";
    const a = checkoutAuthority(host.checkout, lease, !accept);
    if (!a || !accept && lease.execution.phase !== "build") return;
    const record = accept ? previousPublication(a) : publicationStore(a.cfg, lease.execution).read()?.value;
    if (record) return pendingImplementation(a, record, readPublication(host.receiver));
  } catch { return; }
}
