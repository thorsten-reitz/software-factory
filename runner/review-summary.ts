// My Work gets only the comparison for the current revision. The host
// reader has already removed accounts without a current source grant.
import type { Perspective } from "./review-contract.ts";
import { readReview, type ReviewHost, type ReviewView } from "./review-findings.ts";
import type { PrEvidence, PrLocator } from "./pr-evidence.ts";
import type { PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";

type Finding = ReviewView["findings"][number];
type Impact = {
  id:string; perspectives:Perspective[];
  expectation:"anticipated" | "unanticipated" | "unknown";
  claim:"passed" | "failed" | "conflicting" | "unknown";
  verification:"verified" | "contradicted" | "untested" | "conflicting";
};
export type ReviewSummary = {
  base:string; head:string; synthetic:boolean; findings:Impact[];
};

const predicted = (row:Finding) => row.accounts.some(a => a.phase === "specification" || a.phase === "clarification");

function compare(row:Finding,view:ReviewView,hasPlan:boolean):Impact {
  const builders = row.accounts.filter(a => a.phase === "build");
  const criteria = new Set<string>();
  let claim:Impact["claim"] = "unknown";
  for (const b of builders) {
    if (b.reported !== "passed" && b.reported !== "failed") continue;
    claim = claim !== "unknown" && claim !== b.reported ? "conflicting" : b.reported;
    for (const criterion of b.criteria) criteria.add(criterion);
  }
  const impact:Impact = {
    id:row.id,perspectives:[...row.perspectives],
    expectation:predicted(row) ? "anticipated" : builders.length && hasPlan ? "unanticipated" : "unknown",
    claim,verification:claim === "conflicting" ? "conflicting" : "untested",
  };
  if (claim === "conflicting" || claim === "unknown") return impact;

  // Only independent #138 originals can confirm or contradict the claim.
  // Never infer verification from the acceptance author's own text, CI,
  // an older attempt, or a test supplied by the builder.
  const results = new Map<string,"success" | "failure">();
  const remaining = new Set(criteria);
  let incomplete = false;
  for (const a of row.accounts) {
    if (a.phase !== "acceptance" || !a.criteria.some(c => criteria.has(c)) ||
        builders.some(b => b.producer.toLowerCase() === a.producer.toLowerCase() ||
        a.attempt && a.attempt === b.attempt || !a.attempt && a.run === b.run)) continue;
    if (!a.evidence.length) incomplete = true;
    for (const e of a.evidence) {
      if (e.kind !== "acceptance" || e.revision !== view.head || e.route !== view.route || e.synthetic !== view.synthetic ||
          !e.control) { incomplete = true; continue; }
      if (e.state === "conflict") return { ...impact,verification:"conflicting" };
      if (e.state !== "verified" || e.result !== "success" && e.result !== "failure") { incomplete = true; continue; }
      if (results.has(e.control) && results.get(e.control) !== e.result) return { ...impact,verification:"conflicting" };
      results.set(e.control,e.result);
      for (const c of a.criteria) remaining.delete(c);
    }
  }
  // One observed counterexample disproves a pass. Confirming a pass
  // requires every attached acceptance example to have succeeded.
  const failed = [...results.values()].includes("failure");
  if (failed || results.size && !incomplete && !remaining.size)
    impact.verification = failed === (claim === "failed") ? "verified" : "contradicted";
  return impact;
}

export function reviewSummary(view:ReviewView):ReviewSummary | undefined {
  const rows = view.findings.filter(r => !r.stale && r.head === view.head && r.base === view.base);
  if (!rows.length || view.route === "legacy") return;
  const hasPlan = rows.some(predicted);
  return { base:view.base,head:view.head,synthetic:view.synthetic,findings:rows.map(r => compare(r,view,hasPlan)) };
}

// Use the registered PR's identities and generation. A matching PR number,
// branch name or report header cannot select the subject or its grants.
export function scopedReviewContext(source:PrSource,host:ReviewHost,login:string,target:PrLocator,evidence:PrEvidence) {
  const { repo,pr,sourceId,head,revision } = target;
  const change = source.read()?.context.change;
  if (!revision || !change?.pr || change.pr.repo !== repo || change.pr.number !== pr ||
      change.pr.sourceId !== sourceId || change.pr.head !== head || change.pr.base !== evidence.base ||
      target.repoId && change.pr.repoId !== target.repoId || target.generation && change.origin.generation !== target.generation ||
      target.issueId && change.origin.issue.sourceId !== target.issueId ||
      change.origin.project !== evidence.project || change.origin.issue.number !== evidence.issue ||
      change.origin.route !== evidence.route || !source.permitted(login,change)) return;
  const { project,generation } = change.origin, { base,repoId } = change.pr;
  const pin = fingerprint(change);
  const reader:ReviewHost = {
    load:() => source.load(), engineering:source,
    current(actor,t) {
      if (host.load().dataDir !== source.load().dataDir) return;
      const access = host.current(actor,t);
      if (access?.issue === evidence.issue && access.route === evidence.route) return access;
    },
    rules:t => host.rules(t), sources:(actor,t) => host.sources(actor,t),
  };
  const scope = { project,generation,revision,subject:{ repo,repoId,pr,sourceId,head,base } };
  const view = readReview(reader,login,scope);
  const latest = source.read()?.context.change;
  if (view && latest && fingerprint(latest) === pin && source.permitted(login,latest)) return { view,reader,scope };
}

export function scopedReview(source:PrSource,host:ReviewHost,login:string,target:PrLocator,evidence:PrEvidence) {
  return scopedReviewContext(source,host,login,target,evidence)?.view;
}

export function scopedReviewSummary(source:PrSource,host:ReviewHost,login:string,target:PrLocator,evidence:PrEvidence) {
  const view = scopedReview(source,host,login,target,evidence);
  if (view) return reviewSummary(view);
}
