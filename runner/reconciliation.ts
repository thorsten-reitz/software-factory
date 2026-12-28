import { legacyEffects } from "./agent-gate.ts";
import { createHash } from "node:crypto";
import type { Config, Comment, Container, Issue, Phase } from "./config.ts";
import { comment, isFactoryComment, MARK, setStage, setState, stageOf, type IssueState } from "./issues.ts";
import { gh, log } from "./shell.ts";
import { syncBoard } from "./board.ts";
import { evaluateGate, headChecks, requiredChecks } from "./ci.ts";
import { RecoveryError } from "./recovery.ts";

// Never trust a container's account of remote writes.
// A pull request here is always one of a branch of the repository itself, never one from a fork (readRemote).
type Pull = { url: string; state: string; headRefOid: string; baseRefName: string; author?: { login: string } | null;
  isCrossRepository: boolean; comments: { totalCount: number; nodes: Comment[] } };
type Latest = { number: number; state: string };
export type Remote = {
  defaultBranch?: { name: string; target: { oid: string } };
  /** Only requested for interactive recovery. Never sent to the browser. */
  issue?: Issue & { state: string; updatedAt: string };
  branch: string | null; latest?: Latest; pull?: Pull; comments: Comment[]; truncated: boolean; ambiguous?: boolean;
};
/**
 * GitHub finds pull requests by the name of their branch, and in a public repository anybody can open one from a fork
 * whose branch is called factory/<n> too. Those are read only to be left out. With more pull requests than one answer
 * holds, the factory's own may be missing: then the target is `ambiguous`, and nothing is resumed or published.
 */
export async function readRemote(repo: string, issue: number, includeIssue = false): Promise<Remote> {
  const [owner, name] = repo.split("/");
  const query = `query Recovery($owner:String!,$name:String!,$number:Int!,$branch:String!,$ref:String!) {
    repository(owner:$owner,name:$name) {
      defaultBranchRef { name target { oid } }
      ref(qualifiedName:$ref) { target { oid } }
      issue(number:$number) {
        ${includeIssue ? "number title body url state updatedAt labels(first:100) { totalCount nodes { name } }" : ""}
        comments(last:100) { totalCount nodes { id body createdAt updatedAt author { login } } } }
      latest: pullRequests(headRefName:$branch,last:100,orderBy:{field:CREATED_AT,direction:ASC}) {
        totalCount nodes { number state isCrossRepository }
      }
      pullRequests(headRefName:$branch,last:100,states:[OPEN],orderBy:{field:CREATED_AT,direction:ASC}) {
        totalCount nodes { url headRefOid baseRefName state isCrossRepository author { login }
          comments(last:100) { totalCount nodes { id body createdAt updatedAt author { login } } } }
      }
    }
  }`;
  const result = JSON.parse(await gh(["api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name,
    "-F", "number=" + issue, "-f", "branch=factory/" + issue, "-f", "ref=refs/heads/factory/" + issue]));
  const r = result.data?.repository, comments = r?.issue?.comments, pulls = r?.pullRequests?.nodes;
  if (result.errors?.length || !Array.isArray(comments?.nodes) || !Array.isArray(pulls) ||
      !Object.hasOwn(r, "ref") || (r.ref && !/^[a-f0-9]{40}$/.test(r.ref.target?.oid))) throw Error("Incomplete recovery inventory");
  const own = (p: Pull) => p.isCrossRepository === false;
  const cut = (list: { totalCount: number; nodes: unknown[] }) => list.totalCount > list.nodes.length;
  const open: Pull[] = pulls.filter(own), pull = open.at(0), last = r.latest?.nodes?.filter(own).at(-1);
  const ambiguous = open.length > 1 || cut(r.pullRequests);
  const task = r.issue;
  if (includeIssue && (task.number !== issue || !task.updatedAt || !Array.isArray(task.labels?.nodes) ||
      task.labels.totalCount !== task.labels.nodes.length || !Array.isArray(r.latest?.nodes))) throw Error("Incomplete issue state");
  return { ...(includeIssue ? { issue: { ...task, labels: task.labels.nodes, comments: comments.nodes } } : {}),
    defaultBranch: r.defaultBranchRef, branch: r.ref?.target.oid ?? null,
    latest: last && { number: last.number, state: last.state }, pull, comments: comments.nodes, ambiguous,
    truncated: ambiguous || (!last && !!r.latest && cut(r.latest)) || comments.totalCount !== comments.nodes.length ||
      (!!pull && pull.comments.totalCount !== pull.comments.nodes.length) };
}

/** GitHub as it was at launch. `reports`: digest over the factory's issue reports and all comments of the open PR */
export type Baseline = { branch: string | null; latest?: Latest; pull?: { url: string; base: string }; reports: string };
export function baseline(cfg: Config, repo: string, remote: Remote): Baseline | undefined {
  if (remote.truncated) return undefined;
  // Ignore controller bookkeeping and human clarifications. A new factory report,
  // PR comment, foreign push or PR replacement requires reconciliation before continuation.
  const reports = remote.comments.filter(c => isFactoryComment(c, cfg, repo) &&
    !/^<!-- software-factory:(claimed|paused(?::\w+)?) -->/.test(c.body));
  const { latest, pull } = remote;
  return { branch: remote.branch, ...(latest ? { latest: { number: latest.number, state: latest.state } } : {}),
    ...(pull ? { pull: { url: pull.url, base: pull.baseRefName } } : {}),
    reports: createHash("sha256").update(JSON.stringify([reports, pull?.comments.nodes ?? []])).digest("hex") };
}

/**
 * Is GitHub unchanged since launch, apart from what the interrupted build did itself? `own`: commits the session last
 * recorded as its HEAD and as its pushed branch. Only a build can push. Its first PR counts when the factory's own
 * account opened it. Everything else, including a commit someone else pushed, is a foreign change.
 */
function onlyOwnChanges(cfg: Config, repo: string, phase: Phase, base: Baseline, remote: Remote, own: string[]) {
  const now = baseline(cfg, repo, remote);
  if (!now || now.reports !== base.reports) return false;
  if (now.branch !== base.branch && !(phase === "build" && now.branch && own.includes(now.branch))) return false;
  const pr = remote.pull;
  if (!base.pull && pr) return phase === "build" && (now.latest?.number ?? 0) > (base.latest?.number ?? 0) &&
    pr.url.endsWith("/pull/" + now.latest!.number) && isFactoryComment({ author: pr.author, body: MARK } as Comment, cfg, repo);
  return JSON.stringify([now.pull, now.latest]) === JSON.stringify([base.pull, base.latest]);
}

export async function checkRemote(cfg: Config, repo: string, phase: Phase, paused: NonNullable<IssueState["resume"]>, remote: Remote) {
  if (!paused.baseline || !onlyOwnChanges(cfg, repo, phase, paused.baseline, remote, paused.own ?? []))
    throw new RecoveryError({ action: "blocked", code: "publication_changed", reason: "Remote branch, PR or published report changed or cannot be verified." });
  const pr = remote.pull;
  if ((pr && (pr.headRefOid !== remote.branch || pr.state !== "OPEN")) ||
      (phase === "accept" && (!pr || pr.headRefOid !== paused.head)))
    throw new RecoveryError({ action: "blocked", code: "head_changed", reason: "PR and branch no longer agree." });
  if (pr && phase === "accept") {
    const gate = evaluateGate(await requiredChecks(repo, pr.baseRefName), await headChecks(repo, pr.headRefOid), Date.parse(paused.at));
    if (gate.result === "red" || gate.result === "pending")
      throw new RecoveryError({ action: gate.result === "red" ? "blocked" : "wait", code: "ci_changed", reason: "Acceptance requires a current CI decision." });
  }
}

export const receipt = (attempt: string) => "<!-- factory-attempt:" + attempt + " -->";
export type Intent = { attempt: string; phase: Phase; status: string; step?: string; pr?: string;
  unresolved?: boolean; update?: boolean; at?: string; prComment?: boolean };
// The same label can be progress for one phase and terminal for another.
export function terminal(phase: Phase, mode: string, status?: string) {
  if (!status) return false;
  if (phase === "check") return ["approved", "waiting", "question", "rejected", "failed"].includes(status);
  if (phase === "build") return ["accepting", "question", "failed"].includes(status) || (mode === "update" && status === "review");
  return phase === "accept" && ["review", "working", "question", "failed"].includes(status);
}

export function published(cfg: Config, c: Container, issue: Issue, remote: Remote, report: Intent, verifiedSha?: string) {
  if (!c.attempt || report.attempt !== c.attempt || report.phase !== c.phase || remote.truncated || report.step) return false;
  const review = report.status === "review";
  const stage = review ? c.phase === "build" ? "working" : "accepting" : report.status;
  const marker = review ? c.phase === "build" ? "updated" : report.unresolved ? "unresolved" : "passed" :
    stage === "working" ? report.update ? "update" : "rework" : stage;
  if (stageOf(issue) !== stage) return false;
  const matches = (comments: Comment[], prefix: string) => {
    const trusted = comments.filter(x => isFactoryComment(x, cfg, c.repo));
    const found = trusted.filter(x => x.body.trimEnd().endsWith(receipt(c.attempt!)));
    return found.length === 1 && trusted.at(-1) === found[0] && found[0].body.startsWith("<!-- software-factory:" + prefix + " -->");
  };
  if (!matches(remote.comments, marker + ":" + c.phase)) return false;
  const pr = remote.pull;
  if (c.phase === "accept" || (c.phase === "build" && (review || stage === "accepting"))) {
    if (!pr || pr.state !== "OPEN" || !remote.branch || pr.headRefOid !== remote.branch ||
        (c.phase === "accept" ? c.head : verifiedSha) !== remote.branch) return false;
    if ((review || report.update || stage === "accepting") && report.pr !== pr.url) return false;
    if (report.prComment && !matches(pr.comments.nodes, "acceptance")) return false;
  }
  return true;
}

// Commit intent before labels or comments. Once a POST may have left the host, an absent receipt is ambiguous for a
// while: wait, read the complete comment list, and send again only when the receipt is really missing. The waits grow
// (3, 6, 12 … 60 minutes), so a comment GitHub keeps refusing neither blocks the issue for good nor floods the API.
export type Delivery = { attempt: string; stage: string; marker: string; text: string; sent?: string; tries?: number;
  report?: import("./report-publication.ts").Publication };
export const RESEND_MS = 3 * 60_000;
export async function deliver(cfg: Config, repo: string, issue: Issue, state: IssueState, now = Date.now()) {
  return legacyEffects(cfg, repo, state.active?.sessionId ?? state.resume?.sessionId ?? state.lastSession,
    () => send(cfg, repo, issue, state, now), issue.number);
}
async function send(cfg: Config, repo: string, issue: Issue, state: IssueState, now: number) {
  const d = state.delivery!;
  if (d.report) throw Error("Report requires guarded delivery");
  const save = () => setState(cfg, repo, issue.number, state);
  save();
  const key = receipt(d.attempt);
  const received = (comments: Comment[]) => comments.some(x => isFactoryComment(x, cfg, repo) &&
    x.body.startsWith("<!-- software-factory:" + d.marker + " -->") && x.body.trimEnd().endsWith(key));
  let seen = received(issue.comments);
  if (!seen && d.sent) {
    if (now - Date.parse(d.sent) < Math.min(RESEND_MS * 2 ** ((d.tries ?? 1) - 1), 60 * 60_000)) return false;
    // `gh issue list` returns only part of a long history; `gh issue view` reads all comments
    const full = JSON.parse(await gh(["issue", "view", String(issue.number), "-R", repo, "--json", "comments"]));
    if (!Array.isArray(full?.comments)) throw Error("Incomplete comment list");
    seen = received(full.comments);
    log("session:recovery", { repo, issue: issue.number, action: seen ? "complete" : "retry", code: "uncertain_write",
      reason: seen ? "The pending comment is on GitHub." : "The pending comment is missing on GitHub. Sending it again.", attempt: d.attempt });
  }
  if (!seen) {
    if (stageOf(issue) !== d.stage) await setStage(cfg, repo, issue, d.stage, { attempt: d.attempt });
    await syncBoard(cfg, issue.url, d.stage);
    d.sent = new Date(now).toISOString();
    d.tries = (d.tries ?? 0) + 1;
    save();
    await comment(repo, issue.number, d.marker, d.text + "\n\n" + key);
  }
  delete state.delivery;
  save();
  return true;
}
