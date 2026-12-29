// One witnessed stream per delivery contribution and reviewed pipeline.
// Host reads can lose authority. A saved projection cannot restore it.
import type { ArtefactDecision, ArtefactView, Attempt, Runtime } from "./artefact-contract.ts";
import { pipelineScope, type Observations } from "./artefact-observations.ts";
import { approved } from "./artefact-policy.ts";
import { projectArtefacts } from "./artefact-view.ts";
import { installedCheckSource } from "./check-collector.ts";
import type { CheckScope } from "./check-scope.ts";
import type { Config } from "./config.ts";
import type { Change } from "./engineering-contract.ts";
import { engineeringHistory } from "./engineering-evidence.ts";
import { readPrHistory } from "./pr-evidence.ts";
import { prSnapshot, type PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { transitionHistory } from "./transition-history.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type ArtefactReport = {
  view:ArtefactView; change:Change; deliveryTarget:string; assessment:number;
  original:string; expiresAt:number; publishedAt?:number; subject?:string;
  // Original publication and rollout identities for delivery decisions.
  // Each read still requires a fresh independent runtime observation.
  deliveryProof?:{ release:string; environments:(string | undefined)[] };
  decisions:ArtefactDecision[]; binding:string; synthetic:boolean;
  last:Record<string,number>;
};
type Stream = {
  attempts:Attempt[]; last?:Runtime; observed:string[]; conflict?:true;
};
export type Ledger = {
  snapshot:Observations; streams:Stream[]; last:Record<string,number>;
  // A provider cannot silently reassign an immutable build or release.
  identities:Record<string,string>; conflict?:true;
  latest:Record<string,{ at:number; reference:string }>;
  build?:{ run:number; attempt:number };
};

const journal = (s:CheckScope,binding:string) =>
  sessionStore<Ledger>(s.cfg,fingerprint(["artefact-journal/v1",binding]));
const same = (a:unknown,b:unknown) => fingerprint([a]) === fingerprint([b]);

function update(s:CheckScope, stream:Stream, snapshot:Observations, i:number) {
  const row = snapshot.environments[i], { approvers } = s.watch.pipeline!.environments[i];
  for (const event of row.attempts ?? []) {
    const prior = stream.attempts.findLast(a => a.id === event.id);
    if (prior && same(prior,event)) continue;
    if (prior && (prior.status !== "pending" || !same({ ...prior,status:event.status },event))) {
      stream.conflict = true;
      continue;
    }
    if (stream.attempts.length >= 256) throw Error("Environment history is full");
    stream.attempts.push(event);
  }
  const current = row.runtime, last = stream.last;
  if (!current) return;
  // A timestamp in a cached successful response is not a new readback.
  if (last && (last.sequence >= current.sequence || last.at >= current.at || last.reference === current.reference)) {
    delete row.runtime;
    return;
  }
  stream.last = current;
  const event = row.attempts?.find(a => a.id === current.event);
  if (event?.status === "succeeded" && event.digest === current.digest && event.at <= current.at &&
      current.expiresAt > Date.now() && !stream.observed.includes(event.id)) {
    // A rollback requires a previously observed good generation and the
    // exact generation in service immediately before this restoration.
    if (event.operation === "rollback" && (!last || last.event !== event.previous || last.at >= event.at ||
        !stream.observed.includes(last.event) || !stream.attempts.some(a => a.status === "succeeded" &&
          a.at < last.at && a.id !== last.event && stream.observed.includes(a.id) && a.subject === event.subject &&
          a.digest === event.digest && snapshot.publication && a.at >= snapshot.publication.at &&
          approved({ ...a,policy:s.change.origin.policy,approvers },a.at)))) return;
    stream.observed.push(event.id);
  }
}

// Reuse the #251 backup and #183 checkpoint witness. Refresh failure leaves
// the disposable #281 freshness marker invalid, even across a restart.
export function saveArtefacts(s:CheckScope, snapshot:Observations) {
  const store = journal(s,snapshot.binding), before = store.read();
  const previous = before?.value;
  const row:Ledger = { ...previous,snapshot,
    last:{...previous?.last},identities:{...previous?.identities},latest:{...previous?.latest},
    streams:structuredClone(previous?.streams) ?? snapshot.environments.map(() => ({ attempts:[],observed:[] })) };
  function pin(key:string,value:unknown) {
    const id = fingerprint(key), result = fingerprint(value);
    if (row.identities[id] && row.identities[id] !== result) row.conflict = true;
    else row.identities[id] = result;
  }
  const { build,publication } = snapshot;
  if (build) {
    pin("build/" + build.run + "/" + build.attempt,build);
    if (row.build && (build.run < row.build.run || build.run === row.build.run && build.attempt < row.build.attempt)) {
      delete snapshot.build;
      delete snapshot.subject;
      snapshot.proofs = [];
    } else row.build = { run:build.run,attempt:build.attempt };
    row.last.build = Math.max(row.last.build ?? 0,build.at);
  }
  if (publication) {
    pin("release/" + publication.id,publication);
    if (publication.at < row.last.publication) delete snapshot.publication;
    row.last.publication = Math.max(row.last.publication ?? 0,publication.at);
  }
  snapshot.proofs = snapshot.proofs.filter(proof => {
    pin("proof/" + proof.reference,proof);
    const key = fingerprint([proof.subject,proof.control]), { at,reference } = proof;
    const latest = row.latest[key];
    if (latest && latest.at > at) return false;
    if (latest?.at === at && latest.reference !== reference) {
      row.latest[key] = { at,reference:"" };
      return false;
    }
    row.latest[key] = { at,reference };
    row.last[proof.kind] = Math.max(row.last[proof.kind] ?? 0,at);
    return true;
  });
  row.streams.forEach((stream,i) => update(s,stream,snapshot,i));
  if (before && same(before.value,row)) return before.version;
  const version = before?.version ?? 0;
  if (store.append(version,row,Date.now())) return version + 1;
}

// Both the #281 watch and #282 retained grant are rechecked. Never export
// the underlying credentials, actor grants, private inputs or service rows.
export function loadArtefacts(s:CheckScope, raw:PrSource, login:string,
    freshUntil:(version:number) => number):ArtefactReport | undefined {
  if (!s.watch.pipeline || !raw.permitted(login,s.change)) return;
  const pr = s.change.pr!, target = { ...pr,pr:pr.number,project:s.change.origin.project };
  const history = readPrHistory(raw,login,target), merge = history?.confirmed;
  if (!history || !merge || history.conflict || !same(history.change,s.change)) return;
  const scope = pipelineScope(s,merge);
  if (!scope) return;
  const store = journal(s,scope.binding), saved = store.read();
  if (!saved || saved.value.snapshot.merge !== merge.original || saved.value.snapshot.binding !== scope.binding) return;
  const batch = raw.read(), snap = prSnapshot(raw);
  if (!batch || !snap) return;
  const joined = transitionHistory(s.cfg,history,batch);
  const deadline = freshUntil(saved.version);
  const active = !!deadline && history.merge.state === "merged" && !saved.value.conflict;
  // A merge closes the Actions PR listing. Use the latest retained
  // original for every assessed matrix slot, never an older pass.
  const checks = history.revisions.at(-1)!.checks;
  const pinned = new Set(engineeringHistory(snap.host,login,(_,change,control,o) =>
    same(change,s.change) && batch.ci.some(job => job.check.control === control && same(o.check,job.check)))
    .filter(o => o.state !== "conflict").map(o => o.reference));
  const originals = s.expected.map(({check}) => checks.findLast(c => c.control === check.control));
  const until = Math.min(deadline,joined?.approvalExpiresAt ?? 0,joined?.expiresAt ?? 0,
    ...s.local.map(o => o.expiresAt),...originals.map(o => o?.expiresAt ?? 0));
  const engineering = !!joined?.approved && joined.observedMerge === merge.original && !!joined.acceptance.length &&
    until > Date.now() && joined.acceptance.every(o => o.observedAt <= merge.mergedAt) &&
    s.local.every(o => o.result === "success" && o.observedAt <= merge.mergedAt) &&
    originals.every((o,i) => o?.result === "success" && pinned.has(o.reference) &&
      o.revision === s.expected[i].check.revision && o.at <= merge.mergedAt);
  const result = projectArtefacts(s,scope,saved.value,active,engineering,engineering ? until : deadline);
  if (!raw.permitted(login,s.change) || store.read()?.version !== saved.version ||
      !same(readPrHistory(raw,login,target),history) || (active && deadline !== freshUntil(saved.version))) return;
  return result;
}

export function readArtefacts(cfg:Config,login:string,repoId:string,pr:number) {
  try {
    return installedCheckSource(cfg,repoId,pr)?.artefacts?.(login);
  } catch { return; }
}
