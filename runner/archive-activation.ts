// Host only. Start with the signed envelope every time. A previously extracted directory may have been edited.
import { lchownSync, linkSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync } from "node:fs";
import { basename, join } from "node:path";
import { readActionRequests } from "./actions.ts";
import { activationRuntime, stoppedFactory } from "./activation-runtime.ts";
import { policy } from "./archive-capture.ts";
import { requireValid, type OpenKeys } from "./archive-envelope.ts";
import { directory, regular } from "./archive-files.ts";
import { configureOrigin } from "./archive-git.ts";
import { accountFor, proofFor } from "./archive-pause.ts";
import { rebuildSession, verifyArchive } from "./archive-restore.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { containerName } from "./control.ts";
import { appFor } from "./github-app.ts";
import { factoryLoginFor, isFactoryComment, isIntakeComment, loginOf, sameLogin, setFactoryLogin, stateFile, type IssueState } from "./issues.ts";
import { checkRemote, readRemote, receipt } from "./reconciliation.ts";
import { recoveryDecision, roleFor } from "./recovery.ts";
import { recoveryToken } from "./session-actions.ts";
import { revisionOf } from "./session-work.ts";
import { atomic, LAUNCH_FAILED, SessionStore, validateSession, type Session } from "./sessions.ts";
import { configureGitHub, gh } from "./shell.ts";

const host = {
  stopped: stoppedFactory, remote: readRemote, runtime: activationRuntime,
  login: async () => (await gh(["api", "user", "--jq", ".login"])).trim(),
};
type Target = { repo: string; sessionId: string; issue: number; baseRepo?: string };
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });

function vacant(cfg: Config, s: Session) {
  const { dataDir } = cfg, { repo, issue, sessionId } = s;
  const state = stateFile(cfg, repo, issue);
  for (const name of ["sessions", "state", "stop", "recovery", "actions", "actions/requests"]) {
    const path = join(dataDir, name);
    if (present(path)) directory(path);
  }
  requireValid(!present(state) && !present(join(dataDir, "sessions", sessionId)), "Session or issue already exists");
  if (present(join(dataDir, "sessions"))) {
    const list = new SessionStore(dataDir).list();
    requireValid(!list.invalid.length && !list.sessions.some(x => x.issue === issue && x.repo === repo &&
      (x.status === "paused" || x.status === "active")), "Invalid session or existing reservation");
  }
  requireValid(!present(join(dataDir, "recovery", basename(state))) &&
    !present(join(dataDir, "stop", containerName(repo, issue) + ".json")) &&
    !readActionRequests(cfg).some(({ request: r }) => r?.repo === repo && r.issue === issue), "Pending operator command");
}

// The published pause belongs to the last attempt that ran. A later resume that was rolled back before its container
// started has published nothing, so the pause before it still counts.
function publishedAttempts(root: string, s: Session) {
  const ids: string[] = [];
  for (const id of [...s.attempts].reverse()) {
    ids.push(id);
    const facts = join(root, "attempts", id, "facts.json");
    const reason = present(facts) ? JSON.parse(regular(facts, 65536).data.toString())?.reason : undefined;
    if (typeof reason !== "string" || !reason.startsWith(LAUNCH_FAILED)) break;
  }
  return ids;
}

// Only the writable mounts change owner. Never follow a checkout symlink, including during ownership changes.
function ownMount(path: string, uid: number) {
  const st = lstatSync(path);
  if (st.isDirectory()) {
    for (const file of readdirSync(path)) ownMount(join(path, file), uid);
  } else requireValid(st.nlink === 1 && (st.isFile() || st.isSymbolicLink()), "Unsafe mount entry");
  if (process.platform !== "win32" && st.uid !== uid) lchownSync(path, uid, uid);
}

function publish(cfg: Config, s: Session, scratch: string, root: string, state: IssueState) {
  const from = join(scratch, "pause.json"), dest = join(cfg.dataDir, "sessions", s.sessionId);
  atomic(from, JSON.stringify(state));
  vacant(cfg, s);
  for (const name of ["sessions", "state"]) mkdirSync(join(cfg.dataDir, name), { recursive: true, mode: 0o700 });
  // Reserve even an empty destination exclusively. POSIX rename replaces only our empty directory.
  if (process.platform !== "win32") mkdirSync(dest, { mode: 0o700 });
  try { renameSync(root, dest); }
  catch (e) { if (process.platform !== "win32") rmdirSync(dest); throw e; }
  // Publish the pause last, without replacing another process's state. Roll back if publication fails.
  try { linkSync(from, stateFile(cfg, s.repo, s.issue)); }
  catch (e) { renameSync(dest, root); throw e; }
}

export async function activateSession(cfg: Config, file: string, keys: OpenKeys, target: Target, deps = host) {
  const { repo, issue, sessionId, baseRepo } = target;
  const local = policy(cfg, repo);
  requireValid(REPO_NAME.test(repo) && cfg.repos.includes(repo) && local.mode === "recoverable", "Repository or recovery policy mismatch");
  const { snapshot, session: s, git, pause } = verifyArchive(file, keys, target, false, baseRepo);
  requireValid(snapshot.kind === "recoverable" && snapshot.policy?.mode === "recoverable" && s && pause &&
    git === "verified", "Activation requires a complete recoverable pause and any referenced base history");
  const { resume, proof, account, legacy } = pause;
  requireValid(s.issue === issue && s.role === roleFor(s.phase) && s.status === "paused" && resume.cause !== "uncertain_write",
    "Wrong issue, role, status or uncertain publication");
  const state: IssueState = { lastSession: sessionId, resume };
  // The configured data root can be a link to a data disk. Descendants must be real directories.
  cfg = { ...cfg, dataDir: realpathSync.native(cfg.dataDir) };
  const scratch = join(directory(cfg.dataDir), ".activation");
  await deps.stopped(cfg);
  mkdirSync(scratch, { mode: 0o700 });
  try {
    vacant(cfg, s);
    const store = new SessionStore(scratch), root = join(scratch, "sessions", sessionId);
    mkdirSync(root, { mode: 0o700 });
    const entries = snapshot.entries.filter(e => !e.path.startsWith("native/") || local.native && snapshot.policy?.native);
    const info = rebuildSession(root, entries, baseRepo, true);
    requireValid(info.branch === "refs/heads/factory/" + issue && store.attempts(s).at(-1)?.outcome === "interrupted",
      "Unexpected checkout or attempt");
    const workspace = join(root, "workspace");
    configureOrigin(workspace, repo, info.prerequisites);
    if (s.phase === "check") {
      const scenarios = join(root, "restricted", "scenarios");
      if (present(scenarios)) {
        renameSync(scenarios, join(root, "scenarios"));
        rmdirSync(join(root, "restricted"));
      } else mkdirSync(join(root, "scenarios"), { mode: 0o700 });
    }

    configureGitHub(cfg);
    if (!appFor(cfg, repo)) setFactoryLogin(await deps.login());
    const login = factoryLoginFor(cfg, repo);
    requireValid(login && (!account || accountFor(cfg, repo, login) === account), "Factory account mismatch");
    const attempts = publishedAttempts(root, s);
    const inspect = async () => {
      const remote = await deps.remote(repo, issue, true);
      const task = remote.issue;
      requireValid(task && !remote.truncated && task.url.toLowerCase() === "https://github.com/" + repo.toLowerCase() + "/issues/" + issue,
        "Incomplete or mismatched GitHub inventory");
      const revision = await revisionOf(cfg, repo, task);
      const token = recoveryToken(cfg, s, state, remote, revision);
      // #101 can append a blocked explanation after the original pause. It must refer to that same attempt.
      const reports = task.comments.filter(c => isFactoryComment(c, cfg, repo) && !isIntakeComment(c));
      const marker = "<!-- software-factory:paused:" + s.phase + " -->";
      const index = reports.findIndex(c => attempts.some(id => c.body.trimEnd().endsWith(receipt(id))));
      const matches = index >= 0 && reports.slice(index).every((c, i) => {
        if (!sameLogin(loginOf(c), login) || !c.body.startsWith(marker)) return false;
        const blocked = c.body.trimEnd().match(/<!-- factory-attempt:([\w.-]+)-blocked-[a-z_]+ -->$/);
        return i === 0 || !!blocked && attempts.includes(blocked[1]);
      });
      requireValid(token && revision === resume.revision && matches, "Issue, specification or published pause changed");
      // Old snapshots cannot prove branch ownership or acceptance CI. Only an untouched, PR-free issue can retry.
      if (legacy) requireValid(!remote.branch && !remote.latest && !remote.pull && s.phase !== "accept", "Missing legacy baseline");
      else await checkRemote(cfg, repo, s.phase, resume, remote);
      return { remote, task, revision, token };
    };
    const { task, revision, token, remote } = await inspect();
    const runtime = await deps.runtime(cfg, s, task, scratch);
    const request = { repo, issue, revision, phase: s.phase, head: remote.pull?.headRefOid,
      imageDigest: runtime.imageDigest, imageCli: runtime.imageCli, revalidated: true,
      // Assess compatibility only. The original cooldown remains on the live pause.
      now: Math.max(Date.now(), Date.parse(resume.at)) };
    const compatible = !!proof && proofFor(sessionId, runtime.binding) === proof && s.driver === "claude-code" && !!resume.fingerprint;
    const decision = compatible ? recoveryDecision(store, state, { ...request, action: "resume" }) : undefined;
    if (decision && decision.action !== "resume")
      requireValid(["native_missing", "model_unavailable", "runtime_incompatible"].includes(decision.code), decision.reason);
    const canResume = decision?.action === "resume";
    if (canResume) atomic(join(root, "runtime.sha256"), runtime.binding);
    else {
      const retry = recoveryDecision(store, state, { ...request, action: "retry" });
      requireValid(retry.action === "retry" && retry.parentSessionId === sessionId, "Cannot link a fresh retry");
    }
    atomic(join(root, "session.json"), JSON.stringify(validateSession({ ...s,
      pendingBackup: cfg.backup?.enabled === true, localDays: cfg.sessionLocalDays?.[repo] ?? null }, sessionId), null, 2) + "\n");
    for (const name of ["workspace", "native", "scenarios"]) {
      const dir = join(root, name);
      if (present(dir)) ownMount(directory(dir), runtime.uid);
    }
    requireValid((await inspect()).token === token, "GitHub changed during activation");
    await deps.stopped(cfg);
    resume.restored = canResume ? "manual" : "retry";
    publish(cfg, s, scratch, root, state);
    return { repo, issue, sessionId, activated: true, status: "paused", canResume, requiresAdminRequest: true };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
