// Permission, a local commit, a branch tip and an observed pull are
// separate facts. A matching ref alone cannot settle a lost reply.
import { validSource } from "../admin/workspace-contribution-store.ts";
import type { Authority } from "./checkout-scope.ts";
import type { EngineeringHost, Observation } from "./engineering-contract.ts";
import { engineeringFacts, importEngineeringEvidence } from "./engineering-evidence.ts";
import { pullRevision, type PublicationEffect, type PublishedPull } from "./publication-effects.ts";
import type { RemotePublication } from "./publication-receiver.ts";
import type { PublicationRecord, PublicationRow } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";

const same = (left: unknown, right: unknown) => fingerprint([left]) === fingerprint([right]);

function seen(remote: RemotePublication, row: PublicationRow) {
  const matches = remote.writes.filter(w => w.effect.key === row.key), first = matches[0];
  if (matches.length !== 1 || !row.intent || first.effect.kind !== row.kind ||
      fingerprint(first.effect) !== row.payload || row.payload !== row.intent.payload ||
      !/^[a-f0-9]{32}$/.test(first.reference) ||
      remote.writes.some(w => w !== first && w.reference === first.reference) ||
      row.observed && row.observed.reference !== first.reference) return;
  return first;
}

function matchesPull(pull: PublishedPull, e: PublicationEffect) {
  const { issue, prior } = e;
  return validSource(pull) && pull.type === "pr" && pull.number !== issue.number && pull.sourceId !== issue.sourceId &&
    (!prior || prior.number === pull.number && prior.sourceId === pull.sourceId) &&
    same(pull, { repo: issue.repo, repoId: issue.repoId, number: pull.number, type: "pr", sourceId: pull.sourceId,
      base: e.base, head: e.head, baseRef: e.baseRef, headRef: e.headRef, author: e.identity,
      open: true, title: e.title, body: e.body });
}

export function observePublication(remote: RemotePublication | undefined, record: PublicationRecord, index: 1 | 2) {
  if (!remote?.complete || !remote.open || !same(remote.target, record.target) || remote.head !== record.head) return;
  const push = seen(remote, record.rows[1]);
  if (!push || push.pull) return;
  if (index === 1) return push;
  const write = seen(remote, record.rows[2]), [pull] = remote.pulls;
  if (!write?.pull || remote.pulls.length !== 1 || !same(pull, write.pull) ||
      !matchesPull(pull, write.effect) || record.pull && !same(record.pull, pull)) return;
  return write;
}

type Reader = Pick<Authority, "cfg" | "actor" | "origin">;
function observation(a: Reader, record: PublicationRecord, row: PublicationRow) {
  const { target, execution, tree, head, pull } = record;
  const { intent, observed, kind, payload, key } = row;
  if (!intent || !observed || intent.actor !== a.origin.actor || record.origin !== fingerprint(a.origin)) return;
  const pr = pull && (kind === "create" || kind === "update") ? pullRevision(pull) : undefined;
  const change = { origin: a.origin, candidate: { tree, commit: head }, ...(pr && { pr }) };
  const check = { control: pr ? "publication" : "publication-" + kind, kind: "effect" as const,
    producer: target.identity, source: fingerprint(target), execution, run: key, attempt: execution.attempt, revision: head };
  const original: Observation = { format: "factory-engineering-observation/v1", change, check,
    startedAt: intent.at, observedAt: observed.at, expiresAt: observed.at + 3600000, raw: "observed",
    result: "success", original: fingerprint([row, change]) };
  const host: EngineeringHost = {
    load: () => a.cfg, actor: a.actor, visible: () => false, decide: () => undefined, original: () => original,
    current: () => ({ change, execution, checks: [check], actor: a.origin.actor,
      policy: a.origin.policy, builder: "engineering-worker", effect: payload }),
  };
  return { host, original };
}

// Reconstruct the exact #248 observation for read-only verification. This
// does not consult a live PR, grant access or write an evidence receipt.
export { observation as publicationObservation };

export function archivePublication(a: Authority, record: PublicationRecord, row: PublicationRow) {
  const result = observation(a, record, row);
  return !!result && importEngineeringEvidence(result.host) === "recorded";
}

// A scoped input to #249 and #250. Consume the observed publication, not
// a URL supplied by a job. No CI, acceptance or merge claim is implied.
export function pendingImplementation(a: Reader, record: PublicationRecord, remote?: RemotePublication) {
  if (!record.reference || !record.pull || !observePublication(remote, record, 2)) return;
  const result = observation(a, record, record.rows[2]);
  if (!result) return;
  const fact = engineeringFacts(result.host)?.facts[0];
  if (fact?.result !== "success" || fact.reference !== fingerprint(result.original)) return;
  const { baseRef, headRef } = record.target;
  return { status: "pending" as const, tested: false as const, baseRef, headRef,
    pr: pullRevision(record.pull), tree: record.tree, parent: record.parent,
    execution: record.execution, reference: record.reference, observation: result.original,
    receipts: record.rows.map(r => ({ kind: r.kind, payload: r.payload, reference: r.observed!.reference })) };
}
