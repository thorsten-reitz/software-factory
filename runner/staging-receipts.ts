// Treat even a registered adapter's response as untrusted. Retain only
// bounded private facts for this exact operation, never transport bodies.
import { fingerprint } from "./security-action-storage.ts";
import { legacyImages, supervisedImages } from "./supervised-compatibility.ts";
import { hash, integer, keys } from "./staging-profile.ts";
import type { StagingCommand, StagingReceipt, StagingState } from "./staging-contract.ts";
import { retire, type Plan, type StagingReason } from "./staging-requests.ts";

const digests = ["queue","reservations","reports","sessions","approvals","grants","witness"] as const;
const flags = ["held","drained","paused","denied","fenced","revoked","removed"] as const;
const counts = ["backupSequence","pruned","running","unknown"] as const;
function validState(s:StagingState) {
  return keys(s,[...digests,"protectedPickups","legacyPickups"]) &&
    digests.every(name => hash(s[name])) && s.protectedPickups === 0 && integer(s.legacyPickups,0,1);
}
export function verifyReceipt(plan:Plan, cmd:StagingCommand, prior:StagingReceipt[], r:StagingReceipt,
                              now:number):StagingReason|undefined {
  const {step,profile:p} = cmd;
  if (!keys(r,["owner","id","step","reference","at","costCents","preflight","state","images",
      "backup","restored",...flags,...counts]) ||
      r.owner !== plan.owner || r.id !== cmd.id || r.step !== step || !hash(r.reference) ||
      prior.some(item => item.reference === r.reference) ||
      !integer(r.at,plan.requestedAt,now+30000) || !integer(r.costCents,prior.at(-1)?.costCents ?? 0) ||
      flags.some(key => Object.hasOwn(r,key) && typeof r[key] !== "boolean") ||
      counts.some(key => Object.hasOwn(r,key) && !integer(r[key])) ||
      ["backup","restored"].some(key => Object.hasOwn(r,key) && !hash(r[key as "backup"|"restored"])) ||
      step !== "preflight" && Object.hasOwn(r,"preflight")) return "invalid";
  if (!retire(step) && r.costCents > p.maxCostCents) return "budget";
  const before = prior.find(row => row.step === "provision")?.state;
  if (Object.hasOwn(r,"state") || ["provision","hold","drain","observe","restore","rollback","legacy"].includes(step)) {
    const s = r.state;
    if (!s || !validState(s) || s.legacyPickups !== (step === "legacy" ? 1 : 0) ||
        step !== "provision" && (!before || digests.some(key => s[key] !== before[key]))) return "invalid";
  }
  if (Object.hasOwn(r,"images") || ["preflight","provision","observe","rollback","legacy"].includes(step)) {
    const installed = r.images;
    if (!installed || !(["upgrade","restart","observe"].includes(step) ?
        supervisedImages({reviewed:p.candidate,installed}) : legacyImages({reviewed:p.baseline,installed})))
      return "invalid";
  }
  if (["hold","drain","backup","restart","observe","restore"].includes(step) && r.held !== true) return "invalid";
  switch (step) {
    case "preflight": {
      const data = r.preflight;
      if (!data || !keys(data,["target","boundary","credential","isolated","allowed","clockSkewMs","storageMiB",
          "recovery","estimatedCents","ci","commit"]) || data.target !== p.target || data.boundary !== p.boundary ||
          data.credential !== p.credential || data.isolated !== true || data.allowed !== true || data.recovery !== true ||
          !integer(data.clockSkewMs,-30000,30000) || !integer(data.storageMiB,p.storageMiB) ||
          data.commit !== p.candidate.runner.commit || !Array.isArray(data.ci) ||
          fingerprint([...data.ci].sort()) !== fingerprint([...p.requiredCI].sort())) return "denied";
      if (!integer(data.estimatedCents,0,p.maxCostCents)) return "budget";
      break;
    }
    case "drain": if (!r.drained) return "invalid"; break;
    case "backup": if (!hash(r.backup) || !integer(r.backupSequence)) return "invalid"; break;
    case "restore": {
      const backup = prior.find(item => item.step === "backup");
      if (!backup?.backup || r.restored !== backup.backup || r.backupSequence !== backup.backupSequence ||
          r.running !== 0 || r.unknown !== 0 || r.pruned !== 0) return "invalid";
      break;
    }
    case "legacy":
    case "rollback": if (!r.paused || !r.denied) return "denied"; break;
    case "fence": if (!r.fenced) return "invalid"; break;
    case "revoke": if (!r.revoked) return "invalid"; break;
    case "remove": if (!r.removed) return "invalid"; break;
  }
}
