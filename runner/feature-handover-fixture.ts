// Disposable test-project authority. Only the fixture mints synthetic
// evidence or a recording receiver. It never reaches a live installation.
import { randomUUID } from "node:crypto";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { specificationPin, type SpecificationRef } from "../admin/workspace-handover.ts";
import type { QueueSources } from "../admin/workspace-queue.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { inspectHistory } from "./action-history.ts";
import type { Config } from "./config.ts";
import { featureHandover, type FeatureHandoverHost } from "./feature-handover.ts";
import { a, ra, repo } from "./security-adoption-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef, type ProvenanceRecord } from "./security-provenance.ts";
import { issueScope, policyWorkItem } from "./security-work-item.ts";
import type { Registration } from "./supervised-activation.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import type { HandoverHost } from "./supervised-handover.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";

type Recorder = NonNullable<HandoverHost["producer"]>;
type Publication = Parameters<Recorder["create"]>[1];
type Observation = ReturnType<Recorder["observe"]>[number];

export function featureHandoverFixture(cfg: Config) {
  const { map, revision } = activeWorkspace(cfg);
  const generations = projectGenerations(cfg, revision);
  const deployment = "test", target = "off-east", grantRevision = "test-review", audience = "public";
  cfg.agentExecution = { deployment, target, mandates: [] };
  cfg.securityProfiles = { mode: "foss" };
  cfg.policySources = {};
  cfg.allowedUsers = ["owner"];
  const delivery = deliveryStore(cfg.dataDir, a, generations.get(a)!).save("owner", revision, {
    requestId: randomUUID(), base: 0, reopen: false, kind: "outcome", target: "PRIVATE_TARGET",
    owner: "owner", name: "Road network checks", criteria: [{ id: randomUUID(), text: "Count components", human: true }],
  }, () => {}).delivery;
  const controls = { lost: false, clarification: false, approval: true, source: true,
    history: true, destination: true, legacy: false, available: true };
  const archive = new Map<string, SpecificationRef>();
  const records = new Map<string, ProvenanceRecord>();
  const events: Observation[] = [], received: Publication[] = [];
  const visible: { source: Observation["issue"]; title: string; sourceRevision: string }[] = [];
  const registrations = new Map<string, Registration>(), receivers = new Map<string, Recorder>();
  const load = () => cfg, registry = (name: string) => registrations.get(name);
  const now = Date.now();
  for (const [name, repoId] of [[repo, "OFF-SHARED"], [ra, "OFF-ENGINE"]]) {
    const existing = () => visible.filter(i => i.source.repo === name);
    const producer: Recorder = {
      kind: "recording", revision: "recorder-1", target, deployment, repoId, audience,
      existing: () => [8, 42, ...existing().map(i => i.source.number)],
      async create(request, publication) {
        received.push(structuredClone(publication));
        const number = existing().length + 43;
        const issue = { repo: name, repoId, type: "issue" as const, number, sourceId: repoId + "-" + number };
        visible.push({ source: { ...issue }, title: publication.title, sourceRevision: new Date().toISOString() });
        events.push({ request, payload: fingerprint(publication), issue });
        if (controls.lost) { controls.lost = false; throw Error("Recording reply interrupted"); }
      },
      observe: request => structuredClone(events.filter(e => e.request === request && e.issue.repo === name)),
    };
    const projects = issueScope(map, revision, name, 1).projects.map(p => ({ id: p.id, generation: generations.get(p.id)! }))
      .sort((p, q) => p.id.localeCompare(q.id));
    registrations.set(name, {
      repo: name, repoId, deployment, target, projects,
      capabilities: { handover: producer.revision, worker: "worker-1", checkout: "checkout-1", verification: "verify-1",
        reports: "reports-1", publication: "publication-1", acceptance: "accept-1", ci: "ci-1" },
      credentials: { repoId, target, grantRevision, version: "acl-1", expiresAt: now + 86400000 },
      images: imageFixture(),
    });
    receivers.set(name, producer);
    const operator = { load, actor: "operator", registry };
    if (confirmSupervision(operator, previewSupervision(operator, name, "enabled")?.confirmation) !== "confirmed")
      throw Error("Fixture activation refused");
  }
  const host: FeatureHandoverHost = {
    load, registry,
    plan(input) {
      const { actor, project, generation, repo, repoId, work, commit, path, defaultBranch, title, body } = input;
      const registration = registry(repo);
      if (!registration || registration.repoId !== repoId || actor !== "owner") return;
      const projects = registration.projects.map(p => p.id);
      const identity = fingerprint([project, generation, repo, repoId, work, path]);
      const base = { authority: "off-test", scope: { repo, issue: work, projects }, revision: commit,
        handling: { categories: ["synthetic" as const], obligations: [], audiences: ["workspace", audience],
          destinations: ["delivery", "github-issues"] } };
      const source = sourceRecord({ ...base, id: "spec-" + identity, content: input.spec });
      const ref: SpecificationRef = { format: "factory-spec/v1", project, generation, repo, repoId, work, commit,
        path, title, source: sourceRef(source) };
      const message = { title, body, labels: [cfg.label] };
      const output = derivativeRecord({ ...base, id: "issue-" + identity, kind: "summary",
        inputs: [ref.source], content: canonicalJSON(message) });
      for (const record of [source, output]) records.set(sourceRef(record).recordDigest, record);
      archive.set(specificationPin(ref), ref);
      const inputs = { operation: "handover", destination: "github-issues", audience, sourceRevision: commit,
        payloadDigest: fingerprint(message), resource: repo, grantRevision };
      return { ref, defaultBranch, head: commit, contentDigest: source.fingerprint,
        mode: controls.legacy ? "legacy" : "supervised", pending: [], delivery: input.delivery,
        audience, grantRevision, title, body, outgoing: sourceRef(output),
        evidence: !controls.approval ? [] : projects.flatMap(project => [
          ["FOSS-DISCLOSURE", "disclosure-review"], ["FOSS-ACCESS", "access-review"],
        ].map(([id, source]) => ({ measure: { id, revision: 1 }, project, projectRevision: "FOSS:1",
          bindingRevision: revision, workItem: policyWorkItem(repo, "specification", work), repo, inputs,
          source, reviewer: "author", at: now, kind: "manual-review" as const, result: "passed" as const }))),
      };
    },
    sources: {
      list: (scope, pins) => [...archive.values()].filter(ref => ref.repo === scope.repo &&
        ref.project === scope.project && ref.generation === scope.generation &&
        (!pins || pins.includes(specificationPin(ref)))),
      provenance: () => ({
        lookup: key => records.get(key.recordDigest),
        current: r => ({ ...r, access: controls.source }),
      }),
      history: (_, item) => controls.history ? inspectHistory(cfg, item) : undefined,
    },
    archive: pin => archive.get(pin),
    receiver: ref => controls.available ? receivers.get(ref.repo) : undefined,
    issue(_, issue) {
      const item = visible.find(i => i.source.repo === issue.repo && i.source.number === issue.number);
      if (item && controls.destination) return { source: item.source, clarification: controls.clarification };
    },
  };
  const service = featureHandover(host);
  const queues: QueueSources = {
    handovers: service.handovers,
    contributions: async (_, name, numbers) => ({
      sources: controls.destination ? visible.filter(i => i.source.repo === name && (!numbers || numbers.includes(i.source.number)))
        .map(i => ({ ...i.source, title: i.title, sourceRevision: i.sourceRevision })) : [], incomplete: !controls.destination,
    }),
    read: async (_, name) => !controls.destination ? [] : visible.filter(i => i.source.repo === name)
      .map(i => ({ ...i.source, title: i.title, sourceRevision: i.sourceRevision, since: i.sourceRevision,
        stage: controls.clarification ? "question" : "new", handed: true, assignment: [] })),
    historical: async () => null,
    destinations: {}, // The pilot may read the question, never post a live answer.
    clarification: async (_, name, number) => {
      const item = visible.find(i => i.source.repo === name && i.source.number === number);
      if (!item || !controls.destination || !controls.clarification) return null;
      return { sourceId: item.source.sourceId, sourceRevision: item.sourceRevision, updatedAt: item.sourceRevision,
        text: "How many components should be reported for two loops joined by one bridge?",
        comment: "https://github.com/" + name + "/issues/" + number + "#issuecomment-1" };
    },
  };
  return { service, host, delivery, queues, events, received, controls, registrations };
}
