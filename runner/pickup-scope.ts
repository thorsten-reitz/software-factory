// Host inputs only. A polling response, webhook or retry is a wake-up,
// never a source of identity, execution authority or a new attempt.
import { specificationPin } from "../admin/workspace-handover.ts";
import { activeWorkspace } from "../admin/workspace-store.ts";
import { currentConfig, type Config, type Phase } from "./config.ts";
import type { Execution } from "./engineering-contract.ts";
import { engineeringEligibility } from "./engineering-eligibility.ts";
import { engineeringOrigin, type EngineeringOrigin } from "./engineering-origin.ts";
import { reservation } from "./handover-store.ts";
import type { PublicationReceiver } from "./publication-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { issueScope } from "./security-work-item.ts";
import { previewHandover, type HandoverHost } from "./supervised-handover.ts";

export type PickupPlan = {
  issue: EngineeringOrigin["issue"]; open: boolean; labelled: boolean;
  dependencies: string;
  // An explicit, reviewed phase decision. A changed dependency graph,
  // worker or predecessor cannot silently replace a pending decision.
  decision: {
    handover: string; policy: string; dependencies: string; worker: string; eligibility?: string;
    phase: Phase; validUntil: number; previous?: string; rework?: true;
  };
};
export type Lease = { execution: Execution; token: string };
export type PickupHost = {
  handover: HandoverHost;
  implementation?: PublicationReceiver;
  inspect(): PickupPlan | undefined;
  worker?: {
    registration: string;
    kind: "recording"; revision: string; deployment: "staging" | "test"; target: string;
    // Notifications are local instrumentation. The durable worker record
    // is the start, even if its notification is lost.
    started?(execution: Execution): void;
    owned?(lease: Lease): void;
  };
  visible(login: string): boolean;
};
export type Reason = "unbound" | "unavailable" | "stale" | "access" | "runtime" | "expired" | "policy" |
  "dependency" | "clarification" | "review" | "validation" | "capacity" | "stopped" | "recovery" | "paused";

export function identity(host: PickupHost) {
  const { handover } = host;
  const cfg = currentConfig(handover.load()), plan = handover.resolve();
  if (!plan) return;
  const pin = specificationPin(plan.ref), row = reservation(cfg, plan.ref.repo, pin);
  if (!row?.issue || row.conflict) return;
  return { cfg, plan, request: row.request, pin };
}

type Selection = {
  cfg: Config; origin: EngineeringOrigin; decision: PickupPlan["decision"]; reason?: Reason;
};

// The authenticated #137 host re-resolves the exact reviewed content,
// current project permissions, evidence and approvals. Never republish.
export function selection(host: PickupHost): Selection | undefined {
  const item = identity(host);
  if (!item) return;
  const { cfg, plan } = item;
  const { handover, worker } = host;
  const origin = handover.producer && engineeringOrigin(cfg, plan.ref, handover.producer);
  const observed = structuredClone(host.inspect());
  if (!origin || !observed || fingerprint(observed.issue) !== fingerprint(origin.issue)) return;
  const { decision } = observed;
  if (!decision || decision.handover !== origin.handover || !["check", "build", "accept"].includes(decision.phase) ||
      !Number.isSafeInteger(decision.validUntil) || typeof decision.dependencies !== "string" ||
      !/^[0-9a-f]{64}$/.test(decision.dependencies) || typeof decision.worker !== "string" || !decision.worker.trim() ||
      decision.previous !== undefined && !/^[0-9a-f]{64}$/.test(decision.previous) ||
      decision.rework !== undefined && decision.rework !== true) return;
  const hold = (reason?: Reason): Selection => ({ cfg, origin, decision, reason });
  if (observed.open === false || observed.labelled === false) return hold("stopped");
  if (observed.open !== true || observed.labelled !== true) return hold("unavailable");
  if (decision.policy !== origin.policy || plan.mode !== "supervised") return hold("policy");
  if (Date.now() >= decision.validUntil) return hold("expired");
  if (decision.dependencies !== observed.dependencies) return hold("dependency");
  if (!worker || worker.kind !== "recording" || worker.revision !== decision.worker ||
      worker.target !== origin.installation.target || worker.deployment !== origin.installation.deployment ||
      origin.route !== "recording") return hold("runtime");
  // The issue can acquire its own restrictions after publication. Reopen
  // that decision as well as the original specification on every claim.
  const { map, revision } = activeWorkspace(cfg), { repo, number } = origin.issue;
  const placement = engineeringEligibility(cfg, issueScope(map, revision, repo, number), handover.registry?.(repo));
  if (!placement.allowed || placement.revision !== decision.eligibility) return hold("policy");
  const preview = previewHandover({ ...handover, load: () => cfg, resolve: () => plan });
  switch (preview.reason) {
    case "confirmed": return hold();
    case "prerequisite": return hold(preview.pending[0] ?? "validation");
    case "access": case "paused": case "policy": case "unavailable": return hold(preview.reason);
    case "approval": return hold("review");
    default: return hold("stale");
  }
}
