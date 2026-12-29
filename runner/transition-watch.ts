// Runner adapter. A watched repository supplies facts. Its read-only
// credential never establishes rejection by a branch rule or environment.
import type { CheckScope } from "./check-scope.ts";
import { prSnapshot, type PrSource } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { transitionHistory } from "./transition-history.ts";
import { planPin, transitionHost, type TransitionPlan } from "./transition-policy.ts";

function assessment(s: CheckScope): TransitionPlan {
  const { ref,policy,complete,controls } = s.inventory;
  const bindings = new Map<string,string[]>();
  for (const [i,job] of s.watch.jobs.entries()) {
    const ids = bindings.get(job.control) ?? [];
    ids.push(s.expected[i].check.control);
    bindings.set(job.control,ids);
  }
  return {
    inventory:{ ref,policy,complete,controls }, expiresAt:s.watch.expiresAt,
    bindings:Array.from(bindings,([control,checks]) => ({ control,checks })),
    coverage:{ publish:{ mode:"observation-only" },tested:{ mode:"observation-only" },
      ...(s.watch.history && { review:{ mode:"observation-only" },merge:{ mode:"observation-only" } }) },
    requires:{ release:["merge","package"] },
  };
}

// Existing reader gets the applicable control classifications. It cannot
// see the actor's private acceptance originals via the decision resolver.
export function monitoredPr(raw: PrSource, s: CheckScope): PrSource {
  const plan = assessment(s);
  const resolve = () => {
    const batch = prSnapshot(raw);
    if (batch) return transitionHost(batch.host,() => plan);
  };
  return { ...raw,history:login => raw.history?.(login),artefacts:login => raw.artefacts?.(login),
    controls:() => planPin(plan),decide:q => resolve()?.decide(q),
    coverage(login) {
      if (!raw.permitted(login,s.change)) return;
      const reviews = s.watch.history?.readers.includes(login) ? "observation-only" : "unavailable";
      return { publish:"observation-only",review:reviews,tested:"observation-only",merge:reviews,
        release:"unavailable",package:"unavailable",deploy:"unavailable",rollback:"unavailable" };
    } };
}

// Service only. Reopen #280, #281 and #282 under the registered actor.
// Join verified #249 originals without rewriting the witnessed CI subject.
export function watchHost(raw: PrSource, s: CheckScope) {
  function read() {
    const snapshot = raw.read(), base = prSnapshot(raw);
    if (!snapshot || !base || !raw.permitted(raw.actor,base.context.change)) return;
    const history = raw.history?.(raw.actor);
    const joined = history && transitionHistory(raw.load(),history,snapshot);
    const plan = assessment(s);
    const { acceptance,...review } = joined ?? { acceptance:[],current:false,approved:false,reviewRefs:[] };
    plan.history = review;
    if (joined) plan.expiresAt = joined.expiresAt;
    const checks = [...base.context.checks,...acceptance.map(o => o.check)];
    const context = { ...base.context,checks,execution:acceptance[0]?.check.execution ?? base.context.execution };
    const pin = fingerprint([base.pin,context,plan,acceptance.map(fingerprint)]);
    if (base.pin !== prSnapshot(raw)?.pin) return;
    return { base,context,plan,acceptance,pin };
  }
  const first = read();
  if (!first) return;
  const { base,context,plan,acceptance,pin } = first;
  return transitionHost({
    ...base.host,current:() => read()?.pin === pin ? context : undefined,
    original:c => acceptance.find(o => o.check.control === c.control) ?? base.host.original(c),
  },() => plan);
}
