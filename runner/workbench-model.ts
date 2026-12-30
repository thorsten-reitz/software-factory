// One host-owned model operation. No provider protocol, credentials, tool
// execution or retry path in the Workbench or the recording agent.
import { inspectHistory } from "./action-history.ts";
import { actionService, type ActionHost, type ActionRecord } from "./security-actions.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { ModelRejection } from "./security-action-events.ts";
import { digest } from "./security-manifest.ts";
import type { SourceRef } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";
import type { AssistantCatalogue } from "./workbench-routing.ts";
import type { workbenchSources } from "./workbench-sources.ts";

export type ModelTool = "search" | "read";
type Proposal = { name: "search"; query: string } | { name: "read"; resource: string };
// Token limits and operator totals use all input. Cache counters, when
// reported, describe subsets of that total and must never be added again.
export type ModelResult = {
  text: string; proposal?: Proposal;
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
};
export type ModelLimits = { maxRequestBytes: number; maxResponseBytes: number; maxOutputTokens: number; timeoutMs: number };
type Failure = ModelRejection | "incomplete" | "spending";
type Completed = { type: "completed"; result: ModelResult; receipt: string; providerRef?: string };
type Terminal = Completed | { type: "cancelled" | "timeout" | "refused"; uncertain: boolean } |
  { type: "error"; reason: Exclude<Failure, "refused"> | "unavailable" | "denied" | "review" | "claimed"; uncertain: boolean };
export type ModelEvent = Terminal | { type: "text"; text: string } | { type: "proposal"; proposal: Proposal };
type Options = { signal?: AbortSignal; onEvent?: (event: ModelEvent) => void };
type Sources = ReturnType<typeof workbenchSources>;

// Fixed host replies to a complete but unusable model turn. They contain no
// model or source text and grant nothing. The next call is claimed, checked
// and counted like any other.
export const corrections = {
  format: "Your last reply was not accepted. Return only the JSON object described in the instructions. " +
    "Include every required field and no others. An edit must match the exact selection. Leave out empty optional fields.",
  citations: "Your last reply was not accepted. Cite one to four different keys, copied exactly from the passages supplied here. " +
    "If there are no passages, use a permitted tool first.",
  repeated: "You already made this request. Its result is in the passages supplied here. " +
    "Give the final answer now, or request something different.",
  empty: "This request found no new passage. Answer from the passages supplied here, or request something different.",
};
export type Correction = keyof typeof corrections;
// A correction on an assistant turn is the host's reply to that turn.
export type Message = { role: "user" | "assistant"; content: string; correction?: Correction };
export type ModelInput = {
  proposal: string; history: (Message & { ref: SourceRef })[]; tools: ModelTool[];
  response?: "cited-answer/v1" | { action: "ask" | "edit"; lang: "en" | "de" };
};
export type ModelHost = Omit<ActionHost, "control" | "lineage" | "receive"> & {
  sources: Sources;
  input: (key: string) => ModelInput;
  beforeSend?: () => boolean;
  sent?: () => void;
};

// Private infrastructure boundary. A snapshot binds fixed transport settings
// and one credential version. A provider never sees the authority registry.
export type ModelProvider = {
  registration: NonNullable<ReturnType<AssistantCatalogue>>;
  limits: ModelLimits; tools: ModelTool[];
  attribution?: { deploymentId: string; account: string;
    funding?: { reference: string; version: string; ownerType: string; expiresAt: number; consent: boolean } };
  acquire?: (signal: AbortSignal) => Promise<ModelProvider["send"] | undefined>;
  encode: (messages: Message[], tools: ModelTool[], response?: ModelInput["response"]) => string;
  send: (body: Uint8Array, tools: ModelTool[], signal: AbortSignal, text: (value: string) => void) =>
    Promise<{ result: ModelResult; providerRef?: string } | { error: Failure }>;
};

function compose(provider: ModelProvider, sources: Sources, input: ModelInput) {
  const { tools, history, response } = input;
  if (response !== undefined && response !== "cited-answer/v1" &&
      (!response || Object.getPrototypeOf(response) !== Object.prototype || Object.keys(response).length !== 2 ||
       !["ask", "edit"].includes(response.action) || !["en", "de"].includes(response.lang))) return;
  if (!Array.isArray(tools) || !Array.isArray(history) || history.length > 32 || tools.length > provider.tools.length ||
      new Set(tools).size !== tools.length || ![...tools].every(t => provider.tools.includes(t))) return;
  const current = sources.modelInput(input.proposal);
  if (current?.version !== 1) return;
  const refs = [current.root];
  const messages: Message[] = [];
  for (const { role, content, ref, correction } of history) {
    const kind = sources.lineage().lookup(ref)?.kind;
    if (typeof content !== "string" || content.length > provider.limits.maxRequestBytes ||
        !content.isWellFormed() || digest(content) !== ref.fingerprint ||
        !(role === "assistant" && kind === "model-output" || role === "user" && kind === "prompt") ||
        correction !== undefined && (role !== "assistant" || !Object.hasOwn(corrections, correction))) return;
    refs.push(ref);
    messages.push({ role, content, ...(correction && { correction }) });
  }
  messages.push({ role: "user", content: current.payload.toString("utf8") });
  const content = provider.encode(messages, tools, response);
  if (Buffer.byteLength(content) > provider.limits.maxRequestBytes) return;
  const root = sources.envelope(content, refs);
  if (root) return { root, payload: Buffer.from(content) };
}

export function modelResultRef(record: ActionRecord, result: ModelResult, providerRef?: string) {
  const { payload, ...identity } = record;
  return fingerprint(["workbench-result/v1", identity, digest(payload), result, providerRef]);
}

// A provider request id alone proves nothing. Check the result against the
// actual claimed request and the retained, witness-verified outcome.
export function verifiedModelResult(host: Pick<ActionHost, "load" | "now">, record: ActionRecord, event: Completed) {
  try {
    if (modelResultRef(record, event.result, event.providerRef) !== event.receipt) return false;
    const item = fingerprint(policyWorkItem(record.repo, "issue", record.issue));
    const { rows } = inspectHistory(host.load(), item, host.now());
    const request = fingerprint(record.request);
    const outcome = rows.find(r => r.request === request && r.operation === "model" && r.kind === "observed" &&
      r.result === event.receipt && r.payload === digest(record.payload));
    return !!outcome && rows.some(r => r.kind === "dispatch" && r.request === request && r.descriptor === outcome.descriptor);
  } catch { return false; }
}

export function modelAdapter(resolve: () => ModelProvider | undefined) {
  const catalogue: AssistantCatalogue = () => {
    try { return resolve()?.registration; } catch { return; }
  };
  // Registration and screening are separate host operations. Preparation
  // supplies the exact bytes and root for both. It authorises no traffic.
  function prepare(sources: Sources, input: ModelInput) {
    try {
      const provider = resolve();
      if (provider) return compose(provider, sources, input);
    } catch { return; }
  }

  function call(host: ModelHost, key: string) {
    const launch = structuredClone(catalogue());
    const pin = fingerprint(launch ?? null);
    function service(receive: (record: ActionRecord, tools: ModelTool[]) => ReturnType<ActionHost["receive"]>) {
      let selected: ModelTool[] = [];
      return actionService({
        load: () => host.load(), now: () => host.now(), visible: (reader, ref) => host.visible(reader, ref),
        get execution() { return host.execution; }, get review() { return host.review; },
        get assistance() { return host.assistance && { ...host.assistance, catalogue }; },
        lookup: k => structuredClone(host.lookup(k)), lineage: () => host.sources.lineage(),
        control(k, cfg, facts) {
          const r = facts.record, receiver = launch?.routes.model, session = host.assistance?.session(r);
          if (!launch || !receiver || cfg.agentExecution?.deployment === "test" ||
              k !== key || facts.phase !== "workbench" || r.operation !== "model" ||
              r.service !== "workbench-assistant" || !r.initiator.user || r.initiator.job !== undefined ||
              r.provider !== launch.provider || r.model !== launch.model ||
              r.destination !== receiver.destination || r.audience !== receiver.audience ||
              !session?.catalogueDigest || !host.sources.matchesSession(session)) return { reason: "unsupported" };
          const input = structuredClone(host.input(k));
          if (session.eligibility && (typeof input.response !== "object" ||
              input.response?.action !== session.eligibleAction)) return { reason: "unsupported" };
          const actual = prepare(host.sources, input);
          if (!actual || pin !== fingerprint(catalogue() ?? null) ||
              fingerprint(actual.root) !== fingerprint(facts.root) || !actual.payload.equals(r.payload))
            return { reason: "changed" };
          selected = input.tools;
          return { binding: pin };
        },
        receive: record => receive(record, selected),
      });
    }
    const check = service(async () => "stopped");
    async function dispatch({ signal, onEvent }: Options = {}): Promise<Terminal> {
      const start = performance.now();
      const emit = (event: ModelEvent) => { try { onEvent?.(structuredClone(event)); } catch { /* detached observer */ } };
      const finish = (event: Terminal) => { emit(event); return event; };
      let attempted = false;
      let received: Terminal | undefined, sent: ActionRecord | undefined;
      const unavailable = (): Terminal => ({ type: "error", reason: "unavailable", uncertain: attempted });
      try {
        if (signal?.aborted) return finish({ type: "cancelled", uncertain: false });
        const provider = resolve();
        if (!provider || pin !== fingerprint(provider.registration)) return finish(unavailable());
        const timeout = provider.limits.timeoutMs;
        const expired = AbortSignal.timeout(timeout);
        const stop = signal ? AbortSignal.any([signal, expired]) : expired;
        const interrupted = () => signal?.aborted ? "cancelled" as const :
          expired.aborted || performance.now() - start >= timeout ? "timeout" as const : undefined;
        // An inspected review or denial never resolves a key. Dispatch still
        // repeats the full claim and synchronous checks after the async read.
        let sender: ModelProvider["send"] | undefined;
        if (provider.acquire && check.inspect(key).status === "allow") {
          sender = await provider.acquire(stop);
          if (!sender) return finish(unavailable());
        }
        const action = await service(async (record, tools) => {
          // Synchronous handoff following verifyIntent. Never reconstruct a
          // different body here or let a caller replace the receiver.
          const current = resolve();
          if (!current || fingerprint(current.registration) !== pin || host.beforeSend && !host.beforeSend()) return "stopped";
          const before = interrupted();
          if (before) { received = { type: before, uncertain: false }; return "stopped"; }
          const send = current.acquire ? sender : current.send;
          if (!send || !!provider.acquire !== !!current.acquire) return "stopped";
          sent = record;
          attempted = true;
          const response = send(record.payload, tools, stop, text => {
            if (!interrupted()) emit({ type: "text", text });
          });
          // The adapter owns the request now. A third-party acceptance or
          // a completed result still requires its own evidence.
          try { host.sent?.(); } catch { /* detached observer */ }
          const reply = await response;
          const after = interrupted();
          if (after) {
            received = { type: after, uncertain: true };
            throw Error("Interrupted");
          }
          if ("error" in reply) {
            const uncertain = reply.error === "incomplete";
            received = reply.error === "refused" ? { type: "refused", uncertain } :
              { type: "error", reason: reply.error, uncertain };
            if (reply.error === "incomplete") throw Error("Unconfirmed");
            // Preserve the v0.6.2 witness vocabulary. The private session
            // records the actionable cap reason, never a remote error body.
            return { response: reply.error === "spending" ? "provider" : reply.error };
          }
          const receipt = modelResultRef(record, reply.result, reply.providerRef);
          received = { type: "completed", ...reply, receipt };
          return { resultRef: receipt };
        }).dispatch(key);
        if (received?.type === "completed") {
          if (!sent || !("outcome" in action) || action.outcome !== "observed" ||
              !verifiedModelResult(host, sent, received)) return finish(unavailable());
          if (received.result.proposal) emit({ type: "proposal", proposal: received.result.proposal });
          return finish(received);
        }
        if (received) return finish(received);
        if (attempted) return finish(unavailable());
        const reason = action.status === "review" ? "review" : action.reasons.includes("claimed") ? "claimed" :
          action.reasons.includes("unavailable") ? "unavailable" : "denied";
        return finish({ type: "error", reason, uncertain: false });
      } catch { return finish(unavailable()); }
    }
    return { inspect: () => check.inspect(key), reviews: check.reviews([key]), dispatch };
  }
  function limits() {
    try { return structuredClone(resolve()?.limits); } catch { return; }
  }
  function attribution() {
    return structuredClone(resolve()?.attribution);
  }
  return { catalogue, limits, prepare, call, attribution };
}
