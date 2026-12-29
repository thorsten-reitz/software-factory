// The installed process constructs the same SessionHost as the supervised
// loop. The browser can supply a question, never a grant or a source plan.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { documentStore } from "../admin/workspace-document-store.ts";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { registerSession, sessionKey } from "./agent-limits.ts";
import { credentialFree } from "./workbench-credential-check.ts";
import { currentConfig, type Config } from "./config.ts";
import { decideFossSession, screeningBinding, type FossSession } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { localPolicy } from "./security-local.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { currentObjective, savedConversation, type Subject } from "./workbench-conversation.ts";
import type { IssueCheck } from "./workbench-bridge.ts";
import type { Registration } from "./workbench-conversation-worker.ts";
import { workbenchEligibility } from "./workbench-eligibility.ts";
import { catalogueSession, installedApproval, requireApproval, sourceDocument,
  type InstalledProfile } from "./workbench-installed-approval.ts";
import { registeredSummary, type RegisteredModel } from "./workbench-registration.ts";
import type { SessionHost, SessionTask } from "./workbench-session.ts";
import type { State } from "./workbench-session-plan.ts";
import { sessionStore } from "./workbench-session-store.ts";
import { sourcePolicy, type SourceHost, type SourcePlan } from "./workbench-source-policy.ts";
import { selectionPins, type SavedSelection } from "./workbench-source-selection.ts";
import { releaseBinding, workbenchSources } from "./workbench-sources.ts";

export { credentialFree };
export { decideInstalledProfile, type InstalledProfile } from "./workbench-installed-approval.ts";
type Host = {
  load: () => Config; actor: string; model: RegisteredModel; profile: () => InstalledProfile | undefined;
  current?: () => boolean; refreshIssue: (query: IssueCheck) => Promise<boolean>; now?: () => number;
  scanner?: (bytes: Uint8Array) => boolean;
};

export function installedHost(options: Host): Registration & { subject: Subject } {
  const { actor, model, now = Date.now, scanner = credentialFree } = options;
  const { catalogue, settings, adapter, tools } = model;
  const target = registeredSummary(model);
  const { destination, audience } = catalogue.routes.model!;
  const initial = structuredClone(options.profile());
  requireApproval(initial && typeof options.refreshIssue === "function");
  const { dataDir } = options.load();
  const load = () => {
    const cfg = currentConfig(options.load());
    requireApproval(cfg.dataDir === dataDir);
    return cfg;
  };
  const { binding, limits, item, resources, grantRevision, review } = initial;
  const { repo, project, number } = item;
  const { approval, owners } = installedApproval(load(), initial, target, now());
  requireApproval(initial.members.includes(actor) && model.members.includes(actor));
  const decision = workbenchEligibility(load(), initial, model, now());
  const eligibility = decision.revision;
  const rules = new Set(resources.flatMap(r => r.pin.handling.deploymentRules ?? []));
  function eligible(revision: string | undefined, sourceRules: string[]) {
    return revision === eligibility && sourceRules.every(id => rules.has(id)) &&
      workbenchEligibility(load(), initial!, model, now()).revision === eligibility;
  }
  const service = "workbench-assistant";
  const excluded = ["customer", "experiments"];
  function authorised() {
    const profile = options.profile();
    requireApproval(profile && profile.members.includes(actor) && model.members.includes(actor) &&
      (!options.current || options.current()) &&
      fingerprint(adapter.catalogue() ?? null) === fingerprint(catalogue) &&
      installedApproval(load(), profile, target, now()).approval === approval && eligible(eligibility, []));
  }

  // This pilot permits only the contributor's own draft with no unknown,
  // detached or cross-project contributors. A changed base invalidates pickup.
  function read() {
    authorised();
    const cfg = load(), member = workspacePrincipal(cfg, actor);
    const grant = member?.repositories.find(r => r.repo === repo && r.answer);
    requireApproval(member?.revision === binding && grant && grant.projects.includes(project));
    const generations = projectGenerations(cfg, binding);
    const policy = workspaceSecurity(load, actor, localPolicy(cfg, { now })).resolve({
      revision: binding, project, repo, workItem: policyWorkItem(repo, "issue", number), action: "edit-offline",
    });
    requireApproval(policy.ready);
    const saved = savedConversation(cfg, item, policy.policyRevision);
    const store = documentStore(dataDir, item);
    const state = store.read(undefined, (projects, lineage) => {
      requireApproval(!lineage && projects.every(p => grant.projects.includes(p.id) && generations.get(p.id) === p.generation));
    });
    requireApproval(state && state.document.version === saved.document.version &&
      saved.document.sourceRevision === item.sourceRevision && !saved.pins.length &&
      state.history.every(v => v.author.toLowerCase() === actor) && !store.experimentHistory(actor).promotions.length);
    // A human's acceptance is not a new classification. An accepted model
    // edit retains its witnessed origin and cannot cross account boundaries.
    for (const turn of saved.turns.values()) {
      if (!turn.live || !turn.hunks.some(h => h.state === "accepted")) continue;
      const original = sessionStore<State>(cfg, sessionKey(turn.live.session)).read()?.value;
      requireApproval(original?.status === "confirmed" && original.session.actor === actor &&
        original.session.approval === approval && original.session.eligibility === eligibility &&
        currentObjective(cfg, turn.live.session));
    }
    return { saved, policy: policy.policyRevision };
  }

  const { saved, policy } = read();
  const subject: Subject = { actor, binding, item: { ...item, revision: saved.base } };
  const funding = model.funding?.offer({ actor, binding, limits, project, repo, issue: number,
    itemRevision: fingerprint(subject.item), expiresAt: initial.expiresAt });
  requireApproval(!model.funding || funding);
  const expiresAt = funding?.expiresAt ?? initial.expiresAt;
  const document: SavedSelection = { item: subject.item, kind: "saved", text: saved.document.text, contributors: [] };
  function current() {
    try {
      const live = read();
      return live.policy === policy && live.saved.base === saved.base && (!funding || funding.current());
    } catch { return false; }
  }
  const plan = (session: string): SourcePlan => ({
    version: 1, session, actor, binding, service, item: subject.item,
    ...(eligibility && { eligibility }),
    deployment: catalogue.deployment, installation: catalogue.target, catalogueDigest: fingerprint(catalogue),
    provider: catalogue.provider, model: catalogue.model, destination, audience, expiresAt,
    resources: resources.map(r => r.pin), complete: true,
  });
  function sourceFor(p: SourcePlan, task?: SessionTask): SourceHost {
    const releases = new Set<string>();
    if (task) {
      const pins = selectionPins(p.item, document, task.input);
      releases.add(releaseBinding(p, "selection", pins.selectionPin));
      releases.add(releaseBinding(p, "instruction", pins.instructionPin));
    }
    return {
      target: { load, actor, project, binding, catalogue: adapter.catalogue, resolve: () => p.item },
      now, eligible, reviewed: () => p, grantRevision: name => name === repo ? grantRevision : undefined,
      current: (id, reader, caller) => reader === actor && caller === service ? p.resources.find(r => r.id === id) : undefined,
      load(pin) {
        const entry = resources.find(r => fingerprint(r.pin) === fingerprint(pin));
        if (entry && current()) return sourceDocument(pin, entry.text);
      },
      saved: () => document,
      release: key => releases.has(key) ? {
        binding: key, expiresAt, handling: { categories: [initial.questionClass], obligations: [],
          destinations: [destination], audiences: [audience] },
      } : undefined,
    };
  }

  function check(task: SessionTask) {
    if (decision.actions && (!task.action || !decision.actions.includes(task.action))) return "permission";
    if (!current() || fingerprint(task.limits) !== fingerprint(limits) || fingerprint(task.tools) !== fingerprint(tools))
      return "permission";
    try {
      for (const text of [task.input.instruction, task.input.selection, ...resources.map(r => r.text)]) {
        const result = scanner(Buffer.from(text));
        if (result !== true) return result === false ? "credential-content" : "scanner";
      }
    } catch { return "scanner"; }
  }

  function sessionHost(request: string, task: SessionTask, previous?: State, consent?: string): SessionHost {
    requireApproval(/^[a-f0-9]{64}$/.test(request));
    const bound = funding ? funding.bind(request, task, previous?.attribution?.funding?.consent ? request : consent) : adapter;
    if (funding) {
      const receipt = bound.attribution();
      requireApproval(receipt?.funding && (!previous || fingerprint(previous.attribution) === fingerprint(receipt)));
    }
    const p = plan(request);
    const source = sourceFor(p, task);
    const cfg = load();
    if (!previous) registerSession(cfg, { session: request, repo, issue: number, owner: actor });
    const sources = workbenchSources(source, { session: true });
    const prompt = sources.propose(task.input, []);
    const input = prompt && sources.modelInput(prompt);
    requireApproval(input);
    const session: FossSession = {
      revision: initial.rule, approval, purpose: "workbench", service, session: request, actor, binding,
      ...(eligibility && { eligibility, eligibleAction: task.action }),
      item: { ...item, revision: subject.item.revision }, deployment: p.deployment,
      installation: p.installation, provider: p.provider, model: p.model, registration: catalogue.revision,
      catalogueDigest: p.catalogueDigest, destination, audience, operations: ["model", "source-read"],
      classifications: ["public", "synthetic"], sources: [...input.sources, ...p.resources.flatMap(pin => {
        const inventory = sources.inventory(pin.id);
        requireApproval(inventory);
        return [inventory.root, inventory.origin];
      })],
      maxCalls: limits.turns + limits.tools, maxBytes: limits.bytes, expiresAt,
    };
    requireApproval(current());
    if (previous) requireApproval(fingerprint(previous.session) === fingerprint(session));
    else {
      // Materialise the exact session from the verified, unexpired standing
      // decisions only. A reviewer is never inferred from the initiator.
      for (const { reviewer, project } of owners)
        decideFossSession(cfg, reviewer, project, session, "adopt", now());
    }
    const screened = new Map<string, string>();
    const visible = (reader: string) => {
      const member = workspacePrincipal(load(), reader);
      return current() && member?.revision === binding &&
        member.repositories.some(r => r.repo === repo && r.projects.includes(project) && r.answer);
    };
    // The execution loop installs its own exact request, provenance registry
    // and claimed receiver. Do not permit an unguarded fallback.
    const unavailable = (): never => { throw Error("Session operation required"); };
    return {
      session: () => session, source, adapter: bound, current,
      refreshIssue: () => options.refreshIssue({ actor, binding, item }),
      sourceBytes: pin => {
        const resource = resources.find(r => fingerprint(r.pin) === fingerprint(pin));
        return resource && Buffer.byteLength(resource.text);
      },
      authority: {
        load, now, visible, lookup: unavailable, lineage: unavailable, receive: unavailable,
        review: {
          rule: () => ({ revision: approval, expiresAt, independent: true, exclusions: excluded,
            disclosures: [{ id: "FOSS-DISCLOSURE", revision: 1 }], ...(review === "exact" && { require: "exact" as const }) }),
          inspect: visible,
        },
        assistance: { eligible, session: () => session, resolve: source.target.resolve, catalogue: adapter.catalogue,
          grantRevision: source.grantRevision, screened: request => screened.get(request) },
      },
      policy(record) {
        const access = current() && sourcePolicy(source, p).projects.includes(project);
        return {
          resourceAccess: access, workflow: access && record.session === request && record.initiator.user === actor,
          limits: [], evidence: [],
          inventory: { models: [p.provider + "/" + p.model], destinations: [destination], tools: [] },
          ...(record.operation === "model" && { target: { routine: true, audience, publication: false, visibility: "private" } }),
        };
      },
      screen(facts) {
        const { request, payload, args } = facts.record;
        screened.delete(request);
        try {
          if (scanner(payload) === true && (!args || scanner(args) === true))
            screened.set(request, screeningBinding(session, facts));
        } catch { /* No binding means the action service denies dispatch. */ }
      },
    };
  }
  return {
    subject, approval, mode: "live", limits, tools, settings, excluded,
    ...(decision.actions && { actions: [...decision.actions] }),
    ...(model.funding && { billing: { ownerType: model.funding.summary.ownerType,
      projects: model.funding.summary.projects, expiresAt } }),
    source: sourceFor(plan(catalogueSession(approval, actor))),
    policy: () => current() ? policy : undefined,
    release: (s, task, chosen) => fingerprint(s) === fingerprint(subject) &&
      fingerprint(chosen) === fingerprint(settings) && !check(task),
    prepare(s, request, task, chosen, _parent, consent) {
      if (fingerprint(s) !== fingerprint(subject) || fingerprint(chosen) !== fingerprint(settings)) return { reason: "scope" };
      const reason = check(task);
      if (reason) return { reason };
      try { return sessionHost(request, task, undefined, consent); } catch { return { reason: "permission" }; }
    },
    lookup(request) {
      try {
        const state = sessionStore<State>(load(), sessionKey(request)).read()?.value;
        if (state?.session.session === request && !check(state.task)) return sessionHost(request, state.task, state);
      } catch { /* A damaged or stale checkpoint cannot supply authority. */ }
    },
  };
}
