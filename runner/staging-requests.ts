// The browser can request one reviewed plan and its retirement. Only the
// separate worker imports providers or appends operational observations.
import type { Config } from "./config.ts";
import { validRun } from "./rehearsal-record.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";
import { stagingSteps, type StagingStep, type StagingProfile, type StagingReceipt } from "./staging-contract.ts";
import { assignedProfile, held, type Rehearsal } from "./staging-profile.ts";

export type StagingReason = "changed"|"expired"|"denied"|"failed"|"uncertain"|"cancelled"|"foreign"|"invalid"|"budget";
type Operation = "start"|"cancel"|"reconcile";
export type Plan = {
  profile:StagingProfile; run:string; scope:string; actor:string; requestedAt:number;
  deadline:number; requestId:string; owner:string; guided?:string;
};
type Intent = { plan:Plan; cancelled:boolean; last:{ by:string; at:number; key:string; operation:Operation } };
export type Progress = {
  receipts:StagingReceipt[]; lease?:{ token:string; until:number; step:StagingStep };
  // A lost acknowledgement requires observation before another submission.
  pending?:StagingStep; reason?:StagingReason; stoppedAt?:number; blocked?:number;
  waiting?:{step:StagingStep; since:number};
  unresolved?:StagingStep; failureRef?:string; blockedReason?:StagingReason;
};

export function stagingStores(cfg:Config, run:string) {
  const key = (type:string, id:string) => fingerprint(["managed-staging/v1",type,cfg.rehearsalController,id]);
  return {
    requests:sessionStore<Intent>(cfg,key("requests",run)),
    observations:sessionStore<Progress>(cfg,key("observations",run)),
    index:sessionStore<string[]>(cfg,key("directory","all")),
  };
}
export const retire = (step:StagingStep) => ["fence","revoke","remove"].includes(step);
export function nextStep(state:Progress) {
  if (state.stoppedAt) return;
  if (state.unresolved && state.receipts.some(r => r.step === "revoke")) return state.unresolved;
  return stagingSteps.find(step => (!state.reason || retire(step)) && !state.receipts.some(r => r.step === step));
}
export function ownerOf(cfg:Config, plan:Omit<Plan,"owner">) {
  return fingerprint(["staging-owner/v1",cfg.rehearsalController,plan]);
}

export function stagingPreview(cfg:Config, view:Rehearsal, now=Date.now()) {
  const run = view.record.run;
  if (!view.staging.operator) return;
  const { requests,observations } = stagingStores(cfg,run);
  const request = requests.read(), progress = observations.read();
  const state:Progress = progress?.value ?? {receipts:[]};
  const registered = assignedProfile(cfg,view), plan = request?.value.plan;
  const p = plan?.profile ?? registered;
  if (!p || p.project !== view.record.project || p.target !== view.record.target || p.repo !== view.staging.repo) return;
  const stale = !registered || fingerprint(registered) !== fingerprint(p) ||
    plan && plan.scope !== view.staging.scope;
  const reason = state.reason ?? (state.stoppedAt ? undefined : request?.value.cancelled ? "cancelled" :
    stale ? "changed" : plan && plan.deadline <= now ? "expired" : held(cfg,view,p,now));
  const next = nextStep({...state,reason});
  const paused = request && state.blocked === request.version;
  const status = state.stoppedAt ? reason === "cancelled" ? "cancelled" : state.reason ? "failed" : "complete" :
    !request ? reason ? "blocked" : "ready" :
    paused || state.pending ? "uncertain" :
    reason || !next || retire(next) ? "cleaning" :
    state.receipts.length || state.lease ? "running" : "queued";
  const operations:Operation[] = [];
  if (!request && !reason && !progress) operations.push("start");
  if (request && !state.stoppedAt) {
    if (paused) operations.push("reconcile");
    if (!request.value.cancelled && !reason && next && !retire(next)) operations.push("cancel");
  }
  const revision = fingerprint([run,view.overview.version,p,view.who,request?.version,progress?.version,status,reason]);
  const {credential,policy,...profile} = p;
  const receipts = state.receipts.map(({step,reference,at}) => ({step,reference,at}));
  return {
    profile, status, reason:paused ? state.blockedReason ?? reason : reason,
    next, completed:receipts.map(r => r.step), receipts,
    residual:!state.stoppedAt && !!(state.lease && state.lease.step !== "preflight" ||
      state.pending || state.waiting || state.unresolved || receipts.some(r => r.step === "provision") || state.blocked),
    costCents:state.receipts.at(-1)?.costCents ?? 0, revision, operations,
    confirmation:operations.length ? fingerprint(["staging-approval/v1",revision,operations]) : undefined,
  };
}

// Only caller-supplied identifiers are an opaque request UUID and the
// confirmation that was returned to this exact actor for this preview.
export function requestStaging(cfg:Config, view:Rehearsal, body:Record<string,unknown>, current:()=>boolean, guided?:string) {
  if (!view.staging.operator) return 403;
  const {operation,requestId,confirmation} = body;
  if (operation === "start" && view.guided !== !!guided) return 403;
  if (!validRun(requestId) || typeof confirmation !== "string" ||
      (operation !== "start" && operation !== "cancel" && operation !== "reconcile") ||
      (operation === "start" && body.rollback !== true)) return 400;
  const run = view.record.run, actor = view.who, now = Date.now();
  const { requests,index } = stagingStores(cfg,run);
  const prior = requests.read(), last = { operation, by:actor, at:now, key:fingerprint([actor,body]) } as const;
  if (prior?.value.last.key === last.key) return 200;
  const preview = stagingPreview(cfg,view,now);
  if (!preview || preview.confirmation !== confirmation || !preview.operations.includes(operation)) return 412;
  let intent:Intent;
  if (operation === "start") {
    const profile = assignedProfile(cfg,view);
    if (!profile || prior || held(cfg,view,profile,now)) return 412;
    const draft = { profile,run,scope:view.staging.scope,actor,requestedAt:now,requestId,...guided && {guided},
      deadline:Math.min(view.accessUntil,profile.expiresAt,now+profile.maxMinutes*60000) };
    const list = index.read();
    if (!list?.value.includes(run) &&
        (!current() || !index.append(list?.version ?? 0,[...list?.value ?? [],run],now))) return 412;
    intent = {plan:{...draft,owner:ownerOf(cfg,draft)},cancelled:false,last};
  } else {
    if (!prior) return 412;
    intent = {...prior.value,cancelled:prior.value.cancelled || operation === "cancel",last};
  }
  if (!current() || stagingPreview(cfg,view)?.confirmation !== confirmation ||
      !requests.append(prior?.version ?? 0,intent,now)) return 412;
  return 200;
}
