import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { buildChecks, publicationChecks } from "./check-build.ts";
import { checkBuildFixture } from "./check-build-fixture.ts";
import { engineeringFacts, evidenceItem, importEngineeringEvidence } from "./engineering-evidence.ts";

test("#281 read exactly the witnessed verifier originals including dependency and security tests", t => {
  const f = checkBuildFixture(t, false);
  const { cfg, origin, publication } = f;
  const read = () => buildChecks(cfg, origin, publication);
  const published = () => publicationChecks(cfg, origin, publication);
  assert.equal(read(), undefined, "a matching publication alone cannot vouch for its checks");
  assert.equal(importEngineeringEvidence(f.buildHost), "recorded");
  assert.deepEqual(read(), f.originals);
  assert.equal(published(), undefined);
  assert.equal(importEngineeringEvidence(f.proof.host), "recorded");
  const history = () => inspectHistory(f.cfg, evidenceItem({ origin: f.origin })).rows;
  const before = history();
  assert.deepEqual(published(), [f.proof.original, ...f.originals]);
  assert.doesNotMatch(JSON.stringify(published()), /PRIVATE_/);
  assert.deepEqual(history(), before);
  t.mock.method(Date, "now", () => f.originals[0].expiresAt);
  assert.deepEqual(read(), f.originals, "reading must not extend the original validity");
  assert.ok(engineeringFacts(f.buildHost)?.facts.every(fact => fact.result === "stale" && fact.observedAt));
});

test("#281 never reuse a different subject, assignment or contradictory terminal report", t => {
  const f = checkBuildFixture(t), { cfg, origin, publication } = f;
  const read = () => publicationChecks(cfg, origin, publication);
  assert.ok(read());
  assert.equal(buildChecks(cfg, f.second.context.change.origin, publication), undefined);
  assert.equal(buildChecks(cfg, { ...origin, route: "recording" }, publication), undefined);
  for (const change of [{ head: "e".repeat(40) }, { tree: "f".repeat(40) },
    { execution: { ...publication.execution, attempt: "different" } },
    { pull: { ...publication.pull!, sourceId: "another-pr" } }])
    assert.equal(buildChecks(cfg, origin, { ...publication, ...change }), undefined);
  assert.equal(buildChecks({ ...cfg, repos: [] }, origin, publication), undefined);
  const test = f.originals[1];
  test.result = "failure";
  test.raw = "failure";
  assert.equal(importEngineeringEvidence(f.buildHost), "conflict");
  assert.equal(read(), undefined);
});
