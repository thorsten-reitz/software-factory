// Private read of #218 journals for one #213 PR identity. A missing grant
// can invalidate my baseline, but cannot reveal another person's activity.
import { withVerifiedHistory } from "./action-history.ts";
import type { Config } from "./config.ts";
import { assessmentJournal, type Entry } from "./review-assessment-journal.ts";
import type { ReviewView } from "./review-findings.ts";
import { reviewIndex } from "./review-journal.ts";
import type { ReviewAccess, ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";

export type History = { entries:Entry[]; incomplete:boolean };

export function changeHistory(cfg:Config,target:ReviewTarget,access:ReviewAccess,view:ReviewView,
    current:Map<string,Entry[]>):History {
  try {
    return withVerifiedHistory(cfg,read);
  } catch {
    // An unreadable checkpoint must not turn a prior decision into a
    // first review. Current tasks still come from the exact #218 scope.
    return { entries:[...current.values()].flat(),incomplete:true };
  }
  function read() {
    const entries:Entry[] = [];
    let incomplete = false;
    const { pins,findings } = reviewIndex(cfg,target,access);
    const seen = new Set<string>();
    for (const [index,pin] of pins.entries()) {
      const { subject } = pin.origin;
      let ids = findings[index];
      if (!ids) {
        // Older indexes predate finding locators. Use only authorised
        // accounts and never claim a first visit across a missing pin.
        const source = fingerprint(["review-source/v1",target.project,target.generation,pin]);
        ids = view.findings.filter(f => f.accounts.some(a => a.source === source)).map(f => f.id);
        if (!ids.length) incomplete = true;
      }
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const rows = current.get(id) ??
          assessmentJournal(cfg,{...target,subject},access.issue!,access.route,id).entries;
        entries.push(...rows);
      }
    }
    // Stable sort preserves append order within a journal. Cross-journal
    // ties between assessments are handled explicitly by the comparison.
    return { entries:entries.sort((a,b) => a.at-b.at),incomplete };
  }
}
