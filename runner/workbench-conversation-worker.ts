// One worker per reviewed actor and issue. The workspace gets only catalogue
// metadata and the existing My Work review provider. Neither can start a run.
import { completeLiveResponse, type LiveReply } from "../admin/workspace-assistant.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import type { ReviewProvider } from "./action-reviews.ts";
import { fingerprint } from "./security-action-storage.ts";
import {
  conversationInbox, currentObjective, followUp, savedConversation, type Offer, type Subject, type Update,
} from "./workbench-conversation.ts";
import { workbenchSession, type SessionHost, type SessionProgress, type SessionTask } from "./workbench-session.ts";
import { sourcePolicy, type SourceHost } from "./workbench-source-policy.ts";

type Registration = {
  source: SourceHost; mode: Offer["mode"]; limits: SessionTask["limits"]; tools: SessionTask["tools"];
  excluded: string[];
  // Re-evaluate the issue, local policy and saved contributors before every
  // operation. Refuse missing or independently restricted input at the host.
  policy: () => string | undefined;
  // Resolve the same independently registered objective on recovery.
  prepare: (subject: Subject, request: string, task: SessionTask) =>
    SessionHost | { reason: "excluded" | "scope" | "permission" };
  // Read-only lookup for the review desk. It cannot register an objective.
  lookup: (request: string) => SessionHost | undefined;
};

export function conversationWorker(registration: Registration) {
  const { source, mode, limits, tools } = registration;
  function inspect(host = source) {
    const plan = host.reviewed(), policy = registration.policy();
    if (!plan || plan.item.type !== "issue" || !policy || !plan.resources.length || !plan.complete) return;
    const { item, binding, actor, provider, model, expiresAt: expires, audience, destination } = plan;
    const { revision: _, ...identity } = item;
    const { cfg, evidence } = sourcePolicy(host, plan);
    const saved = savedConversation(cfg, identity, policy);
    const subject: Subject = { actor, binding, item: { ...identity, revision: saved.base } };
    if (saved.document.sourceRevision !== item.sourceRevision) return;
    const pins = plan.resources.map(pin => sourcePolicy(host, plan, pin, "cite"));
    const generations = projectGenerations(cfg, binding);
    const projects = [...new Set(pins.flatMap(p => p.projects))].map(id => ({ id, generation: generations.get(id)! }));
    const sources = plan.resources.map(p => p.repo + " · " + (p.kind === "file" ? p.path : "#" + p.number) +
      " @ " + p.revision);
    // Document and conversation head change on a decision. Resource grants,
    // delivery audience, policy and source evidence must remain identical.
    const authority = fingerprint(["conversation-scope/v1", mode, identity, binding, actor, policy, saved.pins,
      plan.service, plan.installation, plan.deployment, plan.catalogueDigest, provider, model, destination,
      audience, expires, limits, tools, plan.resources, registration.excluded, evidence, pins.map(p => p.evidence)]);
    const offer: Offer = { mode, authority, projects, provider, model, limits, expires, audience: [audience, destination],
      sources, excluded: registration.excluded };
    return { cfg, subject, offer, saved };
  }
  function catalogue(subject: Subject) {
    try {
      const row = inspect();
      if (row && fingerprint(row.subject) === fingerprint(subject)) return structuredClone(row.offer);
    } catch { /* fail closed without disclosing source details */ }
  }

  function active() {
    let row;
    try { row = inspect(); } catch { return; } // unsaved, offline or no longer permitted
    if (!row) return;
    const { cfg, subject, offer, saved } = row;
    const prior = followUp(saved.events, saved.turns, offer.authority, saved.document.version);
    const decision = prior && currentObjective(cfg, prior.session) ? prior.answer : undefined;
    const current = conversationInbox(cfg, subject, offer.authority, decision).current;
    if (!current) return;
    const { change, journal } = current;
    const { action, lang, selection, start, end, prompt } = change;
    const instruction = decision ? JSON.stringify({ instruction: prompt, decision }) : prompt;
    const input = { start, end, selection, instruction };
    const task: SessionTask = { input, action, lang, tools, limits };
    const key = fingerprint([subject, offer.authority, change, decision]);
    let objective: string | undefined;
    function resolve(reference?: string) {
      if (saved.document.version !== change.version || saved.document.text.slice(start, end) !== selection)
        return { reason: "stale" };
      if (instruction.length > 4000) return { reason: "budget" };
      const host = reference ? registration.lookup(key) :
        registration.prepare(structuredClone(subject), key, structuredClone(task));
      if (!host) return { reason: "unavailable" };
      if ("reason" in host) return host;
      objective = host.session().session;
      if (reference && objective !== current.saved?.value.session) return { reason: "permission" };
      const matches = () => {
        const parent = source.reviewed();
        if (!parent || !currentObjective(cfg, parent.session) ||
            (prior && decision && !currentObjective(cfg, prior.session))) return false;
        const live = inspect(host.source);
        return live?.offer.authority === offer.authority && fingerprint(live.subject) === fingerprint(subject) &&
          fingerprint(host.session().item) === fingerprint(subject.item) && host.source.saved()?.text === saved.document.text;
      };
      if (!matches()) return { reason: "permission" };
      // Even an already claimed step must lose its authority on a concurrent
      // save or a policy change. Check at dispatch, independently of the
      // source resolver which checks each contributor during reconstruction.
      const loop = workbenchSession({ ...host, current: () => (!host.current || host.current()) && matches(),
        includePassages: true, onProgress: progress });
      const id = reference ?? loop.register(task)?.reference;
      if (!id) return { reason: "permission" };
      return { loop, reference: id, matches };
    }
    let version = current.saved?.version ?? 0;
    let steps = current.saved?.value.steps.filter(s => s.evidence) ?? [];
    function write(value: Update) {
      if (!journal.append(version, { ...value, session: objective }, source.now())) throw Error("Concurrent pickup");
      version++;
    }
    function progress(event: SessionProgress) {
      if (event.type === "answer") return; // release only after all citations also resolve
      if (event.type === "confirmed") steps.push({ operation: event.operation, evidence: event.evidence });
      write({ status: "running", steps: event.type === "proposed" ? [...steps, { operation: event.operation }] : steps });
    }

    async function run(resume: boolean) {
      const last = current.saved?.value;
      if (resume ? last?.status !== "review" : !!last) return;
      // Exclusive pickup precedes authority lookup. A lost worker can never
      // be mistaken for an unsent request by the next polling cycle.
      write({ status: "running", steps });
      try {
        const session = resolve(last?.reference);
        if ("reason" in session) return write({ status: "refused", reason: session.reason, steps });
        const { loop, reference, matches } = session;
        if (resume) loop.reviews(reference)?.process();
        const result = await (resume ? loop.resume(reference) : loop.run(reference));
        if (!result || !matches()) return write({ status: "uncertain", reason: "uncertain", steps });
        steps = result.steps;
        if (result.status === "review") return write({ status: "review", reference, reason: "approval", steps });
        if (result.status === "confirmed" && result.answer) {
          const { answer } = result;
          completeLiveResponse(change, answer);
          if (result.passages?.some(p => Buffer.byteLength(p.text) > 8192))
            return write({ status: "refused", reason: "budget", steps });
          const citations = answer.citations.map((_, i) => {
            const passage = result.passages?.[i];
            if (!passage || !passage.text.trim()) throw Error("Invalid citation");
            const { path, revision, start, end, text } = passage;
            return { label: path + " @ " + revision + " [" + start + ", " + end + ")", text };
          });
          if (!matches()) throw Error("Scope changed");
          const { provider, model, authority } = offer;
          const reply: LiveReply = { ...answer, mode, provider, model, authority, session: objective!, steps: result.steps, citations };
          return write({ status: "ready", steps, reply });
        }
        const reason = result.reason;
        if (["uncertain", "cancelled", "timeout"].includes(reason))
          return write({ status: "uncertain", reason: "uncertain", steps });
        write({ status: "refused", steps, reason: reason === "unsupported" ? "scope" :
          ["expired", "budget", "invalid", "permission"].includes(reason) ? reason : "unavailable" });
      } catch { write({ status: "uncertain", reason: "uncertain", steps }); }
    }
    function desk() {
      if (current.saved?.value.status !== "review" || !current.saved.value.reference) return;
      const session = resolve(current.saved.value.reference);
      if ("loop" in session) return session.loop.reviews(session.reference)?.provider;
    }
    return { run, desk };
  }
  const reviews: ReviewProvider = {
    list: (...args) => active()?.desk()?.list(...args) ?? [],
    detail: (...args) => active()?.desk()?.detail(...args),
    submit: (...args) => active()?.desk()?.submit(...args) ?? false,
  };
  return { catalogue, reviews, tick: () => active()?.run(false), processReview: () => active()?.run(true) };
}
