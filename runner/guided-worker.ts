// Runs only on the independent controller. No HTTP route imports this module.
// A committed claim is a one-way dispatch boundary, including after a crash.
import type { Config } from "./config.ts";
import { guidedAuthority, guidedStores, type Exercise, type GuidedIntent } from "./guided-state.ts";
import { guidedHandover, guidedOff, type GuidedOffHost } from "./guided-handover.ts";
import { finishTurns, recordTurns } from "./guided-turns.ts";
import { readRehearsal, rehearsalReceipt, reviewDetails, type RehearsalFacts, type RehearsalSource } from "./rehearsal-evidence.ts";
import { controllerSnapshot, recordRehearsal, rehearsalEnabled, validRun, visibleRehearsal,
  type RehearsalUpdate } from "./rehearsal-record.ts";
import { fingerprint } from "./security-action-storage.ts";
import { requestStaging, stagingPreview, stagingStores } from "./staging-requests.ts";

// A provisioned host has custody of its own approved provider, publication
// and read-only observer identities. It must persist a claim for each effect.
// Pending means observe again. Neither a timeout nor absence licenses a replay.
type Command = {id:string; source:RehearsalSource; expiresAt:number; current:()=>boolean};
export type ExerciseHost = {
  start(command:Command):Promise<Exercise|"pending">;
  inspect(command:Command):Promise<Exercise|"pending"|"unknown">;
  off?:GuidedOffHost;
};
async function recording({source,current}:Command):Promise<Exercise> {
  if (!source.recording || !current()) throw Error("Recording unavailable");
  const turns = await recordTurns(source,current);
  if (!current()) throw Error("Authority changed");
  return {turns,transfer:await guidedHandover(source,current)};
}

function receipt<K extends keyof RehearsalFacts>(s:RehearsalSource,id:K,at:number,until:number,facts:RehearsalFacts[K]) {
  const {pin,receipt} = rehearsalReceipt(s,id,at,until,"observed",facts);
  s.pins[id] = pin;
  Object.assign(s.observations,{[id]:receipt});
}
function permissions(s:RehearsalSource,i:GuidedIntent) {
  const approvals = Object.fromEntries(s.grants.map(g => [g.scope,g.revision])) as RehearsalFacts["grants"]["approvals"];
  receipt(s,"grants",Math.max(...Object.values(i.grants).map(a => a.at)),i.expiresAt,{approvals});
}

function descriptor({source,access,unattended,machineWaitMs,finishedAt}:RehearsalUpdate) {
  return fingerprint([source,access,unattended,machineWaitMs,finishedAt]);
}

function prepare(cfg:Config,run:string,i:GuidedIntent,result:Exercise,start:number,end:number,off?:GuidedOffHost) {
  const entry = controllerSnapshot(cfg,run)!, {source:s,access} = entry.value;
  const {turns,transfer} = result, decision = i.decision!;
  if (decision.by !== s.actors.reviewer.toLowerCase() || entry.value.finishedAt ||
      s.legacyHead && s.legacyHead !== turns.legacy.head ||
      s.specification && s.specification !== transfer.browser.specification ||
      s.handover && s.handover !== transfer.handover.reservation) return;
  s.legacyHead = turns.legacy.head;
  s.specification = transfer.browser.specification;
  s.handover = transfer.handover.reservation;
  permissions(s,i);
  receipt(s,"assistant",decision.at,i.expiresAt,finishTurns(turns,decision.choices));
  receipt(s,"legacy",decision.at,i.expiresAt,turns.legacy);
  for (const id of ["browser","handover","restriction"] as const) receipt(s,id,end,i.expiresAt,transfer[id]);
  const finishedAt = Date.now();
  const observed = guidedOff(s,off);
  if (observed && observed.domain.decision !== "pending") {
    const until = Math.min(i.expiresAt,observed.expiresAt);
    receipt(s,"engineering",finishedAt,until,observed.engineering);
    receipt(s,"domain",finishedAt,until,observed.domain);
  }
  const checks = readRehearsal(s).steps.filter(k => !["engineering","domain"].includes(k.id) || !s.recording);
  // A missing external source cannot be replaced by a recording or a
  // browser decision. Keep verified A/B facts while awaiting the source.
  const pending = !s.recording && (!observed || observed.domain.decision === "pending");
  const failed = checks.some(k => k.state !== "verified" && !(pending && ["engineering","domain"].includes(k.id)));
  if (!guidedAuthority(cfg,run,i)) return;
  const update:RehearsalUpdate = {source:s,access,unattended:[],machineWaitMs:end-start,
    ...(!pending || failed) && {finishedAt}};
  return {update,pending:pending && !failed,failed,base:entry.version};
}

export async function guidedTick(load:()=>Config, run:string, live?:ExerciseHost) {
  const cfg = load();
  if (!rehearsalEnabled(cfg) || !validRun(run)) return;
  const {requests,work,original} = guidedStores(cfg,run), req = requests.read();
  if (!req) return;
  const i = req.value, old = work.read(), n = old?.version ?? 0;
  const w = old?.value ?? {};
  if (w.finishedAt) return;
  let expected = n;
  const save = () => work.append(expected++,w,Date.now());
  const stage = stagingStores(cfg,run), plan = stage.requests.read()?.value;
  const progress = stage.observations.read()?.value;
  function stop(reason:"cancelled"|"failed"|"changed") {
    const changed = !w.stopped;
    w.stopped ??= reason;
    if (!plan || progress?.stoppedAt) w.finishedAt = Date.now();
    if (changed || w.finishedAt) save();
  }
  function acknowledge() {
    const entry = controllerSnapshot(cfg,run);
    if (!entry || !w.seal || entry.version !== w.seal.base+1 || descriptor(entry.value) !== w.seal.digest)
      return stop("changed");
    if (w.seal.failed) return stop("failed");
    if (w.seal.pending) w.unavailable = true;
    else {
      w.finishedAt = entry.value.finishedAt;
      w.proof = visibleRehearsal(cfg,i.operator,run)?.overview.version;
      delete w.unavailable;
    }
    save();
  }
  // A crash after the evidence journal append must never reopen the
  // reviewer decision, repeat an exercise or lose a completed record.
  if (w.seal && !w.unavailable && controllerSnapshot(cfg,run)?.version === w.seal.base+1)
    return acknowledge();
  if (w.stopped || i.cancelled || plan?.cancelled) return stop("cancelled");
  if (progress?.reason) return stop("failed");
  if (Date.now() >= i.expiresAt) return stop("changed");
  if (Object.keys(i.grants).length !== 3) return;
  const current = () => {
    const fresh = load();
    if (fresh.dataDir !== cfg.dataDir || cfg.rehearsalController !== fresh.rehearsalController ||
        requests.read()?.version !== req.version || stage.requests.read()?.value.cancelled) return;
    return guidedAuthority(fresh,run,i);
  };
  const context = current();
  if (!context) return stop("changed");
  const {v,source:s} = context;
  if (!s.recording && !live) {
    if (!w.unavailable) { w.unavailable = true; save(); }
    return;
  }
  if (!plan) {
    const preview = stagingPreview(cfg,v);
    if (!preview?.operations.includes("start")) return stop("failed");
    const status = requestStaging(cfg,v,{operation:"start",requestId:i.requestId,rollback:true,
      confirmation:preview.confirmation},() => !!current(),i.scope);
    if (status !== 200) return;
    delete w.unavailable;
    w.startedAt = Date.now();
    save();
    return;
  }
  if (plan.plan.guided !== i.scope || plan.plan.requestId !== i.requestId) return stop("changed");
  // The staging request may have committed just before the worker exited.
  w.startedAt ??= plan.plan.requestedAt;
  const observed = progress?.receipts.find(r => r.step === "observe");
  if (!observed?.images) return;
  if (!w.result) {
    if (progress?.stoppedAt || plan.plan.deadline <= Date.now()) return stop("failed");
    const id = fingerprint(["guided-exercise/v1",i.scope,i.requestId,i.grants,observed.reference]);
    const first = !w.claim;
    if (first) {
      w.claim = {id,at:Date.now()};
      if (!save()) return;
    }
    if (w.claim?.id !== id) return stop("changed");
    const valid = () => {
      const st = stage.observations.read()?.value;
      return !st?.reason && !st?.stoppedAt && st?.receipts.at(-1)?.reference === observed.reference &&
        Date.now() < plan.plan.deadline && !!current();
    };
    s.images.installed = observed.images;
    permissions(s,i);
    const command = {id,source:s,expiresAt:Math.min(plan.plan.deadline,i.expiresAt),current:valid};
    const version = first ? n+1 : n;
    try {
      const saved = original.read()?.value;
      if (!valid()) throw Error("Unavailable authority");
      const result = saved ? saved.id === id ? saved.receipt : "unknown" :
        first ? await (s.recording ? recording(command) : live!.start(command)) :
        s.recording ? "unknown" : await live!.inspect(command);
      if (result === "pending") return;
      if (result === "unknown") throw Error("Missing original");
      const {assistant} = result.turns;
      reviewDetails(assistant);
      if (assistant.live === s.recording || assistant.writes !== 0 ||
          assistant.calls.filter(c => c.operation === "model").length > context.g.maxCalls ||
          s.legacyHead && result.turns.legacy.head !== s.legacyHead || !valid()) throw Error("Exercise held");
      if (!saved && !original.append(0,{id,receipt:result},Date.now())) return;
      w.result = result;
      delete w.uncertain;
    } catch {
      if (w.uncertain) return;
      w.uncertain = true;
    }
    work.append(version,w,Date.now());
    return;
  }
  if (!progress?.stoppedAt || !i.decision) return;
  if (progress.receipts.at(-1)?.removed !== true || !current()) return stop("failed");
  const result = prepare(cfg,run,i,w.result,w.startedAt,progress.stoppedAt,live?.off);
  if (!result || !current()) return stop("changed");
  const {update,base,pending,failed} = result, digest = descriptor(update);
  if (pending && w.seal?.digest === digest && w.unavailable) return;
  const {legacyHead,specification,handover} = update.source;
  w.seal = {before:context.original,after:fingerprint([legacyHead,specification,handover]),base,digest,pending,failed};
  delete w.unavailable;
  if (!save() || !current()) return;
  recordRehearsal(cfg,update,base);
  acknowledge();
}

export async function guidedCycle(load:()=>Config, live?:ExerciseHost) {
  const cfg = load();
  if (!rehearsalEnabled(cfg)) return;
  const ids = guidedStores(cfg,"").inbox.read()?.value ?? [];
  let failed = false;
  for (const run of ids) {
    try { await guidedTick(load,run,live); } catch { failed = true; }
  }
  if (failed) throw Error("Inspect the private rehearsal inbox");
}
