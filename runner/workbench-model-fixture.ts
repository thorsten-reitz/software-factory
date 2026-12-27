// Isolated, synthetic OFF issue. The protocol tests always use loopback.
// Only the separate staging command supplies a live adapter.
import type { TestContext } from "node:test";
import { loopbackKey, loopbackModel, type AnthropicSettings } from "./anthropic-model.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import type { ModelHost, ModelInput, ModelLimits, modelAdapter } from "./workbench-model.ts";
import { workbenchSources } from "./workbench-sources.ts";
import { sourceFixture } from "./workbench-sources-fixture.ts";

export const fixtureModel = "claude-haiku-4-5-20251001", fixtureKey = loopbackKey;
export function pilotSettings(target: string, credentialDigest: string): AnthropicSettings {
  return {
    enabled: true, deployment: "staging", target, provider: "anthropic", model: fixtureModel,
    endpoint: "https://api.anthropic.com/v1/messages", credentialRef: "SF_WORKBENCH_ANTHROPIC_KEY", credentialDigest,
    destination: "anthropic-messages", audience: "engine-team", operations: ["model"], tools: ["read", "search"],
    limits: { maxRequestBytes: 8192, maxResponseBytes: 65536, maxOutputTokens: 256, timeoutMs: 30000 },
  };
}

export function syntheticModelCall(adapter: ReturnType<typeof modelAdapter>, t?: TestContext) {
  const catalogue = adapter.catalogue();
  if (!catalogue || catalogue.deployment !== "staging") throw Error("Staging provider unavailable");
  const { deployment, target, provider, model, revision } = catalogue;
  const { destination, audience } = catalogue.routes.model!;
  const example = sourceFixture(t, false, destination);
  const { f, host, reviewed, input } = example;
  const { cfg, session, item, first } = f;
  cfg.agentExecution = { deployment, target, mandates: [] };
  cfg.workbenchAssistant = { enabled: true, deployment, target, provider,
    projects: [{ id: item.project, generation: item.generation, members: [session.actor] }] };
  const identity = { deployment, installation: target, provider, model, destination, audience,
    catalogueDigest: fingerprint(catalogue) };
  Object.assign(session, identity, { registration: revision, operations: ["model", "source-read"] });
  Object.assign(reviewed, identity);
  host.target.catalogue = adapter.catalogue;
  example.authorise();
  const sources = workbenchSources(host);
  const passage = sources.retrieve("ends");
  const proposal = passage && sources.propose(input, [passage.key]);
  const prompt = proposal && sources.modelInput(proposal);
  if (!proposal || !prompt) throw Error("Synthetic prompt unavailable");
  session.sources = prompt.sources;
  f.decide(item.project);
  const turn: ModelInput = { proposal, history: [], tools: ["read", "search"] };
  const body = adapter.prepare(sources, turn);
  if (!body) throw Error("Synthetic envelope unavailable");
  const { payload, root } = body;
  Object.assign(first.record, { payload, provider, model, destination, audience });
  first.inventory = { models: [provider + "/" + model], destinations: [destination], tools: [] };
  first.root = root;
  // This isolated fixture releases only its fixed synthetic document and
  // instruction. Do not copy its synthetic reviewer into a real host.
  f.screen(first);
  const runtime: ModelHost = { ...f.host, sources, input: () => turn,
    visible: (reader, ref) => ["owner", "author"].includes(reader) && !!sources.lineage().lookup(ref) };
  if (!t) runtime.now = Date.now;
  const call = adapter.call(runtime, "first");
  return { example, f, turn, runtime, payload, call, adapter };
}

export function modelFixture(t: TestContext, port: number, limits: Partial<ModelLimits> = {}) {
  const settings = pilotSettings("off-east", digest(fixtureKey));
  Object.assign(settings.limits, limits);
  const adapter = loopbackModel(() => settings, port);
  return { ...syntheticModelCall(adapter, t), settings };
}
