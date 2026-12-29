// One isolated pilot. The only inputs eligible for external delivery are
// these tasks, the two public Git guides and the adapter's own responses.
// No arbitrary chat, repository selection, command or network tool.
import { inspectHistory } from "./action-history.ts";
import { anthropicModel, type AnthropicSettings } from "./anthropic-model.ts";
import { loadConfig } from "./config.ts";
import { assistanceRevision } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import { corrections, modelAdapter, type ModelProvider } from "./workbench-model.ts";
import { askPrompts, maxAskCalls, maxMeasurementCalls, prompts } from "./workbench-pilot-input.ts";
import { measurementAdapter } from "./workbench-registration.ts";
import { provisionGuides } from "./workbench-release-sources.ts";
import type { SessionTask } from "./workbench-session.ts";

export { prompts };
const check: (ok: unknown) => asserts ok = ok => { if (!ok) throw Error("Incomplete pilot evidence"); };
export type PilotReview = {
  instruction: string; answer: string; citations: { label: string; text: string }[];
  edits: { before: string; after: string }[]; receipt: string;
  operations: { operation: string; request: string; payload: string; result: string; source?: string; destination?: string }[];
};

// Injected adapters, including an Anthropic protocol loopback, are always
// recordings. The live path constructs its own pinned HTTPS transport.
export function releasePilot(input: ReturnType<typeof modelAdapter> | (() => AnthropicSettings),
    current = () => true, maxCalls = 16) {
  const mode = typeof input === "function" ? "live" : "test";
  const adapter = typeof input === "function" ? anthropicModel(input) : input;
  return pilot(mode, adapter, current, maxCalls);
}

// Separate, approval-only CLI. Reuse the four bounded synthetic exercises
// without mistaking the new candidate for the legacy release proof.
export function qualificationPilot(file: string, expected: string) {
  const execution = loadConfig().agentExecution;
  check(execution?.deployment === "staging");
  const adapter = measurementAdapter(file, expected, execution.target);
  return deploymentPilot(adapter, expected, () => {
    const current = loadConfig().agentExecution;
    return current?.deployment === "staging" && current.target === execution.target;
  });
}

// Only the trusted service and the approved CLI can supply this adapter.
// A newly eligible deployment must never take over a measurement in flight.
export function deploymentPilot(adapter: ReturnType<typeof modelAdapter>, expected: string, current: () => boolean) {
  const eligible = () => {
    const entry = adapter.catalogue();
    return entry?.provider === "anthropic" && entry.revision === expected && entry.deployment === "staging" &&
      entry.routes.model?.audience === "engine-team" && !!adapter.attribution() && current();
  };
  check(eligible());
  return pilot("live", adapter, eligible, maxMeasurementCalls);
}

// A caller-supplied adapter alone never earns live credit. Reopen the
// original HTTPS transport on every use, before assigning the draft alias.
// A controlled receiver cannot upgrade to a live one during an exercise.
export async function askPilot(reviewed: ReturnType<typeof modelAdapter>, expected: string, current: () => boolean,
    resolve?: () => ModelProvider | undefined) {
  const { isLiveIonos } = await import("./ionos-model.ts");
  const entry = structuredClone(reviewed.catalogue()), payer = reviewed.attribution(), limits = reviewed.limits();
  check(entry?.provider === "ionos" && entry.model === "mistral-small-24b" && entry.revision === expected &&
    entry.deployment === "staging" && entry.routes.model?.destination === "ionos-chat" &&
    entry.routes.model.audience === "engine-team" && payer && limits && current());
  const original = resolve?.();
  check(!resolve || original);
  const live = !!original && isLiveIonos(original);
  const transport = original?.registration.revision;
  const adapter = !resolve ? reviewed : modelAdapter(() => {
    const provider = resolve();
    if (!provider || isLiveIonos(provider) !== live || provider.registration.revision !== transport) return;
    return { ...provider, registration: { ...provider.registration, revision: expected } };
  });
  const eligible = () => current() && fingerprint(adapter.catalogue() ?? null) === fingerprint(entry) &&
    fingerprint(adapter.attribution() ?? null) === fingerprint(payer) && fingerprint(adapter.limits() ?? null) === fingerprint(limits);
  check(eligible());
  return pilot(live ? "live" : "test", adapter, eligible, maxAskCalls, true);
}

function pilot(mode: "live" | "test", adapter: ReturnType<typeof modelAdapter>, current: () => boolean, maxCalls: number,
    askOnly = false) {
  check(Number.isSafeInteger(maxCalls) && maxCalls > 0 && maxCalls <= maxMeasurementCalls);
  const tasks = askOnly ? askPrompts : prompts;
  let step = 0;
  let guides: ReturnType<typeof provisionGuides>;
  const approved = new Map<string, string>();
  const eligible = ({ action, input, lang }: SessionTask) =>
    current() && step < tasks.length && action === (step === 3 ? "edit" : "ask") && lang === "en" &&
    input.instruction === tasks[step] && input.selection === roadDraft && input.start === 0 && input.end === roadDraft.length;
  const host = conversationFixture(undefined, false, {
    adapter, mode, eligible, current,
    provision(example) {
      // Unlike the deterministic service fixtures use wall time, including
      // while the operator reviews evidence and starts the Legacy issue.
      Object.defineProperty(example.f.clock, "now", { get: Date.now });
      guides = provisionGuides(example);
    },
    screen(task, { record }) {
      if (!eligible(task)) return false;
      const bytes = Buffer.from(record.payload);
      if (record.operation === "source-read")
        return host.example.reviewed.resources.some(pin => fingerprint(pin) === fingerprint(JSON.parse(bytes.toString())));
      if (record.operation !== "model" || bytes.includes("PRIVATE_")) return false;
      const body = JSON.parse(bytes.toString());
      if (!Array.isArray(body.messages)) return false;
      // In Chat Completions the first message is the adapter's fixed
      // instruction. Tool results carry the same host-proven passages.
      if (askOnly && (body.messages[0]?.role !== "system" || body.messages[1]?.role !== "user")) return false;
      const messages = askOnly ? body.messages.slice(1) : body.messages;
      // Screen the actual content after composition, including earlier
      // turns of this task. The source resolver verifies their provenance.
      if (messages.at(-1)?.role !== "user" && !(askOnly && messages.at(-1)?.role === "tool")) return false;
      for (const [i, message] of messages.entries()) {
        if (message.role === "assistant") continue;
        const tool = askOnly && message.role === "tool";
        if (message.role !== "user" && !tool) return false;
        if (tool && (!message.tool_call_id || messages[i - 1]?.tool_calls?.[0]?.id !== message.tool_call_id)) return false;
        if (askOnly && typeof message.content !== "string") return false;
        // The Messages adapter returns passages as the result of the tool
        // request. Only the question itself carries the instruction.
        const [result, ...others] = Array.isArray(message.content) ? message.content : [];
        if (result && (others.length || result.type !== "tool_result" || message === messages[0])) return false;
        const { instruction, selection, correction, passages } = JSON.parse(result ? result.content : message.content);
        if (correction !== undefined && (message === messages[0] || !Object.values(corrections).includes(correction))) return false;
        if (!result && !tool && !correction && (instruction !== tasks[step] || selection !== roadDraft) || !Array.isArray(passages) ||
            passages.some(p => typeof p.text !== "string" || !p.text ||
              !host.example.reviewed.resources.some(pin => host.example.bodies.get(pin.id)!.includes(p.text)))) return false;
      }
      const request = fingerprint(record.request);
      if (!approved.has(request) && approved.size >= maxCalls) return false;
      approved.set(request, digest(bytes));
      return true;
    },
  });
  const { f, worker, reads, history, observations } = host;
  const { call, save, page, message, submit, collect, decide } = conversationClient(host);
  const registration = adapter.catalogue()!;
  const item = fingerprint(f.workItem);
  const receipts = () => {
    const { status, rows } = inspectHistory(f.cfg, item, f.now());
    check(status === "verified");
    const dispatched = rows.filter(r => r.kind === "dispatch");
    return dispatched.map(r => {
      if (askOnly && r.operation === "model") {
        check(r.target === fingerprint([f.repo, f.item.number, "ionos-chat", "ionos", registration.model, undefined]) &&
          r.audience === fingerprint("engine-team"));
      }
      const outcomes = rows.filter(s => s.request === r.request && s.kind === "observed" && s.effect === r.effect &&
        s.descriptor === r.descriptor && s.run === r.run && s.attempt === r.attempt && s.sequence > r.sequence);
      const [outcome] = outcomes;
      check(outcomes.length === 1 && outcome.result && r.payload && r.run && r.effect &&
        (r.operation === "model" ? approved.get(r.request) === r.payload :
        r.operation === "source-read" && observations.some(o => o.claim === r.request && o.payload === r.payload)));
      return { operation: r.operation, run: r.run, at: r.at, request: r.request, policy: r.policy, payload: r.payload,
        dispatch: r.sequence, receipt: outcome.sequence, result: outcome.result };
    });
  };
  async function exercise(review: (step: number, details: PilotReview) => Promise<void>, deferEdits = false) {
    check(step === 0);
    await save(roadDraft);
    const version = (await page()).version;
    const runs: string[] = [];
    for (; step < tasks.length; step++) {
      const before = await page();
      check(before.live?.mode === mode && before.version === version && !before.live.pending);
      const first = reads.length;
      await submit(before, message(before, tasks[step], step === 3 ? "edit" : "ask"));
      await worker.tick();
      const ready = await page(), pending = ready.live?.pending;
      check(pending?.status === "ready" && pending.attempt === 1 && pending.receipt && !runs.includes(pending.receipt));
      runs.push(pending.receipt);
      const records = receipts().filter(r => r.run === pending.receipt);
      const sources = reads.slice(first);
      check(sources.length > 0 && records[0]?.operation === "model" && records.at(-1)?.operation === "model" &&
        records.length === pending.steps.length && records.every((r, i) => pending.steps[i].evidence === r.result) &&
        records.filter(r => r.operation === "source-read").length === sources.length);
      const result = await collect(ready);
      const turn = result.turns[step];
      check(result.turns.length === step + 1 && turn.live.mode === mode && turn.live.model === registration.model &&
        turn.live.provider === registration.provider && turn.live.citations.length > 0);
      // Reopen as the same owner, then compare each displayed passage to
      // its actual revision and byte range, not a statement by the model.
      const reopened = (await page()).turns[step];
      check(reopened.id === turn.id && reopened.version === version);
      const cited = new Set<string>();
      for (const { label, text } of reopened.live.citations) {
        const pin = sources.find(p => p.kind === "file" && label.startsWith(p.path + " @ " + p.revision + " ["));
        const range = /\[(\d+), (\d+)\)$/.exec(label);
        check(pin && range && text && Buffer.from(host.example.bodies.get(pin.id)!).subarray(+range[1], +range[2]).toString() === text);
        cited.add(pin.id);
      }
      check(step === 0 ? cited.has("ends") : step === 1 ? cited.has("coverage") : cited.size === 2);
      const edits = turn.hunks.map(({ before, after }: { before: string; after: string }) => ({ before, after }));
      check(step < 3 ? !edits.length : edits.length === 2 && edits[0].before === "Match endpoints." &&
        edits[1].before === "Check connectivity.");
      const operations = records.map(({ operation, request, payload, result }, i) => ({
        operation, request, payload, result, source: pending.steps[i].source, destination: pending.steps[i].destination,
      }));
      await review(step, { instruction: tasks[step], answer: turn.answer, citations: reopened.live.citations,
        edits, receipt: pending.receipt, operations });
      if (step === 3 && !deferEdits) {
        const next = await decide(result, { action: "accept", turn: turn.id, hunk: 0 });
        await decide(next, { action: "reject", turn: turn.id, hunk: 1 });
        const saved = await page();
        check(saved.turns[step].hunks.map(h => h.state).join() === "accepted,rejected" &&
          saved.version === version + 1 && (await call("document")).document.text === edits[0].after + " Check connectivity.");
      }
    }
    const calls = receipts();
    check(calls.length === history().filter(r => r.kind === "dispatch").length &&
      calls.every(r => runs.includes(r.run)) && new Set(calls.map(r => r.request)).size === calls.length &&
      !f.received.length && guides.unchanged());
    f.cfg.workbenchAssistant = { enabled: false };
    await host.restart().tick();
    const disabled = await page();
    // A guided run disables the provider with both edits still pending.
    // The reviewer decides on this same draft after leaving and returning.
    const changes = deferEdits || askOnly ? 0 : 1;
    check(disabled.editable && disabled.live.mode === "unavailable" && disabled.version === version + changes &&
      (changes || (await call("document")).document.text === roadDraft) &&
      fingerprint(calls) === fingerprint(receipts()) && guides.unchanged());
    return { mode, policy: assistanceRevision, item, provider: registration.provider, model: registration.model,
      registration: registration.revision, sources: guides.initial, calls, accepted: changes, rejected: changes,
      questions: 3, writes: 0, disabled: true } as const;
  }
  return { exercise, item, dataDir: f.cfg.dataDir, cleanup: f.cleanup };
}
