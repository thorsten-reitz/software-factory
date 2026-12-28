// One witnessed attempt per independent pickup. Keep scenario content and
// program output out of the public projection and reporting channel.
import { activeWorkspace } from "../admin/workspace-store.ts";
import { registration, sessionKey, sessionLimited } from "./agent-limits.ts";
import type { Config } from "./config.ts";
import type { EngineeringHost, Execution, Observation } from "./engineering-contract.ts";
import { engineeringFacts } from "./engineering-evidence.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { readFossAccess } from "./foss-access.ts";
import { pendingImplementation } from "./publication-observation.ts";
import { readPublication, type PublicationReceiver } from "./publication-receiver.ts";
import type { PublicationRecord } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { issueScope } from "./security-work-item.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Stage = "accepted" | "rework" | "unresolved" | "failed";
type Example = { criterion: string; scenario: string; observation: Observation };
export type Acceptance = {
  execution: Execution; worker: string; origin: string; checked: string; publication: string; grantRevision: string;
  build: Execution; assessor: string; builder: string; startedAt: number; limit: number; returns: number;
  count: number; examples: Example[]; stage?: Stage;
};
export const acceptanceStore = (cfg: Config, execution: Execution) =>
  sessionStore<Acceptance>(cfg, fingerprint(["supervised-acceptance/v1", execution]));

export function acceptanceStage(results: string[], returns: number, limit: number): Stage {
  if (!results.length || results.some(r => r !== "success" && r !== "failure")) return "failed";
  if (!results.includes("failure")) return "accepted";
  return returns < limit ? "rework" : "unresolved";
}

export function acceptanceEvidence(cfg: Config, actor: string, record: Acceptance): EngineeringHost {
  const { examples, execution, builder } = record;
  const { change } = examples[0].observation;
  return {
    load: () => cfg, actor, visible: () => false, decide: () => undefined,
    current: () => ({ change, execution, builder, checks: examples.map(e => e.observation.check),
      actor: change.origin.actor, policy: change.origin.policy, effect: fingerprint(record) }),
    original: check => examples.find(e => e.observation.check.control === check.control)?.observation ?? "missing",
  };
}

export function acceptanceSummary(record: Acceptance) {
  const { stage, examples, limit, returns } = record;
  const next = stage === "rework" ? "builder" : stage === "accepted" || stage === "unresolved" ? "reviewer" : "operator";
  const reason = stage === "accepted" ? "independent-pass" : stage === "unresolved" ? "limit" :
    stage === "rework" ? "criterion" : "interrupted";
  return { stage: stage ?? "interrupted", reason, next, tested: false as const,
    remaining: Math.max(0, limit - returns - Number(stage === "rework")),
    holds: stage === "accepted" ? ["remote-checks", "human-review"] : [reason],
    examples: examples.map(({ criterion, observation }) => ({
      criterion, result: observation.result, reference: fingerprint(observation),
    })) };
}

// Only a closed set of feedback can be proposed to #247. It still needs
// independent approval of the exact public envelope and recipient.
export function acceptanceFeedback(record: Acceptance, language: "en" | "de"): { summary: string; body?: string } | undefined {
  const de = language === "de";
  const ids = [...new Set(record.examples.filter(e => e.observation.result === "failure").map(e => e.criterion))].join(", ");
  switch (record.stage) {
    case "accepted":
      return de ? { summary: "Die unabhängigen Prüfungen waren erfolgreich.", body: "CI und menschliche Prüfung stehen aus." } :
        { summary: "Independent examples passed.", body: "Remote checks and human review remain pending." };
    case "rework":
    case "unresolved": {
      const last = record.stage === "unresolved";
      return de ? {
        summary: ids + (last ? " bleibt offen. Die Nacharbeit ist ausgeschöpft." : " erfordert Nacharbeit."),
        body: "Zusammenhängende Komponenten auch bei übereinstimmenden Endpunkten getrennt zählen.",
      } : {
        summary: ids + (last ? " remains unresolved. The rework limit was reached." : " requires rework."),
        body: "Count separate connected components even when all road endpoints match.",
      };
    }
    case "failed":
      return { summary: de ? "Die unabhängige Prüfung wurde unterbrochen." : "Independent verification was interrupted." };
  }
}

// The only proof consumed by reporting, completion and the next phase.
// A prior success or matching PR number cannot cover another head.
export function currentDecision(cfg: Config, actor: string, origin: EngineeringOrigin, record: Acceptance,
    publication: PublicationRecord, receiver: PublicationReceiver) {
  const { execution, examples, stage, builder, assessor } = record;
  const { map, revision } = activeWorkspace(cfg), { repo, number } = origin.issue;
  const access = readFossAccess(cfg, issueScope(map, revision, repo, number), record.grantRevision, Date.now());
  const grant = registration(cfg, sessionKey(execution.session));
  if (!grant || grant.parent || grant.owner.toLowerCase() !== actor.toLowerCase() || grant.repo !== repo || grant.issue !== number ||
      sessionLimited(cfg, execution.session) || !origin.projects.every(p => access.some(e => e.project === p))) return;
  if (!stage || record.origin !== fingerprint(origin) || record.limit !== cfg.maxReworks ||
      record.publication !== publication.reference || record.checked !== publication.checked ||
      fingerprint(record.build) !== fingerprint(publication.execution) || execution.phase !== "accept" ||
      execution.session === record.build.session || builder !== publication.target.identity ||
      assessor !== publication.assessor || assessor.toLowerCase() === builder.toLowerCase() ||
      !examples.length || examples.length > record.count || stage !== "failed" && examples.length !== record.count ||
      stage !== acceptanceStage(examples.map(e => e.observation.result), record.returns, record.limit)) return;
  const head = pendingImplementation({ cfg, actor, origin }, publication, readPublication(receiver));
  if (!head || examples.some(({ observation: o }) => o.check.kind !== "acceptance" || o.check.producer !== assessor ||
      o.check.revision !== head.pr.head || fingerprint(o.check.execution) !== fingerprint(execution) ||
      fingerprint(o.change) !== fingerprint(head.observation.change))) return;
  const facts = engineeringFacts(acceptanceEvidence(cfg, actor, record))?.facts;
  if (!facts || facts.length !== examples.length || facts.some((f, i) =>
    f.result !== examples[i].observation.result || f.reference !== fingerprint(examples[i].observation))) return;
  return { ...acceptanceSummary(record), reference: fingerprint(record), pr: head.pr, execution, build: record.build,
    observations: examples.map(e => e.observation) };
}
