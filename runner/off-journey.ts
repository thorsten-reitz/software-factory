// Host-only supplement to the consultant's private record. Never accept
// observations from the browser, a saved summary or a release checklist.
import { prEvidenceHistory, readPrEvidence, type PrLocator } from "./pr-evidence.ts";
import { prSnapshot, type PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { supervisedImages, type SupervisedImages } from "./supervised-compatibility.ts";
import { record } from "./workbench-release.ts";

export type JourneyReview = Required<Omit<PrLocator, "revision">> & {
  factoryCommit: string; images: string;
  handover: string; policy: string; specification: string; installation: string;
};

export type JourneyHost = {
  source: PrSource;
  inventory(): SupervisedImages | undefined;
};

// Capture a point-in-time assessment, including failures. Only the host
// knows the approved target and the independently observed installation.
// No status here can attest a browser task, human review or recovery.
export function recordOffJourney(dir: string, host: JourneyHost, login: string, review: JourneyReview) {
  const pending = { milestone: "pending", engineering: "pending" } as const;
  const { source } = host;
  const images = structuredClone(host.inventory()), installation = supervisedImages(images);
  if (!images || !installation) return pending;
  const initial = prSnapshot(source);
  const change = initial?.context.change;
  if (!initial || !change?.pr) return pending;
  const { origin, pr } = change;
  const { repo, repoId, project, generation, issue, issueId, sourceId } = review;
  const target = { repo, repoId, project, generation, issue, issueId, sourceId, pr: review.pr, head: pr.head };
  const receipts = prEvidenceHistory(source, login, target);
  const view = readPrEvidence(source, login, target);
  if (!view || view.restricted || !receipts.length || initial.pin !== prSnapshot(source)?.pin ||
      installation !== supervisedImages(host.inventory())) return pending;

  const stale = images.installed.runner.commit !== review.factoryCommit || installation !== review.images ||
    origin.installation.target !== review.installation ||
    origin.handover !== review.handover || origin.policy !== review.policy ||
    origin.specification.pin !== review.specification || pr.head !== review.head;
  const required = view.checks.filter(c => c.required);
  const exactCI = required.some(c => c.kind === "check") &&
    required.every(c => c.result === "success" && (c.kind !== "check" || c.revision === pr.head));
  const engineering = stale ? "stale" : view.route === "recording" ? "recording" : view.route === "legacy" ? "legacy" :
    origin.installation.deployment === "staging" && view.tested && view.review && exactCI ? "observed" : "pending";
  const observation = {
    format: "off-journey/v1", at: Date.now(), engineering, review, images: images.installed,
    origin, pr, delivery: change.delivery, candidate: change.candidate, checks: view.checks, receipts,
  };
  // Exclusive creation. A later assessment gets a fresh private directory.
  record(dir, "engineering", observation);
  return { ...pending, engineering, reference: fingerprint(observation) };
}
