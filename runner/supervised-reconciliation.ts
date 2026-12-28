// Private, read-only inventory for the operator's preview. The host first
// scopes the execution to the selected target. Do not return destinations,
// proposed content, approvers, receiver keys or evidence references.
import type { Config } from "./config.ts";
import type { Execution } from "./engineering-contract.ts";
import type { Lease } from "./pickup-scope.ts";
import { publicationStore, type PublicationRow } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { reportStore, type ReportRow } from "./supervised-report-store.ts";

// Only the two observe-only entry points use these copies. A stop file
// must block ordinary work while the last dispatch is still uncertain.
const observations = new WeakSet<Lease>();
export function observationLease(lease: Lease) {
  const copy = structuredClone(lease);
  observations.add(copy);
  return copy;
}
export const observing = (lease: Lease) => observations.has(lease);

type State = "proposed" | "dispatched" | "unknown" | "observed";
function progress(rows: (PublicationRow | ReportRow)[], preceding?: ReportRow[]) {
  const effects = rows.map(({ kind, intent, unknown, observed }) => {
    const state: State = observed ? "observed" : unknown ? "unknown" : intent ? "dispatched" : "proposed";
    return { kind, state };
  });
  const lastConfirmed = effects.findLast(e => e.state === "observed")?.kind ?? preceding?.at(-1)?.kind;
  const state = effects.find(e => e.state !== "observed")?.state ?? "observed";
  return { state, lastConfirmed, effects };
}

// An intent consumes a claim even if the process died before the receiver
// answered. Only the owning service can reconcile the prefix and archive
// the original receipts. A damaged or truncated journal fails the preview.
export function executionEffects(cfg: Config, execution: Execution) {
  const p = publicationStore(cfg, execution).read(), r = reportStore(cfg, execution).read();
  const publication = p && progress(p.value.rows), report = r && progress(r.value.effects, r.value.preceding);
  const held = !!(p && (!p.value.reference || publication?.state !== "observed") ||
    r && (report?.state !== "observed" || !["published", "answered"].includes(r.value.state)));
  const uncertain = [publication, report].some(item =>
    item?.effects.some(e => e.state === "dispatched" || e.state === "unknown"));
  return { binding: fingerprint([execution, p, r]), held, uncertain, publication, report };
}
