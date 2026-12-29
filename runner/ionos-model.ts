// Host-only binding of the Ask codec to one IONOS Model Hub deployment.
// No discovery, SDK environment, alternate base URL or transport retries.
import { request as http } from "node:http";
import { request as https } from "node:https";
import { askChat } from "./openai-chat.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import type { ModelLimits, ModelProvider, ModelTool } from "./workbench-model.ts";

export const ionosEndpoint = "https://openai.inference.de-txl.ionos.com/v1/chat/completions";
export const ionosModel = "mistralai/Mistral-Small-24B-Instruct";
export const ionosLoopbackKey = "synthetic-ionos-loopback-only";
export type IonosProfile = {
  model: "mistral-small-24b"; target: string; deployment: "staging" | "production"; audience: string;
  settings: { maxOutputTokens: number };
};

const id = (s: string) => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(s);
export function validIonosKey(key: string, port?: number) {
  if (port !== undefined) return Number.isSafeInteger(port) && port > 0 && port <= 65535 && key === ionosLoopbackKey;
  return typeof key === "string" && /^(?!synthetic-|sk-|gh[pousr]_|github_pat_)[A-Za-z0-9._~+/-]{16,8192}={0,2}$/.test(key);
}

// A simulated endpoint cannot mint a live qualification by copying the
// catalogue, swapping a sender into the object or replaying a receipt.
const live = new WeakMap<ModelProvider, () => boolean>();
export function isLiveIonos(provider: ModelProvider): boolean {
  try { return live.get(provider)?.() === true; } catch { return false; }
}

function transport(url: string, key: string, codec: ReturnType<typeof askChat>, limits: ModelLimits): ModelProvider["send"] {
  return async (body, tools, signal) => {
    if (signal.aborted) return { error: "incomplete" };
    if (body.byteLength > limits.maxRequestBytes) return { error: "limit" };
    if (Buffer.from(body).includes(key)) return { error: "invalid" };
    let keys: Set<string>;
    try { keys = codec.inspect(body, tools); } catch { return { error: "invalid" }; }
    const stop = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]);
    return new Promise(resolve => {
      const request = url === ionosEndpoint ? https : http;
      const req = request(url, {
        method: "POST", signal: stop, agent: false, rejectUnauthorized: true,
        headers: { "content-type": "application/json", "content-length": body.byteLength,
          accept: "application/json", authorization: "Bearer " + key },
      }, async response => {
        try {
          if (response.statusCode !== 200) return resolve({ error: "provider" });
          // One complete JSON response. Never surface deltas, provider
          // errors, partial bodies or unverified text in the workspace.
          if (response.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json" ||
              response.headers["content-encoding"]) return resolve({ error: "invalid" });
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of response) {
            bytes += chunk.length;
            if (bytes > limits.maxResponseBytes) return resolve({ error: "limit" });
            chunks.push(chunk);
          }
          if (stop.aborted || !response.complete) return resolve({ error: "incomplete" });
          const decoded = codec.decode(Buffer.concat(chunks), tools, keys);
          resolve(JSON.stringify(decoded).includes(key) ? { error: "invalid" } : decoded);
        } catch { resolve({ error: "incomplete" }); }
        finally { response.destroy(); }
      });
      req.on("error", () => resolve({ error: "incomplete" }));
      req.end(body);
    });
  };
}

export function installedIonos(profile: IonosProfile, key: string, port?: number): ModelProvider | undefined {
  if (!profile || !validIonosKey(key, port) || !id(profile.target) || !id(profile.audience) ||
      profile.model !== "mistral-small-24b" || !["staging", "production"].includes(profile.deployment) ||
      port !== undefined && profile.deployment !== "staging" || !profile.settings ||
      Object.keys(profile.settings).length !== 1) return;
  const { deployment, target, audience, model, settings: { maxOutputTokens } } = profile;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 256 || maxOutputTokens > 4096) return;
  const url = port === undefined ? ionosEndpoint : "http://127.0.0.1:" + port + "/v1/chat/completions";
  const tools: ModelTool[] = ["read", "search"];
  const limits = { maxRequestBytes: 65536, maxResponseBytes: 65536, maxOutputTokens, timeoutMs: 30000 };
  const codec = askChat(ionosModel, maxOutputTokens, [...tools]);
  const destination = "ionos-chat";
  const revision = fingerprint(["ionos/ask/v1", profile, url, digest(key), limits, destination, codec.revision]);
  const send = transport(url, key, codec, { ...limits });
  const provider: ModelProvider = {
    registration: { version: 1, deployment, target, provider: "ionos", model, revision,
      routes: { model: { destination, audience }, source: { destination: "host", audience } } },
    limits, tools, encode: codec.encode, send,
  };
  if (port === undefined) {
    const identity = () => fingerprint([provider.registration, provider.limits, provider.tools]);
    const expected = identity();
    live.set(provider, () => provider.acquire === undefined && provider.send === send &&
      provider.encode === codec.encode && identity() === expected);
  }
  return provider;
}
