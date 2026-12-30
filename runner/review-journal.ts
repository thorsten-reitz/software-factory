// Runner-only index of reviewed source pins. #214 owns report production
// and the original bytes. No report text, evidence or decisions are copied
// to the witness, and no read causes a checkpoint.
import type { Config } from "./config.ts";
import { validReviewReport, type ReviewReport } from "./review-contract.ts";
import { reviewAccess, type ReviewAccess, type ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";
import { validRef, type SourceRef } from "./security-provenance.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type ReviewOrigin = Omit<ReviewReport,"format"|"findings">;
export type ReviewPin = { source:SourceRef; origin:ReviewOrigin };
// Private journal locators only. A reviewer who loses access to the last
// assessment must not silently fall back to an older, still visible one.
// The ids allow that check without reopening an inaccessible report.
type Index = { binding:string; pins:ReviewPin[]; findings?:Record<number,string[]> };
export function findingId({project,generation}:ReviewTarget,subject:ReviewOrigin["subject"],key:string) {
  return fingerprint(["review-finding/v1",project,generation,subject,key]);
}

const same = (a:unknown,b:unknown) => fingerprint(a) === fingerprint(b);

// A head or base change retains the prior pins, but changing the project
// lifetime, PR identity, originating issue or execution route isolates them.
function index(cfg:Config,target:ReviewTarget,access:ReviewAccess) {
  const { project,generation,subject:{ repo,repoId,pr,sourceId } } = target;
  const binding = fingerprint(["review-index/v1",cfg.agentExecution?.deployment,cfg.agentExecution?.target,
    project,generation,repo,repoId,pr,sourceId,access.issue,access.route]);
  const store = sessionStore<Index>(cfg,binding);
  const saved = store.read();
  if (saved && (saved.value.binding !== binding || !Array.isArray(saved.value.pins) ||
      saved.value.pins.length !== saved.version)) throw Error("Review unavailable");
  return { binding,store,version:saved?.version ?? 0,pins:saved?.value.pins ?? [],findings:saved?.value.findings ?? {} };
}

export function reviewIndex(cfg:Config,target:ReviewTarget,access:ReviewAccess) {
  const { version,pins,findings } = index(cfg,target,access);
  return { version,pins,findings };
}

export function matchesReview(pin:ReviewPin,value:unknown):value is ReviewReport {
  if (!validRef(pin.source) || !validReviewReport(value) || pin.source.fingerprint !== fingerprint(value)) return false;
  const { format,findings,...origin } = value;
  return same(pin.origin,origin);
}

// Call only with the PR and origin resolved by the trusted producer. The
// explicit comparison prevents a report from selecting its own attempt,
// producer, observation time or revision. Replay compares immutable pins.
export function indexReview(cfg:Config,target:ReviewTarget,access:ReviewAccess,pin:ReviewPin,value:unknown) {
  try {
    if (!matchesReview(pin,value) || !same(value.subject,target.subject) ||
        access.route === "legacy" || !reviewAccess(cfg,target,access)) return "invalid";
    const { binding,store,version,pins,findings } = index(cfg,target,access);
    const { source,origin } = pin;
    const existing = (rows:ReviewPin[]) => rows.find(p => p.source.id === source.id && p.source.revision === source.revision);
    const prior = existing(pins);
    if (prior) return same(prior,{ source,origin }) ? "replayed" : "invalid";
    findings[version] = value.findings.map(f => findingId(target,origin.subject,f.key));
    if (store.append(version,{ binding,pins:[...pins,{ source,origin }],findings },Date.now())) return "recorded";
    // A competing writer may have committed the same item. Never treat
    // an interrupted or unwitnessed slot as a successful import.
    const raced = existing(index(cfg,target,access).pins);
    if (raced && same(raced,{ source,origin })) return "replayed";
  } catch { /* No diagnostics or source identifiers cross this boundary. */ }
  return "unavailable";
}
