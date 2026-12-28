// Exercise the actual OFF producers and journals with local receivers only.
import assert from "node:assert/strict";
import type { ExpectedCI, ObservedCI } from "./engineering-ci.ts";
import type { Change, Execution } from "./engineering-contract.ts";
import type { PickupHost } from "./pickup-scope.ts";
import { prEvidenceHistory, readPrEvidence } from "./pr-evidence.ts";
import { recordingPrSource } from "./pr-recording.ts";
import { importPrCI, recordPrTransition } from "./pr-source.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef } from "./security-provenance.ts";
import { confirmHandover, previewHandover, type HandoverHost } from "./supervised-handover.ts";
import type { BeforeHandover } from "./supervised-pickup-fixture.ts";

export const canary = "PRIVATE_CUSTOMER_CANARY";

export const rehearseHandover: BeforeHandover = async (f, confirmation) => {
  // A real contributor to the exact outgoing bytes. The public summary
  // inherits its parent's restriction even when its own flags allow export.
  const { host, plan, producer, example } = f;
  const { authority, scope, revision, handling } = example;
  const parentContent = canary + "\nInternal road survey.";
  const customer = sourceRecord({ id: "customer", authority, scope, revision, content: parentContent,
    handling: { categories: ["customer"], audiences: ["workspace"], destinations: ["delivery"], obligations: [] } });
  const excerpt = derivativeRecord({ id: "quotation", authority, scope, revision, handling, kind: "excerpt",
    parentContent, content: canary, inputs: [sourceRef(customer)], selection: { start: 0, end: Buffer.byteLength(canary) } });
  const publication = { ...f.publication, body: plan.body + "\n" + canary };
  const summary = derivativeRecord({ id: "restricted", authority, scope, revision, handling, kind: "summary",
    inputs: [plan.ref.source, sourceRef(excerpt)], content: canonicalJSON(publication) });
  const blocked: HandoverHost = { ...host,
    resolve: () => ({ ...plan, body: publication.body, outgoing: sourceRef(summary) }),
    sources: { ...host.sources, provenance(member) {
      const original = host.sources.provenance(member);
      return { ...original, lookup: ref => [summary, excerpt, customer].find(row => row.id === ref.id) ?? original.lookup(ref) };
    } },
  };
  assert.equal(summary.fingerprint, fingerprint(publication));
  assert.equal(previewHandover(blocked).reason, "source");
  assert.equal(await confirmHandover(blocked, confirmation), "stale");
  assert.deepEqual(f.received, []);

  // The issue exists remotely, but its response is lost. The ordinary
  // confirmation in pickupFixture must reconcile this same reservation.
  const create = producer.create;
  producer.create = async (request, message) => {
    await create(request, message);
    throw Error("Lost handover reply");
  };
  assert.equal(await confirmHandover(host, confirmation), "pending");
  producer.create = create;
  assert.equal(previewHandover(host).reason, "pending");
  assert.equal(f.links()[0].issue, undefined);
  assert.deepEqual(f.received, [f.publication]);
};

// Pin both the requirement and the receiver to this observed head. A
// later read of another revision must never rebind the successful run.
export function recordRoadCI(pickup: PickupHost, pr: NonNullable<Change["pr"]>, execution: Execution) {
  const { repo, repoId, head } = pr;
  const identity = { producer: "github-actions", source: "app-1", run: "789", attempt: "1", revision: head };
  const expected: ExpectedCI = { name: "Roads", type: "run", id: 42,
    check: { ...identity, control: "ci", kind: "check", execution } };
  const now = Date.now();
  const result: ObservedCI = { ...identity, repo, repoId, name: expected.name, id: expected.id, type: expected.type,
    startedAt: now - 1000, expiresAt: now + 3600000, status: "in_progress",
    url: "https://github.com/" + repo + "/actions/runs/789/job/42" };
  const source = recordingPrSource(pickup, {
    inventory: () => ({ requirements: fingerprint(expected), ci: [expected], rows: [result] }),
    permitted: () => true, visible: () => true,
    // Even an over-permissive decision must never promote a recording.
    decide: ({ operation, scope, policy, evidence, facts }) => ({
      format: "factory-engineering-decision/v1", operation, scope, policy, evidence,
      issuedAt: now, expiresAt: result.expiresAt, coverage: "enforced", outcome: "allow",
      rules: facts.map(({ control }) => ({ control, required: true })), reasons: [], actions: [],
    }),
  });
  const target = { ...pr, pr: pr.number };
  const evidence = () => readPrEvidence(source, "contributor", target);
  const history = () => prEvidenceHistory(source, "contributor", target);
  assert.equal(importPrCI(source), "recorded");
  assert.equal(evidence()?.next, "ci");
  Object.assign(result, { status: "completed", conclusion: "success", completedAt: now });
  assert.equal(importPrCI(source), "recorded");
  const view = evidence()!;
  assert.equal(view.head, head);
  assert.deepEqual(view.checks.map(c => c.kind), ["effect", "secret-scan", "test", "acceptance", "check"]);
  assert.ok(view.checks.every(c => c.required && c.result === "success"));
  const ci = view.checks.at(-1)!;
  assert.equal(ci.revision, head);
  assert.equal(ci.raw, result.conclusion);
  assert.equal(ci.url, result.url);
  assert.equal(view.route, "recording");
  assert.equal(view.tested, false);
  assert.equal(view.review, false);
  assert.deepEqual(view.gates, { merge: false, release: false });
  for (const gate of ["tested", "merge", "release"] as const) assert.equal(recordPrTransition(source, gate), "held");
  assert.equal(readPrEvidence(source, "partial", target), undefined);
  assert.deepEqual(prEvidenceHistory(source, "partial", target), []);
  return { source, evidence, history };
}
