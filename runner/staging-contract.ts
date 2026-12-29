import type { ImageSet } from "./supervised-compatibility.ts";

export const stagingSteps = [
  "preflight", "provision", "hold", "drain", "backup", "upgrade", "restart", "observe",
  "restore", "rollback", "legacy", "fence", "revoke", "remove",
] as const;
export type StagingStep = typeof stagingSteps[number];
export type StagingProfile = {
  id:string; revision:number; provider:"local"|"pool"; project:string; target:string; repo:string;
  boundary:string; fixture:string; credential:string; policy:string;
  baseline:ImageSet; candidate:ImageSet; requiredCI:string[];
  maxCostCents:number; maxMinutes:number; storageMiB:number; expiresAt:number;
};
// The owner is an opaque, per-run binding. Every operation has a stable ID.
// A lease permits one operation. It never transfers ownership of a resource.
export type StagingCommand = {
  profile:StagingProfile; run:string; owner:string; id:string; step:StagingStep; expiresAt:number;
};
export type StagingState = {
  queue:string; reservations:string; reports:string; sessions:string; approvals:string; grants:string;
  witness:string; protectedPickups:number; legacyPickups:number;
};
export type StagingReceipt = {
  owner:string; id:string; step:StagingStep; reference:string; at:number; costCents:number;
  // preflight verifies the actual identity and independently observed limits.
  preflight?: {target:string; boundary:string; credential:string; isolated:boolean; allowed:boolean;
    clockSkewMs:number; storageMiB:number; recovery:boolean; estimatedCents:number; ci:string[]; commit:string};
  // provision, observe, rollback and legacy report independent component inventories
  // and the current protected state. restore reports the held copy's state.
  images?:ImageSet; state?:StagingState; held?:boolean; drained?:boolean; backup?:string;
  restored?:string; paused?:boolean; denied?:boolean; fenced?:boolean; revoked?:boolean; removed?:boolean;
  backupSequence?:number; pruned?:number; running?:number; unknown?:number;
};
export type StagingObservation = StagingReceipt | "absent" | "waiting" | "uncertain" | "foreign" | "failed";
export type StagingProvider = {
  kind:StagingProfile["provider"];
  // absent is definitive proof that this operation can be submitted safely.
  inspect(command:StagingCommand):Promise<StagingObservation>;
  apply(command:StagingCommand):Promise<StagingObservation>;
};
