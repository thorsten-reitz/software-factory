// Synthetic OFF only. The demo defaults to recording. Only the isolated
// release command can inject the staging adapter for fixed reviewed tasks.
import type { TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { registerSession } from "./agent-limits.ts";
import { decideFossSession, screeningBinding } from "./foss-assistance.ts";
import { localPolicy } from "./security-local.ts";
import { fingerprint } from "./security-action-storage.ts";
import { modelAdapter } from "./workbench-model.ts";
import { roadDraft } from "./workbench-pilot-input.ts";
import { savedConversation } from "./workbench-conversation.ts";
import { conversationWorker } from "./workbench-conversation-worker.ts";
import { sessionFixture, type Pilot } from "./workbench-session-fixture.ts";
import type { SessionHost, SessionTask } from "./workbench-session.ts";
import { selectionPins } from "./workbench-source-selection.ts";
import { releaseBinding, workbenchSources } from "./workbench-sources.ts";

export { roadDraft };
type Rehearsal = Pilot & {
  mode: "test" | "live";
  current: () => boolean;
  eligible: (task: SessionTask) => boolean;
  screen: (task: SessionTask, facts: Parameters<SessionHost["screen"]>[0]) => boolean;
};
export function conversationFixture(t?: TestContext, interrupt = false, pilot?: Rehearsal) {
  const x = sessionFixture(t, { search: !interrupt, pilot });
  const { f, host, example, task, respond } = x;
  host.source.now = f.now;
  const { cfg, item, binding, session, workItem } = f;
  const { repo, project, sourceRevision, number, repoId, sourceId } = item;
  const { actor } = session;
  const row = { repo, number, repoId, sourceId, sourceRevision, type: "issue" as const, title: "OFF road connectivity" };
  const readPolicy = localPolicy(cfg, { now: f.now });
  const security = workspaceSecurity(f.host.load, actor, readPolicy);
  function policy() {
    const p = security.resolve({ revision: binding, repo, project, workItem, action: "edit-offline" });
    return p.ready && row.sourceRevision === sourceRevision ? p.policyRevision : undefined;
  }

  const send = respond.next;
  respond.next = async (...args) => {
    const answer = await send(...args);
    if ("result" in answer && !answer.result.proposal) {
      const { messages, response } = JSON.parse(Buffer.from(args[0]).toString());
      const { instruction } = JSON.parse(messages.at(-1).content);
      const de = response.lang === "de";
      const fields = response.action === "ask" ? {
        text: de ? "Zwei getrennte Straßenringe können die Endpunktprüfung bestehen. Sie prüft keine Netzverbindung." :
          "Two disconnected road loops can pass every endpoint check. Local matches do not establish graph connectivity.",
        question: de ? "Komponenten zählen oder ein zusammenhängendes Netz fordern?" :
          "Measure connected components or require a connected network?",
        uncertainties: [de ? "Es liegt kein Traversierungsergebnis vor." : "No graph traversal result is available."],
      } : {
        hunks: [
          { start: 0, end: 16, before: "Match endpoints.", after: "Match endpoints within one metre." },
          { start: 17, end: 36, before: "Check connectivity.",
            after: /measure|zählen/i.test(instruction) ? "Measure connected components." : "Require a connected network." },
        ],
      };
      answer.result.text = JSON.stringify({ ...JSON.parse(answer.result.text), ...fields });
    }
    return answer;
  };

  const sessions = new Map<string, SessionHost>();
  const ionos = pilot && session.provider === "ionos";
  const settings = { driver: ionos ? "chat-completions" : pilot ? "messages" : "recording",
    provider: session.provider, model: session.model, effort: "normal" };
  const alternate = { ...x.provider, registration: { ...x.provider.registration, model: "review-model", revision: "review-v2" } };
  const alternateAdapter = modelAdapter(() => alternate);
  const variant = { model: alternate.registration.model, catalogueDigest: fingerprint(alternateAdapter.catalogue()) };
  const alternateSource = { ...host.source, target: { ...host.source.target, catalogue: alternateAdapter.catalogue },
    reviewed: () => ({ ...example.reviewed, ...variant }) };
  const parents = new Map<string, string>();
  const alternatives = pilot ? [] : [{ source: alternateSource, settings: { ...settings, model: variant.model, effort: "high" } }];
  const restart = () => conversationWorker({
    ...(ionos && { actions: ["ask" as const] }),
    mode: pilot?.mode ?? "test", source: host.source, policy, limits: task.limits, tools: task.tools,
    settings, alternatives: () => alternatives,
    release: (_, task) => !pilot && task.input.selection === roadDraft,
    excluded: ["customer", "experiments"],
    lookup: key => sessions.get(key),
    prepare(subject, key, request, chosen, parent) {
      if (pilot && (parent || !pilot.eligible(request))) return { reason: "scope" };
      const { input } = request;
      if (sessions.has(key)) return sessions.get(key)!;
      if (parent) parents.set(key, parent);
      // Fixed policy examples for a completely isolated recording. A real
      // host requires independent classification and approved releases.
      const text = input.selection + "\n" + input.instruction;
      if (/customer|kunden|PRIVATE_/i.test(text)) return { reason: "excluded" };
      if (/extra repo|other provider|anderer Anbieter/i.test(text)) return { reason: "scope" };
      const saved = savedConversation(cfg, item, policy()!);
      if (saved.pins.length || saved.base !== subject.item.revision) return { reason: "permission" };
      const adapter = chosen.model === variant.model ? alternateAdapter : host.adapter;
      const catalogue = adapter.catalogue()!;
      const identity = { item: subject.item, session: key, model: chosen.model, catalogueDigest: fingerprint(catalogue) };
      const current = { ...session, ...identity, registration: catalogue.revision };
      const plan = { ...example.reviewed, ...identity };
      const document = { ...example.saved, text: saved.document.text, item: subject.item };
      const pins = selectionPins(subject.item, document, input);
      registerSession(cfg, { session: key, repo, issue: number, owner: actor });
      const approved = [releaseBinding(plan, "selection", pins.selectionPin),
        releaseBinding(plan, "instruction", pins.instructionPin)];
      const source = {
        ...host.source, target: { ...host.source.target, catalogue: adapter.catalogue, resolve: () => subject.item },
        reviewed: () => plan, saved: () => document,
        release: (binding: string) => approved.includes(binding) ? {
          binding, handling: example.reviewed.resources[0].handling, expiresAt: session.expiresAt,
        } : undefined,
      };
      const sources = workbenchSources(source, { session: true });
      const initial = sources.modelInput(sources.propose(input, [])!)!;
      current.sources = [...initial.sources, ...plan.resources.flatMap(({ id }) => {
        const { root, origin } = sources.inventory(id)!;
        return [root, origin];
      })];
      decideFossSession(cfg, actor, project, current, "adopt", f.now());
      const authority = { ...f.host, assistance: { ...f.host.assistance!, catalogue: adapter.catalogue,
        session: () => current, resolve: () => subject.item } };
      const prepared: SessionHost = { ...host, source, adapter, authority, session: () => current,
        policy(record) {
          const p = host.policy(record);
          return { ...p, inventory: { ...p.inventory, models: [current.provider + "/" + current.model] } };
        },
        guard(step) {
          // Rechecked synchronously at the provider handoff, even if a
          // staging operator revoked consent after screening the request.
          if (pilot && !pilot.current()) return "restricted";
          if (interrupt && step.operation === "model" && step.sources.length) {
            interrupt = false;
            return "interrupt";
          }
          return "allow";
        },
        screen: facts => {
          if (!pilot || pilot.screen(request, facts)) f.checks.set(facts.record.request, screeningBinding(current, facts));
        } };
      sessions.set(key, prepared);
      return prepared;
    },
  });
  const worker = restart();
  const handler = () => createHandler(f.host.load, undefined, async () => [], {
    assistance: host.adapter.catalogue, conversation: worker.catalogue, reviews: worker.reviews,
    read: async (_, name) => name !== repo ? [] : [{ ...row, stage: "review", assignment: [actor], since: sourceRevision }],
    contributions: async (_, name, numbers) => ({
      sources: name === repo && (!numbers || numbers.includes(number)) ? [row] : [], incomplete: false,
    }),
    historical: async () => null, clarification: async () => null,
  }, readPolicy, { now: f.now });
  return { ...x, handler, worker, row, sessions, restart, settings, parents, alternatives };
}
