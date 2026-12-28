// The host starts with a separate #244 owner. It reads the witnessed #246
// scenarios and #248 publication. No test or verdict is accepted from a job.
import { acceptanceCommand } from "./acceptance-sandbox.ts";
import { acceptanceEvidence, acceptanceStage, acceptanceStore, currentDecision, type Acceptance } from "./acceptance-store.ts";
import { registerSession } from "./agent-limits.ts";
import { matchesCandidate } from "./candidate-git.ts";
import { checkoutAuthority, type CheckoutHost } from "./checkout-scope.ts";
import { dispatchTool } from "./checkout-tools.ts";
import { prepareTree } from "./checkout-tree.ts";
import type { Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import type { Lease } from "./pickup-scope.ts";
import { pendingImplementation } from "./publication-observation.ts";
import { readPublication } from "./publication-receiver.ts";
import { previousPublication } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { assessmentRevision } from "./spec-assessment.ts";
import { reportStore } from "./supervised-report-store.ts";
import { acceptanceScenarios } from "./supervised-specification.ts";

const held = (reason: "ownership" | "revision" | "scenarios" | "question" | "interrupted" | "evidence") =>
  ({ status: "held" as const, reason, next: reason === "question" ? "owner" : "operator" });

async function run(host: CheckoutHost, lease: Lease) {
  const { execution } = lease, receiver = host.pickup.implementation;
  const initial = checkoutAuthority(host, lease, false);
  if (!initial || !receiver || execution.phase !== "accept" || !initial.profile.acceptance ||
      initial.prior.some(p => p.execution.session === execution.session)) return held("ownership");
  const { cfg, actor, origin, worker, repository, profile, prior } = initial;
  const { identity, publication, checked, image, timeoutMs } = initial.profile.acceptance;
  const source = previousPublication(initial), limit = cfg.maxReworks;
  const build = prior.at(-1);
  if (!source?.reference || !build || source.reference !== publication || source.reference !== build.reference ||
      source.assessor !== identity || source.checked !== checked || identity.toLowerCase() === source.target.identity.toLowerCase() ||
      fingerprint(build.execution) !== fingerprint(source.execution) || !Number.isSafeInteger(limit) || limit < 0)
    return held("revision");
  const latest = () => pendingImplementation({ cfg, actor, origin }, source, readPublication(receiver));
  const head = latest();
  if (!head || !matchesCandidate(repository, head.parent, head.tree, head.pr.head)) return held("revision");
  const review = acceptanceScenarios(host, lease);
  if (!review || review.checked !== checked || !review.scenarios.length || review.scenarios.length > profile.maxCalls ||
      review.scenarios.some(s => !s.probe || !acceptanceCommand({ ...s.probe, image, timeoutMs }) ||
        !profile.files.some(f => f.path === s.probe!.path))) return held("scenarios");
  const spec = origin.specification.path;
  const original = prepareTree(repository, head.pr.head, [spec]);
  try {
    if (assessmentRevision(original.read(spec)) !== review.revision ||
        digest(original.read(spec)) !== profile.files.find(f => f.path === spec)?.source.fingerprint) return held("revision");
  } finally { original.dispose(); }

  const reports = reportStore(cfg, execution);
  const ready = () => {
    const r = reports.read()?.value;
    return !r || r.state === "answered" || r.state === "published" && r.progress;
  };
  const journal = acceptanceStore(cfg, execution), before = journal.read();
  if (!before && !ready()) return held("question");
  if (!before) registerSession(cfg, { session: execution.session, repo: origin.issue.repo, issue: origin.issue.number, owner: actor });
  function eligible() {
    const a = checkoutAuthority(host, lease);
    return a && a.actor === actor && a.worker === worker && a.repository === repository &&
      a.cfg.dataDir === cfg.dataDir && a.cfg.maxReworks === limit && host.pickup.implementation === receiver &&
      fingerprint(a.origin) === fingerprint(origin) && latest()?.reference === publication ? a : undefined;
  }
  const a = eligible();
  if (!a) return held("ownership");
  const returns = prior.slice(prior.findLastIndex(p => p.execution.phase === "check") + 1)
    .filter(p => p.execution.phase === "accept" && p.outcome === "rework").length;
  if (returns > limit) return held("revision");
  const record: Acceptance = before?.value ?? {
    origin: fingerprint(origin), worker, execution, checked, publication, build: source.execution, grantRevision: profile.grantRevision,
    assessor: identity, builder: source.target.identity, startedAt: Date.now(), limit, returns,
    examples: [], count: review.scenarios.length,
  };
  if (before) {
    if (!record.stage || record.worker !== worker || record.returns !== returns ||
        record.count !== review.scenarios.length || record.examples.some((e, i) =>
          e.scenario !== fingerprint(review.scenarios[i]))) return held("interrupted");
  } else {
    // Reserve once before executing any private example. Never redispatch
    // after a crash with an unknown outcome, including on reattachment.
    if (!journal.append(0, record, record.startedAt)) return held("interrupted");
    for (const [index, scenario] of review.scenarios.entries()) {
      const probe = { ...scenario.probe!, image, timeoutMs };
      const tree = prepareTree(repository, head.pr.head, [probe.path]);
      const start = Date.now(), pin = fingerprint(scenario);
      const valid = () => !!eligible() && ready();
      let receipt: Awaited<ReturnType<typeof dispatchTool>>;
      try {
        receipt = await dispatchTool(a, execution, tree, { tool: "test" }, index, valid,
          { name: scenario.id, revision: head.pr.head, probe });
      } finally { tree.dispose(); }
      const at = Date.now();
      const result = !receipt?.report || receipt.input !== receipt.output ? "missing" :
        receipt.reply.status === "passed" ? "success" : "failure";
      const observation: Observation = {
        format: "factory-engineering-observation/v1", change: head.observation.change,
        check: { control: "acceptance-" + scenario.id, kind: "acceptance", producer: identity,
          source: fingerprint([checked, worker, pin]), execution, attempt: execution.attempt,
          run: fingerprint([execution, publication, pin]), revision: head.pr.head },
        startedAt: start, observedAt: at, expiresAt: at + 3600000, result,
        raw: result === "missing" ? "interrupted" : result === "success" ? "matched" : "mismatch",
        original: fingerprint([pin, publication, receipt?.request, receipt?.input, receipt?.report, result]),
      };
      record.examples.push({ scenario: pin, criterion: scenario.criterion, observation });
      if (result === "missing") break;
    }
    record.stage = acceptanceStage(record.examples.map(e => e.observation.result), returns, limit);
    if (!journal.append(1, record, Date.now())) return held("interrupted");
  }
  if (!eligible() || !matchesCandidate(repository, head.parent, head.tree, head.pr.head)) return held("revision");
  if (importEngineeringEvidence(acceptanceEvidence(cfg, actor, record)) !== "recorded") return held("evidence");
  const result = currentDecision(cfg, actor, origin, record, source, receiver);
  return result ? { status: record.stage!, ...result } : held("evidence");
}

export async function verifyImplementation(host: CheckoutHost, lease: Lease) {
  try { return await run(host, structuredClone(lease)); }
  catch { return held("interrupted"); }
}
