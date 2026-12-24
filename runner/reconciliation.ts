import { createHash } from "node:crypto";
import type { Config, Comment, Container, Issue, Phase } from "./config.ts";
import { comment, getState, isFactoryComment, setStage, setState, stageOf, type IssueState } from "./issues.ts";
import { gh, log } from "./shell.ts";
import { syncBoard } from "./board.ts";
import { evaluateGate, headChecks, requiredChecks } from "./ci.ts";
import { RecoveryError } from "./recovery.ts";

// Keep only a digest in issue state. Never trust a container's account of remote writes.
type Pull = { url: string; state: string; headRefOid: string; baseRefName: string;
  isCrossRepository: boolean; comments: { totalCount: number; nodes: Comment[] } };
export type Remote = { branch: string | null; latestPR?: string; pull?: Pull; comments: Comment[]; truncated: boolean };
export async function readRemote(repo: string, issue: number): Promise<Remote> {
  const [owner, name] = repo.split("/");
  const query = `query Recovery($owner:String!,$name:String!,$number:Int!,$branch:String!,$ref:String!) {
    repository(owner:$owner,name:$name) {
      ref(qualifiedName:$ref) { target { oid } }
      issue(number:$number) { comments(last:100) { totalCount nodes { id body createdAt updatedAt author { login } } } }
      latest: pullRequests(headRefName:$branch,last:1,orderBy:{field:CREATED_AT,direction:ASC}) {
        nodes { number state headRefOid }
      }
      pullRequests(headRefName:$branch,last:2,states:[OPEN],orderBy:{field:CREATED_AT,direction:ASC}) {
        nodes { url headRefOid baseRefName state isCrossRepository
          comments(last:100) { totalCount nodes { id body createdAt updatedAt author { login } } } }
      }
    }
  }`;
  const result = JSON.parse(await gh(["api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name,
    "-F", "number=" + issue, "-f", "branch=factory/" + issue, "-f", "ref=refs/heads/factory/" + issue]));
  const r = result.data?.repository, comments = r?.issue?.comments, pulls = r?.pullRequests?.nodes;
  if (result.errors?.length || !Array.isArray(comments?.nodes) || !Array.isArray(pulls) ||
      !Object.hasOwn(r, "ref") || (r.ref && !/^[a-f0-9]{40}$/.test(r.ref.target?.oid))) throw Error("Incomplete recovery inventory");
  const pull = pulls[0];
  return { branch: r.ref?.target.oid ?? null, latestPR: JSON.stringify(r.latest?.nodes?.[0]), pull, comments: comments.nodes,
    truncated: pulls.length > 1 || comments.totalCount !== comments.nodes.length ||
      (!!pull && (pull.isCrossRepository || pull.comments.totalCount !== pull.comments.nodes.length)) };
}

export function baseline(cfg: Config, repo: string, remote: Remote) {
  if (remote.truncated) return undefined;
  // Ignore controller bookkeeping and human clarifications. A new factory report,
  // PR comment, push or PR replacement requires reconciliation before continuation.
  const reports = remote.comments.filter(c => isFactoryComment(c, cfg, repo) &&
    !/^<!-- software-factory:(claimed|paused(?::\w+)?) -->/.test(c.body));
  return createHash("sha256").update(JSON.stringify([remote.branch, remote.latestPR, remote.pull, reports])).digest("hex");
}

export async function checkRemote(cfg: Config, repo: string, phase: Phase, paused: NonNullable<IssueState["resume"]>, remote: Remote) {
  if (!paused.baseline || paused.baseline !== baseline(cfg, repo, remote))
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

// Commit intent before labels or comments. Once a POST may have left the host,
// an absent receipt is ambiguous. Never replay the POST on that evidence alone.
export type Delivery = { attempt: string; stage: string; marker: string; text: string; sending?: boolean };
export async function deliver(cfg: Config, repo: string, issue: Issue, state: IssueState) {
  const d = state.delivery!;
  const save = () => setState(cfg, repo, issue.number, state);
  save();
  const key = receipt(d.attempt);
  const seen = issue.comments.some(x => isFactoryComment(x, cfg, repo) &&
    x.body.startsWith("<!-- software-factory:" + d.marker + " -->") && x.body.trimEnd().endsWith(key));
  if (!seen && d.sending) {
    log("session:recovery", { repo, issue: issue.number, action: "blocked", code: "uncertain_write",
      reason: "Check the pending GitHub comment before releasing the issue.", attempt: d.attempt });
    return false;
  }
  if (!seen) {
    if (stageOf(issue) !== d.stage) await setStage(cfg, repo, issue, d.stage, { attempt: d.attempt });
    await syncBoard(cfg, issue.url, d.stage);
    d.sending = true;
    save();
    await comment(repo, issue.number, d.marker, d.text + "\n\n" + key);
  }
  delete state.delivery;
  save();
  return true;
}
