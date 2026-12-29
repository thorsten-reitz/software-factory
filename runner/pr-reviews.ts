// Formal provider decisions only. A finding, specialist assessment, issue
// comment or factory report cannot produce a GitHub review.
import { validSource } from "../admin/workspace-contribution-store.ts";
import type { CheckGet } from "./check-provider.ts";
import { validWatchBranch } from "./context-watch.ts";
import type { Change } from "./engineering-contract.ts";
import { validOrigin } from "./engineering-origin.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";

export type Reviewer = { login:string; nodeId:string };
type Reason = "head" | "base" | "policy" | "scope" | "closed" | "after_merge" | "ineligible" |
  "withdrawn" | "dismissed" | "changes_requested" | "missing" | "unavailable";
export type FormalReview = Reviewer & {
  id:number; at:number; head:string; base?:string; branch?:string; policy?:string; scope?:string; reference:string;
  verdict:"approved" | "changes_requested"; eligible:boolean;
  state:"current" | "ineligible" | "stale" | "superseded" | "withdrawn" | "dismissed" | "unknown";
  reason?:Reason; endedAt?:number; endedBy?:Reviewer; successor?:number; dismissal?:number;
};
export type ReviewLedger = {
  subject:string; status:"current" | "stale" | "unavailable"; decisions:FormalReview[];
  renewals:{ login:string; reason:Reason }[];
};

type User = { login:string; node_id:string; type:string };
type Repo = { node_id:string; full_name:string };
type Pull = { number:number; node_id:string; state:string; user:User; merged?:boolean; merged_at?:string | null;
  base:{ repo:Repo; sha:string; ref:string }; head:{ repo:Repo; sha:string } };
type Review = { id:number; pull_request_url:string; user:User; submitted_at:string; commit_id:string; state:string };
type Event = { id:number; event:string; actor:User; created_at:string; dismissed_review:{ review_id:string | number; state:string } };

const positive = (id:number) => Number.isSafeInteger(id) && id > 0;
const sha = (s:string) => typeof s === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s);
const node = (s:string) => typeof s === "string" && /^[a-zA-Z0-9_=-]{1,256}$/.test(s);
const login = (s:string) => typeof s === "string" && GITHUB_LOGIN.test(s);
const matches = (r:Reviewer, actor:Reviewer) => r.nodeId === actor.nodeId && r.login.toLowerCase() === actor.login;
export function validReviewers(value:unknown): value is Reviewer[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 128 &&
    [...value].every(r => r && login(r.login) && node(r.nodeId)) &&
    new Set(value.map(r => r.login.toLowerCase())).size === value.length &&
    new Set(value.map(r => r.nodeId)).size === value.length;
}
function requireRead(ok:unknown): asserts ok {
  if (!ok) throw Error("Unverified review history");
}
function time(s:string) {
  requireRead(typeof s === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(s));
  const at = Date.parse(s);
  requireRead(positive(at) && at <= Date.now() && new Date(at).toISOString().slice(0,19) === s.slice(0,19));
  return at;
}
function actor(user:User):Reviewer {
  requireRead(node(user.node_id) && (login(user.login) ||
    user.type === "Bot" && typeof user.login === "string" && /^[a-z0-9-]{1,39}\[bot\]$/i.test(user.login)));
  return { login:user.login.toLowerCase(),nodeId:user.node_id };
}

// REST lists have no total count. A full final page requires one more
// read. Do not follow URLs supplied in the body or truncate at the budget.
async function list<T extends { id:number }>(get:CheckGet, path:string) {
  const rows:T[] = [], ids = new Set<number>();
  for (let page = 1; ; page++) {
    const batch = await get(path + "?per_page=100&page=" + page) as T[];
    requireRead(Array.isArray(batch) && batch.length <= 100 && rows.length + batch.length <= 500);
    for (const row of batch) {
      requireRead(positive(row.id) && !ids.has(row.id));
      ids.add(row.id);
      rows.push(row);
    }
    if (batch.length < 100) return rows;
  }
}

function dismissals(events:Event[]) {
  const result = new Map<number,Event>();
  for (const e of events) {
    requireRead(typeof e.event === "string");
    if (e.event !== "review_dismissed") continue;
    const key = e.dismissed_review.review_id, id = Number(key);
    requireRead(positive(id) && (key === id || key === String(id)) && !result.has(id));
    result.set(id,e);
  }
  return result;
}

// prior comes only from the verified host journal for this installation,
// handover and PR. Its original base, scope and eligibility are immutable.
export async function readReviews(change:Change, roster:readonly Reviewer[], prior:ReviewLedger | undefined,
    get:CheckGet, scope:string, changedAt?:number):Promise<ReviewLedger> {
  const { pr,origin } = change, { issue,policy } = origin;
  const subject = fingerprint(["github-reviews/v1",origin.installation,origin.route,origin.handover,
    origin.project,origin.generation,issue,pr?.number,pr?.sourceId]);
  const previous = prior?.subject === subject ? prior.decisions : [];
  function held(reason:Reason):ReviewLedger {
    const unavailable = reason === "unavailable";
    return { subject,status:unavailable ? "unavailable" : "stale",
      decisions:previous.map(d => d.state === "current" || d.state === "unknown" ?
        { ...d,state:unavailable ? "unknown" : "stale",reason } : d),
      renewals:validReviewers(roster) ? roster.map(r => ({ login:r.login,reason })) : [] };
  }
  try {
    requireRead(pr && validOrigin(origin) && validSource(pr) && pr.type === "pr" &&
      pr.repoId === issue.repoId && pr.repo === issue.repo && pr.number !== issue.number && pr.sourceId !== issue.sourceId &&
      sha(pr.head) && sha(pr.base) && pr.head === change.candidate?.commit &&
      validReviewers(roster) && /^[0-9a-f]{64}$/.test(scope) && (!prior || prior.subject === subject));

    const root = "/repos/" + pr.repo, path = root + "/pulls/" + pr.number;
    async function pull() {
      const p = await get(path) as Pull;
      requireRead(p.node_id === pr!.sourceId && p.number === pr!.number &&
        [p.base.repo,p.head.repo].every(r => r.node_id === pr!.repoId && r.full_name === pr!.repo) &&
        (p.state === "open" || p.state === "closed") && validWatchBranch(p.base.ref));
      const mergedAt = p.merged_at == null ? undefined : time(p.merged_at);
      requireRead((p.merged === true) === !!mergedAt && (!mergedAt || p.state === "closed"));
      return { author:actor(p.user),base:p.base.sha,branch:p.base.ref,head:p.head.sha,closed:p.state === "closed",mergedAt };
    }
    const start = await pull();
    if (start.head !== pr.head) return held("head");
    if (start.base !== pr.base) return held("base");
    const read = () => list<Review>(get,path + "/reviews");
    const reviews = await read();
    const events = dismissals(await list<Event>(get,root + "/issues/" + pr.number + "/events"));
    // A partial or changing response cannot establish the latest verdict.
    const pin = (rows:Review[]) => fingerprint(rows.map(r =>
      [r.id,r.user?.node_id,r.user?.login,r.user?.type,r.submitted_at,r.commit_id,r.state,r.pull_request_url]));
    requireRead(pin(reviews) === pin(await read()));
    const end = await pull();
    if (end.head !== pr.head) return held("head");
    if (end.base !== pr.base || start.branch !== end.branch) return held("base");
    requireRead(fingerprint(start) === fingerprint(end));

    const priorById = new Map(previous.map(d => [d.id,d]));
    const decisions:FormalReview[] = [];
    for (const row of reviews) {
      const dismissal = events.get(row.id);
      requireRead(row.pull_request_url === "https://api.github.com" + path &&
        (row.state === "DISMISSED") === !!dismissal);
      events.delete(row.id);
      const raw = dismissal ? dismissal.dismissed_review.state.toUpperCase() : row.state;
      if (raw === "COMMENTED" || raw === "PENDING") continue;
      requireRead((raw === "APPROVED" || raw === "CHANGES_REQUESTED") && sha(row.commit_id));
      const who = actor(row.user), at = time(row.submitted_at);
      const verdict = raw === "APPROVED" ? "approved" : "changes_requested";
      const old = priorById.get(row.id);
      if (old) {
        requireRead(old.nodeId === who.nodeId && old.at === at && old.head === row.commit_id && old.verdict === verdict &&
          (!old.dismissal || old.dismissal === dismissal?.id));
        priorById.delete(row.id);
      }
      const eligible = row.user.type === "User" && who.nodeId !== start.author.nodeId &&
        who.login !== start.author.login && roster.some(r => matches(r,who));
      // GitHub identifies the reviewed head only. Never attach today's
      // base or policy to a historical review discovered for an older head.
      const delayed = changedAt !== undefined && at < changedAt && !old;
      const original:Omit<FormalReview,"state" | "reference"> = { ...who,id:row.id,at,verdict,eligible,head:row.commit_id,
        ...(!delayed && row.commit_id === pr.head && { base:pr.base,branch:start.branch,policy,scope }) };
      const d:FormalReview = old ? { ...old } : { ...original,state:"current",reference:fingerprint([subject,original]) };
      if (dismissal) {
        const by = actor(dismissal.actor), endedAt = time(dismissal.created_at);
        requireRead(endedAt >= at && (!old?.dismissal || old.endedAt === endedAt && old.endedBy?.nodeId === by.nodeId));
        const state = who.nodeId === by.nodeId ? "withdrawn" : "dismissed";
        Object.assign(d,{ state,reason:state,endedAt,endedBy:by,dismissal:dismissal.id });
      } else if (d.state !== "superseded" && d.state !== "withdrawn" && d.state !== "stale") {
        const reason = !eligible || !d.eligible || d.login !== who.login || d.state === "ineligible" ? "ineligible" :
          d.head !== pr.head ? "head" : delayed ? "scope" : d.base !== pr.base || d.branch !== start.branch ? "base" :
          d.policy !== policy ? "policy" :
          d.scope !== scope ? "scope" : start.closed && !start.mergedAt ? "closed" :
          start.mergedAt && at > start.mergedAt ? "after_merge" : undefined;
        d.state = reason === "ineligible" ? "ineligible" : reason ? "stale" : "current";
        if (reason) d.reason = reason;
        else delete d.reason;
      }
      decisions.push(d);
    }
    requireRead(!events.size && !priorById.size);
    decisions.sort((a,b) => a.at - b.at || a.id - b.id);
    const last = new Map<string,FormalReview>();
    for (const d of decisions) {
      if (start.mergedAt && d.at > start.mergedAt) continue;
      const older = last.get(d.nodeId);
      if (older && !older.dismissal) {
        requireRead(older.at !== d.at || older.verdict === d.verdict);
        const withdrawn = older.verdict === "approved" && d.verdict === "changes_requested";
        older.state = withdrawn ? "withdrawn" : "superseded";
        if (withdrawn) older.reason = "withdrawn";
        older.successor = d.id;
        older.endedAt = d.at;
        older.endedBy = { login:d.login,nodeId:d.nodeId };
      }
      last.set(d.nodeId,d);
    }
    const renewals:ReviewLedger["renewals"] = [];
    for (const r of roster) {
      const latest = last.get(r.nodeId);
      if (latest?.state === "current" && latest.verdict === "approved") continue;
      renewals.push({ login:r.login,reason:latest?.reason ?? (latest ? "changes_requested" : "missing") });
    }
    return { subject,status:"current",decisions,renewals };
  } catch { return held("unavailable"); }
}
