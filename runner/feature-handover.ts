// #137 bridges the reviewed feature to #242 and the #195 reader. The admin
// writes only a witnessed request. A runner must independently resolve the
// immutable draft, reviewed source and current authority before consumption.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { contributionStore, linked, uuid } from "../admin/workspace-contribution-store.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import {
  specificationPin, specifications,
  type Handover, type HandoverProvider, type HandoverScope, type SpecificationRef,
} from "../admin/workspace-handover.ts";
import { specificationLinks } from "../admin/workspace-specification-links.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { currentConfig, type Config } from "./config.ts";
import { reservation } from "./handover-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import {
  confirmHandover, handoverRecords, previewHandover, reconcileHandover, type HandoverHost,
} from "./supervised-handover.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type FeatureJob = {
  actor: string; project: string; generation: string; repo: string; draft: string; version: number;
};
export type FeatureInput = FeatureJob & {
  repoId: string; delivery?: string; deliveryRevision?: number; work: number; path: string; commit: string;
  defaultBranch: string; spec: string; title: string; body: string; validation: string; origin?: string;
};
type Issue = NonNullable<Handover["issue"]>;
type Plan = NonNullable<ReturnType<HandoverHost["resolve"]>>;
type Check = ReturnType<typeof previewHandover>;
type Review = Omit<Check, "confirmation"> & { confirmation?: string; audience?: string; label?: string };
type State = "requested" | "pending" | "confirmed" | "held" | "conflict" | "stale";
type Status = { state: State | "none"; issue?: Issue; next: "owner" | "runner" | "operator" | "clarification" };
type Entry = {
  job: FeatureJob; pin: string; request: string; reviewed: string; confirmation: string;
  edge: number; at: number; state: State;
};
export type FeatureHandoverHost = {
  load(): Config;
  registry: HandoverHost["registry"];
  // Independently resolve the exact merged specification, disclosure
  // evidence and policy. A client cannot register its own provenance.
  plan(input: FeatureInput): Plan | undefined;
  sources: Omit<HandoverProvider, "records">;
  archive(pin: string): SpecificationRef | undefined;
  receiver(ref: SpecificationRef): HandoverHost["producer"];
  // Fresh read of the typed destination, separate from the submit receipt.
  issue(scope: HandoverScope, issue: Issue): { source: Issue; clarification: boolean } | undefined;
};

const pointer = ({ actor, project, generation, repo, draft, version }: FeatureJob): FeatureJob =>
  ({ actor, project, generation, repo, draft, version });
const same = (a: FeatureJob, b: FeatureJob) => fingerprint(pointer(a)) === fingerprint(pointer(b));
const active = (row: Entry) => row.state === "requested" || row.state === "pending";
const unavailable: Omit<Check, "confirmation"> = {
  format: "factory-handover-route/v1", route: "held", reason: "unavailable", pending: [], approvals: [],
};

function journal(cfg: Config, repo: string) {
  return sessionStore<Entry[]>(cfg, fingerprint(["feature-handover/v1", repo.toLowerCase()]));
}

function scopeOf(cfg: Config, job: FeatureJob) {
  const { project, generation, repo, actor } = job;
  if (!uuid(job.draft) || !Number.isSafeInteger(job.version) || job.version < 1) return;
  const member = workspacePrincipal(cfg, actor);
  const grant = member?.repositories.find(r => r.repo === repo && r.projects.includes(project));
  if (!member || !grant?.answer || projectGenerations(cfg, member.revision).get(project) !== generation) return;
  const scope = { project, generation, repo, projects: grant.projects, login: actor.toLowerCase() };
  return { scope, revision: member.revision };
}

function deliveryVersion(cfg: Config, input: FeatureInput) {
  if (!input.delivery) return;
  const plan = deliveryStore(cfg.dataDir, input.project, input.generation).detail(input.delivery);
  if (plan?.state !== "planned" || plan.revision !== input.deliveryRevision) throw Error("Delivery changed");
  return plan.revision;
}

function edgeState(cfg: Config, input: FeatureInput, pin: string) {
  if (!input.delivery) return 0;
  const store = contributionStore(cfg.dataDir, input.project, input.generation, "spec");
  const edge = store.index().find(e => e.delivery === input.delivery && e.source.sourceId === pin);
  return edge ? store.history(edge).length : 0;
}

// Link once to the specification, not separately to each offering or to
// the eventual issue. A later manual unlink is never undone by replay.
function attribute(cfg: Config, input: FeatureInput, row: Entry, provider: HandoverProvider) {
  if (!input.delivery) return true;
  const { actor, project, generation, repo, repoId, delivery } = input;
  const access = scopeOf(cfg, input);
  if (!access) return false;
  const source = () => {
    const current = scopeOf(currentConfig(cfg), input);
    if (current?.revision !== access.revision) throw Error("Access changed");
    const key = repo.toLowerCase();
    return specificationLinks(provider, actor, project, generation, new Map([[key, current.scope]])).resolve({
      type: "spec", project, repo: key, number: null, id: row.pin, binding: { repoId, generation },
    });
  };
  const spec = source(), planRevision = deliveryVersion(cfg, input)!;
  const store = contributionStore(cfg.dataDir, project, generation, "spec");
  const result = store.save(actor, access.revision, delivery, spec, {
    action: "link", base: row.edge, sourceRevision: spec.sourceRevision,
    requestId: fingerprint(["feature-delivery", row.confirmation]), planRevision,
  }, () => {
    if (source().sourceRevision !== spec.sourceRevision) throw Error("Source changed");
    return deliveryVersion(cfg, input)!;
  });
  return !("collision" in result) && linked(result.edge) && result.edge.events.length <= row.edge + 1;
}

export function featureHandover(host: FeatureHandoverHost) {
  const root = host.load().dataDir;
  const cfg = () => {
    const live = currentConfig(host.load());
    if (live.dataDir !== root) throw Error("Feature host changed");
    return live;
  };
  const handovers: HandoverProvider = {
    list: (s, pins) => host.sources.list(s, pins),
    provenance: s => host.sources.provenance(s),
    history: (s, item) => host.sources.history(s, item),
    records(s, pin) {
      const ref = host.sources.list(s, [pin]).find(r => specificationPin(r) === pin);
      if (!ref || ref.project !== s.project || ref.generation !== s.generation || ref.repo !== s.repo) return [];
      return handoverRecords(cfg(), ref);
    },
  };

  function resolve(input: FeatureInput) {
    if (!scopeOf(cfg(), input)) return;
    const plan = host.plan(input), ref = plan?.ref;
    if (!plan || !ref || !input.validation ||
        input.deliveryRevision !== deliveryVersion(cfg(), input) || ref.project !== input.project ||
        ref.generation !== input.generation || ref.repo !== input.repo || ref.repoId !== input.repoId ||
        ref.work !== input.work || ref.path !== input.path || ref.commit !== input.commit ||
        plan.defaultBranch !== input.defaultBranch || plan.contentDigest !== digest(input.spec) ||
        plan.delivery !== input.delivery || plan.title !== input.title || plan.body !== input.body) return;
    return plan;
  }
  function adapter(input: FeatureInput, plan: Plan): HandoverHost {
    return { actor: input.actor, load: cfg, registry: host.registry, sources: handovers,
      resolve: () => resolve(input), producer: host.receiver(plan.ref) };
  }
  function prepare(input: FeatureInput) {
    const plan = resolve(input);
    if (!plan) return;
    const pin = specificationPin(plan.ref);
    const route = adapter(input, plan);
    const { confirmation, ...checked } = previewHandover(route);
    const view = checked.scope ? { ...checked, audience: plan.audience, label: cfg().label } : checked;
    if (!confirmation) return { view };
    const store = journal(cfg(), input.repo), before = store.read(), entries = before?.value ?? [];
    if (entries.some(row => (same(row.job, input) || row.pin === pin) && (active(row) || row.state === "confirmed")))
      return { view: { ...unavailable, reason: "pending" as const } };
    const edge = edgeState(cfg(), input, pin), reviewed = fingerprint(input);
    const proof = fingerprint(["feature-confirm/v1", reviewed, confirmation, edge, entries.length]);
    const entry: Entry = {
      job: pointer(input), pin, request: confirmation.request, reviewed, confirmation: proof,
      edge, at: Date.now(), state: "requested",
    };
    return { view: { ...view, confirmation: proof }, entry, store, before, entries };
  }
  function preview(input: FeatureInput): Review {
    try { return prepare(input)?.view ?? unavailable; }
    catch { return unavailable; }
  }
  function request(input: FeatureInput, confirmation: string) {
    try {
      if (!scopeOf(cfg(), input) || !confirmation) return false;
      const previous = journal(cfg(), input.repo).read()?.value.find(row => row.confirmation === confirmation);
      if (previous) return previous.reviewed === fingerprint(input) && (active(previous) || previous.state === "confirmed");
      const review = prepare(input);
      if (!review?.entry || confirmation !== review.entry.confirmation) return false;
      const { store, before, entries, entry } = review;
      const version = before?.version ?? 0;
      // Reserve room for an uncertain dispatch and a terminal checkpoint.
      if (version + 3 + 2 * entries.filter(active).length > store.slots) return false;
      return store.append(version, [...entries, entry], entry.at);
    } catch { return false; }
  }
  function status(job: FeatureJob): Status {
    const held: Status = { state: "held", next: "operator" };
    try {
      const access = scopeOf(cfg(), job);
      if (!access) return held;
      const row = journal(cfg(), job.repo).read()?.value.findLast(r => same(r.job, job));
      if (!row) return { state: "none", next: "owner" };
      if (row.state !== "confirmed") return { state: row.state,
        next: active(row) ? "runner" : row.state === "stale" ? "owner" : "operator" };
      const spec = specifications(handovers, access.scope, [row.pin])[0];
      if (!spec?.issue) return held;
      const live = host.issue(access.scope, spec.issue);
      if (!live || fingerprint(live.source) !== fingerprint(spec.issue)) return held;
      return { state: "confirmed", next: live.clarification ? "clarification" : "runner", issue: spec.issue };
    } catch { return held; }
  }

  async function dispatch(row: Entry, reload: (job: FeatureJob) => Promise<FeatureInput | undefined>): Promise<State> {
    const ref = host.archive(row.pin);
    if (!ref || specificationPin(ref) !== row.pin || ref.repo !== row.job.repo) return "held";
    const prior = reservation(cfg(), ref.repo, row.pin);
    if (prior) {
      if (prior.request !== row.request || prior.conflict) return "conflict";
      const receiver = host.receiver(ref);
      // Recovery is strictly observational, even after head or grant change.
      if (!receiver) return "pending";
      const result = reconcileHandover(cfg(), ref, receiver);
      return result === "held" ? "pending" : result;
    }
    if (row.state === "pending") return "conflict";
    const input = await reload(structuredClone(row.job));
    if (!input || fingerprint(input) !== row.reviewed) return "stale";
    // Another runner may have settled this entry while reloading the
    // default branch. Never re-open a withdrawn or superseded request.
    const current = journal(cfg(), row.job.repo).read()?.value.find(r => r.confirmation === row.confirmation);
    if (current?.state !== "requested") return "held";
    const plan = resolve(input);
    if (!plan || specificationPin(plan.ref) !== row.pin) return "stale";
    const route = adapter(input, plan);
    const check = previewHandover(route);
    if (!check.confirmation || check.confirmation.request !== row.request) return "stale";
    if (!attribute(cfg(), input, row, handovers)) return "stale";
    const result = await confirmHandover(route, check.confirmation);
    return result === "cancelled" ? "held" : result;
  }

  async function tick(reload: (job: FeatureJob) => Promise<FeatureInput | undefined>) {
    for (const repo of cfg().repos) {
      const store = journal(cfg(), repo);
      const batch = store.read()?.value.filter(active) ?? [];
      for (const row of batch) {
        const state = await dispatch(row, reload).catch(() => "held" as const);
        if (row.state === state) continue;
        const current = store.read();
        const found = current?.value.find(r => r.confirmation === row.confirmation);
        if (!current || !found || found.state !== row.state) continue;
        // A concurrent worker can be between reservation and observation.
        // Never replace that interval with a failed dispatch or send again.
        const prior = reservation(cfg(), repo, row.pin);
        found.state = prior?.request === row.request && !prior.conflict && state !== "confirmed" ? "pending" : state;
        store.append(current.version, current.value, Date.now());
      }
    }
  }
  return { preview, request, status, tick, handovers };
}
export type FeatureHandover = ReturnType<typeof featureHandover>;
