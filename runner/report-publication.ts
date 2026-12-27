import { legacyEffects, requireLegacy } from "./agent-gate.ts";
import { randomUUID } from "node:crypto";
import { currentConfig, type Comment, type Config, type Container, type Issue } from "./config.ts";
import { syncBoard } from "./board.ts";
import { comment, factoryLoginFor, getState, lastFactoryComment, MARK, reworksSinceApproval, sameLogin, setStage, setState,
  stageOf, type IssueState, type Reservation } from "./issues.ts";
import { readRemote, receipt, RESEND_MS, type Delivery, type Remote } from "./reconciliation.ts";
import { reportIdentity, requireReport, type ReportEvent } from "./report-events.ts";
import { reportText } from "./report-text.ts";
import { revisionOf } from "./session-work.ts";
import { checkedEffects, gh } from "./shell.ts";

export type Publication = {
  identity: string; revision: string; from: string; key: string; needs: number[];
  target?: { pr: string; sha: string; base: string };
  prText?: string; prSent?: string;
};

function openIssue(cfg: Config, repo: string, n: number, remote: Remote) {
  const task = remote.issue;
  if (!task || task.number !== n || task.state !== "OPEN" || task.url.toLowerCase() !== "https://github.com/" + repo.toLowerCase() + "/issues/" + n ||
      !task.labels.some(l => l.name === cfg.label) || task.labels.filter(l => l.name.startsWith("factory:")).length !== 1)
    throw Error("Issue closed, detached or ambiguous");
  return task;
}

function samePull(remote: Remote, target: NonNullable<Publication["target"]>) {
  const p = remote.pull;
  return p && !remote.ambiguous && p.state === "OPEN" && p.isCrossRepository === false &&
    p.url === target.pr && p.baseRefName === target.base && remote.defaultBranch?.name === target.base &&
    p.headRefOid === target.sha && remote.branch === target.sha;
}

// Resolve the URL from GitHub before fetching any diff, including the first PR of a build.
export function reportPull(cfg: Config, c: Container, ref: Reservation, event: ReportEvent, remote: Remote) {
  const pr = remote.pull, r = ref.reporting!;
  requireReport(pr && !remote.ambiguous && pr.state === "OPEN" && pr.isCrossRepository === false &&
    pr.baseRefName === r.base && remote.defaultBranch?.name === r.base && remote.branch === pr.headRefOid &&
    (!r.pr ? c.phase === "build" && sameLogin(pr.author?.login, factoryLoginFor(cfg, c.repo)) : r.pr === pr.url) &&
    (!event.pr || event.pr.toLowerCase() === pr.url.toLowerCase()));
  return pr.url;
}

// No text, marker, label, PR number or behind count supplied by the job is used as routing data.
export async function prepareReport(cfg: Config, c: Container, ref: Reservation, event: ReportEvent, language: string,
  remote: Remote, compare = gh): Promise<Delivery> {
  const { repo, issue: n, phase } = c, r = ref.reporting!;
  requireLegacy(cfg, repo, ref.sessionId);
  const issue = openIssue(cfg, repo, n, remote);
  const from = phase === "check" ? "checking" : phase === "build" ? "working" : "accepting";
  if (stageOf(issue) !== from || reportIdentity(currentConfig(cfg), repo) !== r.identity) throw Error("Report superseded");
  requireReport(!event.progress && !ref.stop && ref.attempt === event.attempt && event.phase === phase &&
    await revisionOf(cfg, repo, issue) === ref.revision);
  const publication: Publication = { identity: r.identity, from, revision: ref.revision, key: randomUUID(), needs: event.needs };
  if (phase === "accept" || event.pr) {
    const pr = reportPull(cfg, c, ref, event, remote);
    requireReport(phase !== "accept" || event.sha === ref.head);
    publication.target = { pr, sha: event.sha, base: r.base };
    requireReport(samePull(remote, publication.target));
  }
  if (event.stage === "rework" || event.stage === "unresolved") {
    const last = reworksSinceApproval(issue, cfg, repo) >= cfg.maxReworks;
    requireReport(last === (event.stage === "unresolved"));
  }
  let behind = 0;
  if (event.stage === "accepted") {
    const base = remote.defaultBranch?.target.oid;
    requireReport(base && /^[a-f0-9]{40}$/.test(base));
    const count = (await compare(["api", "repos/" + repo + "/compare/" + base + "..." + event.sha, "--jq", ".behind_by"])).trim();
    if (!/^\d+$/.test(count) || !Number.isSafeInteger(Number(count))) throw Error("Incomplete branch comparison");
    behind = Number(count);
  }
  const { text, prText } = reportText(event, language, r.base, behind);
  requireReport(text.length <= 65000 && (prText?.length ?? 0) <= 65000);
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
  if (pub.target && !samePull(remote, pub.target) || await revisionOf(cfg, repo, issue) !== pub.revision)
    throw Error("Publication target changed");
  const suffix = "\n\n" + stamp(pub.key) + "\n" + receipt(d.attempt);
  const received = (comments: Comment[], marker: string, text: string) => {
    const found = comments.filter(x => sameLogin(x.author?.login, factoryLoginFor(cfg, repo)) && x.body.includes(stamp(pub.key)));
    const canonical = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();
    if (found.length > 1 || found.length && canonical(found[0].body) !== canonical(MARK + marker + " -->\n" + text + suffix))
      throw Error("Conflicting report receipt");
    return found[0];
  };
  const seen = received(issue.comments, d.marker, d.text);
  if (seen && lastFactoryComment(issue, cfg, repo) !== seen ||
      stageOf(issue) !== pub.from && (!seen || stageOf(issue) !== d.stage)) throw Error("Publication superseded");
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
  if (stageOf(issue) !== d.stage) await setStage(cfg, repo, issue, d.stage, { attempt: d.attempt, needs: pub.needs });
  await syncBoard(cfg, issue.url, d.stage);
  delete state.delivery;
  save();
  return true;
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
