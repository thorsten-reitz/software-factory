// Synthetic OFF work item. No external credentials or transports.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { actionFixture } from "./security-action-fixture.ts";
import { recordingAgent } from "./agent-calls.ts";
import type { ActionHost } from "./security-actions.ts";
import type { ReviewRule } from "./action-reviews.ts";
import type { Config } from "./config.ts";
import { ra } from "./security-adoption-fixture.ts";

export async function reviewFixture(t?: TestContext) {
  const f = await actionFixture(t);
  const { facts, documents } = f;
  const cfg: Config = f.cfg;
  cfg.agentExecution = { deployment: "test", target: "off-east", mandates: [] };
  const key = "result";
  const payload = "OFF network check complete.\n";
  const handling = documents.live.get("road-guide")!.handling;
  facts.root = documents.attach("network-result", payload, handling);
  facts.record.initiator = { user: "contributor" };
  facts.record.payload = Buffer.from(payload);
  delete facts.record.provider;
  delete facts.record.model;
  facts.record.operation = "transfer";
  facts.target = { audience: "engine-team", visibility: "private", routine: true, publication: true };
  facts.evidence = [];
  const rule: ReviewRule = {
    revision: "off-disclosure-v1", exclusions: ["transcript", "credentials"],
    disclosures: [{ id: "TOM-TRANSFER", revision: 1 }], preparer: "author",
    expiresAt: f.now() + 15 * 60_000,
  };
  const host: ActionHost = {
    ...f.host, now: t ? f.now : Date.now, lookup: () => structuredClone(facts),
    review: { rule: () => rule, inspect: () => true },
  };
  const agent = recordingAgent(host, [{ key, route: "report" }]);
  if (!agent.ready) throw Error("Review preflight failed: " + agent.reason);
  const { provider, process } = agent.reviews;
  if ((await agent.dispatch(key)).status !== "review") throw Error("No review requested");
  const handle = createHandler(host.load, undefined, async () => [], {
    reviews: provider,
    read: async (_, repo) => repo !== ra ? [] : [{
      type: "issue", number: 42, title: "Check the OFF road network", stage: "running",
      assignment: ["contributor"], since: facts.record.sourceRevision, sourceId: "issue-42",
      sourceRevision: facts.record.sourceRevision,
    }],
    historical: async () => null, clarification: async () => null,
  }, undefined, { now: host.now });
  return { ...f, cfg, handle, host, rule, key, agent, provider, process };
}
