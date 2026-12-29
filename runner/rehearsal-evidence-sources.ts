// Host-side readers for existing private records. Never called from an
// HTTP handler. Paths, fingerprints and actor bindings come from the
// controller's trusted custody records, independent of the report itself.
import { join } from "node:path";
import type { Change } from "./engineering-contract.ts";
import type { JourneyReview } from "./off-journey.ts";
import type { PrEvidence, prEvidenceHistory } from "./pr-evidence.ts";
import type { RehearsalFacts, RehearsalSource } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import type { captureSupervisedBackup, restoreSupervisedBackup } from "./supervised-backup.ts";
import { supervisedImages, type ImageSet } from "./supervised-compatibility.ts";
import { openedRun, privateDirectory, privateJson, releaseStatus, requireRelease, verifiedCalls } from "./workbench-release.ts";
import { prompts, type PilotReview } from "./workbench-release-pilot.ts";

export { rehearsalArtefacts } from "./artefact-readers.ts";

function turns(calls: ReturnType<typeof verifiedCalls>, reviews: PilotReview[], pins: string[]) {
  requireRelease(pins.length === prompts.length && reviews.length === prompts.length);
  const runs = [...new Set(calls.map(c => c.run))];
  return reviews.map((review, i) => {
    const { instruction, receipt, operations, answer, citations, edits } = review;
    const sent = calls.filter(c => c.run === receipt);
    requireRelease(fingerprint(review) === pins[i] && instruction === prompts[i] && receipt === runs[i] &&
      sent.length === operations.length && sent.every(({operation,request,outcome},j) =>
        operation === operations[j].operation && request === operations[j].request && outcome === operations[j].result));
    return { reference:receipt, answer, citations:citations.map(({label,text}) => ({label,text})),
      edits:edits.map(({before,after}) => ({before,after})) };
  });
}

// #233 offline replay checks the original action journal, independent
// witness and Git guide inventory. It can only provide a recording.
export function recordedAssistant(dataDir: string, proof: Parameters<typeof verifiedCalls>[1],
    reviews: PilotReview[], pins: string[]): RehearsalFacts["assistant"] {
  requireRelease(proof.mode === "test");
  const calls = verifiedCalls(dataDir, proof);
  const { accepted, rejected, disabled, writes } = proof;
  return { live:false, calls, reviews:turns(calls,reviews,pins), accepted, rejected, disabled, writes };
}

// #233 live evidence must go through the two original sealed observations.
// Missing Legacy remains missing even when all four answers were reviewed.
export function workbenchEvidence(dir: string, source: RehearsalSource, host: string, legacyRepo: string,
    pins: string[]): Pick<RehearsalFacts,"assistant"> & Partial<Pick<RehearsalFacts,"legacy">> {
  const run = openedRun(dir);
  requireRelease(!source.recording && run.host === host && run.repo === legacyRepo &&
    run.revision === source.candidate && run.at >= source.startedAt);
  const {assistant,engineering} = releaseStatus(dir);
  requireRelease(typeof assistant === "object");
  const reviews = prompts.map((_,i) => privateJson(join(dir, "review-" + (i+1) + ".json")));
  const { calls, accepted, rejected, disabled, writes } = assistant;
  requireRelease(fingerprint(run) === fingerprint(openedRun(dir)));
  const legacy = typeof engineering === "object" ? engineering : undefined;
  requireRelease(!legacy || legacy.head === source.legacyHead);
  return { assistant:{ live:true, calls, reviews:turns(calls,reviews,pins), accepted, rejected, disabled, writes },
    ...(legacy && {legacy}) };
}

// #251. Keep the independently held latest archive reference and recovery
// results. Never retain keys, encrypted bytes, logs or a restore location.
export function recoveryEvidence(copy: ReturnType<typeof captureSupervisedBackup>,
    restore: ReturnType<typeof restoreSupervisedBackup>, latest: string,
    custody: Pick<RehearsalFacts["recovery"],"drained" | "reconciled" | "witness">): RehearsalFacts["recovery"] {
  const {archive, reference, sequence} = copy;
  requireRelease(reference === latest && digest(archive) === latest && sequence === restore.sequence);
  const { status, pruned, running, unknown } = restore;
  const { drained, reconciled, witness } = custody;
  return { backup:{reference,sequence}, restore:{status,sequence,pruned,running,unknown}, drained,reconciled,witness };
}

type Attachment = Required<Pick<Change,"origin" | "pr" | "delivery" | "candidate">> & {
  format: string; at: number; engineering: string; review: JourneyReview; images: ImageSet;
  checks: PrEvidence["checks"]; receipts: ReturnType<typeof prEvidenceHistory>;
};

// #252. Only consume the immutable engineering attachment created by
// recordOffJourney under the authorised reader. Never create one on reload.
export function engineeringEvidence(dir: string, reference: string, s: RehearsalSource): RehearsalFacts["engineering"] {
  privateDirectory(dir);
  const saved: Attachment = privateJson(join(dir, "engineering.json"));
  requireRelease(saved.format === "off-journey/v1" && fingerprint(saved) === reference &&
    Number.isSafeInteger(saved.at) && saved.at >= s.startedAt && saved.at <= Date.now());
  const { review, origin, delivery, candidate, pr, checks, receipts } = saved;
  const off = s.off ?? s;
  const installed = supervisedImages(s.images), route = origin.route;
  requireRelease(installed && review.images === installed && fingerprint(saved.images) === fingerprint(s.images.installed) &&
    review.factoryCommit === s.candidate && s.images.installed.runner.commit === s.candidate &&
    review.installation === s.target && origin.installation.target === s.target &&
    origin.installation.deployment === "staging" &&
    route === (s.recording ? "recording" : "supervised") && saved.engineering === (s.recording ? "recording" : "observed") &&
    review.project === off.project && origin.project === off.project && review.generation === off.generation &&
    origin.generation === off.generation && delivery.id === off.delivery && delivery.revision === off.deliveryRevision &&
    review.policy === s.policy && origin.policy === s.policy && review.specification === s.specification &&
    origin.specification.pin === s.specification && review.handover === s.handover && origin.handover === s.handover &&
    review.repo === s.repo && pr.repo === s.repo && origin.issue.repo === s.repo &&
    review.repoId === pr.repoId && review.repoId === origin.issue.repoId && review.issueId === origin.issue.sourceId &&
    review.issue === origin.issue.number && review.issue === s.observations.handover?.facts?.issue &&
    origin.receipt === s.observations.handover?.facts?.receipt && origin.actor === fingerprint(s.actors.owner) &&
    review.sourceId === pr.sourceId && review.pr === s.pr && pr.number === s.pr &&
    review.head === s.head && pr.head === s.head && candidate.commit === s.head);

  const required = checks.filter(c => c.required);
  const ci = required.filter(c => c.kind === "check");
  const matches = receipts.filter(r => r.state === "success" && r.result === "success" &&
    r.route === route && r.handover === s.handover && r.specification === s.specification &&
    r.pr === s.pr && r.head === s.head && r.base === pr.base && r.revision === s.head);
  const acceptance = matches.find(r => r.kind === "acceptance" && r.phase === "accept");
  requireRelease(acceptance && ci.length && required.every(c => c.result === "success") &&
    required.some(c => c.kind === "acceptance" && c.observedAt === acceptance.observedAt));
  const originalCI = ci.map(c => {
    const same = matches.filter(r => r.kind === "check" && r.run === fingerprint([c.run,c.attempt]) &&
      r.producer === fingerprint(c.producer) && r.observedAt === c.observedAt);
    requireRelease(c.revision === s.head && same.length === 1);
    return same[0].reference;
  });
  requireRelease(new Set(originalCI).size === ci.length);
  return { route, attachment:reference, head:pr.head, originalCI, acceptance:acceptance.reference, tested:true };
}
