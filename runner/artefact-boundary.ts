// A disposable authority for the #284 rehearsal. Only the service owns
// the actor, current assessment, approved subject and fixed destination.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { appendReceipt, hasReceipt, inspectHistory, type Receipt } from "./action-history.ts";
import type { RolloutInput } from "./artefact-contract.ts";
import { digest, hash, rolloutBinding, rolloutDecision } from "./artefact-policy.ts";
import { currentConfig, isPaused, type Config } from "./config.ts";
import type { Change } from "./engineering-contract.ts";
import { fingerprint } from "./security-action-storage.ts";

const service = fingerprint("factory-disposable-promotion/v1");
type Row = Omit<Receipt,"at" | "sequence">;
type Authority = { cfg:Config; change:Change; input:RolloutInput };
type Running = { event:string; digest:string; partial?:boolean };
type Target = { observe():Running | undefined; apply(event:string,digest:string):void };
type Request = { id:string; scope:string; digest:string };

export function rolloutItem(change:Change, input:RolloutInput) {
  const { installation,issue,project,generation } = change.origin;
  return fingerprint([service,installation,issue.repoId,issue.repo,project,generation,input.environment,input.target]);
}
function records(cfg:Config, item:string) {
  const h = inspectHistory(cfg,item);
  if (h.status === "damaged" || h.status === "unavailable") throw Error("Unavailable rollout witness");
  return h.rows.filter(r => r.service === service);
}
function persist(cfg:Config, row:Row, key:string) {
  const binding = fingerprint(row);
  return appendReceipt(cfg,{ ...row,at:Date.now() },key,binding) && hasReceipt(cfg,key,binding);
}
function witnessed(cfg:Config, row:Receipt, key:string) {
  const { at,sequence,...binding } = row;
  return hasReceipt(cfg,key,fingerprint(binding));
}

// A capability declaration or an earlier pass proves nothing. The service
// must have rejected a real mismatch at this exact boundary without effect.
export function rolloutCoverage(cfg:Config, change:Change, input:RolloutInput): RolloutInput["coverage"] {
  if (cfg.agentExecution?.deployment !== "test" || input.environment !== "staging") return "unavailable";
  const rows = records(cfg,rolloutItem(change,input));
  return rows.some(r => r.kind === "blocked" && r.reason === "verification" &&
    r.scope === rolloutBinding(input) && r.source === input.subject && r.actor === fingerprint(input.actor) &&
    input.approval && r.approval === input.approval.id && r.evidence === input.evidence && r.at >= input.approval.at &&
    r.policy === input.policy && r.payload !== input.digest.slice(7) && r.grant && r.grant === r.run &&
    witnessed(cfg,r,r.request) && !rows.some(d => d.kind === "dispatch" && d.request === r.request))
    ? "enforced" : "unavailable";
}

function current(a?:Authority) {
  if (!a) return;
  const { input,change } = a, { origin } = change, cfg = currentConfig(a.cfg);
  const actor = workspacePrincipal(cfg,input.actor);
  if (cfg.agentExecution?.deployment !== "test" || origin.installation.deployment !== "test" ||
      cfg.agentExecution.target !== origin.installation.target || origin.route !== "supervised" ||
      input.environment !== "staging" || !["deploy","rollback"].includes(input.operation) ||
      change.artefact !== input.digest || input.policy !== origin.policy || isPaused(cfg,origin.issue.repo) ||
      fingerprint(input.actor) !== origin.actor || !cfg.allowedUsers?.includes(input.actor) ||
      !actor?.repositories.some(g => g.repo === origin.issue.repo && g.answer && g.projects.includes(origin.project))) return;
  const live = { ...input,coverage:rolloutCoverage(cfg,change,input) };
  return { cfg,change,input:live,decision:rolloutDecision(live),
    pin:fingerprint([cfg.dataDir,change,actor.revision,live]) };
}

function reconcile(cfg:Config, claim:Row, target:Target, replay:boolean) {
  const found = target.observe();
  if (!found || found.partial || found.event !== claim.effect || found.digest !== "sha256:" + claim.payload) {
    const result = fingerprint(found ?? null);
    persist(cfg,{ ...claim,kind:"unknown",reason:"changed",result },fingerprint([claim.effect,"partial",result]));
    return "uncertain";
  }
  const row = { ...claim,kind:"observed",reason:"observed",result:claim.payload };
  const key = fingerprint([claim.effect,"observed"]);
  if (!hasReceipt(cfg,key,fingerprint(row)) && !persist(cfg,row,key)) return "uncertain";
  return replay ? "duplicate" : "applied";
}

export function performRollout(resolve:()=>Authority | undefined, request:Request, target:Target) {
  let claimed = false;
  try {
    if (!request || Object.getPrototypeOf(request) !== Object.prototype || Object.keys(request).length !== 3 ||
        !hash(request.id) || !hash(request.scope) || !digest(request.digest)) return "held";
    const state = current(resolve());
    if (!state || request.scope !== rolloutBinding(state.input)) return "held";
    const { cfg,change,input,decision } = state;
    const item = rolloutItem(change,input), rows = records(cfg,item);
    const before = target.observe(), previous = rows.findLast(r => r.kind === "observed");
    const id = fingerprint([service,request.id]);
    // One claim per previous environment generation, even across callers,
    // competing candidates, restarts or an interrupted acknowledgement.
    const slot = fingerprint([service,item,input.previous]);
    if (hasReceipt(cfg,slot)) {
      const prior = rows.find(r => r.kind === "dispatch" && r.parent === input.previous);
      const allowed = rows.find(r => r.kind === "allowed" && r.request === id);
      if (!prior || prior.request !== id || prior.scope !== request.scope ||
          !allowed || !witnessed(cfg,allowed,id) || allowed.sequence >= prior.sequence || allowed.result !== prior.result ||
          request.digest !== input.digest || !witnessed(cfg,prior,slot) ||
          previous && previous.effect !== input.previous && previous.effect !== prior.effect) return "held";
      claimed = true;
      const { at,sequence,...claim } = prior;
      return reconcile(cfg,claim,target,true);
    }
    if (hasReceipt(cfg,id) || before?.partial || before?.event !== input.previous ||
        previous?.effect !== input.previous || previous && (before?.digest !== "sha256:" + previous.payload ||
          !witnessed(cfg,previous,fingerprint([previous.effect,"observed"])))) return "held";
    const restoration = input.operation === "deploy" || previous && rows.some(r =>
      r.kind === "observed" && r.sequence < previous.sequence && r.payload === input.digest.slice(7) &&
      r.source === input.subject && witnessed(cfg,r,fingerprint([r.effect,"observed"])));
    const mismatch = request.digest !== input.digest;
    const allowed = !mismatch && restoration && decision.outcome === "allow" && decision.coverage === "enforced";
    const unchanged = mismatch && restoration && decision.reasons.every(r => r === "enforcement") &&
      fingerprint(before ?? null) === fingerprint(target.observe() ?? null);
    const row:Row = {
      service,item,operation:"control",kind:allowed ? "allowed" : "blocked",
      reason:allowed ? "allowed" : unchanged ? "verification" : "denied",
      rule:fingerprint(input.operation),target:fingerprint([input.environment,input.target]),
      projects:change.origin.projects.map(fingerprint).sort(),actor:fingerprint(input.actor),
      correlation:change.origin.handover,request:id,attempt:request.id,source:input.subject,
      descriptor:fingerprint(request),scope:request.scope,policy:input.policy,evidence:input.evidence,
      payload:request.digest.slice(7),effect:fingerprint([item,request]),parent:input.previous,
      result:fingerprint(decision),approval:input.approval?.id,reviewer:fingerprint(input.approval?.login ?? null),
      grant:fingerprint(before ?? null),...(unchanged && { run:fingerprint(before ?? null) }),
    };
    if (!persist(cfg,row,id) || !allowed) return "held";
    const stable = fingerprint(target.observe() ?? null) === row.grant;
    const fresh = current(resolve());
    if (!stable || fresh?.pin !== state.pin || fresh.decision.outcome !== "allow" ||
        Date.now() >= Math.min(decision.expiresAt,fresh.decision.expiresAt)) {
      persist(cfg,{ ...row,kind:"blocked",reason:"changed" },fingerprint([id,"changed"]));
      return "held";
    }
    const claim = { ...row,kind:"dispatch",reason:"claimed" };
    if (!persist(cfg,claim,slot)) return "held";
    claimed = true;
    if (Date.now() >= Math.min(decision.expiresAt,fresh.decision.expiresAt)) return "uncertain";
    target.apply(claim.effect!,input.digest);
    return reconcile(cfg,claim,target,false);
  } catch { return claimed ? "uncertain" : "held"; }
}
