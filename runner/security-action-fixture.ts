// Test and loopback demo only. The recording receiver never contacts a provider.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import type { PolicyLoad } from "../admin/workspace-security.ts";
import { ScopeError } from "../admin/workspace-scope-error.ts";
import { adoption } from "./security-adoption.ts";
import { adoptionFixture, a, b, ra } from "./security-adoption-fixture.ts";
import { actionService, type ActionHost, type ActionFacts, type ActionRecord } from "./security-actions.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { localPolicy } from "./security-local.ts";

const demoModels = ["example-model", "review-model", "other-model"];
const provider = "example-assistant", destination = "example-review-space", audience = "engine-team";
const sourceRevision = "2026-12-10T15:00:00.000Z";
const workItem = policyWorkItem(ra, "issue", 42);
const guide = "OFF road-network guide. Check connectivity at the end of each road segment.";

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
  const facts: ActionFacts = {
    record: {
      request: "request-1", attempt: "attempt-1", session: "session-42", correlation: "roads-42",
      initiator: { user: "owner" }, service: "recording-assistant", project: a, repo: ra, issue: 42,
      binding: f.revision, sourceRevision, operation: "model", payload: Buffer.from(guide),
      provider, model: demoModels[0], destination, audience,
    },
    sources: {
      refs: [{ id: "road-guide", revision: "1", fingerprint: digest(guide) }], categories: ["internal"],
      obligations: ["team-only"], audiences: [audience], destinations: [destination], status: "allow", reasons: [],
    },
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
  const received: ActionRecord[] = [];
  const host: ActionHost = {
    load, now: f.now,
    lookup(key) {
      if (!demoModels.includes(key)) throw new ScopeError("not-found");
      const result = structuredClone(facts);
      result.record.model = key;
      return result;
    },
    async receive(record) { received.push(record); return "observed"; },
  };
  const service = actionService(host);
  const policy: PolicyLoad = (scope, action, preview) => {
    const data = localPolicy(load(), { now: host.now })(scope, action, preview);
    if (scope.workItem !== workItem || action !== "send" || preview) return data;
    return { ...data, inputs, evidence: facts.evidence };
  };
  policy.inspectAction = (scope, { model = demoModels[0] }, _reader, revision) => {
    if (scope.repo !== ra || (scope.workItem && scope.workItem !== workItem)) return;
    if (revision !== undefined && revision !== sourceRevision) throw new ScopeError("stale");
    if (!demoModels.includes(model)) throw new ScopeError("not-found");
    const labels = new Map(["owner", "recording-assistant", provider, ...demoModels, destination].map(s => [s, s]));
    labels.set("road-guide", "OFF #42");
    return { ...service.project(model, demoModels, labels), demoModels };
  };
  const handle = createHandler(load, undefined, async () => [], {
    read: async (_, repo) => repo !== ra ? [] : [{
      type: "issue", number: 42, title: "Check the OFF road network", stage: "question",
      assignment: ["owner"], since: sourceRevision, sourceId: "issue-42", sourceRevision,
    }],
    historical: async () => null, clarification: async () => null,
  }, policy, { now: host.now });
  return { ...f, cfg, facts, host, service, received, handle, pin };
}
