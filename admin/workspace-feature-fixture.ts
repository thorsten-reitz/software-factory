// Isolated OFF fixture. All sources, releases and receivers are synthetic.
import type { TestContext } from "node:test";
import type { NotebookReader } from "../runner/context-notebook.ts";
import { watchScope } from "../runner/context-watch-access.ts";
import { watchedPassage } from "../runner/context-watch-passage.ts";
import { watchStore } from "../runner/context-watch-store.ts";
import { featureHandoverFixture } from "../runner/feature-handover-fixture.ts";
import { recordingRepository } from "../runner/feature-repository-fixture.ts";
import { emptyFeature, type FeatureForm } from "../runner/feature-specification.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { a as project, repo } from "../runner/security-adoption-fixture.ts";
import { policyWorkItem } from "../runner/security-work-item.ts";
import type { SourcePin } from "../runner/workbench-source-policy.ts";
import { sourceFixture } from "../runner/workbench-sources-fixture.ts";
import { adminSecret, createHandler } from "./main.ts";
import { reloadFeature, verifyFeatureReview } from "./workspace-feature-api.ts";
import type { QueueSources } from "./workspace-queue.ts";

export const roadForm: FeatureForm = {
  ...emptyFeature("PROJ-1"), title: "Road connectivity",
  story: "As a consultant I want to measure road connectivity so I can check coverage.",
  scope: "Report the number of connected components.", exclusions: "Automatic repairs.",
  criteria: "Given two separate loops, when checked, then report two components.\n" +
    "Given one bridge between the loops, when checked, then report one component.",
  edges: "Given no links, when checked, then report zero components.",
  security: "Read only permitted road data.", inputs: "Road links", outputs: "Component count",
  decisions: "Report a count because isolated networks may be intentional.",
};

export async function featureFixture(t?: TestContext) {
  const example = sourceFixture(t), { f, host, reviewed, grants, live, bodies } = example;
  const { cfg, revision } = f, secret = adminSecret(cfg), h = featureHandoverFixture(cfg);
  const actor = "owner", repoId = "OFF-SHARED";
  cfg.featureRepositories = { [repo]: {
    app: { appId: 801, installationId: 802, slug: "feature-review", keyRef: "feature-key" },
    repoId, proposers: [actor],
  } };
  const recorded = recordingRepository({ repo, repoId, head: "a".repeat(40), branch: "main",
    language: "en", index: "", specs: {}, issues: [], label: cfg.label });

  const id = "guide", source = "synthetic/context", path = "guide.md", commit = "c".repeat(40);
  const text = "# Road checks\nCheck whether the link endpoint matches a node.";
  cfg.contextSources = { guide: {
    organisation: "example", offering: "off", repo: source, repoId: 7001,
    branches: ["main"], maintainers: [actor], readers: [actor], proposers: [],
    app: { appId: 120, installationId: 121, slug: "context-reader", keyRef: "demo" },
  } };
  const instance = "fixture", target = { branch: "main", root: "" }, at = f.now();
  const binding = watchScope(cfg, id, actor)!.binding(target, instance);
  const state = { sourceId: id, instance, version: 1, binding, target, commit, health: "current" as const,
    attemptedAt: at, history: [], paused: false, removed: false };
  watchStore(cfg,id).settle(undefined, undefined, state, { id: instance, actor, action: "add", revision, binding,
    at, status: "applied", digest: fingerprint(state) });
  let enabled = true;
  const reader: NotebookReader = {
    async permission() { return enabled ? "read" : "denied"; },
    async list() { return { paths: [path], partial: false }; },
    async document(_, _target, sha, file) { return sha === commit && file === path ? text : undefined; },
    async observe() { return { status: "ok", commit }; },
  };
  const original = (await watchedPassage(cfg, reader, secret, actor, { id, binding, commit, path }))!;
  const resource: SourcePin = { ...original.source!, kind: "file", id, mode: "100644", project, generation: revision,
    handling: f.handling, uses: ["read", "cite", "handover", "search", "model"] };
  grants.set(source, fingerprint([id, source]));
  host.watchEvidence = () => [{
    kind: "manual-review", result: "passed", source: "access-review", measure: { id: "FOSS-ACCESS", revision: 1 },
    bindingRevision: revision, repo: source, project, projectRevision: "FOSS:1", reviewer: actor, at,
    workItem: policyWorkItem(source, "file", resource.sourceId), inputs: { resource: source, grantRevision: grants.get(source)! },
  }];
  reviewed.resources.push(resource);
  live.set(id, structuredClone(resource));
  bodies.set(id, text);
  host.release = binding => ({ binding, handling: f.handling, expiresAt: f.session.expiresAt });

  const queue: QueueSources = { ...h.queues, notebook: () => host, features: {
    repository: recorded.adapter, handover: h.service,
    evaluator: () => ({criteria}) => ({
      findings: [], dependencies: [], scenarios: criteria.map((c,i) => ({
        id: "S-" + (i+1), criterion: c.id, given: "Road links", when: "Run check", then: "Report component count",
      })),
    }),
  } };
  const options = { queue, watches: reader };
  async function tick() {
    await recorded.tick(cfg,secret,(cfg,key,target,input,snapshot) =>
      verifyFeatureReview(cfg,key,target,input,snapshot,options));
    await h.service.tick(job => reloadFeature(cfg,secret,options,job));
  }
  const handler = createHandler(() => cfg, undefined, async () => [], queue, undefined, undefined, reader);
  return { ...example, cfg, handler, reader, h, recorded, tick, queue, secret, project,
    references: [original.reference], revoke: () => { enabled = false; } };
}
