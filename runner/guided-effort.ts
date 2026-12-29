// #288. Participant observations live in the witnessed #286 notes. The host
// alone supplies run order, scope, elapsed time, machine wait and completion.
import type { Config } from "./config.ts";
import { guidedEffortScope, type guidedPreview } from "./guided-state.ts";
import { visibleRehearsal } from "./rehearsal-record.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

type View = NonNullable<ReturnType<typeof visibleRehearsal>>;
type Scope = {
  selectedAt:number; finishedAt?:number; waitMs:number;
  complete:boolean; scope:string; previous?:string;
};
type ReadScope = (cfg:Config,run:string) => Scope | undefined;
type Totals = Record<string,number>;
type Activity = NonNullable<ReturnType<typeof guidedPreview>>["activity"];
export type Person = {
  actor:string; totals:Totals; clock?:{kind:string;start:number}; confirmed?:string;
  // Fraction already counted in the final whole second, per activity.
  roundedMs?:Record<string,number>;
};

const original = ["setup","coordination","review"];
const active = ["selection","setup","coordination","approvals","recovery","corrections","evidence"];
const timers = [...active,"review","githubReview","onboarding"];
const counts = ["interruptions","switches","reentries"];
const extra = ["reviewSwitches","shells","configuration","pastes","monitoring","failedAttempts"];
function empty(guided:boolean): Totals {
  const fields = guided ? [...timers,...counts,...extra] : [...original,...counts];
  return Object.fromEntries(fields.map(k => [k,0]));
}
function correct(v:unknown, guided:boolean): v is Totals {
  const shape = empty(guided);
  return !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
    Object.keys(v).length === Object.keys(shape).length && Object.entries(v).every(([key,n]) =>
      Object.hasOwn(shape,key) && typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 31*86400);
}
function elapsed(person:Person, end:number, guided:boolean) {
  const totals = empty(guided);
  for (const key of Object.keys(totals)) totals[key] = person.totals[key] ?? 0;
  if (person.clock) {
    const seconds = Math.max(0,(end-person.clock.start)/1000);
    totals[person.clock.kind] += guided ? Math.ceil(seconds) : Math.floor(seconds);
  }
  return totals;
}
export const notesKey = (cfg:Config,binding:string) =>
  fingerprint(["rehearsal-notes/v1",cfg.rehearsalController,binding]);

const confirmation = (v:View, scope:Scope, totals:Totals) =>
  fingerprint(["guided-effort/v1",v.overview.version,scope,totals]);

function participants(v:View, people:Person[]) {
  return new Set([v.record.actor,...v.record.steps.map(s => s.actor),...people.map(p => p.actor)]
    .map(actor => actor.toLowerCase()));
}

export function effortPending(cfg:Config,v:View):boolean {
  if (!v.guided || !v.editor) return false;
  const scope = guidedEffortScope(cfg,v.record.run);
  if (!scope?.finishedAt) return false;
  const people = sessionStore<{people:Person[]}>(cfg,notesKey(cfg,v.binding)).read()?.value.people ?? [];
  const own = people.find(p => p.actor === v.who);
  return participants(v,people).has(v.who) &&
    (!own || !!own.clock || own.confirmed !== confirmation(v,scope,own.totals));
}

export function updateEffort(people:Person[], v:View, scope:Scope|undefined, at:number, body:Record<string,unknown>,
    activity?:Activity) {
  const {action,timer,totals} = body;
  const guided = v.guided || !!scope;
  const finished = scope?.finishedAt ?? v.finishedAt;
  const p:Person = people.find(item => item.actor === v.who) ?? {actor:v.who,totals:empty(guided)};
  if (action === "measure") {
    const ms = body.milliseconds;
    if (!v.guided || !activity || finished || p.clock || typeof ms !== "number" ||
        !Number.isSafeInteger(ms) || ms <= 0 || ms > 31*86400000) return false;
    // Round once across edits, reloads and separate approval clicks.
    const remaining = ms-(p.roundedMs?.[activity] ?? 0);
    const seconds = Math.ceil(remaining/1000);
    if (p.totals[activity]+seconds > 31*86400) return false;
    p.totals[activity] += seconds;
    (p.roundedMs ??= {})[activity] = seconds*1000-remaining;
  } else if (action === "start") {
    if (p.clock || finished || typeof timer !== "string" || !(guided ? timers : original).includes(timer)) return false;
    p.clock = {kind:timer,start:at};
  } else if (action === "stop") {
    if (!p.clock) return false;
    p.totals = elapsed(p,finished ?? at,guided);
    delete p.clock;
  } else {
    if (p.clock || !correct(totals,guided) ||
        !(action === "correct" || action === "confirmEffort" && scope?.finishedAt)) return false;
    if (p.roundedMs) for (const key of Object.keys(p.roundedMs))
      if (p.totals[key] !== totals[key]) delete p.roundedMs[key];
    p.totals = totals;
  }
  delete p.confirmed;
  if (scope && action === "confirmEffort") p.confirmed = confirmation(v,scope,p.totals);
  if (!people.includes(p)) people.push(p);
  return true;
}

function measure(v:View, people:Person[], now:number, scope?:Scope) {
  const totals = empty(!!scope), own = people.find(p => p.actor === v.who);
  const finished = scope?.finishedAt ?? v.finishedAt, end = finished ?? now;
  for (const person of people) {
    const row = elapsed(person,end,!!scope);
    for (const k of Object.keys(totals)) totals[k] += row[k];
  }
  const elapsedSeconds = Math.floor((end-v.record.startedAt)/1000);
  const wait = Math.floor((scope?.waitMs ?? v.machineWaitMs)/1000);
  return {totals,own:own ? elapsed(own,end,!!scope) : empty(!!scope),running:own?.clock?.kind,
    elapsed:elapsedSeconds,wait,participants:people.length,finished:!!finished};
}

function aggregate(v:View, people:Person[], scope:Scope, effort:ReturnType<typeof measure>) {
  const {totals:t,elapsed,wait} = effort;
  const required = participants(v,people);
  const confirmed = new Set(people.filter(p => !p.clock && p.confirmed === confirmation(v,scope,p.totals))
    .map(p => p.actor));
  const declared = [...required].every(actor => confirmed.has(actor));
  // Sum across roles. Recurring setup cannot be hidden in a second
  // onboarding entry. Substantive and formal GitHub reviews are separate.
  const onboarding = scope.previous ? 0 : t.onboarding;
  const coordination = active.reduce((sum,k) => sum+t[k],t.onboarding-onboarding);
  const human = coordination + t.review + t.githubReview;
  const measured = declared && !!scope.finishedAt && scope.selectedAt >= v.record.startedAt &&
    scope.finishedAt >= scope.selectedAt && wait >= 0 && wait <= elapsed && t.selection > 0 &&
    t.approvals > 0 && t.review > 0 && (v.record.recording || t.githubReview > 0) &&
    (!t.failedAttempts || t.recovery > 0);
  const eligible = measured && scope.complete && !v.record.recording &&
    v.record.steps.every(s => s.state === "verified");
  const within = coordination <= 1800 && !t.shells && !t.configuration && !t.switches && !t.pastes && !t.monitoring;
  // Only fixed keys and aggregate durations/counts reach the private draft.
  const report = {
    recording:v.record.recording, measured, complete:scope.complete,
    seconds:{onboarding,coordination,review:t.review,githubReview:t.githubReview,human,wait,elapsed},
    breakdown:{selection:t.selection,setup:t.setup+t.onboarding-onboarding,coordination:t.coordination,
      approvals:t.approvals,recovery:t.recovery,corrections:t.corrections,evidence:t.evidence},
    counts:{interruptions:t.interruptions,reentries:t.reentries,failedAttempts:t.failedAttempts,
      externalTransitions:t.switches+t.reviewSwitches,
      switches:t.switches,reviewSwitches:t.reviewSwitches,shells:t.shells,configuration:t.configuration,
      pastes:t.pastes,monitoring:t.monitoring},
    target:eligible ? within ? "met" : "missed" : "pending",
  };
  return {confirmed:confirmed.has(v.who), outstanding:required.size-confirmed.size,report};
}

export function effortView(cfg:Config,v:View,people:Person[],now:number,readScope:ReadScope) {
  // Allow the selection timer before the first approval request. Read-only
  // previews have no persistent effects and cannot certify a comparison.
  const scope:Scope|undefined = readScope(cfg,v.record.run) ?? (v.guided ? {
    scope:"",selectedAt:v.record.startedAt,waitMs:v.machineWaitMs,complete:false,
  } : undefined);
  const effort = measure(v,people,now,scope);
  if (!scope) return effort;
  const {confirmed,outstanding,report} = aggregate(v,people,scope,effort);
  function previous() {
    // Never search backwards for a convenient match. No metadata from a
    // hidden, changed, overlapping or differently scoped run is disclosed.
    if (!scope?.previous || scope.previous === v.record.run || !scope.finishedAt) return;
    const prior = visibleRehearsal(cfg,v.who,scope.previous,now);
    if (!prior || prior.record.project !== v.record.project || prior.record.generation !== v.record.generation ||
        prior.record.recording !== v.record.recording) return;
    const last = readScope(cfg,scope.previous);
    if (!last?.finishedAt || last.scope !== scope.scope || last.finishedAt > scope.selectedAt) return;
    const rows = sessionStore<{people:Person[]}>(cfg,notesKey(cfg,prior.binding)).read()?.value.people ?? [];
    return {refreshAt:prior.accessUntil, report:aggregate(prior,rows,last,measure(prior,rows,now,last)).report};
  }
  // A damaged older record must not prevent recovery or timing on this one.
  let earlier:ReturnType<typeof previous>;
  try { earlier = previous(); } catch { earlier = undefined; }
  const prior = earlier?.report;
  const pair = !prior || prior.target === "pending" || report.target === "pending" ? "pending" :
    prior.target === "met" && report.target === "met" ? "met" : "missed";
  return {...effort,confirmed,outstanding,timers,refreshAt:earlier?.refreshAt,
    report:{format:"guided-effort/v1",current:report,prior,pair}};
}
