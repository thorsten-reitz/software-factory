// Only the root-owned wrapper invokes this CLI. The login comes from sudo
// and a private operator mapping, never from an argument or request.
import { regular } from "../runner/archive-files.ts";
import { loadConfig, type Config } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { decideInstalledProfile, profileReview, requireApproval,
  type InstalledProfile } from "../runner/workbench-installed-approval.ts";

type Identity = { unix: string; uid: number; github: string };
export function ownerCommand(cfg: Config, caller: Omit<Identity, "github">, mapping: Identity[],
    profiles: InstalledProfile[], args: string[]) {
  const [choice, index, project, confirmation] = args;
  requireApproval(Number.isSafeInteger(caller.uid) && caller.uid > 0 && /^[a-z_][a-z0-9_-]{0,63}$/.test(caller.unix) &&
    Array.isArray(mapping) && Array.isArray(profiles) && /^(0|[1-9]\d{0,4})$/.test(index) &&
    typeof project === "string" && args.length === (choice === "inspect" ? 3 : 4));
  const matches = mapping.filter(m => m.unix === caller.unix || m.uid === caller.uid);
  const owner = matches[0], profile = profiles[Number(index)];
  requireApproval(matches.length === 1 && owner.unix === caller.unix && owner.uid === caller.uid &&
    typeof owner.github === "string" && GITHUB_LOGIN.test(owner.github) && profile);
  const { revision, policy } = profileReview(cfg, owner.github, project, profile);
  if (choice === "inspect") {
    // Display pin metadata and exact deployment descriptions, never document
    // text, credentials or arbitrary file contents.
    const { item, binding, members, grantRevision, review, rule, expiresAt, limits, registrations, resources,
      allowQuestions, questionClass } = profile;
    return { project, reviewer: owner.github, item, binding, members, grantRevision, rule, policy, review, expiresAt,
      limits, registrations, resources: resources.map(r => r.pin), allowQuestions, questionClass, revision };
  }
  requireApproval(confirmation === revision &&
    (choice === "adopt" || choice === "revoke" || choice === "pass-access" || choice === "fail-access"));
  decideInstalledProfile(cfg, owner.github, project, profile, choice, Date.now(), revision);
  return { project, reviewer: owner.github, choice, revision };
}

if (import.meta.main) {
  try {
    requireApproval(process.getuid?.() === 0 && process.env.SUDO_USER && process.env.SUDO_UID);
    const read = (name: string) => JSON.parse(regular("/etc/software-factory/assistant/" + name, 4 * 1024 * 1024, true)
      .data.toString("utf8"));
    const result = ownerCommand(loadConfig("/etc/software-factory/config.json"),
      { unix: process.env.SUDO_USER, uid: Number(process.env.SUDO_UID) }, read("owners.json"), read("profiles.json"),
      process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
  } catch {
    console.error("Owner decision unavailable. Check the authenticated owner, active project, profile and review revision.");
    process.exitCode = 1;
  }
}
