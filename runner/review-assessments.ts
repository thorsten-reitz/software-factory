// Private host service for human review. The workspace can send a bounded
// request and read a projection. It cannot supply authority, evidence,
// authorship, timestamps, policy requirements, or a protected decision.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { readPrEvidence, type PrEvidence } from "./pr-evidence.ts";
import type { PrSource } from "./pr-source.ts";
import { assessmentJournal, loginName, timeline, validCommand, type Command, type Entry,
  type RecordScope } from "./review-assessment-journal.ts";
import { changeHistory } from "./review-change-history.ts";
import { compareChanges, snapshot, type Links, type Retained, type ReviewBaseline } from "./review-changes.ts";
import { perspectives, type Perspective } from "./review-contract.ts";
import type { ReviewHost } from "./review-findings.ts";
import { readMeasurements, type MeasurementHost } from "./review-measurements.ts";
import { wording } from "./review-observation.ts";
import { reviewApplicability, reviewScope, type ReviewTarget } from "./review-policy.ts";
import { readScenario, type ScenarioHost } from "./review-scenario.ts";
import { scopedReviewContext } from "./review-summary.ts";
import { fingerprint } from "./security-action-storage.ts";

export type SpecialistDirectory = {
  binding:string; qualification:string; independent:boolean; transition:"merge"|"release";
  authors:string[]; reviewers:string[]; measure?:{id:string;revision:number};
};
type Providers = {
  source:PrSource; review:ReviewHost; measurements?:MeasurementHost; scenarios?:ScenarioHost;
  // Current human identities and qualification attested by the host for
  // this policy binding. Neither GitHub assignment nor team membership.
  directory(target:ReviewTarget,perspective:Perspective):SpecialistDirectory|undefined;
  // Re-authorise the exact prior #216/#217 captures, including inherited
  // source obligations. Absent or unconfirmed means no historical access.
  retained?(login:string,target:ReviewTarget,finding:string,attachments:string[]):boolean;
};
export type SpecialistHost = ReturnType<typeof specialistHost>;
type Context = NonNullable<ReturnType<typeof scopedReviewContext>>;
type Finding = Context["view"]["findings"][number];
const lower = (name:string) => name.toLowerCase();
const people = (names:string[]) => Array.isArray(names) && names.length <= 32 && [...names].every(loginName);

// Only an authorised, current comparison can be linked. Retain digests,
// never copies of benchmark data, example values or logs.
function linked(providers:Providers,context:Context,actor:string,evidence:PrEvidence,row:Finding) {
  const { reader,scope,view } = context;
  const scenario = providers.scenarios && readScenario(reader,providers.scenarios,actor,scope,row,view);
  const measurements = providers.measurements && readMeasurements(context,providers.measurements,actor,evidence,row.id);
  const links:Links = {};
  if (scenario) links.scenario = fingerprint(["scenario",scenario.scenario,scenario.evidence]);
  if (measurements) links.measurements = fingerprint(["measurements",measurements]);
  const attachments = Object.values(links).filter(value => typeof value === "string");
  if (measurements && [measurements.baseline,measurements.proposed].some(side =>
      side.scan.state !== "available" || side.performance.state !== "available")) links.incomplete = true;
  return { links,attachments,scenario:!!scenario,measurements:!!measurements };
}

function resolve(providers:Providers,actor:string,target:ReviewTarget) {
  const { source,review } = providers;
  const { project,generation,revision,subject } = target;
  const locator = { ...subject,project,generation,revision };
  const evidence = readPrEvidence(source,actor,locator);
  if (!evidence || evidence.restricted || evidence.route === "legacy" || evidence.history?.landed ||
      evidence.history?.state === "closed") return;
  const context = scopedReviewContext(source,review,actor,locator,evidence);
  if (!context || fingerprint(context.scope) !== fingerprint(target)) return;
  const { reader,view } = context;
  const cfg = reader.load(), access = reader.current(actor,target), rules = reader.rules(target);
  const scope = access && reviewScope(cfg,actor,target,access);
  const change = source.read()?.context;
  if (!scope || !rules || !change || rules.binding !== scope.binding || rules.policyRevision !== scope.policyRevision ||
      !source.permitted(actor,change.change)) return;
  const suggested = new Set(view.findings.filter(r => !r.stale).flatMap(r => r.perspectives));
  const applicability = reviewApplicability(scope,rules,suggested);
  if (!applicability || fingerprint(applicability) !== fingerprint(view.applicability)) return;
  const { binding,policyRevision } = scope;
  const inspection = scope.inspect();
  const grants = new Map<string,{context:Context;evidence:PrEvidence}|undefined>();
  function writable(login:string) {
    const member = workspacePrincipal(cfg,login);
    return member?.revision === revision && member.repositories.some(r =>
      r.repo === subject.repo && r.projects.includes(project) && r.answer);
  }
  // Test the recipient's own access to the exact finding and original
  // controls. Never put a question into a less privileged account's queue.
  function eligible(login:string,finding:Finding,attachments:string[]) {
    if (!writable(login)) return false;
    if (login === actor) return true;
    if (!grants.has(login)) {
      const proof = readPrEvidence(source,login,locator);
      const peer = proof && !proof.restricted && scopedReviewContext(source,review,login,locator,proof);
      grants.set(login,peer && proof ? {context:peer,evidence:proof} : undefined);
    }
    const peer = grants.get(login);
    const match = peer?.context.view.findings.find(r => r.id === finding.id);
    return !!peer && !!match && fingerprint(match) === fingerprint(finding) &&
      fingerprint(linked(providers,peer.context,login,peer.evidence,match).attachments) === fingerprint(attachments);
  }

  const policies = (Object.keys(perspectives) as Perspective[]).map(perspective => {
    const rule = rules.rules.find(r => r.perspective === perspective);
    const required = rule?.kind === "required";
    const directory = structuredClone(providers.directory(structuredClone(target),perspective));
    const index = required ? scope.decision.checks.findIndex(c => c.measure.id === rule.measure.id &&
      c.measure.revision === rule.measure.revision) : -1;
    const measure = inspection.checks[index]?.measure;
    const available = directory && directory.binding === binding && wording(directory.qualification) &&
      typeof directory.independent === "boolean" && ["merge","release"].includes(directory.transition) &&
      people(directory.authors) && people(directory.reviewers) && (!directory.independent || directory.authors.length > 0) &&
      (required ? measure && directory.measure?.id === rule.measure.id &&
        directory.measure.revision === rule.measure.revision : !directory.measure);
    const policy = fingerprint([policyRevision,rule,available && [directory.qualification,
      directory.independent,directory.transition,directory.authors.map(lower).sort()]]);
    return { perspective,required,rule:measure,directory:available ? directory : undefined,policy };
  });
  const canWrite = writable(actor);
  const grant = (login:string) => {
    const live = reader.current(login,target);
    if (live && live.version && fingerprint(live.subject) === fingerprint(subject))
      return fingerprint([binding,login,live.version]);
  };
  const pin = fingerprint([scope.pin,policies,rules,change,evidence,view,canWrite]);
  return { context,cfg,access:access!,eligible,grant,policies,canWrite,pin,evidence,binding,policyRevision,builder:lower(change.builder) };
}

type Resolution = NonNullable<ReturnType<typeof resolve>>;

function forFinding(providers:Providers,s:Resolution,actor:string,row:Finding) {
  const { context,cfg,policyRevision,evidence,policies } = s;
  const target = context.scope;
  const { issue,route } = evidence;
  const finding = row.id;
  const store = assessmentJournal(cfg,target,issue,route,finding);
  const sources = row.accounts.map(a => a.source).sort();
  const checks = row.accounts.flatMap(a => a.evidence);
  const originals = checks.map(e => e.id).sort();
  const proof = checks.length > 0 && checks.every(e => e.state === "verified" &&
    (e.result === "success" || e.result === "failure") && e.control &&
    evidence.checks.some(c => c.control === e.control && c.result === e.result && (c.revision ?? evidence.head) === e.revision));
  const controls = proof ? [...new Set(checks.map(e => e.control!))] : [];
  const { attachments,scenario,measurements,links } = linked(providers,context,actor,evidence,row);
  const matches = new Map<string,boolean>();
  const grants = new Map<string,string>();
  function eligible(login:string) {
    if (!matches.has(login)) {
      const grant = s.eligible(login,row,attachments) && s.grant(login);
      if (grant) grants.set(login,grant);
      matches.set(login,!!grant);
    }
    return matches.get(login);
  }
  const topics = policies.map(({ perspective,required:mandated,rule:measure,directory }) => {
    // A required perspective applies to its own findings. Asking the
    // same specialists about an unrelated finding remains optional.
    const required = mandated && row.perspectives.includes(perspective);
    const rule = required ? measure : undefined;
    const { qualification = "",independent = false,transition,authors = [] } = directory ?? {};
    const excluded = new Set([s.builder,...authors.map(lower)]);
    const reviewers = directory && proof ? [...new Set(directory.reviewers.map(lower))].filter(login =>
      (!independent || !excluded.has(login)) && eligible(login)).sort() : [];
    const mandate = fingerprint([s.binding,perspective,required,rule,qualification,transition,independent,[...excluded].sort()]);
    const scope:RecordScope = { target,issue,route,finding,policyRevision,rule,qualification,independent,
      transition,sources,originals,attachments,mandate };
    const digest = fingerprint(scope);
    const entries = store.entries.filter(e => e.perspective === perspective && fingerprint(e.scope) === digest);
    const { events,active,positive,state:result,due } = timeline(entries,actor,reviewers,controls,grants);
    const available = !!directory && proof;
    const state = !available ? "unavailable" : !required ? "optional" : result;
    if (state === "outstanding") due.push(...reviewers.filter(login => !active.some(e => e.actor === login)));
    if (state === "disputed") due.push(...active.filter(e =>
      e.judgement === "concern" || e.judgement === "changes").map(e => e.actor));
    const canAssess = reviewers.includes(actor);
    const canRequest = available && s.canWrite && reviewers.some(name => name !== actor);
    const topic = { perspective,required,rule,qualification,independent,transition,policyRevision,monitored:required,
      state,reviewers,canRequest,canAssess,events,due:[...new Set(due)],evidence:controls,
      measurements,scenario };
    const reference = state === "confirmed" ? fingerprint([digest,positive.map(e => e.id)]) : undefined;
    return { topic,scope,entries,reference };
  });
  const priority = ({topic}:typeof topics[number]) =>
    topic.events.some(e => e.status === "open" && e.to === actor) ? 0 :
    topic.required ? 1 : row.perspectives.includes(topic.perspective) ? 2 : 3;
  topics.sort((a,b) => priority(a)-priority(b));
  const visible = topics.map(t => t.topic);
  const version = fingerprint(["specialist-form/v1",actor,s.pin,finding,visible,attachments,[...grants]]);
  const summary = { finding,topics:visible.filter(t => t.required || t.due.length || t.events.length)
    .map(({perspective,required,state,due}) => ({perspective,required,state,due:due.includes(actor)})) };
  return { store,topics,summary,detail:{ finding,version,topics:visible },links,attachments,grants,grant:s.grant(actor) };
}

function changes(s:Resolution,actor:string,reviews:Review[],retained:Retained) {
  const { context,cfg,access,policies,policyRevision } = s;
  const current = new Map(reviews.map(r => [r.detail.finding,r.store.entries]));
  const history = changeHistory(cfg,context.scope,access,context.view,current);
  return compareChanges(context.view,actor,history,policies.map(({perspective,required,policy}) => ({
    perspective,required,policy,policyRevision,
    tasks:new Map(reviews.map(({detail,links,attachments}) => {
      const topic = detail.topics.find(t => t.perspective === perspective)!;
      return [detail.finding,{...topic,links,attachments}];
    })),
  })),retained);
}

// Resolve the live PR twice around all reads used to admit a decision.
// A change of host authority or original takes precedence over replay.
function inspect(providers:Providers,login:string,target:ReviewTarget,finding?:string,assess?:Perspective) {
  if (!loginName(login) || finding !== undefined && !/^[0-9a-f]{64}$/.test(finding)) return;
  const actor = lower(login);
  const s = resolve(providers,actor,target);
  if (!s) return;
  const view = s.context.view;
  const rows = view.findings.filter(row => !row.stale && (!finding || row.id === finding));
  if (finding && rows.length !== 1) return;
  const reviews = rows.map(row => forFinding(providers,s,actor,row));
  const grants = new Map<string,() => boolean>();
  const topics = finding ? undefined : changes(s,actor,reviews,(prior,id,attachments) => {
    const key = fingerprint([prior,id,attachments]);
    if (grants.has(key)) return true;
    const check = () => providers.retained?.(actor,structuredClone(prior),id,[...attachments]) === true;
    if (!check()) return false;
    grants.set(key,check);
    return true;
  });
  const baseline = assess && {
    policy:s.policies.find(p => p.perspective === assess)!.policy,
    rows:view.findings.filter(row => !row.stale && (row.id === finding || row.perspectives.includes(assess)))
      .map(row => snapshot(row,row.id === finding ? reviews[0].links :
        linked(providers,s.context,actor,s.evidence,row).links)),
  };
  if (reviews.some((r,i) => fingerprint(r.attachments) !==
      fingerprint(linked(providers,s.context,actor,s.evidence,rows[i]).attachments) ||
      [...r.grants].some(([login,grant]) => s.grant(login) !== grant)) ||
      [...grants.values()].some(check => !check()) || resolve(providers,actor,target)?.pin !== s.pin) return;
  return { reviews,digest:fingerprint(view),actor,topics,baseline };
}

type Review = ReturnType<typeof forFinding>;
function write(review:Review,actor:string,command:Command,baseline?:ReviewBaseline) {
  const { version,...action } = command;
  const topic = review.topics.find(t => t.topic.perspective === command.perspective)!;
  const { entries,scope,topic:{ events,canAssess,canRequest,reviewers,state } } = topic;
  const denied = { status:403 as const }, conflict = { status:412 as const };
  if (state === "unavailable" || !review.grant) return conflict;
  const asking = command.kind === "advice" || command.kind === "investigate";
  if (asking ? !canRequest || !reviewers.includes(lower(command.to!)) || lower(command.to!) === actor : !canAssess)
    return denied;
  const request = fingerprint(["specialist-request/v1",actor,command]);
  const recorded = entries.find(e => e.request === request);
  if (recorded) return recorded.grant === review.grant ? { status:200 as const,id:recorded.id,replayed:true } : conflict;
  if (version !== review.detail.version) return conflict;
  const { kind,reply,judgement } = command;
  if (kind === "answer" && !events.some(e => e.id === reply && e.canAnswer) ||
      kind === "withdraw" && !events.some(e => e.id === reply && e.canWithdraw)) return denied;
  const text = command.text.trim();
  const to = command.to && lower(command.to);
  // A second tab may have refreshed after a successful first submission.
  // An earlier opinion cannot answer advice requested after it was given.
  const asked = events.some(e => e.kind === "advice" && e.status === "open" && e.to === actor);
  const same = events.find(e => e.kind === kind && e.actor === actor && e.text === text &&
    (asking ? e.to === to && e.status === "open" :
      kind === "assess" && !asked && e.status === "current" && e.judgement === judgement));
  if (same) return { status:200 as const,id:same.id,replayed:true };
  const grant = review.grant;
  const at = Date.now(), id = fingerprint([scope,grant,request,at]);
  const event:Entry = { ...action,text,...(to && {to}),actor,grant,at,id,scope,request,...(baseline && {baseline}) };
  if (review.store.append(event)) return { status:200 as const,id,replayed:false };
  return { status:503 as const };
}

export function specialistHost(providers:Providers) {
  return {
    read(login:string,target:ReviewTarget,finding?:string) {
      const result = inspect(providers,login,target,finding);
      if (!result) return;
      return { digest:result.digest,overview:result.reviews.map(r => r.summary),
        renewal:result.topics?.some(t => t.baseline === "available" &&
          t.rows.some(r => r.renew && r.canAssess && !r.reasons.includes("reviewed"))),
        detail:finding ? result.reviews[0].detail : undefined };
    },
    changes(login:string,target:ReviewTarget) {
      const result = inspect(providers,login,target);
      if (result?.topics) return { digest:result.digest,topics:result.topics };
    },
    submit(login:string,target:ReviewTarget,finding:string,input:unknown) {
      if (!finding || !validCommand(input)) return { status:400 as const };
      const assess = input.kind === "assess" ? input.perspective : undefined;
      const first = inspect(providers,login,target,finding,assess);
      if (!first) return { status:404 as const };
      const live = inspect(providers,login,target,finding,assess);
      if (!live) return { status:404 as const };
      if (live.reviews[0].detail.version !== first.reviews[0].detail.version ||
          assess && fingerprint(first.baseline) !== fingerprint(live.baseline)) return { status:412 as const };
      return write(live.reviews[0],live.actor,input,live.baseline);
    },
    // #138 can inspect the confirmed evidence reference independently.
    // It is not an engineering check, GitHub review or transition permit.
    facts(login:string,target:ReviewTarget,finding:string,transition:"merge"|"release") {
      if (!finding) return;
      const result = inspect(providers,login,target,finding);
      return result?.reviews[0].topics.filter(t => t.topic.required && t.topic.transition === transition)
        .map(({ topic,reference }) => ({ perspective:topic.perspective,transition,rule:topic.rule,
          policyRevision:topic.policyRevision,subject:target.subject,finding,state:topic.state,
          coverage:"observation-only" as const,...(reference && {reference}) }));
    },
  };
}
