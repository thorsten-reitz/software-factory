// Host checks for explicit, offline activation. No scheduler, job entrypoint or restored credentials.
import { existsSync } from "node:fs";
import { Refusal, requireValid } from "./archive-envelope.ts";
import { regular } from "./archive-files.ts";
import { isPlatformSpec } from "./ci.ts";
import { modelConfigErrors, type Config, type Issue } from "./config.ts";
import { runnerStateFile } from "./control.ts";
import { appFor } from "./github-app.ts";
import { getState } from "./issues.ts";
import { checkedDir } from "./session-work.ts";
import { imageCliVersion, imageFor } from "./jobs.ts";
import { runtimeBinding } from "./recovery.ts";
import { defaultDeps, runPermissions } from "./run-tokens.ts";
import { SessionStore, type Session } from "./sessions.ts";
import { docker, run } from "./shell.ts";

// "failed" is stopped as well: a runner that ended with an error, or a backup pass that reported alerts.
const stopped = (state: string | undefined) => state === "inactive" || state === "failed";

export async function stoppedFactory(cfg: Config) {
  const state = await run(["systemctl", "show", "software-factory.service", "--property=ActiveState", "--value"]);
  requireValid(stopped(state.trim()), "Stop software-factory.service before activation");
  // Optional units may be absent. Any transition (including stopping) is unsafe.
  const others = await run(["systemctl", "list-units", "--all", "--plain", "--no-legend", "--no-pager",
    "software-factory-admin.service", "software-factory-backup.service"]);
  for (const line of others.trim().split("\n").filter(Boolean)) {
    requireValid(stopped(line.trim().split(/\s+/)[2]), "Stop the admin and backup services before activation");
  }
  const file = runnerStateFile(cfg);
  if (existsSync(file)) {
    const { pid } = JSON.parse(regular(file, 1_000_000).data.toString());
    requireValid(Number.isSafeInteger(pid) && pid > 0, "Invalid runner PID");
    try { process.kill(pid, 0); throw new Refusal("Runner process still alive"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
  }
  const names = await docker(["ps", "-a", "--filter", "label=software-factory=1", "--format", "{{.Names}}"]);
  requireValid(!names.trim(), "Factory job containers still present");
}

async function currentBinding(cfg: Config, s: Session, task: Issue) {
  // isPlatformSpec caches its decision. Only ever let it write into the isolated scratch directory.
  const platform = s.phase === "build" && await isPlatformSpec(cfg, s.repo, task);
  if (s.phase === "build") requireValid(getState(cfg, s.repo, task.number).platform === platform, "Cannot verify platform spec");
  if (!appFor(cfg, s.repo)) {
    const token = await defaultDeps.legacy();
    requireValid(token.trim(), "Missing GitHub login");
    const info = JSON.parse(await run(["gh", "api", "repos/" + s.repo], { env: { GH_TOKEN: token, GH_DEBUG: "" } }));
    const p = info?.permissions;
    requireValid(info?.full_name?.toLowerCase() === s.repo.toLowerCase() && !info.archived && !info.disabled &&
      (p?.push === true || (s.phase !== "build" && p?.pull === true && p?.triage === true)), "Insufficient GitHub repository access");
    return runtimeBinding(cfg, s.repo, { app: false, env: { GH_TOKEN: token }, args: [] });
  }

  // Mirror runGitHub's actions:read fallback without persisting a token file.
  const permissions = runPermissions({ kind: "job", phase: s.phase, mode: s.originalMode, platform });
  let auth;
  try { auth = await defaultDeps.mint(cfg, s.repo, permissions); }
  catch (e) {
    if (permissions.actions !== "write" || !/HTTP 422/.test(String(e))) throw e;
    permissions.actions = "read";
    auth = await defaultDeps.mint(cfg, s.repo, permissions);
  }
  requireValid(auth?.token, "Missing GitHub App token");
  try { return runtimeBinding(cfg, s.repo, { app: true, env: {}, args: [], permissions }); }
  finally { await defaultDeps.revoke(auth.token); }
}

export async function activationRuntime(cfg: Config, s: Session, task: Issue, scratch: string) {
  requireValid(!modelConfigErrors(cfg).length, "Invalid model configuration");
  requireValid((process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY)?.trim(), "Missing provider credentials");
  const binding = await currentBinding({ ...cfg, dataDir: scratch }, s, task);
  // A new host has no project image yet, and only a launch would build it. Same build as the runner's, from the default branch.
  const image = await imageFor({ ...cfg, dataDir: scratch }, s.repo, true);
  const imageDigest = (await docker(["image", "inspect", image, "--format", "{{.Id}}"])).trim();
  requireValid(/^sha256:[a-f0-9]{64}$/.test(imageDigest), "Invalid job image ID");
  const user = (await docker(["run", "--rm", "--network", "none", "--entrypoint", "id", imageDigest, "-u"], undefined, 120_000)).trim();
  requireValid(/^[1-9]\d{0,9}$/.test(user) && Number(user) < 0xffffffff, "Invalid job image UID");
  const last = new SessionStore(scratch).attempts(s).at(-1);
  const imageCli = last?.imageDigest === imageDigest ? undefined : await imageCliVersion(imageDigest);
  return { binding, imageDigest, imageCli, uid: Number(user) };
}

/**
 * Would the job container accept this checkout for a resume? Runs the image's own check with its own Git, read-only and
 * without network or credentials. An archive leaves out excluded untracked files (.env, test reports), so a rebuilt
 * checkout can differ from the one that was observed.
 */
export async function workspaceMatches(imageDigest: string, workspace: string, attempt: string, fingerprint: string) {
  try {
    await docker(["run", "--rm", "--network", "none", "--entrypoint", "node",
      "--mount", `type=bind,source=${checkedDir(workspace)},target=/work/repo,readonly`,
      "-e", "FACTORY_WORK=/work", "-e", "ATTEMPT=" + attempt, "-e", "RESUME_WORKSPACE=" + fingerprint,
      imageDigest, "/usr/local/bin/factory-checkpoint.mjs", "--verify"], undefined, 180_000);
    return true;
  } catch (e) {
    if (/Workspace changed or unverifiable/.test(String(e))) return false;
    throw e;
  }
}
