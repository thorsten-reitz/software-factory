// The installed assistant has no runner loop, GitHub client, job environment
// or command RPC. Only its own poller may consume the request inboxes.
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { regular } from "./archive-files.ts";
import { currentConfig, loadConfig, type Config } from "./config.ts";
import { fundedModels } from "./inference-funding.ts";
import { deploymentInbox } from "./model-deployment-inbox.ts";
import type { DeploymentRegistry } from "./model-deployments.ts";
import { fingerprint } from "./security-action-storage.ts";
import { checkIssue, issueSocket, socketPath, type Available, type Metadata, type OperatorStatus, type Query } from "./workbench-bridge.ts";
import { offerId, type Placement, type ProjectChoices } from "./workbench-choice.ts";
import { defaultInbox, projectDefault } from "./workbench-defaults.ts";
import { conversationInbox } from "./workbench-conversation.ts";
import { conversationWorker, type Registration } from "./workbench-conversation-worker.ts";
import { EligibilityHold, workbenchEligibility } from "./workbench-eligibility.ts";
import { installedApproval } from "./workbench-installed-approval.ts";
import { installedHost, type InstalledProfile } from "./workbench-installed-host.ts";
import { registeredSummary, type installedModels, type RegisteredModel } from "./workbench-registration.ts";
import { assistanceStatus } from "./workbench-routing.ts";
import { installedUsage } from "./workbench-session-store.ts";
import { usageReport } from "./usage-report.ts";

const directory = "/etc/software-factory/assistant";
const profilesFile = join(directory, "profiles.json");
const modelsFile = join(directory, "models.json");
type Worker = ReturnType<typeof conversationWorker>;
type Options = {
  load: () => Config; models: ReturnType<typeof installedModels>; profiles: string; reader?: string;
  registry?: DeploymentRegistry;
};
type Entry = { worker: Worker; model: RegisteredModel; repo: string; actor: string };

function profiles(path: string): InstalledProfile[] {
  const list = JSON.parse(regular(path, 4 * 1024 * 1024, true).data.toString("utf8"));
  if (!Array.isArray(list) || list.length > 32) throw Error("Invalid profiles");
  const ids = list.map(({ item }) => fingerprint([item.repo.toLowerCase(), item.number]));
  if (ids.length !== new Set(ids).size) throw Error("Ambiguous profile");
  return list;
}

// Bind the exact activation and shared payer. A namesake, reactivation,
// changed grant or personal variant must never inherit this preference.
function activation(project: string, model: RegisteredModel) {
  if (model.funding?.summary.ownerType === "personal") return;
  return fingerprint(["project-deployment/v1", project, model.deploymentId, model.catalogue.revision]);
}

function placement(model: RegisteredModel): Placement {
  return { deployment: model.deploymentId, operator: model.placement?.operator ?? model.catalogue.provider,
    locations: model.placement?.locations ?? ["unspecified"] };
}

// Project a positive checkpoint check or release only for its precise
// arguments. The worker repeats the actual checks under the execution claim.
function project(cfg: Config, { worker, model }: Entry): Available | undefined {
  const row = worker.describe();
  if (!row) return;
  const { subject, decision, offer } = row;
  offer.id = offerId(subject, offer, decision);
  const { verify, release, now, ...meta } = offer.recovery;
  const resumes: string[] = [], releases: string[] = [];
  const recovery = { ...meta, now,
    verify(...args: Parameters<typeof verify>) {
      if (!verify(...args)) return false;
      resumes.push(fingerprint(args));
      return true;
    },
    release(...args: Parameters<typeof release>) {
      if (!release(...args)) return false;
      releases.push(fingerprint(args));
      return true;
    },
  };
  conversationInbox(cfg, subject, { ...offer, recovery }, decision).pending();
  return { subject, catalogue: model.catalogue, account: model.accountLabel,
    activation: activation(subject.item.project, model), placement: placement(model),
    offer: { ...offer, recovery: meta }, resumes, releases };
}

export function assistantService(options: Options) {
  const { load, models } = options;
  const deployments = options.registry && deploymentInbox(load, options.registry);
  const defaults = defaultInbox(load, (actor, project) => candidates(actor, project).map(o => o.id));
  // A stale, unclaimed request must not cross a restart or reactivation.
  const generations = new Map<string, string>();
  let running = false, draining = false, lastError: string | undefined;
  const held = new Map<string, string>();
  function inventory(reader?: string) {
    const cfg = currentConfig(load());
    const entries: Entry[] = [];
    let restricted = false;
    const initial = assistanceStatus(cfg);
    const result = (reason: string, rejected = 0) => ({ cfg, entries, reason, rejected });
    if (initial.reason !== "provider") return result(initial.reason);
    const { models: registry, rejected, reason } = models();
    if (!registry.length) return result(reason, rejected);
    // On the installed host the reader lives in admin's private systemd
    // runtime directory. A socket is necessary, never sufficient to send.
    if (process.platform !== "win32" && !lstatSync(options.reader ?? issueSocket, { throwIfNoEntry: false })?.isSocket())
      return result("service", rejected);
    let plans: InstalledProfile[];
    try { plans = profiles(options.profiles); } catch { return result("policy", rejected); }
    for (const plan of plans) {
      if (!Array.isArray(plan.members) || plan.members.length > 512 || !Array.isArray(plan.registrations)) continue;
      const item = fingerprint(plan.item);
      const profile = () => profiles(options.profiles).find(p => fingerprint(p.item) === item);
      for (const actor of new Set(plan.members)) {
        if (typeof actor !== "string" || reader && actor !== reader) continue;
        const hosts: Registration[] = [];
        for (const model of registry) {
          if (!model.members.includes(actor) || !plan.registrations.some(r => r?.catalogue?.revision === model.catalogue.revision))
            continue;
          try {
            const key = fingerprint([item, actor, model.catalogue.revision]);
            const generation = generations.get(key) ?? randomUUID();
            const current = () => generations.get(key) === generation && !!model.adapter.catalogue();
            generations.set(key, generation);
            const host: Registration = installedHost({ load, model, profile, actor, current,
              refreshIssue: query => checkIssue(query, options.reader) });
            host.pickup = generation;
            host.draining = () => draining;
            host.peers = () => hosts.filter(h => h !== host);
            hosts.push(host);
            entries.push({ worker: conversationWorker(host), model, repo: plan.item.repo, actor });
          } catch (error) { if (error instanceof EligibilityHold) restricted = true; }
        }
      }
    }
    return result(entries.length ? "ready" : restricted ? "eligibility" : "policy", rejected);
  }
  // Owner administration is independent of the author of a particular draft.
  // Limit the list to active, approved project registrations. Neither the
  // decision nor this list can grant the owner or another actor a live offer.
  function candidates(actor: string, project: string) {
    const cfg = currentConfig(load()), member = workspacePrincipal(cfg, actor);
    if (!member?.memberships.some(m => m.id === project && m.role === "owner")) return [];
    const plans = profiles(options.profiles).filter(p => p.item.project === project &&
      member.repositories.some(r => r.repo === p.item.repo && r.answer && r.projects.includes(project)));
    const choices = [];
    for (const model of models().models) {
      const id = activation(project, model);
      if (!id || assistanceStatus(cfg, model.adapter.catalogue).mode !== "live") continue;
      const target = registeredSummary(model);
      const approved = plans.some(p => {
        try {
          if (!p.members.some(m => model.members.includes(m))) return false;
          installedApproval(cfg, p, target, Date.now());
          workbenchEligibility(cfg, p, model, Date.now());
          return true;
        } catch { return false; }
      });
      if (approved) {
        const { deployment, operator } = placement(model);
        choices.push({ id, label: [model.catalogue.model, deployment, operator, model.accountLabel].join(" · ") });
      }
    }
    return choices;
  }

  function preference({ actor, project, requestId }: Extract<Query, { kind: "project-choice" }>): ProjectChoices | undefined {
    const cfg = currentConfig(load()), member = workspacePrincipal(cfg, actor);
    const role = member?.memberships.find(m => m.id === project)?.role;
    if (!role || role === "auditor") return;
    if (role !== "owner") return { project, ...projectDefault(cfg, project) };
    const view = defaults.view(actor, project, requestId);
    if (!view) return;
    const { expected, selected, result } = view;
    let options: { id: string; label: string }[] = [];
    // Clearing and reconciling a previous request need no catalogue.
    if (!requestId) try { options = candidates(actor, project); } catch { /* no candidates */ }
    if (defaults.view(actor, project)?.expected !== expected) return;
    return { project, expected, choice: selected, result,
      owner: { options, selected: options.some(o => o.id === selected) ? selected : undefined } };
  }

  function response(query: Query) {
    if (query.kind === "usage") return usageReport(load, query);
    if (query.kind === "project-choice") {
      if (Object.keys(query).some(k => !["kind", "actor", "project", "requestId"].includes(k))) return;
      return preference(query);
    }
    if (query.kind === "deployments") {
      if (Object.keys(query).some(k => !["kind", "actor", "requestId"].includes(k))) return;
      return deployments?.view(query.actor, query.requestId);
    }
    if (query.kind === "status") {
      const { cfg, entries, reason, rejected } = inventory();
      const offered = new Map<string, RegisteredModel>();
      for (const { worker, model } of entries) {
        try { if (worker.describe()) offered.set(model.catalogue.revision, model); } catch { /* denied */ }
      }
      const enabled = offered.size > 0;
      const status: OperatorStatus = { enabled, reason: !enabled && reason === "ready" ? "policy" : reason,
        models: [...offered.values()].map(({ catalogue, accountLabel, deploymentId }) =>
          ({ model: catalogue.model, accountLabel, deploymentId, revision: catalogue.revision })),
        held: held.size, lastError, rejected };
      try { status.usage = installedUsage(cfg); } catch { status.lastError = "unavailable"; }
      return status;
    }
    const { actor, kind } = query;
    const data: Metadata = { choices: [], reviews: [], reason: "access" };
    if (typeof actor !== "string" || !workspacePrincipal(load(), actor)) return data;
    const { cfg, entries, reason } = inventory(kind === "offers" ? actor : undefined);
    data.reason = reason;
    for (const entry of entries) {
      try {
        if (kind === "offers") {
          const choice = project(cfg, entry);
          if (choice) data.choices.push(choice);
        } else if (kind === "reviews") {
          const { worker, repo } = entry;
          for (const row of worker.reviews.list(actor, repo)) {
            const detail = worker.reviews.detail(actor, repo, row.issue, row.id);
            if (detail && !data.reviews.some(r => r.id === row.id)) data.reviews.push(detail);
          }
        }
      } catch { /* One unavailable item must not hide unrelated choices. */ }
    }
    if (kind === "offers" && !data.choices.length && reason === "ready") data.reason = "policy";
    return data;
  }

  async function tick() {
    if (draining) return;
    // A model call can be in flight for many polls. Process withdrawals
    // independently, before a worker claims another request.
    try { deployments?.tick(); } catch { lastError = "unavailable"; }
    try { defaults.tick(); } catch { lastError = "unavailable"; }
    if (running) return;
    running = true;
    try {
      const { entries, cfg } = inventory();
      // A catalogue query can introduce a new scope while a call is in
      // flight. Only retire generations covered by this poll's snapshot.
      const observed = new Map(generations);
      const live = new Set<string>(), pending = new Set<string>();
      for (const { worker } of entries) {
        if (draining) break;
        try {
          const view = worker.describe();
          if (!view) continue;
          const { subject, offer, decision } = view;
          live.add(offer.pickup!);
          const inbox = () => conversationInbox(cfg, subject, offer, decision);
          const before = inbox();
          if (!before.current) continue;
          if (before.current.saved?.value.status === "running") worker.recover();
          else if (!before.current.saved || before.owner?.resuming || before.current.saved.value.status === "review")
            await worker.poll();
          const after = inbox().current;
          const state = after?.saved?.value;
          if (state && ["uncertain", "refused", "restricted", "review", "interrupted"].includes(state.status)) {
            const reason = state.reason ?? "unavailable";
            pending.add(after!.id);
            if (held.get(after!.id) !== reason && state.status !== "review") lastError = reason;
            held.set(after!.id, reason);
          } else if (after) held.delete(after.id);
        } catch { lastError = "unavailable"; }
      }
      for (const [key, generation] of observed) if (!live.has(generation)) generations.delete(key);
      for (const id of held.keys()) if (!pending.has(id)) held.delete(id);
    } catch {
      generations.clear();
      lastError = "unavailable";
    } finally { running = false; }
  }
  return { tick, response, drain() { draining = true; options.registry?.drain?.(); } };
}

// RuntimeDirectory is 0700 and created afresh by systemd. A second instance
// must win the exclusive listener before it can reconcile any running work.
export async function serveAssistant(service: ReturnType<typeof assistantService>, path = socketPath, interval = 1000) {
  const server = createServer(socket => {
    let line = "";
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", bytes => {
      if (line.length + bytes.length > 512) return socket.destroy();
      line += bytes.toString("utf8");
      if (!line.endsWith("\n")) return;
      socket.removeAllListeners("data");
      try {
        const query = JSON.parse(line);
        if (!["status", "offers", "reviews", "deployments", "project-choice", "usage"].includes(query.kind)) return socket.destroy();
        const out = JSON.stringify(service.response(query));
        if (out && Buffer.byteLength(out) < 4 * 1024 * 1024) return socket.end(out + "\n");
      } catch { /* Neither transport errors nor operator input enter logs. */ }
      socket.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path, exclusive: true }, resolve);
  });
  const timer = setInterval(() => void service.tick(), interval);
  await service.tick();
  return () => { service.drain(); clearInterval(timer); server.close(); };
}

if (import.meta.main) {
  if (!process.argv[2]) {
    const { deploymentRegistry } = await import("./model-deployments.ts");
    const registry = deploymentRegistry({ load: loadConfig, file: modelsFile });
    const models = fundedModels(loadConfig, registry.models);
    const stop = await serveAssistant(assistantService({ load: loadConfig, models, profiles: profilesFile, registry }));
    process.once("SIGTERM", stop);
  } else process.exitCode = 1;
}
