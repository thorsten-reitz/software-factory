// Private link between the consultant's handover, check, build and acceptance.
// No scenario, finding or checking transcript belongs in the builder's input.
import { checkoutAuthority, type Authority, type CheckoutHost } from "./checkout-scope.ts";
import type { Execution } from "./engineering-contract.ts";
import type { Lease } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import { eligibleFor } from "./sessions.ts";
import { assessSpecification, type SpecAssessment, type SpecEvaluator } from "./spec-assessment.ts";
import { runCheckout } from "./supervised-checkout.ts";
import { completePickup } from "./supervised-pickup.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Review = {
  origin: string; dependencies: string; execution: Execution; checkout: string;
  actor: string; at: number; assessment: SpecAssessment;
};
const reviews = (a: Authority, attempt: string) => sessionStore<Review>(a.cfg,
  fingerprint(["engineering-check/v1", a.origin.handover, attempt]));
const held = { status: "held", next: "revalidate" } as const;

// The host supplies the independent checker, never the builder's assessment.
// Resolve exactly one approved file through the normal guarded read path.
export async function checkSpecification(host: CheckoutHost, lease: Lease, evaluate: SpecEvaluator) {
  try {
    if (lease.execution.phase !== "check") return held;
    const a = checkoutAuthority(host, lease, false);
    if (!a) return held;
    const { origin } = a, { path, work } = origin.specification;
    let assessment: SpecAssessment | undefined;
    const checkout = await runCheckout(host, lease, reply => {
      if (!reply) return { tool: "read", path };
      if (reply.status === "ok" && reply.content) assessment = assessSpecification(reply.content, evaluate);
    });
    const live = checkoutAuthority(host, lease);
    if (!assessment || checkout.status !== "finished" || !live || live.worker !== a.worker ||
        fingerprint(live.origin) !== fingerprint(origin)) return held;
    const record: Review = { origin: fingerprint(origin), execution: lease.execution, checkout: checkout.reference,
      actor: origin.actor, at: Date.now(), dependencies: a.dependencies, assessment };
    const { status, next } = assessment;
    if (!reviews(a, lease.execution.attempt).append(0, record, record.at)) return held;
    const reference = fingerprint(record);
    const outcome = status === "approved" ? "passed" : status === "rejected" ? "failed" : status;
    if (!completePickup(host.pickup, lease, outcome, reference)) return held;
    return { status, next, work, handover: origin.handover, reference,
      ...(status === "approved" && { briefDigest: digest(canonicalJSON(assessment.brief)) }),
      ...(status === "clarification" && { questions: assessment.findings.map(f => f.detail),
        missing: assessment.dependencies.filter(d => d.state === "missing").map(d => d.issue) }),
      ...(status === "waiting" && { needs: assessment.dependencies.filter(d => d.state === "open").map(d => d.issue) }) };
  } catch { return held; }
}

function approved(a: Authority) {
  const prior = a.prior.findLast(p => p.execution.phase === "check");
  if (!prior || prior.outcome !== "passed") return;
  const row = reviews(a, prior.execution.attempt).read()?.value;
  if (row && fingerprint(row) === prior.reference && row.origin === fingerprint(a.origin) &&
      row.dependencies === a.dependencies && row.assessment.status === "approved" &&
      fingerprint(row.execution) === fingerprint(prior.execution)) return row;
}

export function builderInput(a: Authority) {
  const row = approved(a);
  if (!row || a.profile.phase !== "build" || !eligibleFor("build", "task")) return;
  const content = canonicalJSON(row.assessment.brief);
  if (digest(content) !== a.profile.build?.brief) return;
  return { content, revision: row.assessment.revision, checked: fingerprint(row) };
}

// #249 can obtain these only from its own eligible acceptance session.
export function acceptanceScenarios(host: CheckoutHost, lease: Lease) {
  try {
    if (lease.execution.phase !== "accept" || !eligibleFor("accept", "scenarios")) return;
    const a = checkoutAuthority(host, lease, false);
    const row = a && approved(a);
    if (!row || row.execution.session === lease.execution.session) return;
    return { checked: fingerprint(row), revision: row.assessment.revision,
      scenarios: structuredClone(row.assessment.scenarios) };
  } catch { return; }
}
