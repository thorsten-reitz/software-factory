import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { EngineeringHost, Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { engineeringFixture } from "./engineering-fixture.ts";
import { publicationObservation } from "./publication-observation.ts";
import { publicationStore, type PublicationRecord } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

// Emulate the private #246 and #248 journals. The evidence and witness
// stores are real. No worker, repository, scanner or CI provider is started.
export type BuildSetup = (fixture:ReturnType<typeof engineeringFixture>) => void;
export function checkBuildFixture(t: TestContext, importOriginals = true, testInstallation = false, recording = false,
    setup?: BuildSetup) {
  const f = engineeringFixture(t);
  const { cfg, first, now } = f;
  const { origin, pr } = first.context.change;
  if (recording) origin.route = "recording";
  if (testInstallation) {
    Object.assign(cfg.agentExecution, { deployment: "test" });
    origin.installation.deployment = "test";
  }
  setup?.(f);
  const tree = first.context.change.candidate!.tree!, head = pr!.head;
  const execution = first.context.checks[0].execution;
  const candidate = { tree, commit: head }, change = { origin, candidate };
  const originals = ["secret-scan", "roads", "dependencies", "security"].map((control, i): Observation => {
    const source = fingerprint(["reviewed", control]);
    const check = { control, producer: "engineering-verifier", source, revision: head, execution,
      attempt: execution.attempt, kind: i ? "test" as const : "secret-scan" as const,
      run: fingerprint([execution, candidate, control, source]) };
    return { format: "factory-engineering-observation/v1", change, check, result: "success", raw: "success",
      startedAt: now() - 250, observedAt: now(), expiresAt: now() + 3600000, original: fingerprint([check, "PRIVATE_LOG"]) };
  });
  const host: EngineeringHost = { ...first.host,
    current: () => ({ ...first.context, change, execution, checks: originals.map(o => o.check) }),
    original: c => originals.find(o => o.check.control === c.control) ?? "missing" };
  const frozen = { tree, parent: pr!.base, checked: fingerprint("brief"), execution };
  const value = { frozen, commit: head, bound: { ok: true, sha: head,
    results: originals.map(observation => ({ observation, output: "PRIVATE_LOG" })) } };
  const journal = sessionStore(cfg, fingerprint(["engineering-candidate/v1", origin, execution]));
  assert.ok(journal.append(0, value, now()));
  const { merge, ...pull } = pr!;
  const target = { issue: origin.issue, base: pull.base, baseRef: "main", headRef: "factory/43",
    identity: "builder", audience: "public", rules: fingerprint("reviewed") };
  const publication: PublicationRecord = {
    ...frozen, head, target, origin: fingerprint(origin), binding: fingerprint("binding"),
    assessor: "assessor", recipient: fingerprint(target),
    pull: { ...pull, baseRef: target.baseRef, headRef: target.headRef,
      open: true, title: "Road checks", body: "PRIVATE_BODY", author: target.identity },
    rows: (["commit", "push", "create"] as const).map(kind => {
      const payload = fingerprint([kind, "payload"]);
      return { kind, key: fingerprint([kind, execution]), payload, observed: { reference: fingerprint(kind), at: now() },
        intent: { at: now(), payload, actor: origin.actor, scope: fingerprint("scope"),
          policy: origin.policy, evidence: fingerprint("proof") } };
    }),
  };
  publication.reference = fingerprint([publication.binding, fingerprint(value), publication.rows, publication.pull]);
  assert.ok(publicationStore(cfg, execution).append(0, publication, now()));
  const proof = publicationObservation({ cfg, origin, actor: origin.actor }, publication, publication.rows[2])!;
  if (importOriginals) {
    assert.equal(importEngineeringEvidence(host), "recorded");
    assert.equal(importEngineeringEvidence(proof.host), "recorded");
  }
  return { ...f, origin, originals, publication, buildHost: host, proof };
}
