// Synthetic OFF vectors shared by the controls, timeline and review readers.
// The supervised subjects below model future runner output. They never
// upgrade the #242 recorder or create an issue, PR, job or deployment.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import type { Check, Context, Decision, EngineeringHost, GateInput, Observation, Result } from "./engineering-contract.ts";
import { a, b, ra, repo } from "./security-adoption-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";

const controls: [string, Check["kind"], string][] = [
  ["tests", "test", "verifier"], ["scan", "secret-scan", "scanner"], ["ci", "check", "actions"],
  ["acceptance", "acceptance", "assessor"], ["approval", "review", "reviewer"], ["publication", "effect", "publisher"],
];

export function engineeringFixture(t: TestContext) {
  const f = handoverFixture(t);
  const { deployment, target } = f.cfg.agentExecution;
  const { id, revision } = f.delivery;
  const actor = fingerprint("owner"), policy = fingerprint("OFF-controls-v1");
  const issuedAt = f.now(), expiresAt = issuedAt + 3600000;

  // A visible PR can invite reviewers before all the release evidence arrives.
  function decide({ operation, scope, policy, evidence, context, facts }: GateInput): Decision {
    const required = operation === "review" ? ["publication"] : operation === "publish" ? ["tests", "scan"] :
      operation === "tested" ? ["tests", "scan", "ci", "acceptance"] : controls.map(([name]) => name);
    const allow = context.change.origin.route === "supervised" &&
      required.every(name => facts.some(fact => fact.control === name && fact.result === "success"));
    return {
      format: "factory-engineering-decision/v1", operation, scope, policy, evidence, issuedAt, expiresAt,
      coverage: "enforced", outcome: allow ? "allow" : "hold",
      rules: controls.map(([control]) => required.includes(control) ? { control, required: true } :
        { control, excluded: "outside-transition", scope }),
      reasons: allow ? [] : ["evidence"], actions: allow ? [] : ["verify"],
    };
  }

  function subject(repository: string, repoId: string, projects: string[]) {
    // Even the commits and run identifiers match. Identity depends on the repository.
    const head = "b".repeat(40), merge = "c".repeat(40);
    const pin = fingerprint([repoId, f.plan.ref]);
    const context: Context = {
      change: {
        origin: {
          installation: { deployment, target }, route: "supervised", actor, policy,
          project: a, generation: f.revision, projects, handover: fingerprint(["request", pin]),
          receipt: fingerprint(["receipt", pin]),
          specification: { pin, commit: f.plan.head, path: f.plan.ref.path, work: f.plan.ref.work },
          issue: { repo: repository, repoId, type: "issue", number: 43, sourceId: repoId + "-issue-43" },
        },
        delivery: { id, revision }, candidate: { tree: "d".repeat(40), commit: head },
        pr: { repo: repository, repoId, type: "pr", number: 44, sourceId: repoId + "-pr-44",
          base: f.plan.head, head, merge },
        artefact: "sha256:" + fingerprint([repoId, head]),
      },
      execution: { phase: "accept", session: randomUUID(), attempt: "accept-1" },
      builder: "builder", policy, actor, effect: fingerprint([repoId, head, "reviewed-effect"]),
      checks: controls.map(([control, kind, producer]) => ({
        control, kind, producer, source: "source-" + control, run: "run-" + control, attempt: "0",
        execution: { phase: control === "acceptance" ? "accept" : "build", session: randomUUID(), attempt: "attempt-1" },
        revision: control === "ci" ? merge : head,
      })),
    };
    const originals = new Map<string, ReturnType<EngineeringHost["original"]>>();
    const hidden = new Set<string>();
    function rerun(control: string, result: Result): Observation {
      const check = context.checks.find(c => c.control === control)!;
      check.attempt = String(Number(check.attempt) + 1);
      const pr = context.change.pr!;
      check.revision = control === "ci" ? pr.merge! : pr.head;
      const raw = "PRIVATE_" + control + "_" + result;
      const row: Observation = {
        format: "factory-engineering-observation/v1", change: structuredClone(context.change), check: structuredClone(check),
        startedAt: issuedAt - 1000, observedAt: issuedAt, expiresAt, result, raw,
        original: fingerprint([repoId, check, raw]),
      };
      originals.set(control, row);
      return row;
    }
    for (const [control] of controls) rerun(control, repository === repo && control === "ci" ? "skipped" : "success");
    const host: EngineeringHost = {
      load: () => f.cfg, actor: "owner", current: () => structuredClone(context), decide,
      original: check => structuredClone(originals.get(check.control) ?? "missing"),
      visible: (_, reference) => !hidden.has(reference),
    };
    return { host, context, originals, hidden, rerun };
  }

  return { ...f, first: subject(repo, "OFF-SHARED", [a, b]), second: subject(ra, "OFF-ENGINE", [a]) };
}
