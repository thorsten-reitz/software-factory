import { legacyEffects, requireLegacy } from "./agent-gate.ts";
import { randomUUID } from "node:crypto";
import { branchRules } from "./build-check.ts";
import { currentConfig, type Comment, type Config, type Container, type Issue } from "./config.ts";
import { syncBoard } from "./board.ts";
import { comment, factoryLoginFor, getState, isFactoryComment, lastFactoryComment, MARK, reworksSinceApproval, sameLogin, setStage, setState,
  stageOf, type IssueState, type Reservation } from "./issues.ts";
import { projectLanguage, texts } from "./language.ts";
import { deliver, readRemote, receipt, RESEND_MS, type Delivery, type Remote } from "./reconciliation.ts";
import { reportIdentity, requireReport, type ReportEvent } from "./report-events.ts";
import { reportText } from "./report-text.ts";
import { revisionOf } from "./session-work.ts";
import { checkedEffects, gh, log } from "./shell.ts";

export type Publication = {
  identity: string; revision: string; from: string; key: string; needs: number[];
  target?: { pr: string; sha: string; base: string };
  prText?: string; prSent?: string;
  /** What the run reported, in its own words: for the note when a human's decision wins */
  reported?: { stage: string; summary: string };
};

/**
 * GitHub has moved on since the run reported. This never repairs itself, so the caller has to settle it: a changed
 * `status` was a human's decision and wins, a changed `task` makes the result worthless, another `head` needs its own
 * acceptance, and another `pull` leaves nothing to report on.
 */
export class StaleReport extends Error {
  readonly why: "status" | "task" | "pull" | "head";
  readonly remote: Remote;
  constructor(why: StaleReport["why"], remote: Remote) {
    super({ status: "Publication superseded", task: "Task changed", pull: "Publication target changed", head: "Publication target changed" }[why]);
    this.why = why;
    this.remote = remote;
  }
}

function openIssue(cfg: Config, repo: string, n: number, remote: Remote) {
  const task = remote.issue;
  if (!task || task.number !== n || task.state !== "OPEN" || task.url.toLowerCase() !== "https://github.com/" + repo.toLowerCase() + "/issues/" + n ||
      !task.labels.some(l => l.name === cfg.label))
    throw Error("Issue closed or detached");
  return task;
}

// Somebody may add a second status label, and a label change that failed half-way leaves two. The run's own label
// among them still means nobody took the issue away from it. setStage removes the others.
/** Has a human given the issue another status since the run started? That decision wins over everything the run reports. */
export const takenOver = (remote: Remote, from: string) => !!remote.issue && remote.issue.state === "OPEN" && !statusLabels(remote.issue).includes(from);

const statusLabels = (issue: Issue) => issue.labels.filter(l => l.name.startsWith("factory:")).map(l => l.name.slice("factory:".length));

function checkPull(remote: Remote, target: NonNullable<Publication["target"]>) {
  const p = remote.pull;
  if (!p || remote.ambiguous || p.state !== "OPEN" || p.isCrossRepository !== false ||
      p.url !== target.pr || p.baseRefName !== target.base || remote.defaultBranch?.name !== target.base) throw new StaleReport("pull", remote);
  // GitHub updates the pull request shortly after the branch. Look again on the next pass.
  if (p.headRefOid !== remote.branch) throw Error("Pull request does not show its branch yet");
  if (p.headRefOid !== target.sha) throw new StaleReport("head", remote);
}

// Resolve the URL from GitHub before fetching any diff, including the first PR of a build.
export function reportPull(cfg: Config, c: Container, ref: Reservation, event: ReportEvent, remote: Remote) {
  const pr = remote.pull, r = ref.reporting!;
  if (!(pr && !remote.ambiguous && pr.state === "OPEN" && pr.isCrossRepository === false &&
    pr.baseRefName === r.base && remote.defaultBranch?.name === r.base &&
    (!r.pr ? c.phase === "build" && sameLogin(pr.author?.login, factoryLoginFor(cfg, c.repo)) : r.pr === pr.url) &&
    (!event.pr || event.pr.toLowerCase() === pr.url.toLowerCase()))) throw new StaleReport("pull", remote);
  return pr.url;
}

// No text, marker, label, PR number or behind count supplied by the job is used as routing data.
export async function prepareReport(cfg: Config, c: Container, ref: Reservation, event: ReportEvent, language: string,
  remote: Remote, compare = gh): Promise<Delivery> {
  const { repo, issue: n, phase } = c, r = ref.reporting!;
  requireLegacy(cfg, repo, ref.sessionId);
  const issue = openIssue(cfg, repo, n, remote);
  const from = phase === "check" ? "checking" : phase === "build" ? "working" : "accepting";
  if (reportIdentity(currentConfig(cfg), repo) !== r.identity) throw Error("No matching controller publication");
  requireReport(!event.progress && !ref.stop && ref.attempt === event.attempt && event.phase === phase);
  if (!statusLabels(issue).includes(from)) throw new StaleReport("status", remote);
  if (await revisionOf(cfg, repo, issue) !== ref.revision) throw new StaleReport("task", remote);
  const publication: Publication = { identity: r.identity, from, revision: ref.revision, key: randomUUID(), needs: event.needs,
    reported: { stage: event.stage, summary: event.summary } };
  // A question or a failure says nothing about the commit, so it also reaches the human when the pull request has moved.
  if (event.stage !== "question" && event.stage !== "failed" && (phase === "accept" || event.pr)) {
    publication.target = { pr: reportPull(cfg, c, ref, event, remote), sha: event.sha, base: r.base };
    checkPull(remote, publication.target);
  }
  if (event.stage === "rework" || event.stage === "unresolved") {
    const last = reworksSinceApproval(issue, cfg, repo) >= cfg.maxReworks;
    requireReport(last === (event.stage === "unresolved"), event.stage);
  }
  let behind = 0;
  if (event.stage === "accepted") {
    const base = remote.defaultBranch?.target.oid;
    if (!base || !/^[a-f0-9]{40}$/.test(base)) throw Error("Incomplete branch comparison");
    const count = (await compare(["api", "repos/" + repo + "/compare/" + base + "..." + event.sha, "--jq", ".behind_by"])).trim();
    if (!/^\d+$/.test(count) || !Number.isSafeInteger(Number(count))) throw Error("Incomplete branch comparison");
    behind = Number(count);
  }
  const { text, prText } = reportText(event, language, r.base, behind);
  requireReport(text.length <= 65000 && (prText?.length ?? 0) <= 65000, "text");
  if (prText) publication.prText = prText;
  const marker = behind ? "update" : event.stage === "accepted" ? "passed" : event.stage === "built" ? "accepting" : event.stage;
  const stage = behind ? "working" : event.status === "review" ? from : event.status;
  return { attempt: ref.attempt, stage, marker: marker + ":" + phase, text, report: publication };
}

const stamp = (key: string) => "<!-- factory-publication:" + key + " -->";

export function currentReport(cfg: Config, repo: string, issue: Issue, gate: NonNullable<IssueState["reportGate"]>,
  pr?: { url: string; headRefOid: string; baseRefName: string }) {
  const last = lastFactoryComment(issue, cfg, repo);
  return pr?.url === gate.pr && pr.headRefOid === gate.sha && pr.baseRefName === gate.base &&
    last?.body.startsWith(MARK + gate.marker + " -->") && last.body.includes(stamp(gate.key));
}

// Write the evidence first. Each destination has its own uncertainty window. A retry
// checks both receipts and the current target before making any remaining writes.
export async function deliverReport(cfg: Config, repo: string, n: number, now = Date.now()) {
  const state = getState(cfg, repo, n);
  const identity = state.delivery?.report?.identity;
  return legacyEffects(cfg, repo, state.resume?.sessionId ?? state.lastSession, () => checkedEffects(() => {
    if (reportIdentity(currentConfig(cfg), repo) !== identity) throw Error("No matching controller publication");
  }, () => publish(cfg, repo, n, state, now)));
}

async function publish(cfg: Config, repo: string, n: number, state: IssueState, now: number) {
  const d = state.delivery, pub = d?.report;
  if (!pub || !d || state.active || state.restoreHold || reportIdentity(cfg, repo) !== pub.identity)
    throw Error("No matching controller publication");
  const remote = await reportRemote(repo, n);
  const issue = openIssue(cfg, repo, n, remote);
  const suffix = "\n\n" + stamp(pub.key) + "\n" + receipt(d.attempt);
  const received = (comments: Comment[], marker: string, text: string) => {
    const found = comments.filter(x => sameLogin(x.author?.login, factoryLoginFor(cfg, repo)) && x.body.includes(stamp(pub.key)));
    const canonical = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();
    if (found.length > 1 || found.length && canonical(found[0].body) !== canonical(MARK + marker + " -->\n" + text + suffix))
      throw Error("Conflicting report receipt");
    return found[0];
  };
  const seen = received(issue.comments, d.marker, d.text), stages = statusLabels(issue);
  if (seen && lastFactoryComment(issue, cfg, repo) !== seen ||
      !stages.includes(pub.from) && !(seen && stages.includes(d.stage))) throw new StaleReport("status", remote);
  // Only now what the run was about: a human who changed the status may have closed the pull request or edited the task too.
  if (await revisionOf(cfg, repo, issue) !== pub.revision) throw new StaleReport("task", remote);
  if (pub.target) checkPull(remote, pub.target);
  const save = () => setState(cfg, repo, n, state);
  const wait = (sent?: string) => !!sent && now - Date.parse(sent) < RESEND_MS;
  if (pub.prText && !received(remote.pull!.comments.nodes, "acceptance", pub.prText)) {
    if (wait(pub.prSent)) return false;
    const id = pub.target!.pr.split("/").at(-1)!;
    if (!/^[1-9]\d*$/.test(id)) throw Error("Invalid PR number");
    pub.prSent = new Date(now).toISOString();
    save();
    await gh(["api", "-X", "POST", "repos/" + repo + "/issues/" + id + "/comments", "--input", "-"],
      JSON.stringify({ body: MARK + "acceptance -->\n" + pub.prText + suffix }));
  }
  if (!seen) {
    if (wait(d.sent)) return false;
    d.sent = new Date(now).toISOString();
    save();
    await comment(repo, n, d.marker, d.text + suffix);
  }
  if (stages.length !== 1 || stages[0] !== d.stage) await setStage(cfg, repo, issue, d.stage, { attempt: d.attempt, needs: pub.needs });
  await syncBoard(cfg, issue.url, d.stage);
  delete state.delivery;
  save();
  return true;
}

/** So many commits that arrive during acceptance are followed without asking. Then something keeps pushing. */
export const MAX_REPEATS = 3;

/**
 * What happens to a pull request that got commits after its last checked one: the acceptance runs again for the new
 * commit. Merge commits by others first go through the usual rebase run, and a broken factory rule fails.
 */
export async function acceptMoved(cfg: Config, repo: string, issue: Issue, pr: { url: string; headRefOid: string }):
  Promise<{ problem: string; phase: "build" | "accept" } | { stage: string; marker: string; text: string }> {
  const t = texts(await projectLanguage(repo));
  const rules = await branchRules(repo, issue.number, t, pr.url, true);
  if (typeof rules === "string") return { problem: rules, phase: "build" };
  if (rules) return { stage: "working", marker: "reverify:build", text: t.reverifying(rules.reverify.map(x => `\`${x.sha}\` ${x.subject} (${x.author})`)) };
  let repeats = 0;
  for (const c of issue.comments.filter(c => isFactoryComment(c, cfg, repo))) {
    if (c.body.startsWith(MARK + "moved:")) repeats++;
    else if (["approved:", "review:", "rework:", "failed:"].some(m => c.body.startsWith(MARK + m))) repeats = 0;
  }
  if (repeats >= MAX_REPEATS) return { problem: t.keepsMoving(repeats), phase: "accept" };
  return { stage: "accepting", marker: "moved:accept", text: t.acceptAgain(pr.headRefOid.slice(0, 7)) };
}

/** Tells the human that their status change won. Without a factory marker it cannot change any state, so it is sent once and not retried. */
export async function noteOverruled(repo: string, n: number, remote: Remote, outcome: string, summary: string) {
  try {
    const text = texts(await projectLanguage(repo)).overruled(stageOf(remote.issue!) ?? "", outcome, summary);
    await gh(["issue", "comment", String(n), "-R", repo, "--body-file", "-"], text);
  } catch (e) { log("report:note-error", { repo, issue: n, error: String(e).slice(0, 300) }); }
}

/**
 * Publish a queued report, or replace it when it no longer fits what is on GitHub. Without the replacement the same
 * check would fail on every pass, and the issue would stay reserved for a report that can never be published.
 */
export async function settleReport(cfg: Config, repo: string, n: number, now = Date.now()) {
  try { return await deliverReport(cfg, repo, n, now); }
  catch (e) {
    if (!(e instanceof StaleReport)) throw e;
    const state = getState(cfg, repo, n), d = state.delivery!, issue = e.remote.issue!;
    log("report:stale", { repo, issue: n, attempt: d.attempt, marker: d.marker, why: e.why });
    if (e.why === "status") {
      setState(cfg, repo, n, { ...state, delivery: undefined, reportGate: undefined });
      if (!issue.comments.some(c => c.body.includes(stamp(d.report!.key))))
        await noteOverruled(repo, n, e.remote, d.report!.reported?.stage ?? d.marker.split(":")[0], d.report!.reported?.summary ?? "");
      return true;
    }
    const t = texts(await projectLanguage(repo));
    const next = e.why === "head" ? await acceptMoved(cfg, repo, issue, e.remote.pull!)
      : { problem: e.why === "task" ? t.taskChanged : t.pullChanged, phase: d.marker.split(":")[1] };
    return deliver(cfg, repo, issue, { ...state, reportGate: undefined, delivery: { attempt: d.report!.key,
      ...("problem" in next ? { stage: "failed", marker: "failed:" + next.phase, text: t.failed(next.problem, "") } : next) } }, now);
  }
}

// Recovery's last-100 window is insufficient for receipts or counting acceptance rounds.
// Do not infer absence from a partial page, including after a lost POST response.
export async function reportRemote(repo: string, n: number) {
  const remote = await readRemote(repo, n, true);
  if (remote.ambiguous || remote.pull?.isCrossRepository) throw Error("Ambiguous report target");
  if (!remote.truncated) return remote;
  const all = async (id: number): Promise<Comment[]> => {
    const pages = JSON.parse(await gh(["api", "--paginate", "--slurp", "repos/" + repo + "/issues/" + id + "/comments?per_page=100"]));
    if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) throw Error("Incomplete report history");
    return pages.flat().map(x => ({ body: x.body, author: x.user, createdAt: x.created_at, updatedAt: x.updated_at }));
  };
  remote.issue!.comments = remote.comments = await all(n);
  if (remote.pull) remote.pull.comments.nodes = await all(Number(remote.pull.url.split("/").at(-1)));
  return remote;
}
