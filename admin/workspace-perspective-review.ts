// A private detail read for an already authorised My Work locator. No
// account content, source grants or saved filters belong in the queue.
import { currentConfig, type Config } from "../runner/config.ts";
import { redact } from "../runner/jobfiles.ts";
import { readPrEvidence, type PrEvidence, type PrLocator } from "../runner/pr-evidence.ts";
import { perspectives, type Perspective } from "../runner/review-contract.ts";
import type { ReviewView } from "../runner/review-findings.ts";
import { readMeasurements } from "../runner/review-measurements.ts";
import type { Applicability } from "../runner/review-policy.ts";
import { reviewSummary, scopedReviewContext } from "../runner/review-summary.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { guidedScenario } from "./workspace-scenario.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { registeredPr } from "./workspace-evidence.ts";
import type { QueueSources } from "./workspace-queue.ts";
import { projectGenerations } from "./workspace-store.ts";

type Locator = PrLocator & { terminal?:"closed"|"merged"; unconfirmedOrigin?:boolean };
type State = "available" | "missing" | "restricted" | "stale" | "unavailable";

function applicability(rules?:Applicability[]) {
  if (!rules) return (Object.keys(perspectives) as Perspective[]).map(perspective =>
    ({ perspective,status:"available" as const,reason:"optional" }));
  return rules.map(({ perspective,status,reason,policyRevision,exclusion }) => ({
    perspective,status,reason:redact(reason),policyRevision,
    ...(exclusion && { exclusion:{ reason:redact(exclusion.reason) } }),
  }));
}

// ReviewHost is a private runner interface. Explicitly select display
// fields so even new private metadata cannot enter a workspace response.
function visibleFindings(view:ReviewView) {
  const summary = new Map(reviewSummary(view)?.findings.map(f => [f.id,f]));
  return view.findings.map(row => {
    const { id,key,perspectives,base,head,stale,conflict } = row;
    const comparison = summary.get(id);
    return { id,key:redact(key),perspectives,base,head,stale,conflict,
      expectation:comparison?.expectation ?? "unknown",claim:comparison?.claim ?? "unknown",
      verification:comparison?.verification ?? "untested",
      accounts:row.accounts.map(a => ({
        change:redact(a.change),relevance:redact(a.relevance),checked:redact(a.checked),
        request:redact(a.request),uncertainty:redact(a.uncertainty),phase:a.phase,producer:redact(a.producer),
        claims:a.claims.map(c => ({ kind:c.kind,text:redact(c.text) })),
        reported:a.reported,observedAt:a.observedAt,perspectives:a.perspectives,
        files:a.files.filter(path => redact(path) === path),criteria:a.criteria.map(redact),examples:a.examples.map(redact),
        evidenceState:a.evidenceState,evidence:a.evidence.map(e => ({
          kind:e.kind,control:e.control && redact(e.control),state:e.state,result:e.result,
          revision:e.revision,observedAt:e.observedAt,url:e.url,
        })),
      })),
    };
  });
}

function retained(target:Locator,evidence:PrEvidence) {
  if (!target.terminal) return true;
  const history = evidence.history;
  return target.terminal === "merged" ? !!history?.landed : history?.state === "closed" && !history.landed;
}

export type ReviewDrill = {kind:"scenario"|"specialists"|"measurements";finding:string;original?:string} |
  {kind:"changes";finding?:never};

export function perspectiveReview(cfg:Config,sources:QueueSources,login:string,target:Locator,drill?:ReviewDrill) {
  const { repo,pr,head,project,revision } = target;
  const empty = (state:State,evidence?:PrEvidence) => ({
    state,head,base:evidence?.base,synthetic:evidence?.route === "recording" || cfg.agentExecution?.deployment === "test",
    applicability:applicability(),findings:[],evidence,guide:undefined,comparison:undefined,specialist:undefined,changes:undefined,
  });
  try {
    const current = () => {
      const live = currentConfig(cfg), member = workspacePrincipal(live,login);
      if (!project || !revision || live.dataDir !== cfg.dataDir || member?.revision !== revision ||
          !member.repositories.some(r => r.repo === repo && r.projects.includes(project))) return;
      return projectGenerations(live,revision).get(project);
    };
    const generation = current();
    if (!generation || target.generation && target.generation !== generation) return empty("unavailable");
    const locator = { ...target,generation };
    const source = sources.prEvidence ? sources.prEvidence(repo,pr) : registeredPr(cfg,repo,pr);
    if (!source) return empty("missing");
    // A live row with a rejected issue linkage must not be retried with
    // fewer identity checks just because a matching PR exists in the store.
    if (target.unconfirmedOrigin) return empty("unavailable");
    const read = () => source.load().dataDir === cfg.dataDir && readPrEvidence(source,login,locator);
    const evidence = read();
    if (!evidence || !retained(target,evidence)) return empty("unavailable");
    const host = evidence.route !== "legacy" && sources.reviewReports?.(repo,pr);
    const context = host ? scopedReviewContext(source,host,login,locator,evidence) : undefined;
    const view = context?.view;
    const active = context && !target.terminal && !evidence.restricted;
    let specialist,changes;
    if (active && drill?.kind === "changes") {
      const result = sources.specialists?.(repo,pr)?.changes(login,context.scope);
      if (result && result.digest === fingerprint(view)) changes = { topics:result.topics };
    }
    if (active && (!drill || drill.kind === "specialists")) {
      try {
        const service = sources.specialists?.(repo,pr);
        const result = service?.read(login,context.scope,drill?.finding);
        if (service && result && result.digest === fingerprint(view))
          specialist = { service,scope:context.scope,...result };
      } catch { /* A specialist service outage cannot alter the PR checks. */ }
    }
    const guide = drill?.kind === "scenario" && active ?
      guidedScenario(cfg,sources,login,evidence.issue,context,drill.finding) : undefined;
    let measurements;
    if (active && drill?.kind !== "scenario") {
      try { measurements = sources.measurements?.(repo,pr); } catch { /* Optional source offline. */ }
    }
    const comparison = drill?.kind === "measurements" && measurements && context ?
      readMeasurements(context,measurements,login,evidence,drill.finding,drill.original) : undefined;
    let guided = false;
    // Advertise host support only. The browser cannot enumerate private
    // scenarios, sample names or grants from the PR overview.
    if (!drill && active) {
      try { guided = !!sources.scenarios?.(repo,pr); } catch { /* Optional source offline. */ }
    }
    const latest = read();
    if (!latest || current() !== generation || !retained(target,latest) || latest.base !== evidence.base ||
        latest.route !== evidence.route || latest.issue !== evidence.issue ||
        (comparison || specialist || changes) && fingerprint(latest) !== fingerprint(evidence)) return empty("unavailable");
    if (!view) return empty(latest.restricted ? "restricted" : host ? "unavailable" : "missing",latest);
    const findings = visibleFindings(view);
    // Only the existing #138 disclosure can indicate restricted evidence.
    // Hidden reports and an empty authorised list look exactly alike.
    const state:State = latest.restricted ? "restricted" : findings.some(r => !r.stale) ? "available" :
      findings.length ? "stale" : "missing";
    return { state,head,base:view.base,synthetic:view.synthetic,applicability:applicability(view.applicability),findings,
      ...(guided && !latest.restricted && { guided:true }),
      ...(measurements && !latest.restricted && { measurable:true }),comparison,specialist,changes,
      guide:latest.restricted ? undefined : guide,evidence:{ ...latest,impacts:reviewSummary(view) } };
  } catch { return empty("unavailable"); }
}
