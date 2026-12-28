// Shared offline #137 producer and #195 reader for the OFF rehearsal.
// No browser, transport, model, job or publication credentials.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { specifications, type HandoverProvider, type SpecificationRef } from "../admin/workspace-handover.ts";
import { inspectHistory } from "./action-history.ts";
import { a, b, adoptionFixture, repo } from "./security-adoption-fixture.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { fingerprint } from "./security-action-storage.ts";
import { derivativeRecord, sourceRecord, sourceRef } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { handoverRecords, type HandoverHost } from "./supervised-handover.ts";
import type { Registration } from "./supervised-activation.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";

export function handoverFixture(t: TestContext, head = "a".repeat(40), grantRevision = "access-1",
    content = "Report disconnected road components.", activate = true) {
  const f = adoptionFixture(t);
  const cfg = { ...f.cfg, allowedUsers: ["owner"], policySources: {}, securityProfiles: { mode: "foss" as const },
    agentExecution: { deployment: "staging" as const, target: "off-east", mandates: [] } };
  const project = a, projects = [a, b], generation = f.revision, repoId = "OFF-SHARED", work = 55;
  const scope = { login: "owner", project, projects, repo, generation };
  const delivery = deliveryStore(cfg.dataDir, project, generation).save(scope.login, generation, {
    requestId: randomUUID(), base: 0, reopen: false, kind: "outcome", target: "PRIVATE_TARGET",
    owner: scope.login, name: "PRIVATE_DELIVERY", criteria: [{ id: randomUUID(), text: "Check roads", human: true }],
  }, () => {}).delivery;
  const audience = "public";
  const base = { authority: "off-source", scope: { repo, issue: work, projects }, revision: head,
    handling: { categories: ["synthetic" as const], obligations: [], audiences: ["workspace", audience],
      destinations: ["delivery", "github-issues"] } };
  const spec = sourceRecord({ ...base, id: "spec", content });
  const ref: SpecificationRef = { format: "factory-spec/v1", project, generation, repo, repoId, work,
    source: sourceRef(spec), commit: head, path: "features/PROJ-55-roads/spec.md", title: "Roads" };
  const publication = { title: "Check road components", body: "Spec: " + ref.path, labels: [cfg.label] };
  const example = sourceRecord({ ...base, id: "example", content: "Two disjoint road loops." });
  const root = derivativeRecord({ ...base, id: "handover", kind: "summary", inputs: [sourceRef(spec), sourceRef(example)],
    content: canonicalJSON(publication) });
  const payload = fingerprint(publication);
  const issue = { repo, repoId, type: "issue" as const, number: 43, sourceId: "ISSUE-43" };
  const inputs = { operation: "handover", destination: "github-issues", audience, sourceRevision: head,
    payloadDigest: payload, resource: repo, grantRevision };
  const plan: NonNullable<ReturnType<HandoverHost["resolve"]>> = {
    ref, defaultBranch: "main", head, contentDigest: spec.fingerprint, mode: "supervised", pending: [],
    delivery: delivery.id, audience, grantRevision, title: publication.title, body: publication.body, outgoing: sourceRef(root),
    evidence: projects.flatMap(project => [
      ["FOSS-DISCLOSURE", "disclosure-review"], ["FOSS-ACCESS", "access-review"],
    ].map(([id, source]) => ({ measure: { id, revision: 1 }, project, projectRevision: "FOSS:1",
      bindingRevision: generation, workItem: policyWorkItem(repo, "specification", work), repo, inputs: { ...inputs },
      source, reviewer: "author", at: f.now(), kind: "manual-review" as const, result: "passed" as const }))),
  };
  const access = { source: true, history: true };
  const provider: HandoverProvider = {
    list: () => [ref],
    provenance: () => ({
      lookup: key => [spec, example, root].find(r => r.id === key.id),
      current: r => ({ ...r, access: r.id !== "example" || access.source }),
    }),
    records: () => handoverRecords(cfg, ref),
    history: (_, item) => access.history ? inspectHistory(cfg, item) : undefined,
  };
  const events: { request: string; payload: string; issue: typeof issue }[] = [];
  const received: (typeof publication)[] = [];
  const producer: NonNullable<HandoverHost["producer"]> = {
    kind: "recording", revision: "recorder-1", target: "off-east", deployment: "staging", repoId, audience,
    existing: () => [8, 42],
    async create(request, message) {
      received.push(message);
      events.push({ request, payload: fingerprint(message), issue: { ...issue } });
    },
    observe: () => structuredClone(events),
  };
  const registration: Registration = {
    repo, repoId, deployment: producer.deployment, target: producer.target,
    projects: projects.map(id => ({ id, generation })),
    capabilities: { handover: producer.revision, worker: "worker-1", checkout: "checkout-1", verification: "verify-1",
      reports: "reports-1", publication: "publication-1", acceptance: "accept-1", ci: "ci-1" },
    credentials: { repoId, target: producer.target, grantRevision, version: "acl-1", expiresAt: Date.now() + 86400000 },
    images: imageFixture(),
  };
  const registry = (r: string) => r === repo ? registration : undefined;
  const operator = { load: () => cfg, actor: "operator", registry };
  if (activate && confirmSupervision(operator, previewSupervision(operator, repo, "enabled")?.confirmation) !== "confirmed")
    throw Error("Fixture activation refused");
  const host: HandoverHost = { load: () => cfg, actor: scope.login, producer, resolve: () => plan, sources: provider, registry };
  const links = () => specifications(provider, scope);
  return { ...f, cfg, host, producer, plan, access, example, delivery, publication, issue, received, events, links,
    registration, operator };
}
