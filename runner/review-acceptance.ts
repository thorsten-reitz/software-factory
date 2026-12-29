// #214 links private examples to the independent #249 originals. A
// report can describe a claim, but cannot choose a verdict or a run.
import { acceptanceEvidence, acceptanceStore, currentDecision } from "./acceptance-store.ts";
import { registration, sessionKey } from "./agent-limits.ts";
import { currentConfig, type Config } from "./config.ts";
import { engineeringHistory } from "./engineering-evidence.ts";
import { readPrHistory, type PrLocator } from "./pr-evidence.ts";
import { prSnapshot, type PrSource } from "./pr-source.ts";
import type { PublicationReceiver } from "./publication-receiver.ts";
import { publicationStore } from "./publication-store.ts";
import type { ReviewEvidence, ReviewEvidenceRef } from "./review-evidence.ts";
import type { ReviewOrigin } from "./review-journal.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";
import type { ReportPlan } from "./supervised-report-event.ts";

const same = (a: unknown, b: unknown) => fingerprint([a]) === fingerprint([b]);
const prefix = "acceptance-";

// Run at publication time, before the independent pickup is completed.
// The report plan and publication receiver both come from the runner.
export function reviewedAcceptance(snapshot: Config, plan: ReportPlan, receiver: PublicationReceiver) {
  try {
    const cfg = currentConfig(snapshot), { origin, execution, pr, stage } = plan;
    if (!pr || execution.phase !== "accept" || origin.route !== "recording" ||
        origin.installation.deployment === "production") return;
    const q = queue(cfg), job = q.latest(origin.handover);
    const saved = acceptanceStore(cfg, execution).read(), record = saved?.value;
    const outcome = stage === "accepted" ? "passed" : stage === "rework" ? "rework" : "failed";
    if (!job?.started || job.stopped || !same(job.origin, origin) || !same(job.execution, execution) ||
        saved?.version !== 2 || !record || record.stage !== stage || !same(record.execution, execution) ||
        job.confirmed && (job.confirmed.reference !== fingerprint(record) || job.confirmed.outcome !== outcome)) return;
    const { build, assessor, builder, examples } = record;
    const previous = q.jobs.find(j => j.origin.handover === origin.handover && j.execution.attempt === job.previous);
    const publication = publicationStore(cfg, build).read()?.value;
    const owner = registration(cfg, sessionKey(execution.session))?.owner;
    if (!owner || fingerprint(owner.toLowerCase()) !== origin.actor || !publication ||
        previous?.confirmed?.outcome !== "passed" || previous.stopped || !same(previous.origin, origin) ||
        previous.confirmed.reference !== publication.reference || !same(previous.execution, build) ||
        build.phase !== "build" || build.attempt === execution.attempt || !same(publication.target.issue, origin.issue)) return;
    const proof = currentDecision(cfg, owner, origin, record, publication, receiver);
    if (!proof || !same(proof.pr, pr) || new Set(examples.map(e => e.scenario)).size !== examples.length ||
        examples.some(({ observation: o, scenario }) => !o.check.control.startsWith(prefix) ||
          o.check.control.length === prefix.length || o.check.attempt !== execution.attempt ||
          o.check.source !== fingerprint([record.checked, record.worker, scenario]) ||
          o.check.run !== fingerprint([execution, publication.reference, scenario])) ||
        queue(cfg).version !== q.version) return;
    return { builder, producer: assessor, stage,
      checks: examples.map(({ criterion, observation: o }) => ({
        criterion, scenario: o.check.control.slice(prefix.length), result: o.result,
        ref: { control: o.check.control, revision: o.check.revision, reference: fingerprint(o) },
      })) };
  } catch { return; }
}

// The installed CI watch deliberately omits private acceptance checks.
// Reopen the reader's own #282 history grant, then require the #243
// original for that exact independent session. Never borrow gate access.
export function retainedAcceptance(source: PrSource, login: string, target: PrLocator,
    base: string, ref: ReviewEvidenceRef, account?:ReviewOrigin): ReviewEvidence | undefined {
  try {
    if (!source.history || !ref.control.startsWith(prefix) || ref.revision !== target.head) return;
    const snapshot = prSnapshot(source);
    if (!snapshot || snapshot.context.checks.some(c => c.control === ref.control)) return;
    const { change } = snapshot.context, { origin, pr } = change;
    if (!pr || origin.route === "legacy") return;
    const history = () => readPrHistory(source, login, { ...target, head: pr.head });
    const grant = history();
    if (!grant || !same(grant.change, change) || !source.visible(login, ref.reference)) return;
    const rows = grant.attempts;
    const index = rows.findIndex(a => a.references.includes(ref.reference));
    const build = rows[index - 1], attempt = rows[index];
    if (!build || build.phase !== "build" || build.result !== "built" || attempt.phase !== "accept" ||
        build.actor.toLowerCase() === attempt.actor.toLowerCase() || build.session === attempt.session ||
        build.attempt === attempt.attempt || build.rework !== attempt.rework ||
        ![build, attempt].every(a => a.head === target.head && a.base === base && a.tree === attempt.tree &&
          a.policy === origin.policy && a.specification === origin.specification.pin)) return;
    const cfg = currentConfig(source.load()), job = queue(cfg).jobs.find(j =>
      sessionKey(j.execution.session) === attempt.session && fingerprint(j.execution.attempt) === attempt.attempt);
    if (!job?.confirmed || job.stopped || job.execution.phase !== "accept" || !same(job.origin, origin)) return;
    const saved = acceptanceStore(cfg, job.execution).read(), record = saved?.value;
    if (saved?.version !== 2 || !record || fingerprint(record) !== job.confirmed.reference ||
        record.stage !== attempt.result || record.assessor !== attempt.actor || record.builder !== build.actor ||
        attempt.at !== Math.max(...record.examples.map(e => e.observation.observedAt)) ||
        attempt.expiresAt !== Math.min(...record.examples.map(e => e.observation.expiresAt)) ||
        sessionKey(record.build.session) !== build.session || fingerprint(record.build.attempt) !== build.attempt ||
        !same(record.execution, job.execution) || !same(record.examples.map(e => fingerprint(e.observation)), attempt.references)) return;
    const host = { ...acceptanceEvidence(cfg, source.actor, record), visible: snapshot.host.visible };
    const facts = engineeringHistory(host, login, (_, subject, control, o) =>
      o.reference === ref.reference && control === ref.control && o.check.kind === "acceptance" &&
      (account?.phase !== "acceptance" || account.producer === o.check.producer &&
        (!account.attempt || account.attempt === job.execution.attempt) && (!account.run || account.run === o.check.run)) &&
      o.check.revision === target.head && o.check.producer === attempt.actor && same(o.check.execution, job.execution) &&
      same(subject.origin, origin) && same(subject.candidate, { tree: attempt.tree, commit: target.head }) &&
      same(subject.pr, { repo: pr.repo, repoId: pr.repoId, sourceId: pr.sourceId, type: "pr", number: pr.number,
        head: target.head, base }));
    if (facts.length !== 1 || !same(history(), grant) || prSnapshot(source)?.pin !== snapshot.pin ||
        !source.permitted(login, change) || !source.visible(login, ref.reference)) return;
    const [fact] = facts;
    const state = fact.state === "conflict" || grant.conflict ? "conflict" :
      fact.state === "stale" || Date.now() >= attempt.expiresAt || index !== rows.length - 1 ||
      target.head !== pr.head || base !== pr.base || grant.merge.state === "stale" ? "stale" :
      fact.state === "missing" ? "missing" :
      grant.merge.state === "unavailable" || !["success", "failure"].includes(fact.state) ? "unavailable" : "verified";
    return { state, kind: "acceptance", route: origin.route,
      synthetic: origin.route === "recording" || origin.installation.deployment === "test",
      control: ref.control, revision: fact.revision, observedAt: fact.observedAt,
      ...(state === "verified" && { result: fact.result }) };
  } catch { return; }
}
