// Test and loopback only. Run the existing protected executor against the
// signed OFF fixture. All three operations end at the recording receiver.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import type { ReviewProvider } from "./action-reviews.ts";
import { agentRoutes } from "./agent-routes.ts";
import { executionFixture } from "./execution-fixture.ts";
import type { EffectClaim } from "./execution-effects.ts";
import { loadRun, runKey } from "./execution-scope.ts";
import { a, ra } from "./security-adoption-fixture.ts";
import { localPolicy } from "./security-local.ts";
import { guide } from "./security-source-fixture.ts";
import type { workbenchExecution } from "./workbench-execution.ts";

export async function recordingPlan(t?: TestContext) {
  const f = await executionFixture(t, false);
  const { host, facts, spec, documents } = f;
  const { issue, sourceRevision } = facts.record;
  host.now = t ? f.now : Date.now;
  const source = {
    repo: ra, repoId: "repo-off-engine", type: "issue" as const, number: issue, sourceId: "issue-42",
    title: "Check the OFF road network", sourceRevision, terminal: false,
  };
  const target = {
    generation: f.revision, repoId: source.repoId, sourceId: source.sourceId, file: "guides/road-network.md", preview: guide,
    current: () => !source.terminal && source.repo === ra && source.type === "issue" && source.number === issue &&
      source.sourceRevision === sourceRevision &&
      source.repoId === target.repoId && source.sourceId === target.sourceId,
  };
  spec.head = sourceRevision;
  spec.steps = [
    { key: "inspect-guide", route: "source", step: "inspect" },
    { key: "read-current-issue", route: "read-issue", step: "tool" },
    { key: "prepare-suggestion", route: "model", step: "propose" },
  ];
  host.work = key => {
    if (key !== f.key) throw Error("Unregistered work");
    return spec;
  };
  const args = JSON.stringify({ number: issue });
  const argument = documents.attach("issue-argument", args, documents.live.get("road-guide")!.handling);
  const records = spec.steps.map(({ key, route }) => {
    const step = structuredClone(facts), r = step.record;
    r.request = key;
    r.operation = agentRoutes[route];
    step.inventory.tools = ["read-issue"];
    step.limits = [{ operations: ["source-read", "tool-read", "model"], tools: ["read-issue"],
      models: ["example-assistant/example-model"], destinations: ["example-review-space"], audiences: ["engine-team"] }];
    if (route !== "model") {
      delete r.model;
      delete r.provider;
      delete r.destination;
      delete r.audience;
      delete step.target;
      step.evidence = [{ ...step.evidence[0], source: "example:access-reviews",
        measure: { id: "TOM-ACCESS-REVIEW", revision: 1 }, inputs: { resource: ra, grantRevision: r.binding } }];
    }
    if (route === "read-issue") {
      r.tool = route;
      r.args = Buffer.from(args);
      step.argumentRoot = argument;
    }
    return step;
  });
  host.lookup = key => {
    const record = records.find(s => s.record.request === key);
    if (!record) throw Error("Unregistered recording");
    return structuredClone(record);
  };
  const expiresAt = f.now() + 15 * 60_000;
  host.review = {
    rule: r => ({
      revision: "off-workbench-v1", expiresAt, exclusions: ["transcript", "credentials"],
      ...(r.operation === "tool-read" && { require: "exact" as const, disclosures: [{ id: "TOM-TRANSFER", revision: 1 }] }),
    }),
    inspect: (reader, r) => reader === "author" && r.repo === ra && r.project === a && r.issue === issue,
  };
  const claims: EffectClaim[] = [];
  host.recorded = async claim => { claims.push(claim); };
  return { ...f, source, target, records, claims };
}

type Recording = Awaited<ReturnType<typeof recordingPlan>>;
type Broker = ReturnType<typeof workbenchExecution>;

// Simulate a second owner in the isolated walkthrough only. Use the same
// exact review desk as My Work. No decision is created by reading a plan.
export function reviewTool(f: Recording, runner: Recording["runner"], choice: "approve" | "refuse" = "approve") {
  if (!loadRun(f.cfg, runKey(f.key))) return false;
  const desk = runner.reviews(f.key);
  const row = desk?.provider.list("author", ra).find(d => d.status === "pending" && d.kind === "exact");
  if (!desk || !row) return false;
  const detail = desk.provider.detail("author", ra, 42, row.id);
  if (!detail?.reference || detail.principal !== "owner" || detail.service !== "recording-assistant" ||
      detail.project !== a || detail.tool !== "read-issue" || detail.operation !== "tool-read" ||
      detail.parameters !== JSON.stringify({ number: 42 }) || detail.payload !== guide) return false;
  if (!desk.provider.submit("author", ra, 42, row.id, detail.reference, choice)) return false;
  desk.process();
  return true;
}

export function workbenchHandler(f: Recording, broker?: Broker,
    continuation?: import("./workbench-continuation.ts").ContinuationCatalogue) {
  const { source, cfg, host } = f;
  const desk = () => broker && loadRun(cfg, runKey(f.key)) ? broker.runner.reviews(f.key)?.provider : undefined;
  const reviews: ReviewProvider = {
    list: (...args) => desk()?.list(...args) ?? [],
    detail: (...args) => desk()?.detail(...args),
    submit: (...args) => desk()?.submit(...args) ?? false,
  };
  return createHandler(host.load, undefined, async () => [], {
    workbench: broker?.catalogue, continuation, ...(broker && { reviews }),
    read: async (_, repo) => repo !== ra ? [] : [{
      ...source, stage: "review", assignment: ["owner"], since: source.sourceRevision,
    }],
    contributions: async (_, repo, numbers) => ({
      sources: repo === ra && (!numbers || numbers.includes(source.number)) ? [source] : [], incomplete: false,
    }),
    historical: async () => null, clarification: async () => null,
  }, localPolicy(cfg, { now: host.now }), { now: host.now });
}
