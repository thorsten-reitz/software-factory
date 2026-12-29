// This module is loaded by the separate controller worker, never the public
// server. A tick acquires one witnessed lease and advances at most one step.
import { randomUUID } from "node:crypto";
import type { Config } from "./config.ts";
import { stagePermission } from "./guided-state.ts";
import { rehearsalEnabled, validRun, visibleRehearsal } from "./rehearsal-record.ts";
import { fingerprint } from "./security-action-storage.ts";
import { attachStaging } from "./staging-attachment.ts";
import type { StagingCommand, StagingObservation, StagingProvider, StagingProfile } from "./staging-contract.ts";
import { assignedProfile, held, validProfile } from "./staging-profile.ts";
import { verifyReceipt } from "./staging-receipts.ts";
import {
  nextStep, ownerOf, retire, stagingStores, type Plan, type Progress, type StagingReason,
} from "./staging-requests.ts";

type Resolve = (profile:StagingProfile) => StagingProvider;
function authority(cfg:Config, plan:Plan):StagingReason|undefined {
  if (Date.now() >= plan.deadline) return "expired";
  try {
    const v = visibleRehearsal(cfg,plan.actor,plan.run);
    if (!v?.staging.operator) return "denied";
    if (v.guided !== !!plan.guided ||
        plan.guided && stagePermission(cfg,plan.run,plan.guided) === "stop") return "changed";
    const profile = assignedProfile(cfg,v);
    if (!profile || fingerprint(profile) !== fingerprint(plan.profile) || v.staging.scope !== plan.scope) return "changed";
    return held(cfg,v,profile,Date.now());
  } catch { return "denied"; }
}

export async function stagingTick(load:()=>Config, resolve:Resolve, run:string) {
  const cfg = load();
  if (!rehearsalEnabled(cfg) || !validRun(run)) return;
  const { requests,observations } = stagingStores(cfg,run);
  const request = requests.read();
  if (!request) return;
  const {plan,cancelled} = request.value, {owner,...binding} = plan;
  if (plan.run !== run || !validRun(plan.requestId) || !validProfile(plan.profile) ||
      owner !== ownerOf(cfg,binding)) throw Error("Invalid staging request");
  const previous = observations.read(), base = previous?.version ?? 0;
  const state:Progress = previous?.value ?? {receipts:[]};
  if (state.stoppedAt || state.blocked === request.version ||
      state.lease && state.lease.until > Date.now()) return;
  delete state.blocked;
  delete state.blockedReason;
  // Even a killed process might have crossed the submission boundary.
  const interrupted = state.lease?.step ?? state.pending ?? state.waiting?.step;
  delete state.pending;
  delete state.lease;
  if (!state.reason) state.reason = cancelled ? "cancelled" : authority(cfg,plan);
  if (state.reason && interrupted && !retire(interrupted)) state.unresolved = interrupted;
  if (state.reason && !state.receipts.length && !interrupted && !state.unresolved) {
    state.stoppedAt = Date.now();
    observations.append(base,state,state.stoppedAt);
    return;
  }
  const step = nextStep(state);
  // The independent rehearsal controller uses the observed installation
  // before restore and downgrade. Cancellation and expiry still retire it.
  if (plan.guided && !state.reason && step === "restore" &&
      stagePermission(cfg,run,plan.guided) !== "continue") return;
  if (!step) {
    // A restart between physical removal and attachment only rechecks the
    // existing receipts. No provider action is reachable in this branch.
    if (!state.reason && !attachStaging(cfg,plan,state)) state.reason = "invalid";
    state.stoppedAt = Date.now();
    observations.append(base,state,state.stoppedAt);
    return;
  }
  const cleaning = retire(step), reconciling = state.unresolved === step;
  const now = Date.now(), token = randomUUID();
  const expiresAt = Math.min(now+60000,cleaning || reconciling ? Infinity : plan.deadline);
  const cmd:StagingCommand = {run,owner,step,profile:plan.profile,expiresAt,
    id:fingerprint(["staging-operation/v1",owner,step])};
  // A confirmed busy operation needs only an observation. Do not spend a
  // journal slot or refresh its deadline on each polling cycle.
  let observed:StagingObservation|undefined;
  if (state.waiting?.step === step) {
    try {
      const provider = resolve(structuredClone(plan.profile));
      observed = provider.kind === plan.profile.provider ? await provider.inspect(structuredClone(cmd)) : "foreign";
    } catch { observed = "uncertain"; }
    if (observed === "waiting") {
      if (!cleaning || now-state.waiting.since < 300000) return;
      observed = "uncertain";
    }
  }
  delete state.waiting;
  state.lease = {token,step,until:expiresAt};
  if (!observations.append(base,state,now)) return;
  function lease() {
    const latest = observations.read();
    return latest?.version === base+1 && latest.value.lease?.token === token && Date.now() < expiresAt;
  }
  function finish() {
    delete state.lease;
    observations.append(base+1,state,Date.now());
  }
  function stop(reason:StagingReason) {
    state.reason ??= reason;
    if (cleaning || reconciling) state.blocked = request!.version;
    else if (reason === "uncertain" || reason === "foreign") state.unresolved = step;
    if (reason === "foreign") state.blocked = request!.version;
    if (state.blocked) state.blockedReason = reason;
    if (step === "preflight" && !state.unresolved) state.stoppedAt = Date.now();
    state.failureRef = fingerprint([cmd.id,reason]);
    finish();
  }
  function recheck() {
    const fresh = load(), intent = requests.read();
    if (!intent || !rehearsalEnabled(fresh) || fresh.dataDir !== cfg.dataDir ||
        fresh.rehearsalController !== cfg.rehearsalController) return "changed";
    if (cleaning) return;
    if (intent.value.cancelled) return "cancelled";
    if (intent.version !== request!.version) return "changed";
    return authority(fresh,plan);
  }
  let result:StagingObservation;
  try {
    const provider = resolve(structuredClone(plan.profile));
    if (provider.kind !== plan.profile.provider) return stop("denied");
    // Recover the exact earlier operation, including after a lease timeout.
    result = observed ?? await provider.inspect(structuredClone(cmd));
    if (result === "absent" && !reconciling) {
      const reason = recheck();
      if (reason) return stop(reason);
      if (!lease()) return;
      result = await provider.apply(structuredClone(cmd));
    }
  } catch { result = "uncertain"; }
  if (!lease()) return;
  if (reconciling) {
    // Fenced, credentials revoked. Only evidence or definitive absence can
    // release removal. Never reissue the interrupted operation here.
    if (result === "waiting") return stop("uncertain");
    if (result === "uncertain" || result === "foreign") return stop(result);
    if (typeof result === "object") {
      if (!result || result.id !== cmd.id || result.owner !== owner || result.step !== step ||
          typeof result.reference !== "string" || !/^[a-f0-9]{64}$/.test(result.reference)) return stop("invalid");
      state.failureRef = fingerprint([cmd.id,result.reference]);
    } else if (result !== "absent" && result !== "failed") return stop("uncertain");
    delete state.unresolved;
    return finish();
  }
  if (result === "waiting") {
    state.waiting = {step,since:now};
    return finish();
  }
  if (result === "uncertain" || result === "absent") {
    if (interrupted === step) return stop("uncertain");
    state.pending = step;
    return finish();
  }
  if (result === "foreign" || result === "failed") return stop(result);
  let invalid:StagingReason|undefined;
  try { invalid = verifyReceipt(plan,cmd,state.receipts,result,Date.now()); }
  catch { invalid = "invalid"; }
  if (invalid) return stop(invalid);
  state.receipts.push(result);
  // Keep valid teardown receipts even if the final bill arrives late.
  // Finish revocation and removal, but never certify an over-budget run.
  if (cleaning && result.costCents > plan.profile.maxCostCents) state.reason ??= "budget";
  finish();
}

export async function stagingCycle(load:()=>Config, resolve:Resolve) {
  const cfg = load();
  if (!rehearsalEnabled(cfg)) return;
  const list = stagingStores(cfg,"").index.read();
  let unavailable = false;
  for (const id of list?.value ?? []) {
    try { await stagingTick(load,resolve,id); }
    catch { unavailable = true; } // A broken record must not starve another run's teardown.
  }
  if (unavailable) throw Error("Inspect private staging checkpoints");
}
