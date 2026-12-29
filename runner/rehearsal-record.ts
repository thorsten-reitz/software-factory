// Runs live on the independent controller. The candidate installation can be
// offline, restored or removed without removing this journal or its witness.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { REPO_NAME, type Config } from "./config.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import {
  readRehearsal, rehearsalBinding, rehearsalSteps, type RehearsalSource, type StepId,
} from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type RehearsalGrant = {
  // The controller intersects the original source permissions. Project
  // membership alone cannot release answers or private evidence.
  readers: string[]; repositories: string[]; revision: string; expiresAt: number;
};
export type RehearsalUpdate = {
  source: RehearsalSource; access: RehearsalGrant;
  machineWaitMs: number; finishedAt?: number; unattended: StepId[];
};
type Entry = RehearsalUpdate & { at: number; map: string; binding: string };
export const rehearsalEnabled = (cfg: Config) => !!cfg.admin?.workspace?.enabled &&
  typeof cfg.rehearsalController === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(cfg.rehearsalController);
export const validRun = (v: unknown): v is string => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);

function directory(cfg: Config, project: string, generation: string) {
  return sessionStore<string[]>(cfg,fingerprint(["rehearsal-directory/v1",cfg.rehearsalController,project,generation]));
}
function observations(cfg: Config, id: string) {
  return sessionStore<Entry>(cfg,fingerprint(["rehearsal-run/v1",cfg.rehearsalController,id]));
}
// Trusted collectors use the current version for a conditional update.
// Never return the underlying source directly to a workspace client.
export function controllerSnapshot(cfg:Config, run:string) {
  if (rehearsalEnabled(cfg) && validRun(run)) return observations(cfg,run).read();
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid rehearsal checkpoint");
}
function delivery(cfg: Config, source: RehearsalSource, revision: string) {
  if (projectGenerations(cfg,revision).get(source.project) !== source.generation) return;
  const plan = deliveryStore(cfg.dataDir,source.project,source.generation).detail(source.delivery);
  if (plan?.kind === "release" && plan.revision === source.deliveryRevision) return plan;
}

// Only the trusted host registers evidence. This is deliberately absent
// from the HTTP API. Retry a lost checkpoint reply with the same version.
export function recordRehearsal(cfg: Config, input: RehearsalUpdate, base: number) {
  const { source, access, finishedAt, machineWaitMs, unattended } = input;
  const now = Date.now(), { revision } = activeWorkspace(cfg);
  check(rehearsalEnabled(cfg) && validRun(source.run) && source.target !== cfg.rehearsalController &&
    source.target !== cfg.agentExecution?.target && delivery(cfg,source,revision));
  check(Array.isArray(access.readers) && access.readers.length <= 100 &&
    access.readers.every(login => typeof login === "string" && GITHUB_LOGIN.test(login)) &&
    Array.isArray(access.repositories) && access.repositories.length <= 100 &&
    access.repositories.every(repo => REPO_NAME.test(repo) && cfg.repos.includes(repo)) &&
    access.repositories.includes(source.repo) && /^[a-f0-9]{64}$/.test(access.revision) &&
    Number.isSafeInteger(access.expiresAt) && access.expiresAt > now);
  check((finishedAt === undefined || Number.isSafeInteger(finishedAt) && finishedAt <= now) &&
    Number.isSafeInteger(machineWaitMs) && machineWaitMs >= 0 && machineWaitMs <= (finishedAt ?? now) - source.startedAt &&
    Array.isArray(unattended) && unattended.length <= rehearsalSteps.length && unattended.every(id => rehearsalSteps.includes(id)));
  const verified = readRehearsal(source,now);
  // The collector may be waiting for a provider reply or a machine check.
  // A human decision must remain visible even if marked automatic.
  check(unattended.every(id => ["ci","upgrade","assistant","legacy","restriction","engineering","recovery"].includes(id) &&
    verified.steps.find(s => s.id === id)?.state === "pending"));
  const binding = rehearsalBinding(source);
  const journal = observations(cfg,source.run), before = journal.read();
  const entry: Entry = { ...input, binding, map:revision, at:now };
  if (before) {
    check(binding === before.value.binding);
    check(before.value.finishedAt === undefined || finishedAt === before.value.finishedAt);
    if (fingerprint({ ...entry,at:before.value.at }) === fingerprint(before.value) &&
        [base,base+1].includes(before.version)) return before.version;
  }
  check((before?.version ?? 0) === base);
  const list = directory(cfg,source.project,source.generation), ids = list.read();
  if (!ids?.value.includes(source.run)) {
    check(!before && list.append(ids?.version ?? 0,[source.run,...ids?.value ?? []],now));
  }
  check(journal.append(base,entry,now));
  return base+1;
}

export function visibleRehearsal(cfg: Config, login: string, run: string, now = Date.now()) {
  if (!rehearsalEnabled(cfg) || !validRun(run)) return;
  const member = workspacePrincipal(cfg,login);
  if (!member) return;
  const entry = observations(cfg,run).read();
  if (!entry) return;
  const { source, access, map, binding, at, finishedAt, machineWaitMs, unattended } = entry.value;
  const who = member.login.toLowerCase(), membership = member.memberships.find(m => m.id === source.project);
  if (source.run !== run || source.target === cfg.rehearsalController || source.target === cfg.agentExecution?.target ||
      !membership || map !== member.revision || access.expiresAt <= now || !access.readers.some(r => r.toLowerCase() === who) ||
      !access.repositories.every(repo => member.repositories.some(r => r.repo === repo)) ||
      !member.repositories.some(r => r.repo === source.repo && r.projects.includes(source.project)) ||
      binding !== rehearsalBinding(source)) return;
  const plan = delivery(cfg,source,member.revision);
  if (!plan) return;
  const record = readRehearsal(source,now);
  const operator = !!cfg.admin?.users.some(u => u.toLowerCase() === who);
  const editor = membership.role !== "auditor" && access.repositories.every(repo =>
    member.repositories.some(r => r.repo === repo && r.answer));
  const assigned = (role: keyof typeof source.actors) => source.actors[role].toLowerCase() === who &&
    editor && (role !== "operator" || operator) && (role !== "owner" || membership.role === "owner");
  const outstanding = record.steps.filter(step => step.state !== "verified");
  const automatic = (id: StepId) => unattended.includes(id) && outstanding.some(s => s.id === id && s.state === "pending");
  const tasks = outstanding.filter(s => !automatic(s.id) && assigned(s.role)).map(s => s.id);
  const next = outstanding.find(s => !automatic(s.id)) ?? outstanding[0];
  const version = fingerprint([binding,record.revision,map,access,cfg.rehearsalController,entry.version]);
  const review = assigned("reviewer") && who !== source.actor.toLowerCase();
  const overview = { run, project:source.project, delivery:plan.id, name:plan.name, version,
    candidate:source.candidate, target:source.target, recording:source.recording, at, tasks,
    next:next && { id:next.id, role:next.role, actor:next.actor, reason:next.reason, state:next.state, automatic:automatic(next.id) } };
  // Used by the independent staging worker. Never project the source ACL
  // or unfiltered source into the workspace response.
  const stagingScope = fingerprint([binding,map,access,source.policy,source.checks,source.actors.operator,
    record.steps.find(s => s.id === "ci")?.revision]);
  const staging = { operator:assigned("operator"), repo:source.repo, policy:source.policy,
    checks:source.checks, manifest:source.images.reviewed, scope:stagingScope };
  return { overview, binding, record, editor, review, finishedAt, machineWaitMs, staging,
    guided:!!source.guidance, owner:assigned("owner"),
    unattended:unattended.filter(automatic), accessUntil:access.expiresAt, who };
}

type View = NonNullable<ReturnType<typeof visibleRehearsal>>;
export function rehearsalList<T extends {at:number} = View["overview"]>(cfg:Config,login:string,
    project?:(view:View)=>T) {
  const member = workspacePrincipal(cfg,login);
  if (!member || !rehearsalEnabled(cfg)) return [];
  const ids = projectGenerations(cfg,member.revision);
  return member.memberships.flatMap(({id}) => {
    const list = directory(cfg,id,ids.get(id)!).read()?.value ?? [];
    return list.flatMap(run => {
      const view = visibleRehearsal(cfg,login,run);
      return view && view.record.project === id ? [project ? project(view) : view.overview] : [];
    });
  }).sort((a,b) => b.at - a.at);
}
