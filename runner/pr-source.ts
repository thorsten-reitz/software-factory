// Host-only input to #250. Expectations and the authoritative current PR
// come from the runner and policy service. A webhook is only a wake-up.
import type { Check, Context, EngineeringHost, GateInput, Operation } from "./engineering-contract.ts";
import { resolveCI, type ExpectedCI, type ObservedCI } from "./engineering-ci.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringDecision, recordTransition } from "./engineering-gates.ts";
import type { PrHistory } from "./pr-history.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { WatchCoverage } from "./transition-policy.ts";
import type { ArtefactReport } from "./artefact-store.ts";

export type PrSnapshot = {
  context: Context; requirements: string;
  // The complete reviewed check inventory is in context.checks. CI pins
  // supply the corresponding GitHub identity, independently of results.
  ci: ExpectedCI[]; rows: ObservedCI[] | "unavailable" | "withdrawn";
  unavailable?: string[]; stale?: string[];
  originals: Map<string, ReturnType<EngineeringHost["original"]>>;
};
export type PrSource = Pick<EngineeringHost, "load" | "actor" | "visible" | "decide"> & {
  controls?: EngineeringHost["controls"];
  coverage?(login:string): WatchCoverage | undefined;
  artefacts?(login:string): ArtefactReport | undefined;
  // Resolve the registered PR and authorised installation. A retained
  // record alone can never authorise a transition.
  read(): PrSnapshot | undefined;
  history?(login: string): PrHistory | undefined;
  // Check the original issue, PR, specification and optional delivery,
  // then each requested control, including missing or restricted results.
  permitted(login: string, change: Context["change"], control?: string,
    original?: { check: Check; reference: string }): boolean;
};

const same = (a: unknown, b: unknown) => fingerprint([a]) === fingerprint([b]);

// Enforce the minimum meaning of "tested" even if a decision provider
// returns a permissive policy. An empty inventory is never a green gate.
function covered(input: GateInput, decision: ReturnType<PrSource["decide"]>) {
  if (!decision || decision.outcome !== "allow") return true;
  const { checks, change, execution, builder } = input.context, head = change.pr!.head;
  const applies = (c: Check, exclude = false) => {
    const rule = decision.rules.find(r => r.control === c.control);
    return !!rule && ("required" in rule ? rule.required : exclude);
  };
  const group = (kind: Check["kind"]) => checks.filter(c => c.kind === kind);
  const publication = checks.find(c => c.kind === "effect" && c.control === "publication");
  if (!publication || publication.revision !== head || publication.execution.phase !== "build" ||
      !input.facts.some(f => f.control === publication.control && f.result === "success" && f.reference)) return false;
  if (input.operation === "review") return applies(publication);
  const tests = group("test"), scans = group("secret-scan"), acceptance = group("acceptance"), ci = group("check");
  return !!tests.length && !!scans.length && !!acceptance.length && !!ci.length &&
    !!change.candidate?.tree && change.candidate.commit === head && execution.phase === "accept" &&
    [...tests, ...scans].every(c => c.revision === head && same(c.execution, publication.execution) &&
      applies(c, c.kind === "secret-scan")) &&
    acceptance.every(c => c.revision === head && c.producer.toLowerCase() !== builder.toLowerCase() &&
      c.producer.toLowerCase() !== publication.producer.toLowerCase() && same(c.execution, execution) &&
      c.execution.session !== publication.execution.session && applies(c)) &&
    ci.every(c => applies(c, true));
}

// Prepare one immutable snapshot. Reading has no import, claim or network
// side effects. All decisions use the same set of original observations.
export function prSnapshot(source: PrSource) {
  const snapshot = structuredClone(source.read());
  if (!snapshot) return;
  const { context, requirements, ci, rows, originals } = snapshot;
  const { change, checks } = context, { pr, origin } = change;
  if (!pr || pr.repoId !== origin.issue.repoId || pr.repo !== origin.issue.repo ||
      pr.number === origin.issue.number || pr.sourceId === origin.issue.sourceId ||
      pr.base !== origin.specification.commit || context.actor !== origin.actor ||
      context.policy !== origin.policy || !/^[0-9a-f]{64}$/.test(requirements) ||
      checks.length > 128 || ci.length !== checks.filter(c => c.kind === "check").length ||
      new Set(ci.map(c => c.check.control)).size !== ci.length ||
      new Set(ci.map(c => c.type + "/" + c.id)).size !== ci.length) return;
  const details = new Map<string, { name: string; url?: string }>();
  for (const expected of ci) {
    const control = expected.check.control;
    const input = snapshot.unavailable?.includes(control) ? "unavailable" :
      snapshot.stale?.includes(control) ? "withdrawn" : rows;
    const { check, original, url, step } = resolveCI(change, expected, input);
    if (check.kind !== "check" || !same(check, checks.find(c => c.control === check.control))) return;
    originals.set(check.control, original);
    if (typeof expected.name !== "string" || !expected.name.trim() || expected.name.length > 512 ||
        /[\x00-\x1f\x7f]/.test(expected.name)) return;
    details.set(check.control, { name: step ? expected.name + " · " + step : expected.name, url });
  }
  context.effect = fingerprint(["pr-evidence/v1", context.effect, requirements, ci]);
  const pin = fingerprint([context, checks.map(c => originals.get(c.control))]);
  const host: EngineeringHost = {
    load: () => source.load(), actor: source.actor, joinCommitChecks: true,
    controls:source.controls,
    current: () => context, original: check => originals.get(check.control) ?? "missing",
    visible: (login, ref) => source.visible(login, ref),
    decide(input) {
      const decision = source.decide(structuredClone(input));
      return covered(input, decision) ? decision : undefined;
    },
  };
  return { host, context, pin, details };
}

// Explicit ingestion by the runner only. Build, publication, acceptance
// and review retain the references imported by their owning services.
export function importPrCI(source: PrSource) {
  try {
    const batch = prSnapshot(source);
    if (!batch || !source.permitted(source.actor, batch.context.change) ||
        batch.pin !== prSnapshot(source)?.pin) return "held";
    const checks = batch.context.checks.filter(c => c.kind === "check");
    if (!checks.length) return "held";
    return importEngineeringEvidence({ ...batch.host, current: () => ({ ...batch.context, checks }) });
  } catch { return "held"; }
}

export function permittedDecision(host: EngineeringHost, operation: Operation) {
  const d = engineeringDecision(host, operation);
  return d?.coverage === "enforced" && d.outcome === "allow";
}

// No browser route calls this boundary. Re-resolve the original inventory
// and proofs immediately before #243 records a direct rehearsal request.
export function recordPrTransition(source: PrSource, operation: "tested" | "merge" | "release") {
  try {
    const batch = prSnapshot(source);
    if (!batch || !permittedDecision(batch.host, "tested")) return "held";
    const host: EngineeringHost = { ...batch.host, current() {
      const live = prSnapshot(source);
      if (!live || live.pin !== batch.pin || !source.permitted(source.actor, live.context.change)) return;
      return live.context;
    } };
    return recordTransition(host, operation);
  } catch { return "held"; }
}
