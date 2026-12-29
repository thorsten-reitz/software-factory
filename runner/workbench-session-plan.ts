// Private, bounded transcript of confirmed operations. A proposed read is
// never a receipt. Rebuild its arguments from the reviewed source inventory.
import { completeLiveResponse, type LiveContent } from "../admin/workspace-assistant.ts";
import { inspectHistory } from "./action-history.ts";
import { executionItem } from "./execution-scope.ts";
import type { FossSession } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { ActionFacts, ActionHost, ActionRecord } from "./security-actions.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";
import type { SourceRef } from "./security-provenance.ts";
import { modelResultRef, type Correction, type ModelEvent, type ModelInput, type ModelTool, type modelAdapter } from "./workbench-model.ts";
import { validQuery } from "./workbench-source-content.ts";
import type { SourceHost, SourcePin } from "./workbench-source-policy.ts";
import type { SelectionRequest } from "./workbench-source-selection.ts";
import { workbenchSources, type SourceSnapshot } from "./workbench-sources.ts";

export type SessionHost = {
  source: SourceHost; adapter: ReturnType<typeof modelAdapter>; authority: ActionHost;
  session: () => FossSession;
  // Trusted inventory metadata for this pin. Reading it must not fetch the blob.
  sourceBytes: (pin: SourcePin) => number | undefined;
  policy: (record: ActionRecord) => Pick<ActionFacts, "resourceAccess" | "workflow" | "limits" | "evidence" | "inventory" | "target">;
  // Independent checker registers a binding on success only. Never infer a
  // pass from a clean-looking answer or a previous step's screening.
  screen: (facts: ActionFacts) => void;
  onProgress?: (event: SessionProgress) => void;
  // Monotone controls are resolved on the runner, including under claim.
  // Resource IDs always refer to the reviewed inventory. No raw queries.
  guard?: (step: SessionOperation) => "allow" | "interrupt" | "stop" | "restricted";
  onOperation?: (event: SessionOperation & { stage: "proposed" | "sent" | "confirmed"; evidence?: string;
    remaining?: SessionTask["limits"] }) => void;
  // Optional additional guard for an issue-bound Workbench request.
  current?: () => boolean;
  // The installed host reopens the GitHub issue in the admin reader
  // before the synchronous claim. The provider never receives a reader.
  refreshIssue?: () => Promise<boolean>;
  // Resolve verified citations together while the confirmed transcript
  // is open. Never fetch a source again for the workspace projection.
  includePassages?: boolean;
};
export type SessionTask = {
  input: SelectionRequest; tools: ModelTool[];
  action?: "ask" | "edit"; lang?: "en" | "de";
  limits: { turns: number; tools: number; bytes: number; durationMs: number; tokens: number };
};
export type SessionProgress = { reference: string } & (
  { type: "proposed"; operation: Intent["operation"] } |
  { type: "confirmed"; operation: Intent["operation"]; evidence: string } |
  { type: "answer"; text: string }
);
export type SessionAnswer = LiveContent & { citations: string[] };
type Read = { operation: "read" | "search"; id: string; query?: string };
type Intent = Read | { operation: "model" };
export type SessionOperation = {
  operation: Intent["operation"]; source?: string; sources: string[];
  destination?: string; audience?: string; provider?: string; model?: string;
  request: string; effect: string; attempt: string;
};
type Completed = Extract<ModelEvent, { type: "completed" }>;
export type Pending = { intent: Intent; request: string; effect: string; binding: string; payload: string; allowance: number;
  attempt?: number };
export type Step = Pending & { evidence: string; result: Completed | SourceSnapshot };
export type Reason = "waiting" | "received" | "checkpoint" | "uncertain" | "approval" | "permission" |
  "changed" | "unsupported" | "expired" | "budget" | "repeated" | "incomplete" | "refused" | "provider" |
  "timeout" | "cancelled" | "invalid" | "unavailable" | "restricted" | "spending";
export type State = {
  task: SessionTask; session: FossSession; reference: string; sources: string; start: number; expires: number;
  status: "ready" | "running" | "review" | "held" | "stopped" | "confirmed" | "interrupted";
  reason: Reason; pending?: Pending; steps: Step[];
  attempts?: number; sent?: boolean; controlled?: boolean;
  attribution?: ReturnType<SessionHost["adapter"]["attribution"]>;
};

// The first attempt retains the original identity for old checkpoints. A
// continuation gets its own receipt identity, never a new logical effect.
const attemptId = (reference: string, n = 1) => n === 1 ? reference : fingerprint(["session-attempt/v1", reference, n]);
export function describe(state: State, step: Pending, index = state.steps.length): SessionOperation {
  const { intent, effect, request, attempt } = step;
  const base = { effect, request: fingerprint(request), attempt: fingerprint(attemptId(state.reference, attempt)) };
  if (intent.operation !== "model") return { ...base, operation: intent.operation, source: intent.id, sources: [intent.id] };
  const { provider, model, destination, audience } = state.session;
  // A search contributes all inspected inputs, including non-matches.
  const sources = state.steps.slice(0, index).flatMap(s => s.intent.operation === "model" ? [] : [s.intent.id]);
  return { ...base, operation: "model", provider, model, destination, audience, sources: [...new Set(sources)] };
}
export type Prepared = {
  pending: Pending; record: ActionRecord; root: SourceRef; input?: ModelInput;
};
class Stop extends Error {
  reason: Reason;
  constructor(reason: Reason) { super("Session held"); this.reason = reason; }
}
export function requireStep(ok: unknown, reason: Reason): asserts ok {
  if (!ok) throw new Stop(reason);
}
export const failure = (error: unknown): Reason => error instanceof Stop ? error.reason : "unavailable";
const shape = (v: object, n: number) => v && Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).length === n;
// A session can correct two unusable turns in total, within its own limits.
// Lost, refused, restricted or changed operations are never corrected.
const maxCorrections = 2;
const max = { turns: 8, tools: 16, bytes: 512 * 1024, durationMs: 300000, tokens: 1000000 };
export function validSessionLimits(limits: SessionTask["limits"]) {
  return shape(limits, 5) && (Object.keys(max) as (keyof typeof max)[]).every(k =>
    Number.isSafeInteger(limits[k]) && limits[k] > 0 && limits[k] <= max[k]);
}
export function initialState(host: SessionHost, task: SessionTask): State {
  const session = structuredClone(host.session()), start = host.authority.now();
  const live = shape(task, 5) && (task.action === "ask" || task.action === "edit") &&
    (task.lang === "en" || task.lang === "de");
  requireStep((shape(task, 3) || live) && validSessionLimits(task.limits) &&
    Array.isArray(task.tools) && new Set(task.tools).size === task.tools.length &&
    [...task.tools].every(t => t === "search" || t === "read") &&
    session.deployment !== "test" && session.operations.includes("model") &&
    (!task.tools.length || session.operations.includes("source-read")), "unsupported");
  const sources = fingerprint(host.source.reviewed());
  const reference = fingerprint(["supervised/v1", session, task, sources]);
  const attribution = host.adapter.attribution();
  return { task, session, reference, sources, start, ...(attribution && { attribution }),
    expires: Math.min(session.expiresAt, start + task.limits.durationMs),
    status: "ready", reason: "waiting", steps: [], ...(host.guard && { controlled: true }) };
}

// Models can wrap a complete reply in one Markdown code block although the
// instructions forbid it. Remove only that wrapper. Text around it, a second
// block or an unclosed fence still fails to parse. Receipts and provenance
// keep the original reply.
const unwrap = (text: string) => /^\s*```(?:json)?[ \t]*\n([\s\S]*)\n[ \t]*```\s*$/i.exec(text)?.[1] ?? text;

// Validate the whole provider response before exposing even its text. The
// editor converts these relative offsets again against the current saved pins.
function parseAnswer(task: SessionTask, text: string): SessionAnswer {
  let answer: SessionAnswer;
  try { answer = JSON.parse(unwrap(text)); } catch { throw new Stop("invalid"); }
  const { action, lang, input } = task;
  requireStep(answer && typeof answer.text === "string" && Array.isArray(answer.citations), "invalid");
  requireStep(answer.citations.length, "incomplete");
  if (!action || !lang) {
    requireStep(shape(answer, 2), "invalid");
    return answer;
  }
  requireStep(Object.keys(answer).every(k => ["text", "citations", "question", "uncertainties", "hunks"].includes(k)), "invalid");
  try {
    completeLiveResponse({ ...input, action, lang, prompt: input.instruction }, answer);
  } catch { throw new Stop("invalid"); }
  return answer;
}

export function transcript(host: SessionHost, state: State) {
  const { task, session, reference, expires } = state, { item } = session, { limits } = task;
  const plan = structuredClone(host.source.reviewed());
  requireStep(!session.eligibility || task.action === session.eligibleAction, "permission");
  requireStep(plan && state.sources === fingerprint(plan) && fingerprint(host.session()) === fingerprint(session) &&
    fingerprint(host.adapter.catalogue() ?? null) === session.catalogueDigest, "changed");
  const sources = workbenchSources(host.source, { session: true });
  requireStep(sources.matchesSession(session), "permission");
  const keys: string[] = [], history: ModelInput["history"] = [], queue: Read[] = [];
  const origins = new Map<string, SourceRef>(), seen = new Set<string>();
  let turns = 0, tools = 0, bytes = 0, tokens = 0, index = 0, corrected = 0;
  let answer: { id: string; value: SessionAnswer } | undefined;
  let prior: SourceRef | undefined, beforeRead = 0;
  const receipts = () => inspectHistory(host.authority.load(), executionItem(item.repo, item.number), host.authority.now()).rows;

  function next(attempt = state.attempts ?? 1): Prepared {
    const intent: Intent = queue[0] ?? { operation: "model" };
    let payload: Buffer, root: SourceRef, input: ModelInput | undefined, access: string | undefined, allowance: number;
    if (intent.operation === "model") {
      requireStep(turns < limits.turns, "budget");
      const proposal = sources.propose(task.input, keys, undefined, [...origins.values()]);
      requireStep(proposal, "permission");
      const response = task.action && task.lang ? { action: task.action, lang: task.lang } : "cited-answer/v1";
      input = { proposal, history: [...history], tools: task.tools, response };
      const body = host.adapter.prepare(sources, input), bounds = host.adapter.limits();
      requireStep(body && bounds, "unavailable");
      ({ payload, root } = body);
      allowance = bounds.maxResponseBytes;
      // Reserve conservatively before sending. Never treat absent usage as
      // zero or give the model credit for unused tokens from an unknown call.
      requireStep(tokens + payload.length + bounds.maxOutputTokens <= limits.tokens, "budget");
    } else {
      requireStep(tools < limits.tools && keys.length < 16, "budget");
      const inventory = sources.inventory(intent.id, intent.query);
      requireStep(inventory && [inventory.root, inventory.origin].every(ref =>
        session.sources.some(pin => fingerprint(pin) === fingerprint(ref))), "permission");
      ({ payload, root, evidence: access } = inventory);
      const size = host.sourceBytes(structuredClone(plan!.resources.find(p => p.id === intent.id)!));
      requireStep(size && Number.isSafeInteger(size) && size > 0, "incomplete");
      requireStep(size <= (intent.operation === "read" ? 8192 : 256 * 1024), "budget");
      allowance = size;
    }
    requireStep(bytes + payload.length + allowance <= limits.bytes, "budget");
    const binding = fingerprint([reference, index, intent, root, access, allowance, prior, state.steps[index - 1]?.evidence]);
    const effect = fingerprint(["session-step/v1", reference, index]);
    const request = fingerprint(attempt === 1 ? [effect, binding] : [effect, binding, attempt]);
    const pending = { intent, request, effect, binding, payload: digest(payload), allowance,
      ...(attempt > 1 && { attempt }) };
    const record: ActionRecord = {
      request, session: session.session, correlation: reference, attempt: attemptId(reference, attempt),
      project: item.project, repo: item.repo, issue: item.number, sourceRevision: item.sourceRevision,
      binding: session.binding, service: session.service, initiator: { user: session.actor }, payload,
      ...(input ? { operation: "model", provider: session.provider, model: session.model,
        destination: session.destination, audience: session.audience } : { operation: "source-read" }),
    };
    return { pending, record, root, input };
  }

  // Recheck every contributor before reading another resource. Model calls
  // also recompose the full envelope under the claim in the model adapter.
  function current(step: Prepared) {
    if (host.authority.now() >= expires || host.authority.now() < state.start ||
        fingerprint(host.session()) !== fingerprint(session) ||
        fingerprint(host.adapter.catalogue() ?? null) !== session.catalogueDigest) return false;
    if (step.input) return true;
    return !!prior && sources.eligible(prior, "model") &&
      fingerprint(next().pending) === fingerprint(step.pending) &&
      [...origins.values()].every(ref => sources.eligible(ref, "model"));
  }

  // Add the exact prompt and reply to the next request. The model sees what
  // it wrote, with the lineage of the call that produced it.
  function remember(step: Prepared, reply: Partial<Completed["result"]>) {
    const content = canonicalJSON(reply);
    prior = sources.derive("model-output", content, [step.root]);
    const prompt = sources.modelInput(step.input!.proposal);
    requireStep(prior && prompt, "permission");
    history.push({ role: "user", content: prompt.payload.toString(), ref: prompt.root },
      { role: "assistant", content, ref: prior });
  }
  // Derived from the confirmed steps alone, so a restart repeats the same
  // decision. Without a correction left, the session ends for this reason.
  function correct(correction: Correction, reason: Reason) {
    requireStep(corrected < maxCorrections && turns < limits.turns, reason);
    corrected++;
    history.at(-1)!.correction = correction;
  }

  function follow(proposal: NonNullable<Completed["result"]["proposal"]>) {
    requireStep(shape(proposal, 2) && task.tools.includes(proposal.name), "unsupported");
    const pin = fingerprint(proposal);
    if (seen.has(pin)) return correct("repeated", "repeated");
    seen.add(pin);
    beforeRead = keys.length;
    if (proposal.name === "read") {
      requireStep(typeof proposal.resource === "string" && plan!.resources.some(p => p.id === proposal.resource), "unsupported");
      queue.push({ operation: "read", id: proposal.resource });
    } else {
      requireStep(proposal.name === "search" && validQuery(proposal.query) && plan!.resources.length, "unsupported");
      for (const { id } of plan!.resources) queue.push({ operation: "search", id, query: proposal.query });
    }
    requireStep(turns < limits.turns && tools + queue.length <= limits.tools, "budget");
  }

  function accept(step: Prepared, result: Step["result"]) {
    bytes += step.record.payload.length;
    index++;
    if ("id" in result) {
      const read = queue.shift();
      requireStep(read && read.id === result.id && read.query === result.query, "changed");
      tools++;
      requireStep(Buffer.byteLength(result.text) === step.pending.allowance, "changed");
      bytes += step.pending.allowance;
      requireStep(bytes <= limits.bytes, "budget");
      const passages = sources.restore(result);
      requireStep(passages, "permission");
      if (result.query) origins.set(result.id, sources.inventory(result.id, result.query)!.origin);
      for (const passage of passages) if (!keys.includes(passage.key)) keys.push(passage.key);
      requireStep(keys.length <= 16, "budget");
      if (!queue.length && keys.length === beforeRead) correct("empty", "incomplete");
      return;
    }
    const { text, proposal, usage } = result.result;
    const input = step.input;
    requireStep(input && typeof text === "string" && text.isWellFormed(), "invalid");
    turns++;
    requireStep(usage && Number.isSafeInteger(usage.input) && Number.isSafeInteger(usage.output) &&
      usage.input! >= 0 && usage.output! > 0, "incomplete");
    tokens += usage.input! + usage.output!;
    bytes += Buffer.byteLength(canonicalJSON(result.result));
    requireStep(bytes <= limits.bytes && tokens <= limits.tokens, "budget");
    if (proposal) {
      remember(step, { text, proposal });
      follow(proposal);
    } else {
      let value: SessionAnswer | undefined, reason: Reason = "invalid";
      try { value = parseAnswer(task, text); } catch (error) { reason = failure(error); }
      if (!value || !value.citations.every(key => keys.includes(key))) {
        remember(step, { text });
        return correct(value || reason === "incomplete" ? "citations" : "format", reason);
      }
      // Bind the full live reply, including proposed replacements, into the
      // source lineage. Only verified citation handles leave this registry.
      const id = sources.reply(input.proposal, task.action ? text : value.text, value.citations, step.root);
      requireStep(id, "invalid");
      answer = { id, value };
    }
  }

  function confirm(step: Prepared, result: Step["result"], available = receipts()) {
    const { request, payload, effect } = step.pending;
    const evidence = "id" in result ? fingerprint([request, result]) :
      modelResultRef(step.record, result.result, result.providerRef);
    const rows = available.filter(r => r.request === fingerprint(request) && r.payload === payload && r.effect === effect &&
      r.attempt === fingerprint(step.record.attempt) && r.run === reference);
    const confirmed = rows.find(row => row.kind === "observed" && row.result === evidence);
    requireStep(confirmed && rows.filter(r => r.kind === "dispatch").length === 1 &&
      rows.some(r => r.kind === "dispatch" && r.descriptor === confirmed.descriptor) &&
      ("id" in result || result.receipt === evidence), "uncertain");
    return { ...step.pending, result, evidence };
  }

  const retained = state.steps.length ? receipts() : [];
  for (const saved of state.steps) {
    const step = next(saved.attempt ?? 1);
    requireStep(fingerprint(confirm(step, saved.result, retained)) === fingerprint(saved), "checkpoint");
    accept(step, saved.result);
  }
  function remaining() {
    return { turns: limits.turns - turns, tools: limits.tools - tools,
      bytes: limits.bytes - bytes, tokens: limits.tokens - tokens,
      durationMs: Math.max(0, expires - host.authority.now()) };
  }
  return { sources, next, current, confirm, accept, remaining, answer: () => answer };
}
