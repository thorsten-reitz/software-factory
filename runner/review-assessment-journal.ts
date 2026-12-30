// Private runner history. Only the checkpoint digest reaches #183. A new
// PR identity, project lifetime or commit pair never reuses an assessment.
import type { Config } from "./config.ts";
import type { ReviewBaseline } from "./review-changes.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { validPerspective, type Perspective } from "./review-contract.ts";
import { fields } from "./review-observation.ts";
import type { ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";
import { credentialFree } from "./workbench-credential-check.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Action = {
  kind:"advice"|"investigate"|"answer"|"assess"|"withdraw"; perspective:Perspective;
  text:string; to?:string; reply?:string; judgement?:"clear"|"concern"|"changes"|"unable";
};
export type Command = Action & { version:string };
export type RecordScope = {
  target:ReviewTarget; issue:number; route:string; finding:string; policyRevision:string;
  rule?:{id:string;revision:number}; qualification:string; independent:boolean; transition?:"merge"|"release";
  // Reopen the same original controls and linked sources before disclosure.
  sources:string[]; originals:string[]; attachments:string[]; mandate:string;
};
export type Entry = Action & {
  actor:string; grant:string; at:number; request:string; id:string; scope:RecordScope;
  baseline?:ReviewBaseline;
};

const digest = (s:unknown) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export const loginName = (s:unknown):s is string => typeof s === "string" && GITHUB_LOGIN.test(s);
function safeText(text:string) {
  if (typeof text !== "string" || !text.trim() || text.length > 500 || !text.isWellFormed()) return false;
  const plain = text.normalize("NFKC");
  return !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>@]|\/\/|www\.|\b(?:https?|ftp|file|javascript|mailto):/iu.test(plain) &&
    credentialFree(Buffer.from(plain));
}

export function validCommand(input:unknown):input is Command {
  const c = input as Command;
  if (!fields(c,"kind perspective text version","reply to judgement") || !validPerspective(c.perspective) ||
      !digest(c.version) || !safeText(c.text) || Object.keys(c).length !== 5) return false;
  switch (c.kind) {
    case "advice": case "investigate": return loginName(c.to);
    case "answer": case "withdraw": return digest(c.reply);
    case "assess": return typeof c.judgement === "string" && ["clear","concern","changes","unable"].includes(c.judgement);
    default: return false;
  }
}

export function assessmentJournal(cfg:Config,target:ReviewTarget,issue:number,route:string,finding:string) {
  const key = fingerprint(["review-assessments/v1",cfg.agentExecution?.deployment,cfg.agentExecution?.target,
    target.project,target.generation,target.subject,issue,route,finding]);
  const store = sessionStore<{key:string;entries:Entry[]}>(cfg,key);
  const saved = store.read();
  if (saved && (saved.value.key !== key || saved.value.entries.length !== saved.version))
    throw Error("Assessment history unavailable");
  const entries = saved?.value.entries ?? [];
  function append(entry:Entry) {
    return store.append(entries.length,{key,entries:[...entries,entry]},entry.at);
  }
  return { entries,append };
}

// Requests name a person. Only their own subsequent judgement can answer
// advice. An investigation has a separate answer and never casts a vote.
export function timeline(rows:Entry[],actor:string,reviewers:string[],evidence:string[],grants:Map<string,string>) {
  const current = (e:Entry) => reviewers.includes(e.actor) && grants.get(e.actor) === e.grant;
  const last = new Map<string,Entry>(), withdrawn = new Set<string>(), answered = new Set<string>();
  for (const e of rows) {
    if (e.kind === "assess") last.set(e.actor,e);
    if (e.kind === "withdraw") withdrawn.add(e.reply!);
    if (e.kind === "answer") answered.add(e.reply!);
  }
  const events = rows.map((e,i) => {
    const { id,at,actor:by,kind,text,to,reply,judgement } = e;
    function status() {
      if (kind === "assess") {
        if (withdrawn.has(id)) return "withdrawn";
        if (last.get(by) !== e) return "superseded";
        return current(e) ? "current" : "stale";
      }
      if (kind === "investigate" || kind === "advice") {
        const decision = last.get(to!);
        if (answered.has(id) || kind === "advice" && decision && rows.indexOf(decision) > i &&
            !withdrawn.has(decision.id) && current(decision)) return "answered";
        return reviewers.includes(to!) ? "open" : "stale";
      }
      return "current";
    }
    const state = status();
    return { id,actor:by,at,kind,text,to,reply,judgement,status:state,evidence,
      canAnswer:kind === "investigate" && state === "open" && to === actor,
      canWithdraw:kind === "assess" && state === "current" && by === actor };
  });
  const active = events.filter(e => e.kind === "assess" && e.status === "current");
  const positive = active.filter(e => e.judgement === "clear");
  const concern = active.some(e => e.judgement === "changes" || e.judgement === "concern");
  const state = concern ? "disputed" : positive.length ? "confirmed" : "outstanding";
  const due = events.filter(e => e.status === "open").map(e => e.to!);
  return { events,active,positive,state,due };
}
