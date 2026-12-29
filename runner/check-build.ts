// Private, read-only bridge from the #246 verifier to #281. The caller
// resolves the current authorised PR separately. Never manufacture fresh
// observations from a publication, a job report or a green workflow.
import { SECRET_SCAN_CHECK } from "./build-check.ts";
import type { Config } from "./config.ts";
import type { EngineeringHost, Observation } from "./engineering-contract.ts";
import { engineeringFacts } from "./engineering-evidence.ts";
import type { EngineeringOrigin } from "./engineering-origin.ts";
import { publicationObservation } from "./publication-observation.ts";
import { publicationStore, type PublicationRecord } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { publishedChecks } from "./supervised-build.ts";

// Preserve the original expiry. The reader can distinguish a stale
// witnessed check from missing evidence without refreshing its lifetime.
function witnessed(host: EngineeringHost, originals: Observation[]) {
  const facts = engineeringFacts(host)?.facts;
  return facts?.length === originals.length && facts.every((f, i) =>
    f.reference === fingerprint(originals[i]) && originals[i].result === "success" &&
    (f.result === "success" || f.result === "stale" && Date.now() >= originals[i].expiresAt));
}

// Check the original narrow subject against its own witnessed receipts.
// The PR reader joins the exact tree and head only after this check.
export function buildChecks(cfg: Config, origin: EngineeringOrigin, publication: PublicationRecord): Observation[] | undefined {
  try {
    const { execution, head, tree, target, pull } = publication;
    if (origin.route === "legacy" || execution.phase !== "build" || !publication.reference ||
        publication.origin !== fingerprint(origin) || fingerprint(target.issue) !== fingerprint(origin.issue) ||
        !pull?.open || pull.head !== head || pull.base !== origin.specification.commit ||
        pull.repo !== origin.issue.repo || pull.repoId !== origin.issue.repoId) return;
    const saved = publicationStore(cfg, execution).read()?.value;
    if (!saved || fingerprint(saved) !== fingerprint(publication)) return;
    const originals = publishedChecks({ cfg, origin }, saved);
    if (!originals || originals.length < 2) return;
    const candidate = { tree, commit: head }, change = { origin, candidate };
    const checks = originals.map(o => o.check);
    for (const [i, c] of checks.entries()) {
      if (c.producer !== "engineering-verifier" || c.kind !== (i === 0 ? "secret-scan" : "test") ||
          (i === 0) !== (c.control === SECRET_SCAN_CHECK) || c.revision !== head ||
          fingerprint(c.execution) !== fingerprint(execution) || c.attempt !== execution.attempt ||
          c.run !== fingerprint([execution, candidate, c.control, c.source])) return;
    }
    const host: EngineeringHost = {
      load: () => cfg, actor: origin.actor, decide: () => undefined, visible: () => false,
      current: () => ({ change, execution, checks, actor: origin.actor, policy: origin.policy,
        builder: "engineering-worker", effect: saved.binding }),
      original: c => originals.find(o => o.check.control === c.control) ?? "missing",
    };
    if (witnessed(host, originals)) return originals;
  } catch { return; }
}

// #248 records the pull after the commit checks, under a wider subject.
// Preserve both original subjects and let #250 join them at the PR head.
export function publicationChecks(cfg: Config, origin: EngineeringOrigin,
    publication: PublicationRecord): Observation[] | undefined {
  try {
    const tests = buildChecks(cfg, origin, publication);
    if (!tests || publication.rows.length !== 3) return;
    const proof = publicationObservation({ cfg, origin, actor: origin.actor }, publication, publication.rows[2]);
    if (proof?.original.check.control === "publication" && witnessed(proof.host, [proof.original]))
      return [proof.original, ...tests];
  } catch { return; }
}
