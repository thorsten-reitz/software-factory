import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { contributionRequest } from "../admin/workspace-contribution-api.ts";
import { contributionStore } from "../admin/workspace-contribution-store.ts";
import { workLinks } from "../admin/workspace-links.ts";
import { collectWork, projectWork } from "../admin/workspace-queue.ts";
import { featureHandover, type FeatureInput } from "./feature-handover.ts";
import { featureHandoverFixture } from "./feature-handover-fixture.ts";
import { handoverHeld, handoverSpecHeld } from "./handover-store.ts";
import { a, adoptionFixture, ra, repo } from "./security-adoption-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";

function sample(t: TestContext) {
  const { cfg: base, revision } = adoptionFixture(t);
  const cfg = { ...base }, secret = randomUUID();
  const f = featureHandoverFixture(cfg);
  const path = "features/PROJ-3-roads/spec.md";
  const input: FeatureInput = {
    actor: "owner", project: a, generation: revision, repo, repoId: "OFF-SHARED", work: 3,
    draft: randomUUID(), version: 1, commit: "c".repeat(40), defaultBranch: "main", path,
    delivery: f.delivery.id, deliveryRevision: 1, validation: fingerprint(["pre-check", path]),
    origin: fingerprint("PRIVATE_DECISION"), spec: "Count the connected components. SPEC_SENTINEL",
    title: "PROJ-3: Road connectivity", body: "Spec: " + path + "\n\nCheck road components.",
  };
  const view = async () => {
    const url = new URL("https://factory.example.org/workspace/contributions");
    url.search = new URLSearchParams({ revision, project: a, delivery: f.delivery.id }).toString();
    const response = await contributionRequest(() => ({ cfg, member: workspacePrincipal(cfg, input.actor)! }),
      new Request(url), url.searchParams, () => secret, f.queues);
    assert.equal(response.status, 200);
    return response.body as any;
  };
  async function queue() {
    const member = workspacePrincipal(cfg, input.actor)!;
    return projectWork(member, r => r.answer, await collectWork(cfg, member, f.queues), workLinks(() => secret).linksFor);
  }
  return { ...f, cfg, input, view, queue };
}

test("#137 exact review, delivery association and typed observation survive a lost reply and a second worker", async t => {
  const { cfg, input, service, host, controls, received, view, queue, queues } = sample(t);
  const preview = service.preview(input);
  assert.equal(preview.route, "supervised");
  assert.equal(preview.producer, "recording");
  assert.ok(preview.policyRevision && preview.scope && preview.confirmation);
  assert.deepEqual(preview.approvals.map(r => r.verified), [true, true]);
  assert.equal(service.status(input).state, "none");
  assert.equal(service.request(input, ""), false);
  assert.equal(received.length, 0);

  controls.lost = true;
  assert.equal(service.request(input, preview.confirmation), true);
  assert.equal(service.request(input, preview.confirmation), true);
  assert.equal(service.status(input).state, "requested");
  assert.equal(received.length, 0);
  const producer = host.receiver({ repo } as any)!;
  const create = producer.create;
  producer.create = async (request, publication) => {
    assert.equal(handoverHeld(cfg, repo, 43), true);
    assert.equal(handoverHeld(cfg, repo, 42), false);
    await create(request, publication);
  };
  await service.tick(async () => input);
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], { title: input.title, body: input.body, labels: [cfg.label] });
  assert.equal(service.status(input).state, "pending");
  assert.equal((await view()).items.length, 0);
  assert.equal(handoverSpecHeld(cfg, repo, input.path), true);
  assert.equal(handoverHeld(cfg, repo, 44), true);

  // Re-open the worker on the same witnessed directory. Recovery never
  // reloads or relies on a potentially changed current default branch.
  const restarted = featureHandover(host);
  await Promise.all([service, restarted].map(worker => worker.tick(async () => assert.fail())));
  assert.equal(restarted.status(input).state, "confirmed");
  assert.equal(restarted.status(input).issue?.number, 43);
  assert.equal(restarted.status(input).next, "runner");
  assert.equal(handoverHeld(cfg, repo, 43), true);
  assert.equal(handoverHeld(cfg, repo, 44), false);
  assert.equal(restarted.request(input, preview.confirmation), true);
  assert.equal(restarted.preview(input).confirmation, undefined);
  await restarted.tick(async () => assert.fail());
  assert.equal(received.length, 1);
  const links = await view();
  assert.equal(links.count, 1);
  assert.equal(links.items[0].number, 43);
  assert.equal(links.items[0].via.length, 1);
  assert.equal(links.items[0].via[0].sourceRevision, input.commit);
  assert.equal(links.items[0].direct, false);
  const [work] = (await queue()).items;
  assert.equal(work.number, 43);
  assert.equal(work.reason, "queued");
  controls.clarification = true;
  const [question] = (await queue()).items;
  assert.equal(question.key, work.key);
  assert.equal(question.reason, "question");
  const prompt = await queues.clarification!(cfg, repo, 43);
  assert.equal(prompt?.sourceId, restarted.status(input).issue?.sourceId);
  assert.match(prompt!.text, /bridge/);
  assert.equal(service.status(input).next, "clarification");
  assert.equal(service.status(input).issue?.number, 43);
  for (const key of ["history", "destination", "source"] as const) {
    controls[key] = false;
    assert.equal(service.status(input).issue, undefined);
    assert.equal((await view()).items.length, 0);
    controls[key] = true;
  }
  const root = join(cfg.dataDir, "workbench-sessions");
  for (const dir of readdirSync(root)) for (const file of readdirSync(join(root, dir))) {
    const bytes = readFileSync(join(root, dir, file), "utf8");
    assert.doesNotMatch(bytes, /PRIVATE|SPEC_SENTINEL|Check road components|Road connectivity|spec\.md/);
  }
});

test("#137 one delivery, two repositories, identical issue numbers, no duplicate link per offering", async t => {
  const { cfg, input, service, received, view } = sample(t);
  const second = { ...input, draft: randomUUID(), repo: ra, repoId: "OFF-ENGINE" };
  for (const item of [input, second]) assert.equal(service.request(item, service.preview(item).confirmation!), true);
  const reload = async (job: Pick<FeatureInput,"repo">) => job.repo === repo ? input : second;
  await Promise.all([service.tick(reload), service.tick(reload)]);
  await service.tick(reload);
  assert.equal(received.length, 2);
  assert.equal(service.status(input).issue?.number, 43);
  assert.equal(service.status(second).issue?.number, 43);
  const links = await view();
  assert.equal(links.count, 2);
  assert.deepEqual(links.items.map((i: any) => i.repo).sort(), [ra, repo]);
  const store = contributionStore(cfg.dataDir, input.project, input.generation, "spec");
  const edges = store.index();
  assert.equal(edges.length, 2);
  const edge = edges.find(e => e.source.repo === repo)!;
  store.save(input.actor, input.generation, edge.delivery, { ...edge.source, sourceRevision: input.commit }, {
    action: "unlink", requestId: randomUUID(), planRevision: 1, sourceRevision: input.commit, base: 1,
  }, () => 1);
  await service.tick(async () => assert.fail());
  assert.equal((await view()).count, 1);
  assert.equal(received.length, 2);
});

test("#137 identity, approval, validation, grant and delivery changes stop both confirmation and pickup", async t => {
  const { cfg, input, service, controls, received } = sample(t);
  const approval = service.preview(input).confirmation!;
  for (const change of [
    { project: "off-portal" }, { actor: "partial" }, { actor: "auditor" }, { actor: "operator" },
    { draft: randomUUID() }, { version: 2 }, { validation: fingerprint("changed") }, { deliveryRevision: 2 },
    { origin: fingerprint("private replacement") }, { commit: "d".repeat(40) }, { defaultBranch: "review" },
    { spec: "changed" }, { body: "Spec: " + input.path + "\nPrivate notes" },
  ]) assert.equal(service.request({ ...input, ...change }, approval), false);
  controls.approval = false;
  assert.equal(service.preview(input).reason, "approval");
  assert.equal(service.request(input, approval), false);
  controls.approval = true;
  controls.available = false;
  assert.equal(service.preview(input).route, "held");
  assert.equal(service.request(input, approval), false);
  controls.available = true;
  controls.source = false;
  assert.equal(service.request(input, approval), false);
  controls.source = true;
  assert.equal(service.request(input, approval), true);
  await service.tick(async () => ({ ...input, commit: "d".repeat(40) }));
  assert.equal(service.status(input).state, "stale");
  assert.equal(service.request(input, approval), false);
  const fresh = service.preview(input).confirmation!;
  assert.notEqual(fresh, approval);
  assert.equal(service.request(input, fresh), true);
  cfg.allowedUsers = [];
  await service.tick(async () => input);
  assert.equal(received.length, 0);
  assert.equal(handoverSpecHeld(cfg, repo, input.path), false);
});

test("#137 without a delivery, verify the exact path and independent destination before showing the issue", async t => {
  const { service, input, host, received, view } = sample(t);
  const standalone = { ...input, delivery: undefined, deliveryRevision: undefined, origin: undefined };
  assert.equal(service.preview({ ...standalone, body: "Spec: features/PROJ-4-other/spec.md" }).reason, "source");
  const approval = service.preview(standalone).confirmation!;
  assert.equal(service.request(standalone, approval), true);
  await service.tick(async () => standalone);
  assert.equal(service.status(standalone).issue?.number, 43);
  assert.equal((await view()).count, 0);
  const original = host.issue;
  host.issue = (_, source) => ({ source: { ...source, sourceId: "replacement" }, clarification: true });
  assert.deepEqual(service.status(standalone), { state: "held", next: "operator" });
  host.issue = original;
  assert.equal(service.status(standalone).issue?.number, 43);
  assert.equal(received.length, 1);
});

test("#137 an independent Legacy route has no confirmation and cannot replace an unavailable supervised route", t => {
  const { cfg, input, service, controls, received } = sample(t);
  cfg.agentExecution!.deployment = "staging";
  controls.legacy = true;
  const independent = service.preview(input);
  assert.equal(independent.route, "legacy");
  assert.equal(independent.reason, "independent");
  assert.equal(independent.confirmation, undefined);
  controls.legacy = false;
  assert.equal(service.preview(input).route, "held");
  assert.equal(service.preview(input).confirmation, undefined);
  assert.equal(received.length, 0);
});
