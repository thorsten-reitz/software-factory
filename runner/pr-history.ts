// Runner-owned record of one handover and PR. A revision may leave the
// actionable queue. It never becomes the original for a later revision.
import type { CheckGet } from "./check-provider.ts";
import type { CheckScope } from "./check-scope.ts";
import type { Change, Result } from "./engineering-contract.ts";
import { engineeringHistory } from "./engineering-evidence.ts";
import { acceptanceHistory, type Attempt } from "./pr-acceptance-history.ts";
import { observeMerge, type MergeObservation } from "./pr-merge.ts";
import { readReviews, validReviewers, type ReviewLedger } from "./pr-reviews.ts";
import { prSnapshot, type PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Original = {
  control: string; reference: string; revision: string; at: number; expiresAt: number; result: Result;
};
type Revision = {
  scope: string; policy: string; requirements: string; specification: string; tree: string;
  base: string; head: string; testedMerge?: string; changedAt?: number; checks: Original[];
};
type Merged = Extract<MergeObservation,{ state:"merged" }>;
type Record = {
  revisions: Revision[]; reviews: ReviewLedger; merge: MergeObservation;
  // The immutable occurrence remains available through a later outage.
  confirmed?: Merged; conflict?: true;
};
export type PrHistory = Record & {
  change: Change; attempts: Attempt[]; scope: string;
  packaging: "unknown"; publication: "unknown"; deployment: "unknown";
};

function journal(s: CheckScope) {
  const { origin, pr } = s.change;
  return sessionStore<Record>(s.cfg, fingerprint(["pr-history/v1",origin.installation,origin.route,
    origin.project,origin.generation,origin.projects,origin.issue,origin.handover,pr!.number,pr!.sourceId]));
}
function scopeOf(s: CheckScope) {
  const reviewers = s.watch.history!.reviewers.map(r => [r.nodeId,r.login.toLowerCase()]).sort();
  return fingerprint(["pr-review-scope/v1",s.change,s.effect,s.requirements,s.publication.target.baseRef,reviewers]);
}
function enabled(s: CheckScope) {
  const h = s.watch.history;
  return h && validReviewers(h.reviewers) && Array.isArray(h.readers) &&
    h.readers.every(r => typeof r === "string") && h.reviewers.every(r => r.login.toLowerCase() !== s.builder.toLowerCase());
}

function unavailable(reviews: ReviewLedger, s: CheckScope): ReviewLedger {
  return { ...reviews,status:"unavailable",
    decisions:reviews.decisions.map(d => d.state === "current" ? { ...d,state:"unknown",reason:"unavailable" } : d),
    renewals:s.watch.history!.reviewers.map(r => ({ login:r.login,reason:"unavailable" })) };
}

// Use the same credential, repository and time budget as #281. Compare the
// PR metadata across all reads, even if the push happens between providers.
export async function observeHistory<T>(s: CheckScope, get: CheckGet, checks:(get:CheckGet) => Promise<T>) {
  if (!enabled(s)) throw Error("Unavailable PR history registration");
  const previous = journal(s).read(), scope = scopeOf(s);
  const { pr } = s.change, { baseRef,headRef } = s.publication.target;
  // GitHub binds a review to the head only. A delayed first sighting
  // predating a known change of scope cannot acquire the new binding.
  const last = previous?.value.revisions.at(-1);
  const changedAt = last?.scope === scope ? last.changedAt :
    previous?.value.revisions.some(r => r.head === pr!.head) ? Date.now() : undefined;
  let pin: string | undefined, changed = false;
  const read: CheckGet = async path => {
    const data = await get(path);
    if (path === "/repos/" + pr!.repo + "/pulls/" + pr!.number) {
      const p = data as { id:number; state:string; merged:boolean; merged_at:string | null; merge_commit_sha:string | null;
        user:{ node_id:string;login:string }; base:{ ref:string;sha:string }; head:{ ref:string;sha:string } };
      const live = fingerprint([p.id,p.state,p.merged,p.merged_at,p.merge_commit_sha,p.user?.node_id,
        p.user?.login,p.base?.ref,p.head?.ref,p.base?.sha,p.head?.sha]);
      pin ??= live;
      if (pin !== live || p.base?.ref !== baseRef || p.head?.ref !== headRef ||
          p.user?.login?.toLowerCase() !== s.builder.toLowerCase()) changed = true;
    }
    return data;
  };
  const batch = await checks(read);
  const reviews = await readReviews(s.change,s.watch.history!.reviewers,previous?.value.reviews,read,scope,changedAt);
  const merge = await observeMerge(s.change,baseRef,read);
  if (changed) throw Error("PR changed during observation");
  return { batch,history:{ previous,scope,merge,reviews,changedAt } };
}
type Collected = Awaited<ReturnType<typeof observeHistory>>["history"];

// Only proved originals enter the retained index. A previously empty or
// interrupted import can be completed by replaying the same poll.
export function saveHistory(s: CheckScope, source: PrSource, collected: Collected) {
  const { previous,scope,merge } = collected, prior = previous?.value;
  const { pr,origin,candidate } = s.change;
  const revisions = prior?.revisions.slice() ?? [];
  const last = revisions.at(-1);
  const row: Revision = { scope,changedAt:collected.changedAt,policy:origin.policy,requirements:s.requirements,
    specification:origin.specification.pin,tree:candidate!.tree!,base:pr!.base,head:pr!.head,
    ...(pr!.merge && { testedMerge:pr!.merge }), checks:last?.scope === scope ? [...last.checks] : [] };
  // A merge may race the first history poll or recovery of an interrupted
  // #281 import. Recover exact witnessed attempts even for a closed PR.
  const snapshot = prSnapshot(source);
  if (!snapshot) return;
  const pins = new Map<string,{ control:string; expiresAt:number }>();
  const receipts = engineeringHistory(snapshot.host,s.actor,(login,subject,control,o) => {
    if (o.check.kind !== "check" || !source.permitted(login,subject,control,o)) return false;
    pins.set(o.reference,{ control,expiresAt:o.expiresAt });
    return true;
  });
  for (const { state,reference,revision,observedAt,result } of receipts) {
    if (state === "conflict" || row.checks.some(c => c.reference === reference)) continue;
    row.checks.push({ ...pins.get(reference)!,reference,revision,at:observedAt,result });
  }
  if (last?.scope === scope) revisions.pop();
  revisions.push(row);
  const confirmed = prior?.confirmed ?? (merge.state === "merged" ? merge : undefined);
  const conflict = prior?.conflict || confirmed && merge.state !== "unavailable" &&
    (merge.state !== "merged" || merge.original !== confirmed.original);
  const reviews = conflict || merge.state === "unavailable" || merge.state === "stale" && collected.reviews.status === "current"
    ? unavailable(collected.reviews,s) : collected.reviews;
  const next: Record = { revisions,reviews,merge:conflict ? { state:"unavailable" } : merge,
    ...(confirmed && { confirmed }), ...(conflict && { conflict:true }) };
  if (prior && fingerprint(prior) === fingerprint(next)) return previous!.version;
  const version = previous?.version ?? 0;
  if (journal(s).append(version,next,Date.now())) return version + 1;
}

// Recheck current access and independent retained-record permission. No
// network calls, provider refresh, queue mutation or decision on this path.
export function loadHistory(s: CheckScope, source: PrSource, login: string,
    fresh: (version:number) => boolean): PrHistory | undefined {
  if (!enabled(s) || !s.watch.history!.readers.includes(login) || !source.permitted(login,s.change)) return;
  const saved = journal(s).read(), scope = scopeOf(s);
  if (!saved || saved.value.revisions.at(-1)?.scope !== scope) return;
  const snapshot = prSnapshot(source);
  if (!snapshot) return;
  const attempts = acceptanceHistory(s.cfg,s.change.origin,s.publication,login,
    (actor,ref) => source.visible(actor,ref));
  if (!attempts) return;
  const record = saved.value;
  // The history grant covers only the exact references observed for this
  // handover. Re-evaluate session access, integrity and retention via #243.
  const expected = new Set(record.revisions.flatMap(r => r.checks.map(c => c.reference)));
  const allowed = new Set(engineeringHistory(snapshot.host,login,(_user,_subject,_control,o) =>
    expected.has(o.reference)).filter(o => o.state !== "conflict").map(o => o.reference));
  const revisions = record.revisions.map(r => ({ ...r,checks:r.checks.filter(c => allowed.has(c.reference)) }));
  if (!source.permitted(login,s.change) || journal(s).read()?.version !== saved.version) return;
  const current = fresh(saved.version);
  return { ...record,scope,change:structuredClone(s.change),revisions,attempts,
    confirmed:record.conflict ? undefined : record.confirmed,
    reviews:current ? record.reviews : unavailable(record.reviews,s),
    merge:current ? record.merge : { state:"unavailable" },
    packaging:"unknown",publication:"unknown",deployment:"unknown" };
}
