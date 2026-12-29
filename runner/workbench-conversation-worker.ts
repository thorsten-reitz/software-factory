// One worker per reviewed actor and issue. The workspace gets only catalogue
// metadata and the existing My Work review provider. Neither can start a run.
import { completeLiveResponse, type LiveReply } from "../admin/workspace-assistant.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import type { ReviewProvider } from "./action-reviews.ts";
import { sessionLimited } from "./agent-limits.ts";
import type { ContinuationSettings } from "./execution-scope.ts";
import { fossSessionRevoked } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { offerId } from "./workbench-choice.ts";
import {
  conversationInbox, currentObjective, followUp, savedConversation, type Offer, type Subject, type Update,
} from "./workbench-conversation.ts";
import { controls, restricted, type Recovery, type Route } from "./workbench-recovery.ts";
import { workbenchSession, type SessionHost, type SessionOperation, type SessionTask, type SessionView } from "./workbench-session.ts";
import { sourcePolicy, type SourceHost } from "./workbench-source-policy.ts";

export type Registration = {
  actions?: Offer["actions"];
  billing?: Offer["billing"];
  approval?: string;
  pickup?: string;
  draining?: () => boolean;
  peers?: () => Registration[];
  source: SourceHost; mode: Offer["mode"]; limits: SessionTask["limits"]; tools: SessionTask["tools"];
  settings: ContinuationSettings;
  alternatives?: () => { source: SourceHost; settings: ContinuationSettings }[];
  // Explicit release of the exact selected text and new instruction.
  release?: (subject: Subject, task: SessionTask, settings: ContinuationSettings) => boolean;
  excluded: string[];
  // Re-evaluate the issue, local policy and saved contributors before every
  // operation. Refuse missing or independently restricted input at the host.
  policy: () => string | undefined;
  // Resolve the same independently registered objective on recovery.
  prepare: (subject: Subject, request: string, task: SessionTask, settings: ContinuationSettings, retryOf?: string, consent?: string) =>
    SessionHost | { reason: "excluded" | "scope" | "permission" | "scanner" | "credential-content" };
  // Read-only lookup for the review desk. It cannot register an objective.
  lookup: (request: string) => SessionHost | undefined;
};

export function conversationWorker(registration: Registration) {
  const { source, mode, limits, tools } = registration;
  function inspect(host = source, owner = registration) {
    const plan = host.reviewed(), policy = owner.policy();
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
      audience, expires, limits, tools, plan.resources, owner.excluded, evidence, pins.map(p => p.evidence),
      ...(owner.approval ? [owner.approval] : [])]);
    const offer = { mode, authority, projects, provider, model, limits, expires, audience: [audience, destination],
      ...(owner.actions && { actions: owner.actions }),
      sources, excluded: registration.excluded, ...(owner.billing && { billing: owner.billing }) };
    const resources = plan.resources.map((r, index) => ({ id: r.id, label: sources[index],
      identity: fingerprint([r.repoId, r.kind, r.kind === "issue" ? r.number : r.path]) }));
    return { cfg, subject, offer, saved, resources, owner };
  }
  type Inspection = NonNullable<ReturnType<typeof inspect>>;
  function routesFor(row: Inspection) {
    const routes: Route[] = [], owners = new Map<string, Registration>();
    function add(inspection: Inspection, raw: ContinuationSettings) {
      const { provider, model, driver, effort } = raw;
      const { authority, audience: [audience, destination] } = inspection.offer;
      if (provider !== inspection.offer.provider || model !== inspection.offer.model ||
          ![driver, effort].every(s => typeof s === "string" && /^[a-zA-Z0-9._:-]{1,100}$/.test(s)) ||
          fingerprint(row.subject) !== fingerprint(inspection.subject) ||
          fingerprint(row.resources) !== fingerprint(inspection.resources) ||
          fingerprint(row.offer.projects) !== fingerprint(inspection.offer.projects)) return;
      const settings = { provider, model, driver, effort };
      const id = fingerprint([settings, authority]);
      if (!owners.has(id)) {
        const peer = inspection.owner;
        const scoped = peer !== registration ? {
          ...(peer.pickup && { pickup: peer.pickup }), ...(peer.billing && { billing: structuredClone(peer.billing) }),
          ...(peer.actions && { actions: [...peer.actions] }),
        } : {};
        routes.push({ id, settings, authority, audience, destination, ...scoped });
        owners.set(id, inspection.owner);
      }
    }
    add(row, registration.settings);
    if (!routes.length) throw Error("Registration unavailable");
    // Native variants share a host. Restricted and billed changes instead
    // require an independent, authorised registration for the fresh session.
    const variants = registration.actions || registration.billing ? [] : registration.alternatives?.().slice(0, 8) ?? [];
    for (const option of variants) {
      try {
        const candidate = inspect(option.source);
        if (candidate) add(candidate, option.settings);
      } catch { /* Withhold an unavailable alternative. */ }
    }
    // A retry may change the account behind the same model. Resolve the
    // complete registration by route, never by matching the model name.
    for (const peer of registration.peers?.() ?? []) {
      try {
        if (peer.mode !== mode) continue;
        if (fingerprint([peer.limits, peer.tools]) !== fingerprint([limits, tools])) continue;
        const candidate = inspect(peer.source, peer);
        if (candidate) add(candidate, peer.settings);
      } catch { /* A withdrawn peer cannot disable an independent session. */ }
    }
    return { routes, owners };
  }
  function offered(row: Inspection, { routes, owners } = routesFor(row)): Offer {
    const recovery: Recovery = {
      ...(registration.pickup && { pickup: registration.pickup }),
      resources: row.resources, tools, routes, now: source.now,
      verify(key, record, cuts) {
        try {
          const selected = owners.get(record.settings!);
          const host = selected?.lookup(key);
          if (!host || host.session().session !== record.session || !record.checkpoint ||
              !recovery.routes.some(r => r.id === record.settings && r.authority === inspect(host.source, selected)?.offer.authority))
            return false;
          return workbenchSession({ ...host, guard: step => restricted(recovery, cuts, step) ?
            "restricted" : host.guard?.(step) ?? "allow" }).canResume(record.reference!, record.checkpoint);
        } catch { return false; }
      },
      release(change, route, from) {
        const { action, lang, selection, start, end, prompt: instruction } = change;
        if (change.version !== row.saved.document.version || row.saved.document.text.slice(start, end) !== selection)
          return false;
        const task = { action, lang, input: { selection, start, end, instruction }, limits, tools };
        const permits = (candidate: Route) => {
          const owner = owners.get(candidate.id);
          return !!owner && owner.billing?.ownerType !== "personal" &&
            (!owner.actions || owner.actions.includes(action)) &&
            owner.release?.(structuredClone(row.subject), structuredClone(task), { ...candidate.settings }) === true;
        };
        // Both ends independently release the reviewed selection. A personal
        // account requires omission and fresh, request-specific consent.
        return permits(route) && (from.id === route.id || permits(from));
      },
    };
    return { ...structuredClone(row.offer), recovery, ...(registration.pickup && { pickup: registration.pickup }) };
  }
  function catalogue(subject: Subject) {
    try {
      const row = inspect();
      if (row && fingerprint(row.subject) === fingerprint(subject)) return offered(row);
    } catch { /* fail closed without disclosing source details */ }
  }

  function active() {
    try {
      const row = inspect();
      if (row) return open(row);
    } catch { /* Unsaved, offline, withheld or an unverifiable journal. */ }
  }
  function open(row: Inspection) {
    const { cfg, subject, saved } = row, choices = routesFor(row), offer = offered(row, choices);
    const prior = followUp(saved.events, saved.turns, offer.authority, saved.document.version);
    const decision = prior && currentObjective(cfg, prior.session) ? prior.answer : undefined;
    const { current, owner } = conversationInbox(cfg, subject, offer, decision);
    if (!current || !owner) return;
    const { change, journal, route, key, id, retry, ancestors } = current;
    const selected = choices.owners.get(route.id);
    if (!selected) return;
    const parentPlan = fingerprint(source.reviewed());
    const { action, lang, selection, start, end, prompt } = change;
    const instruction = !retry && decision ? JSON.stringify({ instruction: prompt, decision }) : prompt;
    const input = { start, end, selection, instruction };
    const task: SessionTask = { input, action, lang, tools, limits };
    let objective: string | undefined;
    function resolve(reference?: string) {
      if (saved.document.version !== change.version || saved.document.text.slice(start, end) !== selection)
        return { reason: "stale" };
      if (instruction.length > 4000) return { reason: "budget" };
      if (selected.actions && !selected.actions.includes(action)) return { reason: "permission" };
      const host = reference ? selected.lookup(key) :
        selected.prepare(structuredClone(subject), key, structuredClone(task), { ...route.settings }, retry?.parent,
          selected.billing?.ownerType === "personal" ? key : undefined);
      if (!host) return { reason: "unavailable" };
      if ("reason" in host) return host;
      objective = host.session().session;
      if (reference && (objective !== current.saved?.value.session || current.saved.value.settings !== route.id))
        return { reason: "permission" };
      const matches = () => {
        const parent = source.reviewed();
        if (!parent || fingerprint(parent) !== parentPlan || !currentObjective(cfg, parent.session) ||
            !ancestors.every(session => currentObjective(cfg, session)) ||
            (!retry && prior && decision && !currentObjective(cfg, prior.session))) return false;
        const same = (settings: ContinuationSettings) => fingerprint(settings) === fingerprint(route.settings);
        if (!same(selected.settings) && !(retry && registration.alternatives?.().some(o => same(o.settings))))
          return false;
        // This predicate runs again under the dispatch claim, including
        // after credential lookup. A preference change has no part in it.
        if (current.enrolled && current.enrolled !== offerId(subject, { ...offer, pickup: current.pickup,
          actions: registration.actions, billing: registration.billing }, decision)) return false;
        if (selected !== registration &&
            fingerprint([selected.actions, selected.billing]) !== fingerprint([route.actions, route.billing])) return false;
        if (selected.actions && !selected.actions.includes(action)) return false;
        if (retry?.transfer && (!current.from || !offer.recovery.release(change, route, current.from))) return false;
        const live = inspect(host.source, selected);
        return live?.offer.authority === route.authority && fingerprint(live.subject) === fingerprint(subject) &&
          fingerprint(host.session().item) === fingerprint(subject.item) && host.source.saved()?.text === saved.document.text;
      };
      if (!matches()) return { reason: "permission" };
      // Even an already claimed step must lose its authority on a concurrent
      // save or a policy change. Check at dispatch, independently of the
      // source resolver which checks each contributor during reconstruction.
      const loop = workbenchSession({ ...host, current: () => (!host.current || host.current()) && matches(),
        includePassages: true, guard: step => {
          const status = guard(step);
          return status === "allow" ? host.guard?.(step) ?? "allow" : status;
        }, onOperation: progress });
      const ref = reference ?? loop.register(task)?.reference;
      if (!ref) return { reason: "permission" };
      return { loop, reference: ref, matches };
    }
    const last = current.saved?.value;
    let version = current.saved?.version ?? 0, remaining = last?.remaining;
    let reference = last?.reference, attempt = last?.attempt ?? 0;
    let steps: Update["steps"] = last?.steps.filter(s => s.evidence) ?? [];
    const requests = controls(cfg, id);
    let fenced = false;
    function guard(step: SessionOperation) {
      if (fenced) return "stop";
      const flags = requests.read()?.value;
      if (flags?.stopped || flags?.retry) return "stop";
      if (registration.draining?.()) return "interrupt";
      const cuts = [...retry?.sources ?? [], ...flags?.cuts ?? []];
      return restricted(offer.recovery, cuts, step) ? "restricted" : "allow";
    }
    function write(value: Update) {
      const row = { ...value, reference, attempt, session: objective, settings: route.id, remaining };
      if (!journal.append(version, row, source.now())) {
        fenced = true;
        throw Error("Concurrent pickup");
      }
      version++;
    }
    function summary(step: SessionOperation, state: string, evidence?: string) {
      const labels = step.sources.map(id => offer.recovery.resources.find(r => r.id === id)?.label);
      if (labels.some(label => !label)) throw Error("Source changed");
      return { operation: step.operation, state, reference: step.request, evidence,
        ...(labels.length && { source: labels.join("\n") }),
        ...(step.destination && { destination: [step.provider, step.model, step.destination, step.audience].join(" · ") }) };
    }
    function progress(event: SessionOperation & { stage: "proposed" | "sent" | "confirmed"; evidence?: string; remaining?: SessionTask["limits"] }) {
      remaining = event.remaining ?? remaining;
      const row = summary(event, event.stage, event.evidence);
      steps = [...steps.filter(s => s.evidence), row];
      write({ status: "running", steps });
    }
    function finish(result: SessionView | undefined, matches: () => boolean) {
      if (!result || !matches()) return write({ status: "uncertain", reason: "uncertain", steps });
      attempt = result.attempts;
      remaining = result.remaining ?? remaining;
      const reason = result.reason;
      if (result.operations) steps = result.operations.map((op, i) => summary(op, "confirmed", result.steps[i].evidence));
      // A deadline after sending arrives as "uncertain". A plain timeout means that nothing left the host.
      const unknown = reason === "uncertain";
      if (result.pending) steps.push(summary(result.pending, unknown ? "unknown" :
        result.status === "review" ? "review" : result.pending.sent ? "sent" :
        reason === "cancelled" ? "cancelled" : "refused"));
      if (unknown) return write({ status: "uncertain", reason: "uncertain", steps });
      if (requests.read()?.value.stopped || reason === "cancelled")
        return write({ status: "stopped", reason: "cancelled", steps });
      if (result.status === "review") return write({ status: "review", reason: "approval", steps });
      if (result.status === "interrupted" && result.checkpoint)
        return write({ status: "interrupted", reason: "checkpoint", checkpoint: result.checkpoint, steps });
      if (reason === "restricted") return write({ status: "restricted", reason, steps });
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
        const { provider, model } = route.settings;
        const reply: LiveReply = { ...answer, mode, provider, model, authority: route.authority, session: objective!,
          steps: result.steps.map((s, i) => ({ ...s, source: steps[i]?.source, destination: steps[i]?.destination })),
          citations };
        return write({ status: "ready", steps, reply });
      }
      write({ status: "refused", steps, reason: reason === "unsupported" ? "scope" :
        ["expired", "budget", "invalid", "permission", "changed", "spending", "scanner", "credential-content"].includes(reason) ? reason : "unavailable" });
    }

    async function run(review: boolean) {
      if (owner.stopped || owner.changed || (review ? last?.status !== "review" : !!last && !owner.resuming)) return;
      objective = last?.session;
      if (owner.resuming && last && !offer.recovery.verify(key, last, owner.cuts)) {
        try { write({ ...last, reason: "changed" }); } catch { /* Another pickup won. */ }
        return;
      }
      if (!review) attempt++;
      // Exclusive pickup precedes registration, including a new attempt
      // for an explicit, version-bound resume. A refresh cannot win it.
      try { write({ status: "running", steps }); } catch { return; }
      // A previously unclaimed prompt must not start when the operator
      // brings a stopped service back. Verified checkpoints are separate.
      if (!last && (registration.pickup && (retry ? retry.pickup : current.pickup) !== registration.pickup ||
          retry && selected !== registration && retry.targetPickup !== selected.pickup))
        return write({ status: "refused", reason: "changed", steps });
      const controller = new AbortController();
      // A separate admin process can withdraw work while the provider is
      // awaiting a response. The guard also runs synchronously under claim.
      // A single failed read must not discard a call already paid for.
      let unreadable = 0;
      const watch = setInterval(() => {
        try {
          if (requests.read()?.value.stopped || objective && (sessionLimited(cfg, objective) || fossSessionRevoked(cfg, objective)))
            controller.abort();
          unreadable = 0;
        } catch { if (++unreadable >= 5) controller.abort(); }
      }, 150);
      watch.unref();
      try {
        if (requests.read()?.value.stopped) return write({ status: "stopped", reason: "cancelled", steps });
        const session = resolve(reference);
        if ("reason" in session) return write({ status: "refused", reason: session.reason, steps });
        reference = session.reference;
        if (reference === retry?.parent) throw Error("Reused session");
        const { loop, matches } = session;
        write({ status: "running", steps });
        if (review) loop.reviews(reference)?.process();
        const result = last ? await loop.resume(reference, controller.signal, last.checkpoint) :
          await loop.run(reference, controller.signal);
        finish(result, matches);
      } catch { if (!fenced) write({ status: "uncertain", reason: "uncertain", steps }); }
      finally { clearInterval(watch); }
    }

    // After fencing the old process, recover the last witnessed outcome.
    // No dispatch, registration, review or automatic resume on restart.
    function recover() {
      if (last?.status !== "running") return;
      objective = last.session;
      try {
        // Dispatch is impossible before the write that binds the reference.
        if (!reference) return write({ status: "stopped", reason: "cancelled", steps });
        const session = resolve(reference);
        if ("reason" in session) throw Error("Permission changed");
        finish(session.loop.view(reference), session.matches);
      } catch { if (!fenced) write({ status: "uncertain", reason: "uncertain", steps }); }
    }
    function desk() {
      if (owner.stopped || owner.changed || current.saved?.value.status !== "review" || !current.saved.value.reference) return;
      const session = resolve(current.saved.value.reference);
      if ("loop" in session) return session.loop.reviews(session.reference);
    }
    return { run, desk, recover };
  }
  const reviews: ReviewProvider = {
    list: (...args) => active()?.desk()?.provider.list(...args) ?? [],
    detail: (...args) => active()?.desk()?.provider.detail(...args),
    submit: (...args) => active()?.desk()?.provider.submit(...args) ?? false,
  };
  function describe() {
    const row = inspect();
    if (!row) return;
    const { cfg, subject, saved } = row, offer = offered(row);
    const prior = followUp(saved.events, saved.turns, offer.authority, saved.document.version);
    const decision = prior && currentObjective(cfg, prior.session) ? prior.answer : undefined;
    return { subject, offer, decision };
  }
  return { catalogue, describe, reviews, tick: () => active()?.run(false), processReview: () => active()?.run(true),
    async poll() {
      const work = active();
      if (!work) return;
      if (work.desk()?.submitted()) await work.run(true);
      else await work.run(false);
    },
    recover: () => active()?.recover() };
}
