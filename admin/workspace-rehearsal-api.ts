// Reads operate entirely on the controller. Staging requests are bounded
// intents only. This process has no provider capability.
import type { Config } from "../runner/config.ts";
import { effortPending, effortView, notesKey, updateEffort, type Person } from "../runner/guided-effort.ts";
import { guidedEffortScope, guidedPreview, requestGuided } from "../runner/guided-state.ts";
import { redactedRehearsal, type StepId } from "../runner/rehearsal-evidence.ts";
import { rehearsalEnabled, rehearsalList, validRun, visibleRehearsal } from "../runner/rehearsal-record.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { requestStaging, stagingPreview } from "../runner/staging-requests.ts";
import { sessionStore } from "../runner/workbench-session-store.ts";
import { csrfToken, postAllowed, readWorkspaceJson } from "./request-protection.ts";
import { workspaceAccess } from "./workspace-access.ts";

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
function privateView(cfg: Config, v: View, notes: RunNotes | undefined, version: number, now: number) {
  const { record,overview,editor,review,unattended,accessUntil } = v;
  const point = notes?.checkpoint;
  const resume = point && record.steps.some(s => s.id === point.step && s.revision === point.revision) ? point : undefined;
  const summary = redactedRehearsal(record);
  const reviewed = notes?.summary?.digest === fingerprint([overview.version,summary]) ? notes.summary : undefined;
  return {
    record,overview,editor,review,unattended,accessUntil,version,resume,summary,reviewed,
    checkpointChanged: !!point && !resume,
    effort:effortView(cfg,v,notes?.people ?? [],now,guidedEffortScope),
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
      const runs = rehearsalList(cfg,login,v => {
        const g = guidedPreview(cfg,v);
        if (!g) return v.overview;
        const tasks:string[] = [...g.tasks];
        if (effortPending(cfg,v)) tasks.push("effort");
        return {...v.overview,tasks,next:undefined,guided:g.status,actor:g.actor,role:g.role,
          startedAt:v.record.startedAt,phase:g.phase};
      });
      return fresh() ? result({runs}) : stale;
    }
    const view = visibleRehearsal(cfg,login,run);
    if (!view) return hidden;
    const { who,record,overview } = view;
    const store = sessionStore<RunNotes>(cfg,notesKey(cfg,view.binding));
    const read = store.read();
    const version = read?.version ?? 0;
    function current() {
      const host = fresh(), v = host && visibleRehearsal(host,login,run!);
      return v && v.overview.version === overview.version && v.editor === view!.editor && v.review === view!.review &&
        v.owner === view!.owner && v.staging.operator === view!.staging.operator;
    }
    function reopen() {
      const stored = store.read();
      const host = fresh();
      if (!host) return stale;
      const guided = guidedPreview(host,view!), staging = stagingPreview(host,view!);
      // One start and cancellation control for the whole journey. The
      // operator retains #287 reconciliation for uncertain teardown.
      if (guided && staging) staging.operations = staging.operations.filter(k => k === "reconcile");
      const detail = privateView(host,view!,stored?.value,stored?.version ?? 0,Date.now());
      if (guided) {
        detail.overview = {...detail.overview,tasks:guided.tasks,next:undefined};
      }
      return current() ? result({...detail,guided,staging}) : stale;
    }
    if (!write) return reopen();
    if (!view.editor) return denied;
    const fields = ["action","requestId","base","subject"];
    const action = (body as {action?:unknown})?.action;
    if (action === "guide") {
      const op = (body as {operation?:unknown}).operation;
      const extra = op === "request" ? ["rollback"] : op === "decide" ? ["choices"] : op === "choose" ? ["edit","choice"] : [];
      if (!exact(body,[...fields,"operation","confirmation",...extra])) return invalid;
      if (body.subject !== overview.version || body.base !== version) return stale;
      const status = requestGuided(cfg,view,body,() => {
        const host = fresh(), now = host && visibleRehearsal(host,login,run);
        return !!host && !!now && current() && view.owner === now.owner &&
          view.staging.operator === now.staging.operator &&
          fingerprint(host.stagingProfiles ?? []) === fingerprint(cfg.stagingProfiles ?? []);
      });
      return status === 200 ? reopen() : status === 400 ? invalid : status === 403 ? denied : stale;
    }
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
    const extras = { checkpoint:["step"], start:["timer"], stop:[], correct:["totals"], confirmEffort:["totals"], review:[],
      measure:["guidedRevision","milliseconds"] };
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
      // Duration is an editable observation. The controller, never the
      // browser, supplies the participant and the current eligible activity.
      const guided = action === "measure" ? guidedPreview(cfg,view) : undefined;
      if (action === "measure") {
        if (!guided?.activity) return denied;
        if (body.guidedRevision !== guided.revision) return stale;
      }
      if (!updateEffort(notes.people,view,guidedEffortScope(cfg,run),at,body,guided?.activity)) return invalid;
    }
    if (!current() || !store.append(version,notes,at)) return stale;
    return reopen();
  } catch { return fail(503,"unavailable"); }
}
