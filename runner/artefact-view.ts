import type { ArtefactDecision, ArtefactView, Attempt, Destination, RolloutInput } from "./artefact-contract.ts";
import type { PipelineScope } from "./artefact-observations.ts";
import { approved, rolloutDecision } from "./artefact-policy.ts";
import type { ArtefactReport, Ledger } from "./artefact-store.ts";
import type { CheckScope } from "./check-scope.ts";
import { fingerprint } from "./security-action-storage.ts";

type EnvironmentView = ArtefactView["environments"][number];
const unique = (values:string[]) => [...new Set(values)];

// Only report the digest actually read back by the independent observer.
// Retain older events even when the controller or observer is unavailable.
function environment(s:CheckScope, ledger:Ledger, active:boolean, d:Destination, i:number,
    eligible:boolean, evidence:string, expiresAt:number) {
  const { attempts,last,observed,conflict } = ledger.streams[i];
  const { snapshot } = ledger, row = snapshot.environments[i];
  const runtime = active && row.runtime && row.runtime.expiresAt > Date.now() &&
    row.runtime.at + s.ttlMs > Date.now() ? row.runtime : undefined;
  const event = runtime && attempts.findLast(a => a.id === runtime.event);
  const latest = attempts.reduce<Attempt | undefined>((last,a) => !last || last.at <= a.at ? a : last,undefined);
  const { environment,target,approvers } = d;
  const reasons:string[] = [];
  const attempt = event ?? latest;
  const q:RolloutInput = {
    operation:attempt?.operation ?? "deploy",subject:snapshot.subject ?? snapshot.binding,
    digest:snapshot.build?.digest ?? "",environment,target,actor:attempt?.actor ?? s.actor,
    policy:s.change.origin.policy,evidence,expiresAt,eligible,approvers,
    approval:attempt?.approval,previous:attempt?.previous,coverage:"observation-only",
  };
  const approval = event && approved(q,event.at) && approved(q) ? event.approval : undefined;
  if (!runtime) reasons.push("runtime");
  if (!event || !latest || latest.id !== event.id || event.status !== "succeeded" ||
      attempts.some(a => a.id !== event.id && a.at === event.at) ||
      !row.attempts?.some(a => a.id === event.id && a.status === "succeeded") ||
      conflict || !observed.includes(event.id)) reasons.push(event?.operation === "rollback" ? "rollback" : "attempt");
  if (runtime && (runtime.digest !== q.digest || event?.digest !== runtime.digest || event?.subject !== q.subject ||
      runtime.at < (event?.at ?? 0) || !snapshot.publication || event && event.at < snapshot.publication.at))
    reasons.push("mismatch");
  if (!approval) reasons.push("approval");
  if (!eligible) reasons.push("gate");
  const view:EnvironmentView = {
    environment,target,at:last?.at,reasons,
    state:!runtime || !row.attempts ? "unknown" : reasons.length ? "held" : "verified",
    ...(runtime && { running:runtime.digest }),
    ...(approval && { approval:{ actor:approval.login,at:approval.at,expiresAt:approval.expiresAt } }),
    attempts:attempts.map(a => ({ operation:a.operation,digest:a.digest,at:a.at,status:a.status,
      ...(a.previous && { previous:attempts.findLast(o => o.id === a.previous)?.at }) })),
  };
  const until = view.state === "verified" ?
    Math.min(expiresAt,runtime!.expiresAt,runtime!.at+s.ttlMs,approval!.expiresAt) : expiresAt;
  const decision = rolloutDecision({ ...q,expiresAt:until,eligible:eligible && !reasons.length });
  const identity = view.state === "verified" && runtime && event ?
    fingerprint([event,runtime.binding,runtime.observer,runtime.digest]) : undefined;
  return { view,decision,until,identity };
}

export function projectArtefacts(s:CheckScope, scope:PipelineScope, ledger:Ledger,
    active:boolean, engineering:boolean, deadline:number):ArtefactReport {
  const { p,binding,assessment,target } = scope, { snapshot,last } = ledger;
  const original = fingerprint(ledger);
  const { publication,subject } = snapshot;
  const now = Date.now(), policy = s.change.origin.policy;
  const build = snapshot.build && snapshot.build.expiresAt > now ? snapshot.build : undefined;
  let until = Math.min(s.watch.expiresAt,deadline,build?.expiresAt ?? Infinity);
  const missing:string[] = [], failed:string[] = [];
  if (!active) missing.push("stale");
  if (!build) missing.push("build");
  for (const c of p.checks) {
    const proof = snapshot.proofs.find(o => o.control === c.control);
    if (!proof || proof.expiresAt <= now || proof.at + s.ttlMs <= now) missing.push(c.kind);
    else {
      until = Math.min(until,proof.expiresAt,proof.at+s.ttlMs);
      if (proof.result !== "passed" || c.kind === "gate" && publication && proof.at > publication.at)
        failed.push(c.kind);
    }
  }
  // #280 determines the required release measures. A pipeline cannot
  // omit a failed measure by returning a shorter set of observations.
  for (const c of s.inventory.controls) if (["merge","release"].includes(c.operation) && c.classification === "required" &&
      !p.checks.some(r => r.control === c.control && r.kind === "gate")) missing.push("gate");
  const packaging = (xs:string[]) => xs.filter(r => r !== "gate");
  const tested = active && !!build && ![...missing,...failed].includes("test");
  const pack = packaging(missing).length ? "unknown" : packaging(failed).length ? "held" : "verified";
  const packageReasons = packaging([...missing,...failed]);
  if (!engineering) failed.push("engineering");
  if (!publication) missing.push("publication");
  if (build && publication && (publication.digest !== build.digest || publication.at < build.at ||
      snapshot.proofs.some(o => o.at > publication.at))) failed.push("mismatch");
  const released = missing.length ? "unknown" : failed.length ? "held" : "verified";
  const proof = fingerprint([original,s.requirements,engineering,active]);
  // These are #283 monitored boundaries, never a substitute for an
  // enforcing service. Reading a verified publication issues no authority.
  function monitor(operation:"package"|"release", reasons:string[]):ArtefactDecision {
    return { format:"factory-artefact-decision/v1",operation,subject:subject ?? binding,
      scope:fingerprint([operation,binding,subject,s.change.origin.actor,policy]),policy,evidence:proof,
      issuedAt:now,expiresAt:Math.min(until,now+60000),outcome:"hold",coverage:"observation-only",
      reasons:unique([...reasons,...(engineering ? [] : ["engineering"]),"enforcement"]) };
  }
  const reasons = unique([...missing,...failed]);
  const environments = p.environments.map((d,i) => environment(s,ledger,active,d,i,
    released === "verified" && engineering,proof,until));
  const view:ArtefactView = {
    tag:p.tag,commit:target.commit,packaging:pack,publication:released,reasons,
    at:Math.max(...Object.values(last),0) || undefined,last:{ ...last },
    ...(active && build && { built:build.digest }),...(tested && { tested:build!.digest }),
    ...(active && publication && { published:publication.digest }),environments:environments.map(e => e.view),
  };
  const expiresAt = Math.min(until,...environments.map(e => e.until));
  const deliveryProof = {
    release:fingerprint([binding,snapshot.merge,build,publication,snapshot.proofs]),
    environments:environments.map(e => e.identity),
  };
  return { view,change:s.change,deliveryTarget:p.target,assessment,original,expiresAt,
    deliveryProof,
    ...(active && publication && { publishedAt:publication.at }),subject,binding,synthetic:s.provider === "recorded-actions",
    decisions:[monitor("package",packageReasons),monitor("release",reasons),...environments.map(e => e.decision)],last };
}
