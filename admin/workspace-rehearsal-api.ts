// Reads operate entirely on the controller. Staging requests are bounded
// intents only. This process has no provider capability.
import type { Config } from "../runner/config.ts";
import { redactedRehearsal, type StepId } from "../runner/rehearsal-evidence.ts";
import { rehearsalEnabled, rehearsalList, validRun, visibleRehearsal } from "../runner/rehearsal-record.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { requestStaging, stagingPreview } from "../runner/staging-requests.ts";
import { sessionStore } from "../runner/workbench-session-store.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceAccess } from "./workspace-access.ts";

const empty = () => ({ setup:0, coordination:0, review:0, interruptions:0, switches:0, reentries:0 });
type Effort = ReturnType<typeof empty>;
type Timer = "setup" | "coordination" | "review";
type Person = { actor: string; totals: Effort; clock?: { kind:Timer; start:number } };
type Checkpoint = { step: StepId; revision: string; actor: string; at: number };
type RunNotes = {
  people: Person[]; checkpoint?: Checkpoint; summary?: { digest:string; actor:string; at:number };
  last: { action:string; actor:string; at:number; key:string };
};
type View = NonNullable<ReturnType<typeof visibleRehearsal>>;
const fail = (status: number,error: string) => ({status,body:{error}});
const invalid = fail(400,"invalid"), hidden = fail(404,"not-found"), stale = fail(412,"stale"), denied = fail(403,"denied");
function exact(v: unknown, keys: string[]): v is Record<string,unknown> {
  return !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
    Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
}
function correct(v:unknown): v is Effort {
  return exact(v,Object.keys(empty())) && Object.values(v).every(n =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 31*86400);
}
function elapsed(person: Person, now: number) {
  const totals = { ...person.totals };
  if (person.clock) totals[person.clock.kind] += Math.max(0,Math.floor((now-person.clock.start)/1000));
  return totals;
}
function privateView(v: View, notes: RunNotes | undefined, version: number, now: number) {
  const { who,record,overview,editor,review,unattended,finishedAt,machineWaitMs,accessUntil } = v;
  const people = notes?.people ?? [], own = people.find(p => p.actor === who);
  const totals = empty();
  for (const person of people) {
    const row = elapsed(person,finishedAt ?? now);
    for (const k of Object.keys(totals) as (keyof Effort)[]) totals[k] += row[k];
  }
  const point = notes?.checkpoint;
  const resume = point && record.steps.some(s => s.id === point.step && s.revision === point.revision) ? point : undefined;
  const summary = redactedRehearsal(record);
  const reviewed = notes?.summary?.digest === fingerprint([overview.version,summary]) ? notes.summary : undefined;
  return {
    record,overview,editor,review,unattended,accessUntil,version,resume,summary,reviewed,
    checkpointChanged: !!point && !resume,
    effort:{ totals, own:own ? elapsed(own,finishedAt ?? now) : empty(), running:own?.clock?.kind,
      elapsed:Math.floor(((finishedAt ?? now)-record.startedAt)/1000), wait:Math.floor(machineWaitMs/1000),
      participants:people.length, finished:!!finishedAt },
  };
}

export async function rehearsalRequest(load: () => Config, req: Request, secret: (cfg:Config) => string) {
  try {
    const query = new URL(req.url).searchParams, write = req.method === "POST";
    if ((!write && req.method !== "GET") || query.size > 1 || query.size && !query.has("run")) return invalid;
    const run = query.get("run");
    if ((run !== null || write) && !validRun(run)) return invalid;
    const body = write ? await readWorkspaceJson(req,4096).catch(() => undefined) : undefined;
    const cfg = load(), principal = workspaceAccess(cfg,req);
    if (!principal || !rehearsalEnabled(cfg)) return denied;
    const { login,revision } = principal;
    const key = (host: Config) => secret(host) + "/rehearsal/v1/" + host.rehearsalController + "/" + revision;
    const csrf = key(cfg);
    if (write && !postAllowed(cfg,req,csrf,login)) return denied;
    const result = (data: object) => ({status:200, body:{login,revision,token:csrfToken(csrf,login),...data}});
    const fresh = () => {
      const current = load();
      if (!req.signal.aborted && current.dataDir === cfg.dataDir && rehearsalEnabled(current) &&
          key(current) === csrf && workspaceAccess(current,req)?.revision === revision) return current;
    };
    if (!run) {
      const runs = rehearsalList(cfg,login);
      return fresh() ? result({runs}) : stale;
    }
    const view = visibleRehearsal(cfg,login,run);
    if (!view) return hidden;
    const { who,record,overview } = view;
    const store = sessionStore<RunNotes>(cfg,fingerprint(["rehearsal-notes/v1",cfg.rehearsalController,view.binding]));
    const read = store.read();
    const version = read?.version ?? 0;
    function current() {
      const host = fresh(), v = host && visibleRehearsal(host,login,run!);
      return v && v.overview.version === overview.version && v.editor === view!.editor && v.review === view!.review;
    }
    function reopen() {
      const stored = store.read();
      const host = fresh();
      if (!host) return stale;
      const staging = stagingPreview(host,view!);
      return current() ? result({...privateView(view!,stored?.value,stored?.version ?? 0,Date.now()),staging}) : stale;
    }
    if (!write) return reopen();
    if (!view.editor) return denied;
    const fields = ["action","requestId","base","subject"];
    const action = (body as {action?:unknown})?.action;
    if (action === "stage") {
      const start = (body as {operation?:unknown}).operation === "start";
      if (!exact(body,[...fields,"operation","confirmation",...start ? ["rollback"] : []])) return invalid;
      if (!view.staging.operator) return denied;
      if (body.subject !== overview.version || body.base !== version) return stale;
      const host = fresh();
      if (!host) return stale;
      const status = requestStaging(host,view,body,() => {
        const latest = fresh();
        return !!latest && current() && fingerprint(latest.stagingProfiles ?? []) === fingerprint(host.stagingProfiles ?? []) &&
          visibleRehearsal(latest,login,run)?.staging.operator === true;
      });
      return status === 200 ? reopen() : status === 400 ? invalid : status === 403 ? denied : stale;
    }
    const extras = { checkpoint:["step"], start:["timer"], stop:[], correct:["totals"], review:[] };
    if (typeof action !== "string" || !Object.hasOwn(extras,action) ||
        !exact(body,[...fields,...extras[action as keyof typeof extras]]) || !validRun(body.requestId)) return invalid;
    if (body.subject !== overview.version) return stale;
    const at = Date.now(), id = fingerprint([who,body]);
    if (read?.value.last.key === id) return reopen();
    if (body.base !== version) return stale;
    const notes: RunNotes = { people:[], ...read?.value, last:{ action,actor:who,at,key:id } };
    if (action === "checkpoint") {
      const step = record.steps.find(s => s.id === body.step);
      if (!step) return invalid;
      notes.checkpoint = {step:step.id,revision:step.revision,actor:who,at};
    } else if (action === "review") {
      if (!view.review) return denied;
      notes.summary = {digest:fingerprint([overview.version,redactedRehearsal(record)]),actor:who,at};
    } else {
      let p = notes.people.find(item => item.actor === who);
      if (!p) notes.people.push(p = {actor:who,totals:empty()});
      if (action === "start") {
        if (p.clock || view.finishedAt || !["setup","coordination","review"].includes(String(body.timer)) ||
            typeof body.timer !== "string") return invalid;
        p.clock = { kind:body.timer as Timer,start:at };
      } else if (action === "stop") {
        if (!p.clock) return invalid;
        p.totals = elapsed(p,view.finishedAt ?? at);
        delete p.clock;
      } else {
        if (p.clock || !correct(body.totals)) return invalid;
        p.totals = body.totals;
      }
    }
    if (!current() || !store.append(version,notes,at)) return stale;
    return reopen();
  } catch { return fail(503,"unavailable"); }
}
