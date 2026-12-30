// A personal comparison, never an input to the decision or gate readers.
import type { Entry, RecordScope } from "./review-assessment-journal.ts";
import type { History } from "./review-change-history.ts";
import type { Perspective } from "./review-contract.ts";
import type { ReviewView } from "./review-findings.ts";
import { reviewSummary } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";

type Finding = ReviewView["findings"][number];
export type Links = { scenario?:string; measurements?:string; incomplete?:boolean };
type Snapshot = Links & { id:string; sources:string[]; evidence?:string; failed:boolean };
export type ReviewBaseline = { policy:string; rows:Snapshot[] };
export type Current = {
  policy:string; policyRevision:string; perspective:Perspective; required:boolean;
  tasks:Map<string,{
    canAssess:boolean; canRequest:boolean; required:boolean; state:string;
    events:{id:string;status:string;actor:string;kind:string;judgement?:string}[];
    links:Links; attachments:string[];
  }>;
};
type Feedback = { kind:"advice"|"investigate"|"concern"|"changes"|"unable"; actor:string; to?:string; text?:string };
type ChangeRow = {
  before?:string; beforeAccounts?:number[]; after?:string; status:"added"|"changed"|"resolved"|"unchanged"|"unverified";
  reasons:string[]; open:Feedback[]; renew:boolean; canAssess:boolean; canRequest:boolean;
  scenario:boolean; measurements:boolean;
};
export type ChangeTopic = Pick<Current,"perspective"|"required"|"policyRevision"> & {
  baseline:"first"|"available"|"unavailable"|"withdrawn";
  previous?:{base:string;head:string;at:number;judgement:Entry["judgement"];policyRevision:string};
  reasons:string[]; attention:boolean; rows:ChangeRow[];
};

const sorted = (values:string[]) => [...new Set(values)].sort();
const digest = (values:unknown[]) => fingerprint(values.map(fingerprint).sort());

// Freeze which immutable accounts were actually visible. Only control
// outcomes and optional attachment digests need saving alongside their ids.
// Changing the SHA alone changes provenance, not the substance of a check.
export function snapshot(row:Finding,links:Links):Snapshot {
  const checks = row.accounts.flatMap(a => a.evidence);
  const verified = !row.conflict && checks.length > 0 && checks.every(e => e.state === "verified" &&
    e.control && (e.result === "success" || e.result === "failure"));
  return { id:row.id,sources:row.accounts.map(a => a.source).sort(),...links,
    evidence:verified ? digest(checks.map(e => [e.control,e.kind,e.result])) : undefined,
    failed:row.accounts.some(a => a.reported === "failed") || checks.some(e => e.result === "failure") };
}

// A pin may acquire a new sibling on the very same head. Project only
// accounts that were present at decision time, after today's source checks.
function original(row:Finding | undefined,sources:string[]) {
  if (!row) return;
  const accounts = row.accounts.filter(a => sources.includes(a.source));
  if (accounts.length !== sources.length) return;
  return { ...row,accounts,perspectives:sorted(accounts.flatMap(a => a.perspectives)) as Perspective[] };
}

function fields(row:Finding) {
  const { accounts } = row;
  const values = (key:"criteria"|"examples"|"files") => sorted(accounts.flatMap(a => a[key]));
  return {
    scope:fingerprint([sorted(row.perspectives),values("files")]),
    criteria:fingerprint(values("criteria")),examples:fingerprint(values("examples")),
    change:digest(accounts.map(a => [a.phase,a.producer,a.change,a.relevance,a.uncertainty,a.request,a.claims])),
    evidence:digest(accounts.map(a => [a.checked,a.reported,a.evidence.map(e => e.control).sort()])),
  };
}

const manifest = /(?:^|\/)(?:package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.(?:toml|lock)|go\.(?:mod|sum)|pom\.xml|build\.gradle(?:\.kts)?|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock)$/i;
const dependency = (row:Finding) => row.accounts.some(a => a.files.some(file => manifest.test(file)));

function differences(before:Finding,after:Finding,old:Snapshot,now:Snapshot) {
  const a = fields(before), b = fields(after);
  const reasons:string[] = [];
  for (const field of ["scope","criteria","examples","change","evidence"] as const)
    if (a[field] !== b[field]) reasons.push(field);
  if (old.evidence !== now.evidence || before.id === after.id && fingerprint(old.sources) !== fingerprint(now.sources))
    reasons.push("evidence");
  if (old.scenario !== now.scenario) reasons.push("scenario");
  if (old.measurements !== now.measurements) reasons.push("measurements");
  return sorted(reasons);
}

function feedback(events:Entry[],withdrawn:Set<string>,statuses:Map<string,string>,complete:boolean) {
  const open:Feedback[] = [];
  const last = new Map<string,Entry>();
  const answered = new Set(events.filter(e => e.kind === "answer").map(e => e.reply));
  const decisions = new Map<string,number>();
  const adviceKey = (e:Entry) => fingerprint([e.scope,e.to ?? e.actor]);
  for (const [index,e] of events.entries()) {
    if (e.kind !== "assess") continue;
    last.set(e.actor,e);
    decisions.set(adviceKey(e),index);
  }
  for (const [index,e] of events.entries()) {
    if (e.kind !== "advice" && e.kind !== "investigate" || answered.has(e.id)) continue;
    if (e.kind === "advice") {
      const decision = decisions.get(adviceKey(e)) ?? -1;
      if (statuses.has(e.id) ? statuses.get(e.id) === "answered" :
          decision > index && !withdrawn.has(events[decision].id)) continue;
    }
    open.push({ kind:e.kind,actor:e.actor,to:e.to,text:e.text });
  }
  let resolved = false;
  for (const e of events) {
    const { judgement,actor } = e;
    if (e.kind !== "assess" || !judgement || judgement === "clear" || withdrawn.has(e.id)) continue;
    const latest = last.get(actor)!;
    if (latest !== e && latest.judgement !== "clear" && !withdrawn.has(latest.id)) continue;
    if (complete && latest.judgement === "clear" && statuses.get(latest.id) === "current") resolved = true;
    else open.push({kind:judgement,actor,text:e.text});
  }
  return { open,resolved };
}

export type Retained = (target:RecordScope["target"],finding:string,attachments:string[]) => boolean;

export function compareChanges(view:ReviewView,actor:string,history:History,policies:Current[],
    retained:Retained = () => false):ChangeTopic[] {
  const byId = new Map(view.findings.map(r => [r.id,r]));
  const live = new Map(view.findings.filter(r => !r.stale).map(r => [r.key,r]));
  const passing = new Set(reviewSummary(view)?.findings.filter(r =>
    r.claim === "passed" && r.verification === "verified").map(r => r.id));
  const withdrawn = new Set(history.entries.filter(e => e.kind === "withdraw").map(e => e.reply!));
  return policies.map(({perspective,policy,policyRevision,required,tasks}):ChangeTopic => {
    const entries = history.entries.filter(e => e.perspective === perspective);
    const mine = entries.filter(e => e.actor === actor && e.kind === "assess");
    const last = mine.at(-1);
    const saved = last?.baseline;
    const prior = new Map<string,{row:Finding;snapshot:Snapshot}>();
    const events = new Map<string,Entry[]>();
    let unavailable = history.incomplete || !!last && mine.some(e =>
      e.at === last.at && e.scope.finding !== last.scope.finding);
    function permitted(target:RecordScope["target"],id:string,attachments:string[]) {
      return !attachments.length || fingerprint(attachments) === fingerprint(tasks.get(id)?.attachments ?? []) ||
        retained(target,id,attachments);
    }
    for (const e of entries) {
      const row = original(byId.get(e.scope.finding),e.scope.sources);
      // Only the last assessment can establish the baseline. Loss of
      // access to an older note must not poison a fresh assessment.
      if (!row || fingerprint(row.accounts.flatMap(a => a.evidence.map(o => o.id)).sort()) !== fingerprint(e.scope.originals) ||
          !permitted(e.scope.target,row.id,e.scope.attachments)) {
        if (e === last) unavailable = true;
        continue;
      }
      const group = events.get(row.key) ?? [];
      group.push(e);
      events.set(row.key,group);
    }
    if (last && !unavailable) {
      // A pre-upgrade decision can identify a revision. Without a frozen
      // inventory, changes to other findings cannot be verified.
      const snapshots:Snapshot[] = saved?.rows ?? [{id:last.scope.finding,sources:last.scope.sources,failed:false}];
      for (const snap of snapshots) {
        const row = original(byId.get(snap.id),snap.sources);
        const links = [snap.scenario,snap.measurements].filter(value => typeof value === "string");
        if (!row || !permitted(last.scope.target,snap.id,links)) { unavailable = true; break; }
        prior.set(row.key,{row,snapshot:snap});
      }
    }
    const baseline = unavailable ? "unavailable" : !last ? "first" : withdrawn.has(last.id) ? "withdrawn" : "available";
    const previous = last && !unavailable ? { base:last.scope.target.subject.base,head:last.scope.target.subject.head,
      at:last.at,judgement:last.judgement,policyRevision:last.scope.policyRevision } : undefined;
    if (baseline !== "available") prior.clear();
    const reasons:string[] = baseline === "available" ? [] : [baseline];
    if (previous && previous.base !== view.base) reasons.push("base");
    if (previous && previous.head !== view.head) reasons.push("head");
    const policyChanged = previous && (previous.policyRevision !== policyRevision || saved && saved.policy !== policy);
    if (policyChanged) reasons.push("policy");
    const rows:ChangeRow[] = [];
    for (const key of new Set([...live.keys(),...prior.keys(),...events.keys()])) {
      const was = prior.get(key), after = live.get(key), group = events.get(key) ?? [];
      const before = was?.row;
      const task = after && tasks.get(after.id);
      const now = after && snapshot(after,task?.links ?? {});
      const asked = group.some(e => e.actor === actor || e.to === actor);
      const related = before?.perspectives.includes(perspective) || after?.perspectives.includes(perspective) || asked;
      const missing = !after || !now?.evidence || !!now.incomplete || !!last && !saved || !!was &&
        (!was.snapshot.evidence || !!was.snapshot.incomplete ||
        !!was.snapshot.scenario && !now.scenario || !!was.snapshot.measurements && !now.measurements);
      const statuses = new Map(task?.events.map(e => [e.id,e.status]));
      const reviewed = task?.events.some(e => e.status === "current" && e.actor === actor && e.kind === "assess");
      const { open,resolved } = feedback(group,withdrawn,statuses,!missing && !unavailable && !now?.failed);
      if (!related && !open.length) continue;
      const why = was && after && now ? differences(was.row,after,was.snapshot,now) : [];
      if (policyChanged) why.push("policy");
      let status:ChangeRow["status"];
      if (missing || unavailable || baseline === "withdrawn") {
        status = "unverified";
        why.push(missing ? "missing" : baseline);
      } else if (!open.length && (resolved || was?.snapshot.failed && passing.has(after.id) &&
          !now.failed && !why.includes("criteria") && !why.includes("examples"))) {
        status = "resolved";
        why.push(status);
      } else if (!was) {
        status = "added";
        why.push(baseline === "first" ? "first" : status);
      } else status = why.length ? "changed" : "unchanged";
      if (status === "added" || status === "changed") {
        if (after && dependency(after) || before && dependency(before)) why.push("dependency");
        if ((after?.perspectives.length ?? 0) > 1 || (before?.perspectives.length ?? 0) > 1) why.push("shared");
      }
      const outstanding = task?.required && task.state !== "confirmed";
      if (outstanding) why.push("required");
      if (open.length) why.push("open");
      if (reviewed) why.push("reviewed");
      const renew = !!outstanding || !!open.length || status === "unverified" ||
        !reviewed && (status === "changed" || status === "added" && baseline !== "first");
      const beforeAccounts = before && byId.get(before.id)!.accounts.flatMap((a,i) => before.accounts.includes(a) ? [i] : []);
      rows.push({ before:before?.id,beforeAccounts,after:after?.id,status,reasons:sorted(why),open,renew,
        canAssess:!!task?.canAssess,canRequest:!!task?.canRequest,
        scenario:!!task?.links.scenario,measurements:!!task?.links.measurements });
    }
    const absent = required && !rows.some(r => r.after && tasks.get(r.after)?.required);
    if (absent || rows.some(r => r.reasons.includes("required"))) reasons.push("required");
    if (absent || rows.some(r => r.status === "unverified")) reasons.push("missing");
    if (rows.some(r => r.open.length)) reasons.push("open");
    return { perspective,baseline,previous,policyRevision,required,reasons,rows,
      attention:absent || !!last && unavailable || rows.some(r => r.renew) };
  });
}
