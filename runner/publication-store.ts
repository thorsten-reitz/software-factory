// A private, witnessed record per build attempt. Store identity, intent
// and observed content digests, never patches, tokens or verification logs.
import type { Authority } from "./checkout-scope.ts";
import type { Config } from "./config.ts";
import type { Execution } from "./engineering-contract.ts";
import type { PublicationEffect, PublicationTarget, PublishedPull } from "./publication-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type PublicationRow = {
  kind: PublicationEffect["kind"]; key: string; payload: string;
  unknown?: true;
  intent?: { at: number; payload: string; actor: string; scope: string; policy: string; evidence: string };
  observed?: { at: number; reference: string };
};
export type PublicationRecord = {
  origin: string; binding: string; target: PublicationTarget; head: string; tree: string;
  parent: string; execution: Execution; rows: PublicationRow[];
  recipient: string; assessor: string; checked: string; priorPull?: string; pull?: PublishedPull; reference?: string;
};

export const publicationStore = (cfg: Config, execution: Execution) =>
  sessionStore<PublicationRecord>(cfg, fingerprint(["supervised-publication/v1", execution]));

// Only a confirmed predecessor can supply a branch tip. Never adopt a
// caller-supplied SHA, a branch of the same name or a partial publication.
export function previousPublication(a: Authority) {
  const prior = a.prior.findLast(p => p.execution.phase === "build" && p.outcome === "passed");
  if (!prior) return;
  const previous = publicationStore(a.cfg, prior.execution).read()?.value;
  if (!previous?.pull || !previous.reference || previous.reference !== prior.reference ||
      previous.origin !== fingerprint(a.origin) || previous.head !== previous.pull.head ||
      fingerprint(previous.execution) !== fingerprint(prior.execution)) throw Error("Unconfirmed implementation");
  return previous;
}
