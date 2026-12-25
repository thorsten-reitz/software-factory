import { activationHost } from "./archive-activation.ts";
import { requireValid } from "./archive-envelope.ts";
import { hash } from "./backup-storage.ts";
import { evaluateGate, headChecks, requiredChecks } from "./ci.ts";
import { modelConfigErrors, type Config } from "./config.ts";
import { isFactoryComment, stageOf, type IssueState } from "./issues.ts";
import { receipt, type Remote } from "./reconciliation.ts";
import { inventoryDecision } from "./recovery.ts";
import { defaultDeps, runPermissions } from "./run-tokens.ts";
import type { Session } from "./sessions.ts";
import { configureGitHub, gh } from "./shell.ts";

export const factoryHost = {
  ...activationHost,
  async authorize(cfg: Config) {
    requireValid(!modelConfigErrors(cfg).length &&
      (process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY)?.trim() &&
      process.env.ADMIN_OAUTH_CLIENT_SECRET?.trim() && process.env.ADMIN_COOKIE_SECRET?.trim(),
      "Provision the host model, provider credentials, admin OAuth and cookie secrets");
    for (const repo of cfg.repos) {
      const info = JSON.parse(await gh(["api", "repos/" + repo]));
      requireValid(info?.full_name?.toLowerCase() === repo.toLowerCase() && !info.archived && !info.disabled,
        "Repository unavailable on the new host");
      // Prove installation access, including the write scopes the runner needs, without writing GitHub content.
      const permissions = runPermissions({ kind: "job", phase: "build", mode: "new", platform: false });
      const auth = await defaultDeps.mint(cfg, repo, permissions);
      requireValid(auth?.token, "Missing GitHub App access");
      await defaultDeps.revoke(auth.token);
    }
  },
  async open(cfg: Config, repo: string): Promise<number[]> {
    const rows = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", cfg.label, "--state", "open",
      "--json", "number", "--limit", "1001"]));
    requireValid(Array.isArray(rows) && rows.length <= 1000, "Incomplete open issue inventory");
    return rows.map(row => row.number);
  },
  async ci(repo: string, base: string, sha: string): Promise<string> {
    const checks = await headChecks(repo, sha);
    return evaluateGate(await requiredChecks(repo, base), checks, Date.now()).result;
  },
};
export type FactoryHost = typeof factoryHost;
type Saved = { repo: string; issue: number; state: IssueState };
type Candidate = { session: Session; eligible: boolean; /** Why its pause cannot be taken over */ unusable?: string };
/**
 * For the operator's review only: `reason`, and `scenarios` when the hidden ones are in no archive, so that the next
 * acceptance derives them from the spec. `continues`: a running stage that goes on without a hold after a verified drain.
 */
export type Outcome = { repo: string; issue: number; hold?: string; reason?: string; pause?: string; continues?: string;
  scenarios?: "not archived"; ci?: string; lastSession?: string };

function pending(cfg: Config, repo: string, remote: Remote, delivery: NonNullable<IssueState["delivery"]>) {
  // Never replay an intent. The only evidence of delivery is the matching trusted publication.
  const reports = remote.comments.filter(c => isFactoryComment(c, cfg, repo));
  const found = reports.filter(c => c.body.trimEnd().endsWith(receipt(delivery.attempt)));
  return !(found.length === 1 && reports.at(-1) === found[0] &&
    found[0].body.startsWith("<!-- software-factory:" + delivery.marker + " -->") &&
    stageOf(remote.issue!) === delivery.stage);
}

function decide(cfg: Config, saved: Saved & { drained?: boolean }, candidates: Candidate[], remote: Remote): Outcome {
  const { repo, issue, state } = saved;
  const task = remote.issue!;
  const result: Outcome = { repo, issue };
  if (state.lastSession && candidates.some(c => c.session.sessionId === state.lastSession))
    result.lastSession = state.lastSession;
  const held = (hold: string) => ({ ...result, hold });
  if (remote.latest?.state === "MERGED") return held("merged");
  if (task.state === "CLOSED" || !task.labels.some(l => l.name === cfg.label)) return held("detached");
  if (state.restoreHold) return held(state.restoreHold);
  if (remote.truncated || remote.ambiguous || task.labels.filter(l => l.name.startsWith("factory:")).length > 1 ||
      (remote.pull && (remote.pull.state !== "OPEN" || remote.pull.isCrossRepository ||
      remote.pull.headRefOid !== remote.branch || !remote.pull.url.startsWith("https://github.com/" + repo + "/pull/"))))
    return held("ambiguous_remote");
  if (state.delivery && pending(cfg, repo, remote, state.delivery)) return held("publication_unconfirmed");
  if (state.active?.stop) return held("stopped");
  const stage = stageOf(task);
  if (stage === "paused") {
    const matches = candidates.filter(c => c.eligible), broken = candidates.filter(c => c.unusable);
    if (!matches.length && broken.length === 1) return { ...held("unusable_pause"), reason: broken[0].unusable };
    if (matches.length !== 1) return held("missing_pause");
    const s = matches[0].session;
    // A resumed attempt can share the UUID of its predecessor. A surviving older receipt cannot supersede it.
    const ref = state.active ?? state.resume;
    if ((ref?.sessionId && ref.sessionId !== s.sessionId) ||
        (ref?.attempt && ref.attempt !== s.attempts.at(-1))) return held("conflicting_pause");
    // Only #103 can publish this candidate. It repeats the inventory, verifies the receipt and runs #101.
    return { ...result, pause: s.sessionId };
  }
  if (state.active || ["working", "checking", "accepting"].includes(stage ?? "")) {
    // The source finished every job and report before its last checkpoint, so nothing is lost here: this issue waited for
    // a slot or for CI. The new runner takes it up as the old one would have after a restart.
    if (saved.drained && !state.active && !state.resume) return { ...result, continues: stage };
    // An active reservation has no portable container. A stale running label must never trigger lostJob.
    const decision = inventoryDecision({ live: false, published: false, uncertain: !!state.active,
      stopped: !!state.active?.stop, checkpoint: false });
    return held(decision.code);
  }
  if (state.resume && !state.delivery) return held("pause_changed");
  return result;
}

/**
 * Read the current open queue as well as every archived issue. Repeat just before publication.
 * `drained`: a signed handover proves that the source settled its work first. Only issues with a record profit from it.
 */
export async function reconcileFactory(cfg: Config, issues: Saved[], sessions: Candidate[], deps: FactoryHost, drained = false) {
  configureGitHub(cfg);
  const results: Outcome[] = [], tokens: string[] = [];
  for (const repo of cfg.repos) {
    const saved = new Map(issues.filter(i => i.repo === repo).map(i => [i.issue, i]));
    const candidates = sessions.filter(c => c.session.repo === repo);
    const open = await deps.open(cfg, repo);
    const numbers = new Set([...open, ...saved.keys(), ...candidates.map(c => c.session.issue)]);
    for (const issue of [...numbers].sort((a, b) => a - b)) {
      requireValid(Number.isSafeInteger(issue) && issue > 0, "Invalid issue number");
      const remote = await deps.remote(repo, issue, true), task = remote.issue;
      requireValid(task && task.number === issue && ["OPEN", "CLOSED"].includes(task.state) &&
        task.url.toLowerCase() === "https://github.com/" + repo.toLowerCase() + "/issues/" + issue,
        "Missing or mismatched issue during factory recovery");
      const record = saved.get(issue);
      const outcome = decide(cfg, record ? { ...record, drained } : { repo, issue, state: {} },
        candidates.filter(c => c.session.issue === issue), remote);
      if (remote.pull && !remote.truncated && !remote.pull.isCrossRepository && remote.branch === remote.pull.headRefOid)
        outcome.ci = await deps.ci(repo, remote.pull.baseRefName, remote.pull.headRefOid);
      tokens.push(hash(JSON.stringify([repo, issue, remote, outcome])));
      results.push(outcome);
    }
  }
  return { results, digest: hash(JSON.stringify(tokens)) };
}
