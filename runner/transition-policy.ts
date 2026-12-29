// Trusted #138 resolver for the #243 exchange. The operator, client and
// provider responses cannot choose applicability or register a boundary.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { hasReceipt, inspectHistory } from "./action-history.ts";
import { operationRequirements, type ChangeInventory } from "./change-requirements.ts";
import { currentConfig, isPaused } from "./config.ts";
import { readRunnerState } from "./control.ts";
import { operations, type Applicability, type Check, type Decision, type EngineeringHost,
  type GateInput, type Operation } from "./engineering-contract.ts";
import { evidenceItem } from "./engineering-evidence.ts";
import { engineeringInput } from "./engineering-gates.ts";
import { trustedByRunner } from "./issues.ts";
import { fingerprint } from "./security-action-storage.ts";
import { transitionService, transitionSubject } from "./transition-boundary.ts";

// The downstream operations share the coverage contract. They cannot be
// requested through a v1 engineering decision or inherit its permission.
export const boundaries = [...operations, "package", "deploy", "rollback"] as const;
export type Boundary = typeof boundaries[number];
type Mode = "enforced" | "observation-only" | "unavailable";
export type BoundaryCoverage = Partial<Record<Boundary, { mode:Mode; proof?:string }>>;
export type WatchCoverage = Record<Boundary,Exclude<Mode,"enforced">>;
export type TransitionPlan = {
  inventory: Pick<ChangeInventory,"complete" | "ref" | "policy" | "controls">;
  bindings: { control:string; checks:string[] }[];
  expiresAt: number;
  coverage: BoundaryCoverage;
  requires?: Partial<Record<Operation,Boundary[]>>;
  history?: { current:boolean; approved:boolean; reviewRefs:string[]; observedMerge?:string;
    approvalAt?:number; approvalExpiresAt?:number };
};
type Resolver = () => TransitionPlan | undefined;
const hash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const same = (a: unknown,b: unknown) => fingerprint([a]) === fingerprint([b]);
export const planPin = (plan?: TransitionPlan) => fingerprint(["engineering-controls/v1",plan ?? null]);

function validInventory(plan:TransitionPlan) {
  const { inventory,bindings } = plan;
  const { controls } = inventory;
  return inventory.complete === true && hash(inventory.ref) && hash(inventory.policy) &&
    new Set(controls.map(c => c.control)).size === controls.length &&
    controls.every(c => hash(c.control) && operations.includes(c.operation) &&
      ["required","optional","excluded"].includes(c.classification)) &&
    new Set(bindings.map(b => b.control)).size === bindings.length &&
    bindings.every(b => controls.some(c => c.control === b.control) && Array.isArray(b.checks) &&
      new Set(b.checks).size === b.checks.length && b.checks.every(c => typeof c === "string" && c));
}

// Claim prevention only for an actual denial by this installation at the
// same operation on the same target. The recorder has a different service ID.
function coverage(host: EngineeringHost, q: GateInput, plan?: TransitionPlan) {
  const { change,actor } = q.context, { origin } = change;
  const cfg = currentConfig(host.load());
  const { rows,expiresAt } = inspectHistory(cfg,evidenceItem(change));
  const required = new Set([q.operation,...(plan?.requires?.[q.operation] ?? [])]);
  const points = boundaries.map(boundary => {
    const entry = plan?.coverage[boundary];
    const operation = operations.find(op => op === boundary);
    const blocked = entry?.mode === "enforced" && hash(entry.proof) && rows.find(r =>
      r.service === transitionService && r.kind === "blocked" && r.reason === "verification" &&
      r.rule === fingerprint([boundary,origin.installation]) && r.actor === actor &&
      r.policy === q.policy && r.target === fingerprint(origin.issue) && r.correlation === origin.handover &&
      operation && r.descriptor === transitionSubject(q.context,operation) &&
      r.payload === q.context.effect && r.source === r.descriptor &&
      r.at <= Date.now() && fingerprint(r) === entry.proof);
    let enforced = false;
    if (blocked) {
      const { at,sequence,...binding } = blocked;
      enforced = hasReceipt(cfg,blocked.request,fingerprint(binding)) &&
        !rows.some(r => r.request === blocked.request && r.kind === "dispatch");
    }
    const mode:Mode = enforced ? "enforced" : entry?.mode === "observation-only" ? "observation-only" : "unavailable";
    return { boundary,mode,required:required.has(boundary),...(enforced && { proof:entry!.proof }) };
  });
  const ready = [...required].every(k => points.some(p => p.boundary === k && p.mode === "enforced"));
  return { points,ready,expiresAt };
}

type Hold = { reason:string; role:string; action:string; control?:string; observedAt?:number };
const responsible: Record<Check["kind"],string> = {
  test:"builder","secret-scan":"security",check:"ci",acceptance:"verifier",review:"reviewer",effect:"publisher",
};
function evaluate(host: EngineeringHost, q: GateInput, plan?: TransitionPlan) {
  const { operation,context,scope,policy,evidence,facts } = q;
  const { change,checks,builder,actor } = context, { origin,pr,candidate } = change;
  const issuedAt = Date.now(), holds: Hold[] = [];
  const hold = (reason:string,role:string,action:string,control?:string,observedAt?:number) =>
    holds.push({ reason,role,action,control,observedAt });
  const { points,ready,expiresAt:retained } = coverage(host,q,plan);
  if (!ready) hold("enforcement-unverified","operator","verify-boundary");
  const cfg = currentConfig(host.load()), principal = workspacePrincipal(cfg,host.actor);
  if (!principal || fingerprint(principal.login.toLowerCase()) !== actor || actor !== origin.actor ||
      !principal.repositories.some(r => r.repo === origin.issue.repo && r.answer && r.projects.includes(origin.project)) ||
      !trustedByRunner(cfg,principal.login,origin.issue.repo,readRunnerState(cfg).login) || isPaused(cfg,origin.issue.repo))
    hold("authority","owner","check-access");
  if (origin.route !== "supervised") hold("unsupervised","operator","verify-installation");
  if (origin.policy !== policy || !plan || !validInventory(plan) ||
      !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt <= issuedAt)
    hold("requirements-unavailable","owner","refresh-assessment");
  let until = Math.min(issuedAt + 60000,retained ?? Infinity,plan?.expiresAt ?? Infinity);
  const later = operation === "merge" || operation === "release";
  const tested = operation === "tested" || later;
  const revision = candidate?.commit ?? candidate?.tree;
  if (!candidate?.tree || !revision || !pr && operation !== "publish" ||
      pr && (pr.head !== candidate.commit || pr.base !== origin.specification.commit ||
        pr.number === origin.issue.number || pr.sourceId === origin.issue.sourceId))
    hold("subject-changed","builder","resolve-revision");
  if (plan?.history && (!plan.history.current || operation === "merge" && plan.history.observedMerge))
    hold("stale-pr","operator","refresh-pr");
  if (operation === "release" && (!change.artefact || plan?.history && !hash(plan.history.observedMerge)))
    hold("release-subject","publisher","verify-artefact");
  if (later && plan?.history) {
    const { approved,reviewRefs,approvalAt,approvalExpiresAt } = plan.history;
    if (!approved || !reviewRefs.length || !reviewRefs.every(hash) || !approvalAt || approvalAt > issuedAt ||
        !approvalExpiresAt || approvalExpiresAt <= issuedAt)
      hold("approval","reviewer","renew-review",undefined,approvalAt);
    else until = Math.min(until,approvalExpiresAt);
  }

  // Preserve matrix jobs as separate proofs of the same #280 control.
  // Later decisions also depend on applicable earlier verification gates.
  const stages: Operation[] = operation === "release" ? ["tested","merge","release"] :
    operation === "merge" ? ["tested","merge"] : [operation];
  const controls = stages.flatMap(op => plan && operationRequirements(plan.inventory,op)?.controls || []);
  const expected = controls.map(c => {
    const mapped = plan!.bindings.filter(b => b.control === c.control);
    const ids = mapped.length === 1 ? mapped[0].checks : [];
    const missing = !ids.length || ids.some(id => !checks.some(check => check.control === id));
    if (c.classification === "required" && missing)
      hold("missing-control","owner","supply-proof",c.control);
    return { ...c,checks:ids,missing };
  });

  const group = (kind: Check["kind"]) => checks.filter(c => c.kind === kind);
  const publication = group("effect").find(c => c.control === "publication");
  if (operation !== "publish" && (!publication || publication.execution.phase !== "build"))
    hold("missing-publication","publisher","verify-publication");
  if (tested || operation === "publish") {
    for (const kind of ["test","secret-scan"] as const)
      if (!group(kind).length) hold("missing-" + kind,responsible[kind],"supply-proof");
  }
  if (tested) {
    if (!group("check").length) hold("missing-ci","ci","run-checks");
    if (!group("acceptance").length || context.execution.phase !== "accept")
      hold("missing-acceptance","verifier","verify-independently");
    if (later && !plan?.history && !group("review").length) hold("approval","reviewer","renew-review");
  }
  const rules = checks.map((check,i):Applicability => {
    const { control,kind,producer,execution } = check, fact = facts[i];
    const visible = !!fact.reference && host.visible(host.actor,fact.reference);
    const at = visible ? fact.observedAt : undefined;
    const matches = expected.filter(c => c.checks.includes(control));
    const baseline = kind === "effect" ? check === publication && operation !== "publish" :
      kind === "review" ? later : kind === "acceptance" ? tested :
      kind === "check" ? tested && !matches.length : tested || operation === "publish";
    const required = baseline || matches.some(c => c.classification === "required");
    if (!required) {
      if (matches.some(c => c.classification === "optional")) return { control,required:false };
      return { control,excluded:matches.length ? "outside-change" : "outside-transition",scope };
    }
    const independent = kind === "acceptance" || kind === "review";
    if ((kind === "check" ? check.revision !== revision && check.revision !== pr?.merge : check.revision !== revision) ||
        independent && (producer.toLowerCase() === builder.toLowerCase() ||
          fingerprint(producer.toLowerCase()) === actor ||
          producer.toLowerCase() === publication?.producer.toLowerCase() ||
          execution.session === publication?.execution.session) ||
        kind === "acceptance" && !same(execution,context.execution) ||
        (kind === "test" || kind === "secret-scan") &&
          !same(execution,publication?.execution ?? context.execution))
      hold("wrong-subject",responsible[kind],"verify-revision",control,at);
    if (fact.result !== "success" || !visible) {
      hold(fact.result === "success" ? "unverified" : fact.result,responsible[kind],
        kind === "review" ? "renew-review" : "supply-proof",control,at);
    } else {
      const original = host.original(check);
      if (typeof original === "string" || fingerprint(original) !== fact.reference || original.expiresAt <= issuedAt)
        hold("stale",responsible[kind],"refresh-evidence",control,at);
      else until = Math.min(until,original.expiresAt);
    }
    return { control,required:true };
  });
  if (until <= issuedAt) hold("expired","operator","refresh-evidence");
  const decision: Decision = {
    format:"factory-engineering-decision/v1",operation,scope,policy,evidence,issuedAt,
    expiresAt:until > issuedAt ? until : issuedAt + 1000,
    coverage:ready ? "enforced" : "observation-only",outcome:holds.length ? "hold" : "allow",rules,
    reasons:[...new Set(holds.map(h => h.reason))],actions:[...new Set(holds.map(h => h.action))],
  };
  return { decision,holds,points,expected,facts:facts.map(f =>
    f.reference && host.visible(host.actor,f.reference) ? f : { control:f.control,result:f.result }) };
}

// Both projections use the very same decision. Do not add private reasons
// or new fields to the strict v1 wire format. A caller cannot supply facts.
export function transitionHost(base: EngineeringHost, resolve: Resolver) {
  function assess(q: GateInput) {
    const plan = resolve();
    const current = engineeringInput(host,q.operation);
    if (!current || !same(current,q) || planPin(plan) !== host.controls?.()) return;
    return evaluate(host,current,plan);
  }
  const host: EngineeringHost = {
    ...base, controls:() => planPin(resolve()),
    decide:q => assess(q)?.decision,
  };
  return Object.assign(host,{ report(operation:Operation) {
    try {
      if (!operations.includes(operation)) return;
      const q = engineeringInput(host,operation);
      if (q) return assess(q);
    } catch { return; }
  } });
}
