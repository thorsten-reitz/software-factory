import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectHistory } from "../runner/action-history.ts";
import { evidenceItem } from "../runner/engineering-evidence.ts";
import { prFixture } from "../runner/pr-evidence-fixture.ts";
import { importPrCI } from "../runner/pr-source.ts";
import { createHandler } from "./main.ts";
import type { QueueSources } from "./workspace-queue.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

test("#250 My Work resolves the current shared PR on list and direct access without writing evidence", async t => {
  const f = prFixture(t);
  f.local();
  f.result("success");
  assert.equal(importPrCI(f.source), "recorded");
  const { repo, number, sourceId, head } = f.pr;
  const { issue, project } = f.context.change.origin;
  const work: WorkFact = { type: "issue", number: issue.number, sourceId: issue.sourceId,
    stage: "accepting", title: "Road network", assignment: [], since: null };
  const pull: WorkFact = { type: "pr", number, sourceId, sourceRevision: head,
    factoryIssue: issue.number, title: "Road network implementation", assignment: [], since: null };
  const sources: QueueSources = {
    read: async (_, r) => r === repo ? [work, pull] : [], historical: async () => null,
    prEvidence: (r, n) => r === repo && number === n ? f.source : undefined,
  };
  const serve = createHandler(() => f.cfg, undefined, undefined, sources);
  async function get(login: string, ref?: string, status = 200) {
    const url = "https://factory.example.org/workspace/work" + (ref ? "?ref=" + ref : "");
    const res = await serve(new Request(url, { headers: { "x-forwarded-user": login } }));
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return res.json();
  }
  const log = () => inspectHistory(f.cfg, evidenceItem(f.context.change)).rows;
  const before = log();
  const { items } = await get("owner");
  assert.equal(items.length, 1);
  const [row] = items;
  assert.equal(row.type, "pr");
  assert.deepEqual(row.projects, [project]);
  assert.equal(row.evidence.tested, true);
  assert.equal(row.evidence.prUrl, row.url);
  const [{ ref }] = row.contexts;
  const detail = async () => (await get("auditor", ref)).selection.item;
  f.originals.set("approval", "withdrawn");
  const observed = await detail();
  assert.equal(observed.evidence.head, head);
  assert.equal(observed.evidence.tested, true);
  assert.equal(observed.evidence.review, true);
  assert.equal(observed.evidence.gates.release, false);
  assert.deepEqual(observed.actions, []);
  assert.deepEqual(await get("partial", ref, 404), { error: "not-found" });
  f.controls.denied.add("ci");
  const limited = await detail();
  assert.equal(limited.evidence.restricted, true);
  assert.doesNotMatch(JSON.stringify(limited), /actions\/runs|github-actions|hiddenCount|PRIVATE_/);
  work.hold = true;
  assert.equal((await get("owner")).items[0].reason, "hold");
  work.hold = false;
  work.run = { startedAt: null };
  assert.equal((await get("owner")).items[0].type, "issue");
  delete work.run;
  pull.sourceRevision = "e".repeat(40);
  assert.equal((await detail()).evidence, undefined);
  pull.sourceRevision = head;
  work.sourceId = "replaced-issue";
  assert.equal((await detail()).evidence, undefined);
  work.sourceId = issue.sourceId;
  f.controls.access = false;
  assert.equal((await detail()).evidence, undefined);
  pull.sourceId = "replaced-pr";
  assert.deepEqual(await get("owner", ref, 404), { error: "not-found" });
  assert.deepEqual(log(), before);
});
