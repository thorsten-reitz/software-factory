// The trusted runner owns required checks, command arguments and originals.
// The builder cannot supply a verify.json, a test verdict or a scanner result.
import { readFileSync } from "node:fs";
import { parseProtectedRules, PROTECTED_RULES_FILE, SECRET_SCAN_CHECK } from "./build-check.ts";
import { candidateScannerRevision, scanCandidate } from "./candidate-scan.ts";
import { sandboxAvailable } from "./checkout-sandbox.ts";
import type { Authority } from "./checkout-scope.ts";
import { dispatchTool, verificationCommand } from "./checkout-tools.ts";
import { verificationSetup, type prepareTree } from "./checkout-tree.ts";
import type { EngineeringHost, Execution, Observation, Result } from "./engineering-contract.ts";
import { engineeringFacts, importEngineeringEvidence } from "./engineering-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";

const rules = parseProtectedRules(readFileSync(PROTECTED_RULES_FILE, "utf8"));
const protectedPath = (path: string) => [...rules.spec, ...rules.scanner].some(r => r.test(path));
const producer = "engineering-verifier";
type Tree = ReturnType<typeof prepareTree>;
type Row = { name: string; cmd: string; exit: number | null; output?: string; observation: Observation };
export type Verification = { sha: string; ok: boolean; results: Row[]; at: number };

// Translate only exact reviewed Node checks. The repository never supplies
// an executable shell program. An unsupported extra check holds the build.
export function reviewedChecks(a: Authority) {
  const { profile, repository } = a, plan = profile.build;
  if (!plan || !profile.edits.length || profile.edits.some(protectedPath) ||
      !plan.checks.length || plan.checks.length > 16 || plan.scanner !== candidateScannerRevision() ||
      new Set(plan.checks.map(c => c.name)).size !== plan.checks.length) return false;
  const setup = verificationSetup(repository, profile.commit);
  if (digest(setup) !== plan.setup) return false;
  const { checks } = JSON.parse(setup);
  return !!checks && Object.getPrototypeOf(checks) === Object.prototype &&
    Object.keys(checks).length === plan.checks.length && plan.checks.every(({ name, path }) => {
      const command = verificationCommand(profile, name);
      return /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) && name !== SECRET_SCAN_CHECK &&
        Object.hasOwn(checks, name) && checks[name] === "node --test " + path &&
        !!command && sandboxAvailable(command);
    });
}

export function permittedChange(changes: Record<string, string>, edits: string[]) {
  return Object.keys(changes).length > 0 && Object.entries(changes).every(([path, content]) =>
    edits.includes(path) && !protectedPath(path) && !rules.allow.some(r => r.test(content)));
}

// Reuse the original observation exchange for #138. Recording facts remain
// recordings. A local success never decides a publication or release gate.
function evidence(a: Authority, report: Verification): EngineeringHost {
  const { observation } = report.results[0];
  const { change, check: { execution } } = observation;
  return {
    load: () => a.cfg, actor: a.actor, visible: () => false, decide: () => undefined,
    current: () => ({ change, execution, policy: a.origin.policy, actor: a.origin.actor,
      builder: "engineering-worker", checks: report.results.map(r => r.observation.check),
      effect: fingerprint([a.worker, change, execution]) }),
    original: check => report.results.find(r => r.name === check.control)?.observation ?? "missing",
  };
}

export function verified(a: Authority, report: Verification) {
  const facts = engineeringFacts(evidence(a, report))?.facts;
  const expected = [SECRET_SCAN_CHECK, ...a.profile.build!.checks.map(c => c.name)];
  return report.ok && facts?.length === expected.length && expected.every((name, i) =>
    facts[i].control === name && facts[i].result === "success" &&
    facts[i].reference === fingerprint(report.results[i].observation) && report.results[i].exit === 0);
}

export async function verifyFrozen(a: Authority, execution: Execution, tree: Tree,
    candidate: { tree: string; commit?: string }, current: () => boolean) {
  const plan = a.profile.build!, sha = candidate.commit ?? candidate.tree;
  const input = fingerprint(tree.snapshot()), results: Row[] = [];
  const valid = () => current() && input === fingerprint(tree.snapshot()) && candidateScannerRevision() === plan.scanner;
  function observe(name: string, cmd: string, source: string, startedAt: number, result: Result, output?: string) {
    const at = Date.now(), exit = result === "success" ? 0 : result === "failure" ? 1 : null;
    const change = { origin: a.origin, candidate };
    const check = { control: name, producer, source, revision: sha, execution, attempt: execution.attempt,
      kind: name === SECRET_SCAN_CHECK ? "secret-scan" as const : "test" as const,
      run: fingerprint([execution, candidate, name, source]) };
    const observation: Observation = {
      format: "factory-engineering-observation/v1", change, check, startedAt, observedAt: at,
      expiresAt: at + 3600000, result, raw: result,
      original: fingerprint([check, a.worker, a.origin.actor, plan.setup, input, cmd, exit, output, result]),
    };
    results.push({ name, cmd, exit, output, observation });
  }
  const start = Date.now(), scan = scanCandidate(tree.root, valid);
  const scanned = scan.revision === plan.scanner && scan.status === "passed";
  observe(SECRET_SCAN_CHECK, "gitleaks dir", scan.revision, start,
    scanned ? "success" : scan.status === "failed" ? "failure" : "missing");
  for (const [index, { name }] of plan.checks.entries()) {
    const command = verificationCommand(a.profile, name)!;
    const started = Date.now();
    const receipt = scanned && valid() ? await dispatchTool(a, execution, tree, { tool: "test" },
      index, valid, { name, revision: sha }) : undefined;
    const result = !scanned ? "skipped" : !receipt?.report || receipt.input !== input || receipt.output !== input ?
      "missing" : receipt.reply.status === "passed" ? "success" : "failure";
    observe(name, command.argv.join(" "), fingerprint(command), started, result, receipt?.report);
  }
  const report: Verification = { sha, ok: results.every(r => r.exit === 0), results, at: Date.now() };
  if (!valid() || importEngineeringEvidence(evidence(a, report)) !== "recorded") return;
  return report;
}
