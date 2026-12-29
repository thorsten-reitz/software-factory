// Join only a newly authorised #282 history and its raw #281 snapshot.
// Neither a saved reference nor the browser projection can supply a check.
import { acceptanceEvidence, acceptanceStore } from "./acceptance-store.ts";
import { sessionKey } from "./agent-limits.ts";
import { registeredChecks, watchId } from "./check-scope.ts";
import { currentConfig, type Config } from "./config.ts";
import type { Observation } from "./engineering-contract.ts";
import { engineeringFacts } from "./engineering-evidence.ts";
import type { PrHistory } from "./pr-history.ts";
import { validReviewers } from "./pr-reviews.ts";
import type { PrSnapshot } from "./pr-source.ts";
import { publicationStore } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { queue } from "./supervised-queue.ts";

// The history reader verifies the report, pickup chain and original access
// grants. Resolve the exact private originals for the last accepted attempt
// only. The attempt summary itself must never become a new observation.
function acceptance(cfg: Config, history: PrHistory, snapshot: PrSnapshot): Observation[] {
  const last = history.attempts.at(-1);
  if (last?.phase !== "accept" || last.result !== "accepted" || last.expiresAt <= Date.now()) return [];
  const { execution:build, change:{ origin,candidate,pr }, builder,effect } = snapshot.context;
  const job = queue(cfg).latest(origin.handover);
  if (!job || job.stopped || job.confirmed?.outcome !== "passed" || job.previous !== build.attempt ||
      fingerprint(job.origin) !== fingerprint(origin) || job.execution.phase !== "accept" ||
      job.execution.session === build.session || sessionKey(job.execution.session) !== last.session ||
      fingerprint(job.execution.attempt) !== last.attempt || last.actor.toLowerCase() === builder.toLowerCase() ||
      last.head !== pr!.head || last.base !== pr!.base || last.tree !== candidate!.tree ||
      last.specification !== origin.specification.pin || last.policy !== origin.policy) return [];
  const saved = acceptanceStore(cfg,job.execution).read(), record = saved?.value;
  if (saved?.version !== 2 || !record || record.stage !== "accepted" || record.publication !== effect ||
      record.origin !== fingerprint(origin) || fingerprint(record) !== job.confirmed.reference ||
      fingerprint(record.build) !== fingerprint(build) || fingerprint(record.execution) !== fingerprint(job.execution) ||
      record.assessor !== last.actor || record.builder !== builder || record.count !== last.references.length ||
      !record.count || record.examples.length !== record.count) return [];
  const facts = engineeringFacts(acceptanceEvidence(cfg,origin.actor,record))?.facts;
  const originals = record.examples.map(e => e.observation);
  if (!facts || facts.length !== originals.length || originals.some((o,i) =>
    facts[i].result !== "success" || facts[i].reference !== last.references[i] ||
    fingerprint(o) !== last.references[i] || o.check.kind !== "acceptance" || o.check.producer !== last.actor ||
    o.check.revision !== last.head || fingerprint(o.check.execution) !== fingerprint(job.execution))) return [];
  return originals;
}

export function transitionHistory(snapshot: Config, history: PrHistory, batch: PrSnapshot) {
  try {
    const cfg = currentConfig(snapshot);
    const { change,execution,actor,builder,policy,effect } = batch.context;
    const { origin,pr,candidate } = change;
    const { reviews,merge,confirmed,scope } = history, latest = history.revisions.at(-1);
    if (!pr || !candidate?.tree || candidate.commit !== pr.head || !latest || latest.scope !== scope ||
        latest.policy !== policy || policy !== origin.policy || actor !== origin.actor ||
        latest.head !== pr.head || latest.base !== pr.base || latest.testedMerge !== pr.merge ||
        latest.specification !== origin.specification.pin || latest.tree !== candidate.tree ||
        latest.requirements !== batch.requirements || fingerprint(change) !== fingerprint(history.change)) return;
    const registry = registeredChecks(cfg), watch = registry?.watches.get(watchId(pr.repoId,pr.number));
    if (!registry || !watch?.history || !validReviewers(watch.history.reviewers) ||
        !watch.history.readers.includes(watch.actor) || !watch.readers.includes(watch.actor) ||
        !Number.isSafeInteger(watch.expiresAt) || watch.expiresAt <= Date.now() ||
        fingerprint(watch.actor) !== actor || fingerprint(watch.origin) !== fingerprint(origin) ||
        fingerprint(watch.execution) !== fingerprint(execution) || watch.merge !== pr.merge) return;
    const publication = publicationStore(cfg,execution).read()?.value;
    if (!publication || publication.reference !== effect || publication.target.identity !== builder ||
        publication.pull?.sourceId !== pr.sourceId || publication.head !== pr.head) return;
    const branch = publication.target.baseRef;
    const landed = merge.state === "merged" && confirmed && merge.head === pr.head && merge.base === pr.base &&
      merge.branch === branch && fingerprint(merge) === fingerprint(confirmed);
    const current = origin.route === "supervised" && !history.conflict && reviews.status === "current" &&
      (merge.state === "open" && !confirmed || !!landed);
    // A dismissal or withdrawal changes the ledger even when the immutable
    // original approval reference remains unchanged.
    const reviewRefs = [...reviews.decisions.map(d => d.reference),fingerprint([scope,reviews])];
    const active = reviews.decisions.filter(d => d.state === "current");
    const complete = current && !reviews.renewals.length && active.length === watch.history.reviewers.length &&
      watch.history.reviewers.every(r => active.some(d => d.nodeId === r.nodeId && d.login === r.login.toLowerCase() &&
        d.eligible && d.verdict === "approved" && !d.endedAt && d.login !== builder.toLowerCase() &&
        fingerprint(d.login) !== actor && d.head === pr.head && d.base === pr.base && d.branch === branch &&
        d.scope === scope && d.policy === policy && d.at <= Date.now() && d.at >= (latest.changedAt ?? 0) &&
        (!confirmed || d.at <= confirmed.mergedAt)));
    // Repeated provider reads must not reset the validity clock. Every
    // required approval must still be within the registered evidence TTL.
    const approvalAt = complete ? Math.min(...active.map(d => d.at)) : undefined;
    const approvalExpiresAt = approvalAt === undefined ? undefined :
      Math.min(watch.expiresAt,approvalAt + registry.ttlMs);
    const approved = approvalExpiresAt !== undefined && Date.now() < approvalExpiresAt;
    const originals = current ? acceptance(cfg,history,batch) : [];
    return { current,approved,reviewRefs,acceptance:originals,
      ...(complete && { approvalAt,approvalExpiresAt }),
      expiresAt:Math.min(watch.expiresAt,...originals.map(o => o.expiresAt)),
      ...(current && landed && { observedMerge:confirmed!.original }) };
  } catch { return; }
}
