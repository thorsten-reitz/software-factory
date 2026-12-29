// #213 reads the same private observation references as #138. A finding
// selects an original. It cannot supply a check result, receipt or grant.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { currentConfig } from "./config.ts";
import type { Change, Check, Result } from "./engineering-contract.ts";
import { engineeringHistory } from "./engineering-evidence.ts";
import { readPrEvidence, type PrLocator } from "./pr-evidence.ts";
import { prSnapshot, type PrSource } from "./pr-source.ts";
import { retainedAcceptance } from "./review-acceptance.ts";
import type { ReviewOrigin } from "./review-journal.ts";
import { fingerprint } from "./security-action-storage.ts";

export type ReviewEvidenceRef = { reference:string; control:string; revision:string };
export type ReviewEvidence = {
  state:"verified" | "missing" | "stale" | "unavailable" | "conflict";
  result?:Result; kind?:Check["kind"]; revision?:string; control?:string;
  producer?:string; run?:string; attempt?:string; observedAt?:number; url?:string;
  route:Change["origin"]["route"]; synthetic:boolean;
};

const sha = (s:string) => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);

// The host passes the finding's exact base and head, including for a prior
// revision. A stale reference can explain history but cannot attest a new PR.
export function reviewEvidence(source:PrSource, login:string, target:PrLocator,
    base:string, ref:ReviewEvidenceRef, account?:ReviewOrigin):ReviewEvidence | undefined {
  try {
    if (!sha(base) || !sha(target.head) || !sha(ref.revision) || Object.keys(ref).length !== 3 ||
        typeof ref.reference !== "string" || !/^[a-f0-9]{64}$/.test(ref.reference)) return;
    // Resolve the expensive installed watch once per read, then compare
    // the live snapshot again before returning. A check needs neither an
    // operation coverage decision nor the separate rollout projection.
    const snapshot = source.read();
    if (!snapshot) return;
    const local:PrSource = { ...source,read:() => snapshot,coverage:undefined,artefacts:undefined };
    const initial = prSnapshot(local);
    if (!initial) return;
    const { host,context:{ change,checks } } = initial;
    const { pr,origin } = change;
    const expected = checks.find(c => c.control === ref.control);
    if (!pr) return;
    if (!expected) return retainedAcceptance(source,login,target,base,ref,account);
    // Re-authorise today's project, repository, issue, PR and control even
    // when the head or base has moved since review.
    const now = readPrEvidence(local,login,{ ...target,head:pr.head });
    const current = now?.checks.find(c => c.control === ref.control);
    if (!now || !current || now.base !== pr.base || !source.visible(login,ref.reference)) return;
    const prior = base !== pr.base || target.head !== pr.head;
    const subject = { route:origin.route,synthetic:origin.route === "recording" || origin.installation.deployment === "test" };
    const original = host.original(expected);
    const exact = !prior && typeof original !== "string" && fingerprint(original) === ref.reference &&
      original.check.revision === ref.revision && original.check.control === ref.control;
    let selected:{ change:Change; check:Check; expiresAt:number } | undefined;
    const history = engineeringHistory(host,login,(_reader,record,control,o) => {
      if (o.reference !== ref.reference || control !== ref.control || o.check.revision !== ref.revision ||
          record.origin.route !== origin.route || record.origin.handover !== origin.handover ||
          fingerprint(record.origin.issue) !== fingerprint(origin.issue)) return false;
      const pull = record.pr;
      if (pull ? pull.number !== pr.number || pull.repoId !== pr.repoId || pull.sourceId !== pr.sourceId ||
          pull.base !== base || pull.head !== target.head : !exact) return false;
      selected = { change:record,check:o.check,expiresAt:o.expiresAt };
      return true;
    });
    const row = history[0];
    // The installed watch grants direct access only to today's check
    // identity. #282 separately authorises earlier CI originals, never a
    // current check or a local build proof. Re-read that grant on release.
    const historical = !exact && source.history && row?.kind === "check" && expected.kind === "check" &&
      (prior || row.state === "stale");
    const permitted = () => {
      if (!selected) return false;
      const { check,change:record,expiresAt } = selected;
      if (!historical) return source.permitted(login,record,check.control,{ check,reference:ref.reference });
      if (fingerprint(record) === fingerprint(change) && fingerprint(check) === fingerprint(expected) &&
          !source.permitted(login,record,check.control,{ check,reference:ref.reference })) return false;
      const retained = source.history?.(login);
      return retained && fingerprint(retained.change) === fingerprint(change) &&
        retained.revisions.some(r => r.head === target.head && r.base === base &&
          r.testedMerge === record.pr?.merge && r.checks.some(c => c.reference === ref.reference &&
            c.revision === check.revision && c.control === check.control && c.at === row.observedAt &&
            c.expiresAt === expiresAt && c.result === row.result));
    };
    if (history.length > 1 || row && !permitted() || initial.pin !== prSnapshot(source)?.pin ||
        !source.permitted(login,change,ref.control) || !source.visible(login,ref.reference)) return;
    const cfg = currentConfig(source.load()), reader = workspacePrincipal(cfg,login);
    if (!reader || target.revision && reader.revision !== target.revision ||
        projectGenerations(cfg,reader.revision).get(origin.project) !== origin.generation ||
        !reader.repositories.some(r => r.repo === pr.repo && r.projects.includes(origin.project))) return;
    // A fresh receiver response without its own witnessed import is not proof.
    if (!row || !selected) {
      if (exact && current.result === "missing" && source.permitted(login,original.change,ref.control,
          { check:original.check,reference:ref.reference })) return { ...subject,state:"missing" };
      return;
    }
    const { check,expiresAt } = selected;
    if (account?.phase === "acceptance" && check.kind === "acceptance" &&
        (check.execution.phase !== "accept" || check.producer !== account.producer ||
          account.attempt && check.execution.attempt !== account.attempt ||
          account.run && check.run !== account.run)) return;
    if (!permitted()) return;
    const state = row.state === "conflict" || now.history?.conflict ? "conflict" :
      prior || now.history?.state === "stale" || row.state === "stale" || expiresAt <= Date.now() ||
        expected.revision !== check.revision ? "stale" :
      row.state === "missing" ? "missing" :
      row.state === "unknown" || !exact || row.state !== row.result || row.result !== current.result ?
        "unavailable" : "verified";
    // A verified failure is still a failure. Never export an earlier pass
    // after withdrawal, conflicting evidence, an outage or a rerun.
    return { ...subject,state,kind:check.kind,control:check.control,revision:check.revision,
      observedAt:row.observedAt,...(state === "verified" && { result:row.result }),
      ...(check.kind === "check" && { producer:check.producer,run:check.run,attempt:check.attempt }),
      ...(state === "verified" && check.kind === "check" && current.revision === check.revision &&
        current.attempt === check.attempt && current.run === check.run && current.url && {url:current.url}) };
  } catch { return; }
}
