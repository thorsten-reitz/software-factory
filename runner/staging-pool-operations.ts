// Protocol for a single isolated staging pool. An acknowledgement is never
// evidence. Inspect fresh observations from the pool's independent monitor
// before dispatch, after every reply (including an interrupted one), and on
// restart. Only a definitive, versioned absence can open another dispatch.
import { randomUUID } from "node:crypto";
import { fingerprint } from "./security-action-storage.ts";
import {
  stagingSteps, type StagingCommand, type StagingObservation, type StagingProvider, type StagingReceipt,
} from "./staging-contract.ts";
import { validProfile } from "./staging-profile.ts";
import { legacyImages, supervisedImages, type ImageSet } from "./supervised-compatibility.ts";

const protocol = "factory-staging-pool/v1";
export type PoolRequest = Pick<StagingCommand,"run" | "owner" | "id" | "step" | "expiresAt"> & {
  protocol:typeof protocol; profile:string; nonce:string; ifVersion?:string;
};
type PoolHost = { approvals():unknown; exchange(req:PoolRequest):Promise<unknown> };
type Fields = Record<string,unknown>;
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Unverified staging pool observation");
}
function fields(raw: unknown): Fields {
  check(raw && typeof raw === "object" && Object.getPrototypeOf(raw) === Object.prototype);
  return raw as Fields;
}
function hash(value: unknown) {
  check(typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
  return value;
}
function count(value:unknown) {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}
const cleanup = (c:StagingCommand) => ["fence","revoke","remove"].includes(c.step);
function canDispatch(host:PoolHost, c:StagingCommand) {
  const p = c.profile, now = Date.now();
  check(validProfile(p) && p.provider === "pool" && stagingSteps.includes(c.step) &&
    typeof c.run === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(c.run) &&
    hash(c.owner) && hash(c.id) && count(c.expiresAt) > now);
  const approval = fields(host.approvals());
  check(approval.protocol === protocol && Array.isArray(approval.profiles));
  const grants = approval.profiles.map(fields).filter(row => row.profile === fingerprint(p));
  check(grants.length === 1 && (grants[0].mode === "active" || grants[0].mode === "retiring"));
  return cleanup(c) || grants[0].mode === "active" && p.expiresAt >= c.expiresAt;
}

// Read resolved OCI IDs and labels rather than an echo of a release tag.
// For the services, match the selected ID against the running process too.
function inventory(raw:unknown, c:StagingCommand, candidate:boolean, staged = false) {
  const src = fields(raw), installed = {} as ImageSet;
  for (const role of ["runner","admin","job"] as const) {
    const row = fields(src[role]), labels = fields(row.labels);
    check(row.id === row.selected && typeof row.id === "string");
    if (!staged && role !== "job") check(row.running === true && row.runningImage === row.id);
    if (!staged && role === "job" && c.step === "legacy") check(row.pickupImage === row.id);
    const version = labels["org.opencontainers.image.version"], commit = labels["org.opencontainers.image.revision"];
    const protocol = labels["software-factory.report"];
    check(typeof version === "string" && typeof commit === "string" && typeof protocol === "string");
    installed[role] = {version,commit,digest:row.id,protocol};
  }
  check(candidate ? supervisedImages({reviewed:c.profile.candidate,installed}) :
    legacyImages({reviewed:c.profile.baseline,installed}));
  return installed;
}

function snapshot(raw:unknown) {
  const s = fields(raw);
  return {queue:hash(s.queue), reservations:hash(s.reservations), reports:hash(s.reports),
    sessions:hash(s.sessions), approvals:hash(s.approvals), grants:hash(s.grants), witness:hash(s.witness),
    protectedPickups:count(s.protectedPickups), legacyPickups:count(s.legacyPickups)};
}

function readiness(c:StagingCommand, r:Fields, skew:number) {
  const p = c.profile;
  inventory(r.staged,c,true,true);
  check(Array.isArray(r.ci) && r.ci.length === p.requiredCI.length);
  const ci = r.ci.map(fields);
  check(p.requiredCI.every(name => ci.filter(row => row.name === name && row.result === "success" &&
    row.commit === p.candidate.runner.commit && hash(row.reference)).length === 1));
  const storageMiB = count(r.storageMiB), estimatedCents = count(r.estimatedCents);
  check(r.recovery === true && estimatedCents <= p.maxCostCents && storageMiB >= p.storageMiB);
  return {target:p.target,boundary:p.boundary,credential:p.credential,allowed:true,isolated:true,
    clockSkewMs:skew,storageMiB,recovery:true,estimatedCents,ci:[...p.requiredCI],commit:p.candidate.runner.commit};
}

function proof(c:StagingCommand, r:Fields, skew:number) {
  const {step,owner,id} = c;
  const at = count(r.at), costCents = count(r.costCents);
  check(at > 0 && at <= count(r.observedAt));
  const receipt:StagingReceipt = {step,owner,id,reference:hash(r.reference),at,costCents};
  if (["preflight","provision","restart","observe","rollback","legacy"].includes(step))
    receipt.images = inventory(r.installed,c,step === "restart" || step === "observe");
  if (["provision","hold","drain","observe","restore","rollback","legacy"].includes(step))
    receipt.state = snapshot(r.state);
  if (["hold","drain","backup","restart","observe","restore"].includes(step)) {
    check(r.held === true);
    receipt.held = true;
  }
  switch (step) {
    case "preflight": receipt.preflight = readiness(c,r,skew); break;
    case "drain": check(r.drained === true); receipt.drained = true; break;
    case "backup":
      receipt.backup = hash(r.backup);
      receipt.backupSequence = count(r.backupSequence);
      break;
    case "restore":
      check(r.promoted === false && r.running === 0 && r.unknown === 0);
      receipt.restored = hash(r.restored);
      receipt.backupSequence = count(r.backupSequence);
      receipt.pruned = count(r.pruned);
      receipt.running = receipt.unknown = 0;
      break;
    case "rollback":
    case "legacy":
      check(r.paused === true && r.denied === true);
      receipt.paused = receipt.denied = true;
      break;
    case "fence": check(r.fenced === true); receipt.fenced = true; break;
    case "revoke": check(r.revoked === true); receipt.revoked = true; break;
    case "remove": check(r.slot === null && r.removed === true); receipt.removed = true; break;
  }
  return receipt;
}

function request(c:StagingCommand, ifVersion?:string):PoolRequest {
  const {run,owner,id,step,expiresAt} = c;
  return {protocol,profile:fingerprint(c.profile),run,owner,id,step,expiresAt,nonce:randomUUID(),
    ...(ifVersion && {ifVersion})};
}

export function observedPool(host:PoolHost):StagingProvider {
  async function read(c:StagingCommand): Promise<{result:StagingObservation; version?:string}> {
    try {
      const active = canDispatch(host,c), req = request(c), p = c.profile;
      const r = fields(await host.exchange(req));
      const skew = Math.abs(Date.now()-count(r.observedAt));
      check(r.request === fingerprint(req) && skew <= 30000 && Date.now() < c.expiresAt);
      if (r.deployment !== "staging" || r.target !== p.target || r.boundary !== p.boundary ||
          r.fixture !== p.fixture || r.repo !== p.repo || r.synthetic !== true || r.isolated !== true)
        return {result:"foreign"};
      if (r.slot !== null) {
        const slot = fields(r.slot);
        if (slot.owner !== c.owner || slot.run !== c.run || slot.profile !== req.profile) return {result:"foreign"};
        // Compare the live resource ID to the broker's immutable claim.
        if (hash(slot.uid) !== r.allocated) return {result:"foreign"};
      }
      if (r.status === "pending") return {result:"waiting"};
      if (r.status === "failed") return {result:"failed"};
      const missing = r.status === "absent";
      check(missing || r.status === "confirmed");
      if (!cleanup(c)) {
        // After a fence the worker may only reconcile the original intent.
        // Suppress the write precondition even on a definitive absence.
        if (missing && (!active || r.fenced === true)) return {result:"absent"};
        if (r.credential !== p.credential || r.policy !== p.policy ||
            missing && (r.allowed !== true || count(r.costCents) > p.maxCostCents || r.fenced !== false))
          return {result:"failed"};
        const vacant = c.step === "preflight" || c.step === "provision" && missing;
        // An unexplained running slot or a missing installed target needs
        // reconciliation even if an operation ID has no receipt.
        if (vacant !== (r.slot === null)) return {result:"uncertain"};
        if (missing && vacant) {
          // Recheck the independently prepared slot and all admission
          // limits immediately before the first billable operation.
          try { inventory(r.installed,c,false); readiness(c,r,skew); }
          catch { return {result:"failed"}; }
        }
      }
      if (c.step === "revoke" || c.step === "remove") check(r.fenced === true);
      if (c.step === "remove") check(r.revoked === true && r.inflight === 0);
      if (missing) return {result:"absent",version:hash(r.version)};
      return {result:proof(c,r,skew)};
    } catch { return {result:"uncertain"}; }
  }
  return {
    kind:"pool",
    async inspect(input) { return (await read(structuredClone(input))).result; },
    async apply(input) {
      const c = structuredClone(input);
      try { if (!canDispatch(host,c)) return "failed"; } catch { return "failed"; }
      const {result,version} = await read(c);
      if (result !== "absent") return result;
      try { if (!version || !canDispatch(host,c)) return "failed"; } catch { return "failed"; }
      try { await host.exchange(request(c,version)); } catch { /* reconcile a lost or interrupted reply */ }
      if (Date.now() >= c.expiresAt) return "uncertain";
      const after = (await read(c)).result;
      return after === "absent" ? "uncertain" : after;
    },
  };
}
