// Private, read-only adapter. Only the trusted host registers a scenario,
// its independent reference answers, and the two per-commit captures.
import type { ReviewSubject } from "./review-contract.ts";
import { readReview, type ReviewHost, type ReviewView } from "./review-findings.ts";
import { reviewScope, type ReviewTarget } from "./review-policy.ts";
import { fingerprint } from "./security-action-storage.ts";
import { safeWording } from "./security-payload.ts";
import { resolveProvenance, validRef, type ProvenanceRecord, type SourceRef } from "./security-provenance.ts";
import { credentialFree } from "./workbench-credential-check.ts";

export type ScenarioRegistration = {
  subject:ReviewSubject; key:string; scenario:string; criterion:string; control:string;
  input:SourceRef; expected:SourceRef; previous:SourceRef; proposed:SourceRef;
};
export type ScenarioHost = {
  lookup(login:string,target:ReviewTarget,key:string):ScenarioRegistration | undefined;
  read(ref:SourceRef):unknown;
};
export type ScenarioInput = {
  scenario:string; rows:{ id:string; name:string; sample:string; counterexample:boolean }[];
};
// All three sources pin the same input content fingerprint. The captures
// identify full commits independently of any displayed revision label.
export type ScenarioExpected = {
  scenario:string; criterion:string; input:string; goal:string; scope:string;
  preconditions:string[]; steps:string[]; limits:string; delivery:string; path:string;
  ux:{ keyboard:string; feedback:string; loading:string; error:string; recovery:string };
  rows:{ id:string; expected:string; why:string }[];
};
export type ScenarioResult = {
  scenario:string; input:string; revision:string; rows:{ id:string; result:string }[];
};

type Finding = ReviewView["findings"][number];
const token = (s:string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(s);
const wording = (s:string) => safeWording(s) && !/\b(?:javascript|data|file|blob|https?):|\/\//i.test(s);
const list = (a:string[]) => Array.isArray(a) && a.length > 0 && a.length <= 16 && [...a].every(wording);
function fields(value:object,keys:string) {
  const names = keys.split(" ");
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value,k));
}

function comparison(source:ScenarioHost,reg:ScenarioRegistration) {
  const { scenario:id,criterion,input,subject } = reg;
  const read = (ref:SourceRef) => structuredClone(source.read(structuredClone(ref)));
  const sample = read(input) as ScenarioInput, spec = read(reg.expected) as ScenarioExpected;
  if (!fields(sample,"scenario rows") || sample.scenario !== id || !Array.isArray(sample.rows) ||
      sample.rows.length < 2 || sample.rows.length > 32 ||
      !sample.rows.every(r => fields(r,"id name sample counterexample") && token(r.id) &&
        wording(r.name) && wording(r.sample) && typeof r.counterexample === "boolean") ||
      !sample.rows.some(r => r.counterexample) || !sample.rows.some(r => !r.counterexample) ||
      fingerprint(sample) !== input.fingerprint) return;
  const ids = new Set(sample.rows.map(r => r.id));
  const complete = (rows:{id:string}[]) => Array.isArray(rows) && rows.length === ids.size &&
    new Set(rows.map(r => r.id)).size === ids.size && rows.every(r => ids.has(r.id));
  if (ids.size !== sample.rows.length ||
      !fields(spec,"scenario criterion input goal scope preconditions steps limits delivery path ux rows") ||
      spec.scenario !== id || spec.input !== input.fingerprint || spec.criterion !== criterion ||
      !fields(spec.ux,"keyboard feedback loading error recovery") ||
      ![spec.goal,spec.scope,spec.limits,spec.delivery,spec.path,...Object.values(spec.ux)].every(wording) ||
      !list(spec.preconditions) || !list(spec.steps) || !complete(spec.rows) ||
      !spec.rows.every(r => fields(r,"id expected why") && wording(r.expected) && wording(r.why)) ||
      fingerprint(spec) !== reg.expected.fingerprint) return;

  function capture(ref:SourceRef,revision:string) {
    const result = read(ref) as ScenarioResult;
    if (!fields(result,"scenario input revision rows") || result.revision !== revision ||
        result.scenario !== id || result.input !== input.fingerprint || !complete(result.rows) ||
        !result.rows.every(r => fields(r,"id result") && wording(r.result)) || fingerprint(result) !== ref.fingerprint) return;
    return new Map(result.rows.map(r => [r.id,r.result]));
  }
  const before = capture(reg.previous,subject.base), after = capture(reg.proposed,subject.head);
  if (!before || !after) return;
  const rows = sample.rows.map(r => {
    const { expected,why } = spec.rows.find(s => s.id === r.id)!;
    const previous = before.get(r.id)!, proposed = after.get(r.id)!;
    return { ...r,previous,expected,proposed,why,changed:previous !== proposed,mismatch:expected !== proposed };
  });
  const { goal,scope,preconditions,steps,limits,delivery,path,ux } = spec;
  const versions = { input:input.revision,expected:reg.expected.revision,previous:reg.previous.revision,proposed:reg.proposed.revision };
  const scenario = { id,criterion,goal,scope,preconditions,steps,limits,delivery,path,ux,versions,rows };
  if (credentialFree(Buffer.from(JSON.stringify(scenario).normalize("NFKC")))) return scenario;
}

// The independent verifier's examples and controls are paired by #214.
// Never substitute another example, a builder assertion, or passing CI.
function original(finding:Finding,reg:ScenarioRegistration) {
  const builders = finding.accounts.filter(a => a.phase === "build");
  for (const a of finding.accounts) {
    if (a.phase !== "acceptance" || a.criteria.length !== 1 || a.criteria[0] !== reg.criterion ||
        !a.examples.includes(reg.scenario) ||
        builders.some(b => a.producer.toLowerCase() === b.producer.toLowerCase() ||
          a.attempt && a.attempt === b.attempt || a.run && a.run === b.run)) continue;
    const proof = a.evidence[a.examples.indexOf(reg.scenario)];
    if (a.examples.length === a.evidence.length && proof?.control === reg.control &&
        proof.kind === "acceptance" && proof.state === "verified" && proof.revision === reg.subject.head &&
        (proof.result === "success" || proof.result === "failure"))
      return { source:a.source,id:proof.id,result:proof.result };
  }
}

function grant(host:ReviewHost,source:ScenarioHost,login:string,target:ReviewTarget,finding:Finding) {
  const cfg = host.load(), access = host.current(login,target);
  if (!access || access.route === "legacy") return;
  const scope = reviewScope(cfg,login,target,access);
  if (!scope) return;
  const reg = structuredClone(source.lookup(login,structuredClone(target),finding.key));
  if (!reg || reg.key !== finding.key || !token(reg.scenario) || !token(reg.criterion) ||
      (reg.control.startsWith("acceptance-") && reg.control !== "acceptance-" + reg.scenario) ||
      fingerprint(reg.subject) !== fingerprint(target.subject)) return;
  const proof = original(finding,reg);
  if (!proof) return;
  const refs = [reg.input,reg.expected,reg.previous,reg.proposed];
  if (!refs.every(r => validRef(r) && token(r.revision)) ||
      new Set(refs.map(r => fingerprint([r.id,r.revision]))).size !== refs.length) return;
  const sources = host.sources(login,target);
  const records = new Map<string,ProvenanceRecord>();
  const lineage = resolveProvenance({ scope:scope.sources,refs,target:"export",audience:"workspace",destination:"review",
    lookup:r => {
      const row = sources.lookup(r);
      if (row) records.set(r.recordDigest,row);
      return row;
    },current:r => sources.current(r) });
  const { handling } = lineage;
  if (lineage.status !== "allow" || handling.categories.length !== 1 || handling.categories[0] !== "synthetic" ||
      (handling.obligations.length || handling.deploymentRules?.length) && sources.satisfies?.(handling) !== true) return;
  const expected = records.get(reg.expected.recordDigest), proposed = records.get(reg.proposed.recordDigest);
  // Storage authorities need not be the producer logins. Both captures
  // may be revisions of one named source but neither defines the spec.
  if (expected?.kind !== "source" || !proposed || expected.authority.toLowerCase() === proposed.authority.toLowerCase() ||
      finding.accounts.some(a => (a.phase === "build" || a.phase === "acceptance") &&
        a.producer.toLowerCase() === expected.authority.toLowerCase())) return;
  const evidence = [proof.id,proof.source,...lineage.refs.map(r => r.recordDigest)];
  if (evidence.length > 128) return;
  const binding = fingerprint(["guided-acceptance/v1",cfg.dataDir,scope.pin,reg,handling,evidence,finding.id]);
  return { reg,proof,binding,evidence,policyRevision:scope.policyRevision };
}

export function readScenario(host:ReviewHost,source:ScenarioHost,login:string,target:ReviewTarget,
                             finding:Finding,expectedView?:ReviewView) {
  try {
    if (finding.stale || finding.head !== target.subject.head || finding.base !== target.subject.base ||
        !finding.perspectives.some(p => p === "ui-ux" || p === "product-delivery-domain")) return;
    const initial = grant(host,source,login,target,finding);
    if (!initial) return;
    const scenario = comparison(source,initial.reg);
    if (!scenario || scenario.rows.some(r => r.mismatch) !== (initial.proof.result === "failure")) return;
    // A later read can revoke access to a source, the report or the
    // independent check. Revalidate sibling rows too when the caller
    // will send the surrounding review with this scenario.
    const current = readReview(host,login,target);
    if (!current || expectedView && fingerprint(current) !== fingerprint(expectedView)) return;
    const live = current.findings.find(f => f.id === finding.id);
    if (!live || fingerprint(live) !== fingerprint(finding) ||
        grant(host,source,login,target,live)?.binding !== initial.binding) return;
    const { binding,policyRevision,evidence } = initial;
    return { scenario,binding,policyRevision,evidence };
  } catch { return; }
}
