// Worker operations only. The recording has fixed, isolated receivers.
// A live observation needs separate authority and can never trigger a write.
import { engineeringDecision } from "./engineering-gates.ts";
import type { JourneyHost } from "./off-journey.ts";
import { prEvidenceHistory, readPrEvidence } from "./pr-evidence.ts";
import { prSnapshot } from "./pr-source.ts";
import { readRehearsal, rehearsalBinding, type RehearsalFacts, type RehearsalSource } from "./rehearsal-evidence.ts";
import { engineeringEvidence } from "./rehearsal-evidence-sources.ts";
import { fingerprint } from "./security-action-storage.ts";
import { supervisedImages } from "./supervised-compatibility.ts";

function verified(s:RehearsalSource, id:"grants"|"handover") {
  return readRehearsal(s).steps.some(row => row.id === id && row.state === "verified");
}

export async function guidedHandover(s:RehearsalSource, current=() => true):
    Promise<Pick<RehearsalFacts,"browser"|"handover"|"restriction">> {
  const allowed = () => current() && s.recording === true && s.repo === "off-demo/shared" && verified(s,"grants");
  if (!allowed())
    throw Error("Disposable handover unavailable");
  const {recordHandover} = await import("./guided-handover-recording.ts");
  return recordHandover(allowed);
}

// The OFF authority pins its own approved read scope and keeps custody of
// the #252 attachment. Neither grants nor domain findings come from the UI.
export type GuidedOffHost = JourneyHost & {
  grant(): {scope:string; expiresAt:number}|undefined;
  attachment: {dir:string; reference:string};
  domain(): {
    scope:string; attachment:string; actor:string; at:number; expiresAt:number;
    facts:RehearsalFacts["domain"];
  }|undefined;
};
export function guidedOffScope(s:RehearsalSource) {
  return fingerprint(["guided-off/v1",rehearsalBinding(s),s.actors,s.policy,s.grants,s.pins.grants,
    s.specification,s.handover,s.pins.handover,s.pr,s.head]);
}

type OffObservation = Pick<RehearsalFacts,"engineering"|"domain"> & {expiresAt:number};
export function guidedOff(s:RehearsalSource, host?:GuidedOffHost):OffObservation|undefined {
  if (!host || s.recording || !s.head || !s.pr) return;
  try {
    const scope = guidedOffScope(s), reviewer = s.actors.reviewer;
    const current = () => {
      const grant = host.grant();
      if (grant?.scope === scope && Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > Date.now() &&
          scope === guidedOffScope(s) && verified(s,"handover")) return grant.expiresAt;
    };
    const grant = current();
    if (reviewer.toLowerCase() === s.actor.toLowerCase() || !grant) return;
    const installation = supervisedImages(s.images);
    if (!installation || supervisedImages(host.inventory()) !== installation) return;
    const {source,attachment:{dir,reference}} = host;
    const snapshot = prSnapshot(source), change = snapshot?.context.change;
    if (!snapshot || !change?.pr || change.origin.route !== "supervised" ||
        change.origin.installation.deployment !== "staging") return;
    const {origin,pr,delivery} = change, off = s.off ?? s;
    if (pr.repo !== s.repo || pr.number !== s.pr || pr.head !== s.head || origin.installation.target !== s.target ||
        origin.policy !== s.policy || origin.project !== off.project || origin.generation !== off.generation ||
        delivery?.id !== off.delivery || delivery.revision !== off.deliveryRevision ||
        origin.handover !== s.handover || origin.specification.pin !== s.specification ||
        origin.issue.number !== s.observations.handover?.facts?.issue ||
        origin.receipt !== s.observations.handover?.facts?.receipt) return;
    const target = {repo:s.repo,head:s.head,pr:s.pr,sourceId:pr.sourceId,repoId:pr.repoId,
      project:origin.project,generation:origin.generation,issue:origin.issue.number,issueId:origin.issue.sourceId};
    // The #250 "tested" decision includes independent acceptance. The
    // source resolves open PRs only. A tested merge commit is not HEAD.
    const view = readPrEvidence(source,reviewer,target);
    if (!view?.tested || !view.review || view.restricted || view.route !== "supervised") return;
    const engineering = engineeringEvidence(dir,reference,s);
    const rows = prEvidenceHistory(source,reviewer,target).filter(r => r.state === "success" &&
      r.result === "success" && r.pr === s.pr && r.head === s.head && r.base === pr.base &&
      r.route === "supervised" && r.handover === s.handover && r.specification === s.specification &&
      r.revision === s.head);
    const checks = view.checks.filter(c => c.required);
    if (checks.some(c => c.result !== "success")) return;
    const ci = checks.filter(c => c.kind === "check");
    if (ci.length !== engineering.originalCI.length || ci.some((c,i) => c.revision !== s.head ||
        !rows.some(r => r.kind === "check" && r.reference === engineering.originalCI[i] &&
          r.observedAt === c.observedAt && r.run === fingerprint([c.run,c.attempt]) &&
          r.producer === fingerprint(c.producer)))) return;
    const accepted = rows.find(r => r.kind === "acceptance" && r.phase === "accept" &&
      r.reference === engineering.acceptance);
    if (!accepted || !checks.some(c => c.kind === "acceptance" && c.observedAt === accepted.observedAt)) return;
    const originals:number[] = [];
    for (const check of snapshot.context.checks) {
      if (!checks.some(c => c.control === check.control) && check.control !== "publication") continue;
      const row = snapshot.host.original(check);
      if (typeof row === "string") return;
      originals.push(row.expiresAt);
    }
    const decision = host.domain();
    if (!decision || decision.actor !== reviewer || decision.scope !== scope ||
        decision.attachment !== reference || decision.facts.head !== s.head ||
        !Number.isSafeInteger(decision.at) || decision.at < Math.max(s.startedAt,...ci.map(c => c.observedAt!),accepted.observedAt) ||
        decision.at > Date.now() || !Number.isSafeInteger(decision.expiresAt) || decision.expiresAt <= Date.now() ||
        !["accepted","pending","refused"].includes(decision.facts.decision)) return;
    const latest = readPrEvidence(source,reviewer,target);
    if (!latest || fingerprint(latest) !== fingerprint(view)) return;
    const tested = engineeringDecision(snapshot.host,"tested"), review = engineeringDecision(snapshot.host,"review");
    if (tested?.coverage !== "enforced" || tested.outcome !== "allow" ||
        review?.coverage !== "enforced" || review.outcome !== "allow" ||
        prSnapshot(source)?.pin !== snapshot.pin || supervisedImages(host.inventory()) !== installation ||
        !source.permitted(reviewer,change) || current() !== grant) return;
    const expiresAt = Math.min(decision.expiresAt,grant,tested.expiresAt,review.expiresAt,...originals,
      ...s.grants.map(g => g.expiresAt),s.observations.grants!.expiresAt,s.observations.handover!.expiresAt);
    const {expected,actual,head,decision:outcome} = decision.facts;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
        ![expected,actual].every(text => typeof text === "string" && text.trim() && text.length <= 8192)) return;
    return {engineering,domain:{expected,actual,head,decision:outcome},expiresAt};
  } catch { return; }
}
