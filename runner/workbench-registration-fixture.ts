// CI only. Loopback registrations cannot be replayed against the public API.
import { installedAnthropic, loopbackKey } from "./anthropic-model.ts";
import { fingerprint } from "./security-action-storage.ts";
import { measurementProof, type Deployment, type MeasurementReport, type Qualification } from "./workbench-registration.ts";

export function loopbackRegistration(port: number, overrides: Partial<Deployment> = {}) {
  const deployment: Deployment = {
    deploymentId: "haiku-55", deployment: "staging", target: "off-east",
    provider: "anthropic", protocol: "messages", runtime: "direct", audience: "engine-team",
    account: "pilot", accountLabel: "Pilot account", members: ["owner", "author"],
    credentialRef: "workbench-api-key", credentialVersion: "v1",
    model: "claude-haiku-5-5", settings: { maxOutputTokens: 2048, thinking: "disabled", effort: "low" },
    ...overrides,
  };
  const candidate = installedAnthropic(deployment, loopbackKey, port)!.registration.revision;
  const measurement = (action: string) => ({ receipt: fingerprint(["synthetic", candidate, action]), input: 51, output: 12 });
  const report: MeasurementReport = { suite: "workbench-live/v1", candidate, testedAt: 1,
    ask: measurement("ask"), edit: measurement("edit") };
  const qualification: Qualification = { ...report, reviewer: "operator", expiresAt: 8640000000000000,
    proof: measurementProof(report, loopbackKey) };
  return { ...deployment, qualification };
}

// A local Messages receiver. Cite only handles present in the actual request.
export function syntheticMessages(body: Buffer, options?: { missingUsage?: boolean; cache?: boolean }) {
  const { model, messages, output_config } = JSON.parse(body.toString());
  const { content } = messages.at(-1);
  const { passages } = JSON.parse(typeof content === "string" ? content : content[0].content);
  const edit = !!output_config?.format?.schema.properties.hunks;
  const answer = { text: "Local matches do not establish graph connectivity.",
    citations: passages.map((p: { key: string }) => p.key),
    ...(edit ? { hunks: [
      { start: 0, end: 16, before: "Match endpoints.", after: "Match endpoints within one metre." },
      { start: 17, end: 36, before: "Check connectivity.", after: "Require a connected network." },
    ] } : { question: "Measure components or require a connected network?" }) };
  const tool = !passages.length;
  const content_block = tool ? { type: "tool_use", id: "toolu_local", name: "read", input: {} } : { type: "text", text: "" };
  const delta = tool ? { type: "input_json_delta", partial_json: JSON.stringify({ resource: "coverage" }) } :
    { type: "text_delta", text: JSON.stringify(answer) };
  const frame = (type: string, fields = {}) => "data: " + JSON.stringify({ type, ...fields }) + "\n\n";
  const usage = options?.cache ? { input_tokens: 40, cache_read_input_tokens: 8, cache_creation_input_tokens: 3 } :
    { input_tokens: 51 };
  return frame("message_start", { message: { model, role: "assistant", content: [], usage } }) +
    frame("content_block_start", { index: 0, content_block }) + frame("content_block_delta", { index: 0, delta }) +
    frame("content_block_stop", { index: 0 }) +
    frame("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" },
      ...(!options?.missingUsage && { usage: { output_tokens: 12 } }) }) + frame("message_stop");
}
