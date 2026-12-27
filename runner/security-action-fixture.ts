// Test and loopback demo only. The recording receiver never contacts a provider.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import type { PolicyLoad } from "../admin/workspace-security.ts";
import { ScopeError } from "../admin/workspace-scope-error.ts";
import { adoption } from "./security-adoption.ts";
import { adoptionFixture, a, b, ra } from "./security-adoption-fixture.ts";
import { guide, scenarios, sourceFixture } from "./security-source-fixture.ts";
import { actionService, type ActionHost, type ActionFacts, type ActionRecord } from "./security-actions.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { localPolicy } from "./security-local.ts";
import { registerSession } from "./agent-limits.ts";

const demoModels = ["example-model", "review-model", "other-model"];
const provider = "example-assistant", destination = "example-review-space", audience = "engine-team";
const sourceRevision = "2026-12-10T15:00:00.000Z";
const workItem = policyWorkItem(ra, "issue", 42);
export const sampleKey = (model: string, scenario: string) => scenario === "guide" ? model : model + ":" + scenario;

export async function actionFixture(t?: TestContext) {
  const inventory = { models: demoModels.map(m => provider + "/" + m), destinations: [destination], tools: [] };
  const f = adoptionFixture(t, { experiments: true, allowedModels: inventory.models.slice(0, 2) });
  const cfg = { ...f.cfg, allowedUsers: ["owner", "partial", "auditor", "contributor"] };
  const load = () => cfg;
  await f.stage({ projects: [b] });
  const pin = await f.stage({ automatic: true });
  if (adoption(load, { now: f.now }).apply().activated !== 2) throw Error("Experiment baseline unavailable");
  const inputs = {
    sourceRevision, payloadDigest: digest(guide), provider, model: demoModels[0], destination, audience,
  };
  const documents = sourceFixture();
  const facts: ActionFacts = {
    record: {
      request: "request-1", attempt: "attempt-1", session: "session-42", correlation: "roads-42",
      initiator: { user: "owner" }, service: "recording-assistant", project: a, repo: ra, issue: 42,
      binding: f.revision, sourceRevision, operation: "model", payload: Buffer.from(guide),
      provider, model: demoModels[0], destination, audience,
    },
    root: documents.samples.get("guide")!.root, phase: "build",
    resourceAccess: true, workflow: true, inventory, limits: [], expiresAt: f.now() + 3600000,
    target: { audience, routine: true, publication: false },
    // Pre-existing, scoped disclosure evidence for exactly one request. This is
    // never minted on a selection change, dispatch, or owner login.
    evidence: [{
      project: a, projectRevision: pin.commit, bindingRevision: f.revision, repo: ra, workItem, inputs,
      kind: "manual-review", measure: { id: "TOM-TRANSFER", revision: 1 }, source: "example:disclosure-decisions",
      at: f.now(), reviewer: "author", result: "passed",
    }],
  };
  registerSession(cfg, { session: facts.record.session, repo: ra, issue: 42, owner: "owner" });
  const received: ActionRecord[] = [];
  const host: ActionHost = {
    load, now: f.now,
    lookup(key) {
      const [model, scenario = "guide", extra] = key.split(":");
      const sample = documents.samples.get(scenario);
      if (!demoModels.includes(model) || !sample || extra !== undefined) throw new ScopeError("not-found");
      const result = structuredClone(facts);
      result.record.model = model;
      if (scenario !== "guide") {
        result.record.payload = sample.payload;
        result.root = sample.root;
        if (scenario === "export") {
          result.record.operation = "export";
          delete result.record.provider;
          delete result.record.model;
        }
      }
      return result;
    },
    lineage: () => ({
      lookup: ref => documents.registry.get(ref.id),
      current: row => documents.live.get(row.id),
    }),
    visible: (_reader, ref) => documents.live.get(ref.id)?.access === true,
    async receive(record) { received.push(record); return "observed"; },
  };
  const service = actionService(host);
  const policy: PolicyLoad = (scope, action, preview, selection) => {
    const data = localPolicy(load(), { now: host.now })(scope, action, preview);
    if (scope.workItem !== workItem || action !== "send" || preview) return data;
    const scenario = selection?.scenario ?? "guide";
    const sample = documents.samples.get(scenario);
    if (!sample) throw new ScopeError("not-found");
    const chosen = {
      sourceRevision, payloadDigest: digest(sample.payload), destination, audience,
      ...(scenario !== "export" && { provider, model: selection?.model ?? demoModels[0] }),
    };
    return { ...data, inputs: chosen, evidence: facts.evidence };
  };
  policy.inspectAction = (scope, { model = demoModels[0], scenario = "guide" }, reader, revision) => {
    if (scope.repo !== ra || (scope.workItem && scope.workItem !== workItem)) return;
    if (revision !== undefined && revision !== sourceRevision) throw new ScopeError("stale");
    if (!demoModels.includes(model) || !scenarios.includes(scenario)) throw new ScopeError("not-found");
    const labels = new Map(["owner", "recording-assistant", provider, ...demoModels, destination].map(s => [s, s]));
    labels.set("road-guide", "OFF #42");
    labels.set("write-note", "OFF note");
    const alternatives = demoModels.map(m => sampleKey(m, scenario));
    const view = service.project(sampleKey(model, scenario), alternatives, labels, reader,
      { repo: scope.repo, workItem, revision: scope.revision });
    if (!view) throw new ScopeError("not-found");
    return { ...view, demoModels, scenario };
  };
  const handle = createHandler(load, undefined, async () => [], {
    read: async (_, repo) => repo !== ra ? [] : [{
      type: "issue", number: 42, title: "Check the OFF road network", stage: "question",
      assignment: ["owner"], since: sourceRevision, sourceId: "issue-42", sourceRevision,
    }],
    historical: async () => null, clarification: async () => null,
  }, policy, { now: host.now });
  return { ...f, cfg, facts, host, service, received, handle, pin, documents };
}
