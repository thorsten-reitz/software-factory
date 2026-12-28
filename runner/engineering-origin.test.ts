import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { specificationPin } from "../admin/workspace-handover.ts";
import { appendReceipt, inspectHistory, pruneHistory } from "./action-history.ts";
import { engineeringOrigin, validOrigin } from "./engineering-origin.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b } from "./security-adoption-fixture.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { handoverFixture } from "./supervised-handover-fixture.ts";
import { confirmHandover, previewHandover } from "./supervised-handover.ts";

async function recorded(t: TestContext) {
  const f = handoverFixture(t);
  const { cfg, host, producer, plan: { ref } } = f;
  const read = () => engineeringOrigin(cfg, ref, producer);
  assert.equal(read(), undefined);
  const preview = previewHandover(host);
  assert.equal(await confirmHandover(host, preview.confirmation!), "confirmed");
  const history = () => inspectHistory(cfg, fingerprint(policyWorkItem(ref.repo, "specification", ref.work))).rows;
  return { ...f, preview, read, ref, history };
}

test("#243 read the witnessed #242 issue and exact specification without redispatch or promoting the recording", async t => {
  const { cfg, ref, producer, received, preview, read, history, issue } = await recorded(t);
  const original = history();
  producer.observe = producer.existing = () => { throw Error("reader must stay offline"); };
  const origin = read()!;
  assert.ok(validOrigin(origin));
  assert.deepEqual(origin, {
    installation: { deployment: "staging", target: "off-east" }, route: "recording",
    policy: preview.policyRevision, actor: fingerprint("owner"), project: a, generation: ref.generation, projects: [a, b],
    handover: preview.confirmation!.request, receipt: fingerprint(original.find(r => r.kind === "observed")),
    specification: { pin: specificationPin(ref), commit: ref.commit, path: ref.path, work: ref.work }, issue,
  });
  assert.doesNotMatch(JSON.stringify(origin), /PRIVATE|disjoint|recorder-1|owner|access-1/);
  assert.deepEqual(engineeringOrigin({ ...cfg }, { ...ref, title: "Renamed" }, producer), origin);
  assert.deepEqual(history(), original);
  assert.equal(received.length, 1);
  for (const change of [{ route: "live" }, { projects: [b] }, { projects: [a, a] }, { policy: "bad" },
    { installation: { ...origin.installation, token: "PRIVATE" } }, { issue: { ...issue, type: "pr" } },
    { specification: { ...origin.specification, path: "features/../spec.md" } }, { private: "brief" }])
    assert.equal(validOrigin({ ...origin, ...change }), false);
});

test("#243 an installation, specification or linked project change cannot reuse the recorded origin", async t => {
  const { cfg, producer, read, ref, draft, publish } = await recorded(t);
  for (const change of [{ revision: "other" }, { audience: "internal" }, { repoId: "different" }])
    assert.equal(engineeringOrigin(cfg, ref, { ...producer, ...change }), undefined);
  const other = { ...cfg, agentExecution: { ...cfg.agentExecution, target: "off-west" } };
  assert.equal(engineeringOrigin(other, ref, { ...producer, target: "off-west" }), undefined);
  for (const change of [{ path: "features/other/spec.md" }, { commit: "f".repeat(40) },
    { repo: "other/road" }, { work: ref.work + 1 }, { project: b }])
    assert.equal(engineeringOrigin(cfg, { ...ref, ...change }, producer), undefined);

  const saved = structuredClone(draft);
  draft.projects.find(p => p.id === b)!.repositories = [];
  publish();
  assert.equal(read(), undefined);
  draft.projects = draft.projects.filter(p => p.id !== a);
  draft.memberships = draft.memberships.filter(m => m.project !== a);
  publish();
  Object.assign(draft, saved);
  publish();
  assert.equal(read(), undefined);
});

test("#243 conflicting receipts or lost proof withhold origin even when the reservation survives", async t => {
  const { cfg, history, read } = await recorded(t);
  assert.ok(read());
  const { sequence, ...proof } = history().find(r => r.kind === "observed")!;
  assert.ok(appendReceipt(cfg, { ...proof, policy: "c".repeat(64) }));
  assert.equal(read(), undefined);

  const other = await recorded(t);
  assert.ok(other.read());
  other.cfg.actionHistoryDays = 1;
  assert.ok(pruneHistory(other.cfg, Date.now() + 86400001) > 0);
  assert.equal(other.read(), undefined);
});
