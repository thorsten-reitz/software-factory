// Host registrations are private. A request selects only the profile already
// assigned to this rehearsal. Configuration cannot turn a recording into a pool run.
import { REPO_NAME, type Config } from "./config.ts";
import type { visibleRehearsal } from "./rehearsal-record.ts";
import type { StagingProfile } from "./staging-contract.ts";
import { fingerprint } from "./security-action-storage.ts";
import { legacyImages, supervisedImages } from "./supervised-compatibility.ts";

export type Rehearsal = NonNullable<ReturnType<typeof visibleRehearsal>>;
export const hash = (v:unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const slug = (v:unknown) => typeof v === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(v);
export const integer = (v:unknown, min=0, max=Number.MAX_SAFE_INTEGER) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
export function keys(value:unknown, fields:string[]): boolean {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(key => fields.includes(key));
}
export function validProfile(value:unknown): value is StagingProfile {
  try {
    if (!keys(value,["id","revision","provider","project","target","repo","boundary","fixture","credential",
      "policy","baseline","candidate","requiredCI","maxCostCents","maxMinutes","storageMiB","expiresAt"])) return false;
    const p = value as StagingProfile;
    if (![p.id,p.project,p.target,p.boundary,p.fixture,p.credential].every(slug) ||
        !p.target.startsWith("staging-") || !/^synthetic(?:-[a-z0-9-]+)?$/.test(p.fixture) ||
        typeof p.repo !== "string" || !REPO_NAME.test(p.repo) || !hash(p.policy) ||
        !integer(p.revision,1) || !integer(p.maxMinutes,1,1440) || !integer(p.expiresAt,1,8640000000000000) ||
        !integer(p.maxCostCents) || !integer(p.storageMiB,1) ||
        !Array.isArray(p.requiredCI) || !integer(p.requiredCI.length,1,128) ||
        new Set(p.requiredCI).size !== p.requiredCI.length ||
        ![...p.requiredCI].every(s => typeof s === "string" && /^[\w./ -]{1,128}$/.test(s) && s.trim()) ||
        !legacyImages({reviewed:p.baseline,installed:p.baseline}) ||
        !supervisedImages({reviewed:p.candidate,installed:p.candidate})) return false;
    return p.provider === "local"
      ? p.maxCostCents === 0 && p.credential === "recording" && p.boundary === "offline" && p.fixture === "synthetic"
      : p.provider === "pool" && p.credential.startsWith("staging-") && p.boundary.startsWith("isolated-");
  } catch { return false; }
}

export function assignedProfile(cfg:Config, v:Rehearsal) {
  if (!Array.isArray(cfg.stagingProfiles)) return;
  const profiles = cfg.stagingProfiles.filter(p => p?.target === v.record.target);
  const p = profiles[0];
  if (profiles.length !== 1 || !validProfile(p) || p.project !== v.record.project || p.repo !== v.staging.repo ||
      cfg.stagingProfiles.some(other => other !== p && other?.id === p.id) ||
      (p.provider === "local") !== v.record.recording) return;
  return p;
}

export function held(cfg:Config, v:Rehearsal, p:StagingProfile, now:number) {
  const ci = v.record.steps.find(s => s.id === "ci");
  if (!v.staging.operator || v.finishedAt || cfg.agentExecution?.deployment === "production" ||
      p.provider === "pool" && cfg.agentExecution?.deployment !== "staging") return "denied";
  if (p.expiresAt <= now || v.accessUntil <= now) return "expired";
  if (p.policy !== v.staging.policy || v.record.previous !== p.baseline.runner.version ||
      v.record.previousCommit !== p.baseline.runner.commit || v.record.candidate !== p.candidate.runner.commit ||
      fingerprint(p.candidate) !== fingerprint(v.staging.manifest) || ci?.state !== "verified" ||
      fingerprint([...v.staging.checks].sort()) !== fingerprint([...p.requiredCI].sort())) return "changed";
}
