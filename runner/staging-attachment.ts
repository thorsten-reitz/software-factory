// Attach independently observed facts to the existing controller record.
// A local simulation stays a recording. No model, domain or concurrent
// Legacy claim is inferred from the staging pickup.
import type { Config } from "./config.ts";
import { controllerSnapshot, recordRehearsal } from "./rehearsal-record.ts";
import { rehearsalReceipt, type RehearsalFacts } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { Plan, Progress } from "./staging-requests.ts";
import type { StagingStep } from "./staging-contract.ts";

export function attachStaging(cfg:Config, plan:Plan, progress:Progress) {
  const snapshot = controllerSnapshot(cfg,plan.run);
  if (!snapshot || progress.reason) return false;
  const {source,access,machineWaitMs,unattended,finishedAt} = snapshot.value;
  const get = (step:StagingStep) => progress.receipts.find(r => r.step === step)!;
  const observation = get("observe"), backup = get("backup"), restore = get("restore");
  const rollback = get("rollback"), legacy = get("legacy");
  if (!observation.images || !backup.backup || !legacy.images || !restore.state || !get("remove").removed ||
      source.actors.operator.toLowerCase() !== plan.actor || source.candidate !== plan.profile.candidate.runner.commit ||
      source.target !== plan.profile.target || source.recording !== (plan.profile.provider === "local")) return false;
  source.images.installed = observation.images;
  function pin<K extends "upgrade"|"recovery"|"rollback">(id:K, at:number, facts:RehearsalFacts[K]) {
    const row = rehearsalReceipt(source,id,at,plan.profile.expiresAt,"observed",facts);
    source.pins[id] = row.pin;
    Object.assign(source.observations,{[id]:row.receipt});
  }
  pin("upgrade",observation.at,{before:fingerprint(get("drain").state),after:fingerprint(observation.state),
    priorCommit:get("provision").images!.runner.commit,currentCommit:observation.images.runner.commit});
  pin("recovery",restore.at,{backup:{reference:backup.backup,sequence:backup.backupSequence!},
    restore:{status:"held",sequence:restore.backupSequence!,pruned:restore.pruned!,
      running:restore.running!,unknown:restore.unknown!},
    drained:get("drain").drained!,reconciled:get("fence").fenced!,witness:restore.state.witness});
  pin("rollback",legacy.at,{restored:legacy.images.runner.commit,pickups:legacy.state!.legacyPickups,
    preserved:fingerprint(rollback.state) === fingerprint(get("drain").state),
    held:legacy.paused! && legacy.denied!,receipt:fingerprint([rollback.reference,legacy.reference])});
  recordRehearsal(cfg,{source,access,machineWaitMs,finishedAt,
    unattended:unattended.filter(id => !["upgrade","rollback","recovery"].includes(id))},snapshot.version);
  return true;
}
