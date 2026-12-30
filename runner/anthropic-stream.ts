// Decode Messages SSE on the host. Text is provisional until the complete
// message has been validated. Never surface remote error bodies or JSON errors.
import type { ModelResult, ModelTool } from "./workbench-model.ts";
import { validQuery } from "./workbench-source-content.ts";

type Options = {
  model: string; maxResponseBytes: number; maxOutputTokens: number;
  tools: ModelTool[]; onText: (text: string) => void;
};
type Failure = { error: "refused" | "provider" | "invalid" | "limit" | "incomplete" };
const invalid = { error: "invalid" } as const;
const limit = { error: "limit" } as const;
const events = new Set(["message_start", "content_block_start", "content_block_delta", "content_block_stop",
  "message_delta", "message_stop", "ping", "error"]);
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const count = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

// One string field only. Reject ambiguous duplicate keys before JSON.parse
// could silently keep the last one. A proposal has no execution authority.
function proposal(name: ModelTool, raw: string): ModelResult["proposal"] {
  if (!/^\s*\{\s*"(?:query|resource)"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*$/.test(raw)) return;
  const args = JSON.parse(raw);
  if (name === "search" && validQuery(args.query)) return { name, query: args.query };
  if (name === "read" && typeof args.resource === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(args.resource))
    return { name, resource: args.resource };
}

function message(options: Options) {
  const result: ModelResult = { text: "" };
  let started = false, index = 0, ending = false, stop: string | undefined, done = false;
  let block: "text" | "tool_use" | undefined, tool: ModelTool | undefined, input = "";
  let uncached: number | undefined;

  // Usage in message_delta is cumulative, not an increment. Initial output
  // counts alone cannot tell us how many tokens the final message consumed.
  function usage(row: unknown, final: boolean) {
    if (row === undefined) return;
    if (!object(row)) return invalid;
    const { input_tokens: n, output_tokens: out, cache_creation_input_tokens: created, cache_read_input_tokens: read } = row;
    // Messages reports uncached input separately. Deltas may repeat or omit
    // any counter, so retain each observation and never add two snapshots.
    if (n !== undefined || created !== undefined || read !== undefined) {
      const counts: NonNullable<ModelResult["usage"]> = result.usage ?? {};
      if (n !== undefined) {
        if (!count(n) || n < (uncached ?? 0)) return invalid;
        uncached = n;
      }
      if (created !== undefined) {
        if (!count(created) || created < (counts.cacheWrite ?? 0)) return invalid;
        counts.cacheWrite = created;
      }
      if (read !== undefined) {
        if (!count(read) || read < (counts.cacheRead ?? 0)) return invalid;
        counts.cacheRead = read;
      }
      if (uncached !== undefined) {
        counts.input = uncached + (counts.cacheWrite ?? 0) + (counts.cacheRead ?? 0);
        if (!count(counts.input)) return invalid;
      }
      result.usage = counts;
    }
    if (out !== undefined) {
      if (!count(out) || out < (result.usage?.output ?? 0)) return invalid;
      if (out > options.maxOutputTokens) return limit;
      if (final) result.usage = { ...result.usage, output: out };
    }
  }

  function event(name: string, raw: string): Failure | undefined {
    const e: unknown = JSON.parse(raw);
    if (!object(e) || typeof e.type !== "string" || (name && name !== e.type)) return invalid;
    // The API may add event types at any time and asks clients to skip them. Known ones stay strictly checked.
    if (!events.has(e.type)) return;
    if (done) return invalid;
    if (e.type === "error") return { error: "provider" };
    if (e.type === "ping") return;
    if (!started) {
      const m = e.message;
      if (e.type !== "message_start" || !object(m) || m.model !== options.model || m.role !== "assistant" ||
          !Array.isArray(m.content) || m.content.length || m.stop_reason != null) return invalid;
      started = true;
      return usage(m.usage, false);
    }
    if (e.type === "message_delta") {
      if (!object(e.delta)) return invalid;
      const reason = e.delta.stop_reason;
      if (reason != null) {
        if (typeof reason !== "string" || !reason || (stop && reason !== stop)) return invalid;
        stop = reason;
      }
      ending = true;
      return usage(e.usage, true);
    }
    if (ending) {
      if (e.type !== "message_stop" || !stop) return invalid;
      done = true;
      return;
    }
    if (e.index !== index) return invalid;
    if (e.type === "content_block_start") {
      const b = e.content_block;
      if (block || !object(b) || tool) return invalid;
      if (b.type === "text" && b.text === "") block = "text";
      else if (b.type === "tool_use" && (b.name === "search" || b.name === "read") &&
          options.tools.includes(b.name) && object(b.input) && !Object.keys(b.input).length) {
        block = "tool_use";
        tool = b.name;
      } else return invalid;
    } else if (block && e.type === "content_block_stop") {
      block = undefined;
      index++;
    } else if (block && e.type === "content_block_delta" && object(e.delta)) {
      const d = e.delta;
      if (block === "text" && d.type === "text_delta" && typeof d.text === "string" &&
          d.text.isWellFormed() && !d.text.includes("\0")) {
        result.text += d.text;
        if (d.text) options.onText(d.text);
      } else if (block === "tool_use" && d.type === "input_json_delta" && typeof d.partial_json === "string")
        input += d.partial_json;
      else return invalid;
    } else return invalid;
  }

  function finish(): ModelResult | Failure {
    if (!done) return { error: "incomplete" };
    if (stop === "refusal") return { error: "refused" };
    if (stop === "max_tokens" || stop === "model_context_window_exceeded") return limit;
    if (block) return invalid;
    if (!tool) return stop === "end_turn" && result.text.trim() ? result : invalid;
    if (stop !== "tool_use") return invalid;
    result.proposal = proposal(tool, input);
    return result.proposal ? result : invalid;
  }
  return { event, finish };
}

export async function parseAnthropicStream(chunks: AsyncIterable<Uint8Array>, options: Options): Promise<ModelResult | Failure> {
  const decoder = new TextDecoder("utf-8", { fatal: true }), state = message(options);
  let bytes = 0, tail = "", name = "";
  const data: string[] = [];
  try {
    for await (const chunk of chunks) {
      bytes += chunk.byteLength;
      if (bytes > options.maxResponseBytes) return limit;
      try {
        // Split only the new bytes. A frame or a UTF-8 character can span
        // arbitrary chunk boundaries, including between CR and LF.
        const lines = decoder.decode(chunk, { stream: true }).split("\n");
        lines[0] = tail + lines[0];
        tail = lines.pop()!;
        for (const line of lines) {
          const field = line.endsWith("\r") ? line.slice(0, -1) : line;
          if (!field) {
            if (data.length) {
              const error = state.event(name, data.join("\n"));
              if (error) return error;
            } else if (name) return invalid;
            data.length = 0;
            name = "";
          } else if (field.startsWith("event:") && !name) name = field.slice(6).trim();
          else if (field.startsWith("data:")) data.push(field.slice(5));
          else if (!field.startsWith(":")) return invalid;
        }
      } catch { return invalid; }
    }
  } catch { return { error: "incomplete" }; }
  try {
    if (decoder.decode() || tail || name || data.length) return { error: "incomplete" };
    return state.finish();
  } catch { return invalid; }
}
