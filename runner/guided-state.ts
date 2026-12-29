// Two witnessed streams. The workspace requests bounded decisions. Only the
// independent worker has a route to the observation stream or host capabilities.
import { REPO_NAME, type Config } from "./config.ts";
import type { GuidedTurns } from "./guided-turns.ts";
import { reviewDetails, type RehearsalFacts, type StepId } from "./rehearsal-evidence.ts";
import { controllerSnapshot, validRun, visibleRehearsal } from "./rehearsal-record.ts";
import { fingerprint } from "./security-action-storage.ts";
import { assignedProfile, held, integer, keys, type Rehearsal } from "./staging-profile.ts";
import { stagingPreview, stagingStores } from "./staging-requests.ts";
import { sessionStore } from "./workbench-session-store.ts";

export const permissions = ["provider","repository","publication"] as const;
type Permission = typeof permissions[number];
type Choice = "accept" | "reject";
type Operation = "request" | Permission | "choose" | "decide" | "cancel";
type Approval = {by:string; at:number; reference:string};
export type GuidedIntent = {
  requestId:string; operator:string; scope:string; equivalent:string; selectedAt:number; expiresAt:number;
  grants:Partial<Record<Permission,Approval>>; draft?:Partial<Record<0|1,Choice>>;
  decision?:Approval & { choices:Choice[] };
  cancelled?:boolean; last:string;
};
export type Exercise = {turns:GuidedTurns; transfer:Pick<RehearsalFacts,"browser"|"handover"|"restriction">};
export type GuidedWork = {
  startedAt?:number; unavailable?:boolean;
  claim?:{id:string; at:number}; result?:Exercise; uncertain?:boolean;
  seal?:{base:number; digest:string; before:string; after:string; pending:boolean; failed:boolean};
  stopped?:"failed"|"changed"|"cancelled"; finishedAt?:number; proof?:string;
};
export function guidedStores(cfg:Config,run:string) {
  const key = (stream:string,id=run) => fingerprint(["guided-rehearsal/v1",cfg.rehearsalController,stream,id]);
  return {
    inbox:sessionStore<string[]>(cfg,key("inbox","all")),
    requests:sessionStore<GuidedIntent>(cfg,key("requests")),
    work:sessionStore<GuidedWork>(cfg,key("work")),
    original:sessionStore<{id:string; receipt:Exercise}>(cfg,key("original")),
  };
}

export function guidedPlan(cfg:Config,v:Rehearsal) {
  if (!v.guided) return;
  const entry = controllerSnapshot(cfg,v.record.run)?.value, p = assignedProfile(cfg,v);
  if (!entry || !p || entry.binding !== v.binding) return;
  const {source:s,access} = entry, g = s.guidance;
  if (!g || !keys(g,["provider","model","assistant","publisher","observer","maxCalls","maxCostCents","legacyRepo"]) ||
      (!s.recording || g.legacyRepo !== undefined) && (typeof g.legacyRepo !== "string" || !REPO_NAME.test(g.legacyRepo) ||
        g.legacyRepo.toLowerCase() === s.repo.toLowerCase() || !access.repositories.includes(g.legacyRepo)) ||
      ![g.provider,g.model,g.assistant,g.publisher,g.observer].every(n => typeof n === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,79}$/.test(n)) ||
      new Set([g.assistant,g.publisher,g.observer].map(n => n.toLowerCase())).size !== 3 ||
      !integer(g.maxCalls,8,16) || !integer(g.maxCostCents) || s.recording && g.maxCostCents !== 0 ||
      s.actors.reviewer.toLowerCase() === s.actor.toLowerCase() ||
      s.actors.reviewer.toLowerCase() === s.actors.operator.toLowerCase()) return;
  const expiresAt = Math.min(p.expiresAt,access.expiresAt,...s.grants.map(k => k.expiresAt));
  // Only the worker's own verified discoveries may replace initially
  // unpopulated fields. A source revision or different head still stops work.
  const seal = guidedStores(cfg,s.run).work.read()?.value.seal;
  const inputs = fingerprint([s.legacyHead,s.specification,s.handover]);
  const original = seal?.after === inputs ? seal.before : inputs;
  const scope = fingerprint(["guided/v1",v.staging.scope,p,s.actors,s.grants,s.pr,s.head,original,s.observations.ci,s.pins.ci]);
  // Run IDs, expiring lease times and receipt references are per attempt.
  const {expiresAt:_,...limits} = p;
  const equivalent = fingerprint(["guided-effort/v1",s.recording,limits,g,s.project,s.generation,s.delivery,
    s.deliveryRevision,s.policy,s.checks,s.off,access.repositories,s.actors]);
  const blocked = !permissions.every(scope => s.grants.some(k => k.scope === scope && k.allowed)) ||
    expiresAt <= Date.now() || v.record.steps.find(k => k.id === "ci")?.state !== "verified";
  return {source:s,profile:p,scope,equivalent,expiresAt,blocked,g,original};
}

export function guidedAuthority(cfg:Config, run:string, intent:GuidedIntent) {
  if (intent.cancelled || Date.now() >= intent.expiresAt) return;
  const v = visibleRehearsal(cfg,intent.operator,run);
  const p = v && guidedPlan(cfg,v);
  if (!v?.staging.operator || !p || p.blocked || p.scope !== intent.scope || held(cfg,v,p.profile,Date.now())) return;
  const owner = p.source.actors.owner.toLowerCase();
  if (!visibleRehearsal(cfg,owner,run)?.owner ||
      !visibleRehearsal(cfg,p.source.actors.reviewer,run)?.review ||
      !permissions.every(k => intent.grants[k]?.by === owner)) return;
  return {v,...p};
}

export function stagePermission(cfg:Config,run:string,scope:string) {
  const stores = guidedStores(cfg,run), intent = stores.requests.read()?.value, work = stores.work.read()?.value;
  if (!intent || intent.scope !== scope || work?.stopped || !guidedAuthority(cfg,run,intent)) return "stop";
  return work?.result ? "continue" : "wait";
}

export function guidedEffortScope(cfg:Config,run:string) {
  if (!validRun(run)) return;
  const {requests,work,inbox} = guidedStores(cfg,run), intent = requests.read()?.value;
  if (!intent) return;
  const ids = inbox.read()?.value ?? [], slot = ids.indexOf(run), w = work.read()?.value;
  const stage = stagingStores(cfg,run).observations.read()?.value;
  const end = w?.finishedAt ?? stage?.stoppedAt ?? Date.now();
  const start = w?.startedAt;
  const current = visibleRehearsal(cfg,intent.operator,run);
  const complete = !!(current && w?.finishedAt && !w.stopped && w.proof === current.overview.version &&
    stage?.stoppedAt && !stage.reason && stage.receipts.at(-1)?.removed);
  return {scope:intent.equivalent,previous:slot > 0 ? ids[slot-1] : undefined,complete,
    selectedAt:intent.selectedAt,finishedAt:w?.finishedAt,waitMs:start ? Math.max(0,(stage?.stoppedAt ?? end)-start) : 0};
}

export function guidedPreview(cfg:Config,v:Rehearsal) {
  if (!v.guided) return;
  const run = v.record.run, p = guidedPlan(cfg,v), stores = guidedStores(cfg,run);
  const request = stores.requests.read(), work = stores.work.read(), w = work?.value, i = request?.value;
  const stage = stagingStores(cfg,run), progress = stage.observations.read(), st = progress?.value;
  const cancel = i?.cancelled || stage.requests.read()?.value.cancelled;
  const missing = permissions.filter(k => !i?.grants[k]);
  const removed = st?.receipts.at(-1)?.removed === true;
  const completed = !!w?.finishedAt && !w.stopped && w.proof === v.overview.version;
  const stale = !p || p.blocked || i && (i.scope !== p.scope || Date.now() >= i.expiresAt);
  const status = completed ? "complete" : st?.blocked ? "cleanup" :
    w?.stopped || w?.finishedAt ? w.stopped ?? "changed" : cancel ? "cancelled" : stale ? "changed" :
    !i ? "ready" : missing.length ? "approve" : w?.unavailable ? "pending" :
    st?.reason ? "failed" : w?.uncertain ? "uncertain" :
    st?.stoppedAt && w?.result && !i.decision ? "review" : "running";
  const operations:Operation[] = [];
  if (status === "ready" && v.staging.operator && !v.finishedAt && !stage.requests.read() &&
      p && !held(cfg,v,p.profile,Date.now())) operations.push("request");
  if (status === "approve" && v.owner) operations.push(...missing);
  if (status === "review" && v.review) operations.push("choose","decide");
  if (["approve","pending","running","uncertain"].includes(status) && !st?.stoppedAt && v.staging.operator)
    operations.push("cancel");
  // An evidence source and the person who can act on the run may differ.
  // Derive assignments from the current authorised record, never demo logins.
  const assigned = (id:StepId) => v.record.steps.find(s => s.id === id)!.actor;
  const actors = {operator:assigned("upgrade"),owner:assigned("grants"),reviewer:assigned("domain"),
    consultant:assigned("browser")};
  const roles = [
    ...v.staging.operator ? ["operator"] : [], ...v.owner ? ["owner"] : [],
    ...v.review ? ["reviewer"] : [], ...v.editor && actors.consultant.toLowerCase() === v.who ? ["consultant"] : [],
  ];
  const task:StepId = status === "approve" ? "grants" : status === "review" ? "assistant" :
    status === "cleanup" ? "recovery" : "upgrade";
  const role = status === "approve" ? "owner" : status === "review" ? "reviewer" : "operator";
  const actor = actors[role];
  const failure = v.record.steps.find(s => s.state === "failed");
  const editMix = failure?.reason === "edit-mix" && status === "failed";
  const attention = !["running","pending","complete","cancelled"].includes(status) && !editMix;
  const tasks = attention && roles.includes(role) ? [task] : [];
  // An assignment alone does not mean the person can work. Never time
  // passive observation, a blocked request, or the option to cancel a build.
  const activity = operations.includes("request") ? "selection" :
    permissions.some(k => operations.includes(k)) ? "approvals" :
    operations.includes("choose") ? "review" :
    status === "cleanup" && stagingPreview(cfg,v)?.operations.includes("reconcile") ? "recovery" : undefined;
  const phase = i?.decision ? "saving" : w?.claim && !w.result ? "exercise" : w?.result ? "retire" : "install";
  const revision = fingerprint([run,v.overview.version,p?.scope,request?.version,status === "running" ? null : work?.version,status,v.who]);
  return {status,actor,task,tasks,revision,missing,operations,removed,role,roles,actors,phase,activity,
    // Only the initiating operator can match a lost acknowledgement to this
    // run. Keep the private request ID out of listings and other roles' views.
    ownRequestId:v.staging.operator && i?.operator === v.who ? i.requestId : undefined,
    failedCheck:status === "failed" ? failure?.id : undefined,
    confirmation:operations.length ? fingerprint([revision,operations]) : undefined,
    plan:p && {...p.g,repo:p.source.repo,expiresAt:p.expiresAt,limit:p.profile.maxMinutes,
      stagingCost:p.profile.maxCostCents,boundary:p.profile.boundary},
    reviews:status === "review" && w?.result ? reviewDetails(w.result.turns.assistant) : undefined,
    draft:status === "review" && v.review ? i?.draft : undefined,
    decisions:completed || editMix ? i?.decision?.choices : undefined,
    legacy:completed && w?.result ? {issue:w.result.turns.issue,pr:w.result.turns.legacy.pr,head:w.result.turns.legacy.head,
      linked:w.result.transfer.handover.issue} : undefined,
  };
}

export function requestGuided(cfg:Config,v:Rehearsal,body:Record<string,unknown>,current:()=>boolean) {
  if (!v.editor || !v.guided) return 403;
  const run = v.record.run, {inbox,requests} = guidedStores(cfg,run);
  const prior = requests.read(), last = fingerprint([v.who,body]);
  if (prior?.value.last === last) return 200;
  const {requestId,confirmation,choices,edit,choice} = body, op = body.operation as Operation;
  if (!validRun(requestId) || typeof confirmation !== "string" ||
      !["request",...permissions,"choose","decide","cancel"].includes(op) ||
      op === "request" && body.rollback !== true ||
      op === "choose" && (edit !== 0 && edit !== 1 || choice !== "accept" && choice !== "reject") ||
      op === "decide" && (!Array.isArray(choices) || choices.length !== 2 ||
        !choices.includes("accept") || !choices.includes("reject"))) return 400;
  const preview = guidedPreview(cfg,v), p = guidedPlan(cfg,v);
  if (!p || !preview || !preview.operations.includes(op)) return 403;
  if (confirmation !== preview.confirmation) return 412;
  const at = Date.now(), by = v.who, reference = fingerprint([p.scope,op,by,at,requestId,confirmation]);
  let value:GuidedIntent;
  if (op === "request") {
    if (prior) return 412;
    const list = inbox.read();
    if (!list?.value.includes(run) && (!current() ||
        !inbox.append(list?.version ?? 0,[...list?.value ?? [],run],at))) return 412;
    value = {requestId,operator:by,scope:p.scope,equivalent:p.equivalent,expiresAt:p.expiresAt,selectedAt:at,grants:{},last};
  } else {
    if (!prior) return 412;
    value = {...prior.value,last};
    if (op === "choose") value.draft = {...value.draft,[edit as number]:choice as Choice};
    else if (op === "decide") {
      if (value.draft && (choices as Choice[]).some((c,k) => value.draft![k as 0|1] !== c)) return 412;
      value.decision = {by,at,reference,choices:choices as Choice[]};
    }
    else if (op === "cancel") value.cancelled = true;
    else value.grants[op] = {by,at,reference};
  }
  return current() && guidedPreview(cfg,v)?.confirmation === confirmation &&
    requests.append(prior?.version ?? 0,value,at) ? 200 : 412;
}
