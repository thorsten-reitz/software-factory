// A reviewed recording host can release a portable brief or observe a
// contribution. It has no CLI invocation, model client or publication handle.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { uuid } from "../admin/workspace-contribution-store.ts";
import { projectGenerations } from "../admin/workspace-store.ts";
import { currentConfig, isPaused, type Config } from "./config.ts";
import { containerName, heldUntil, stopRequests } from "./control.ts";
import { reservation } from "./handover-store.ts";
import { limitUntil } from "./limit.ts";
import { localBrief, type LocalBriefHost } from "./local-brief.ts";
import { verifyLocalCandidate, type CandidateHost } from "./local-candidate.ts";
import type { LocalCommand, LocalItem, LocalPage, LocalReason } from "./local-contract.ts";
import { localId, localRequests, localScope, type LocalReader } from "./local-inbox.ts";
import { draining } from "./migration-host.ts";
import { identity } from "./pickup-scope.ts";
import { fingerprint } from "./security-action-storage.ts";
import { supervisionMode } from "./supervised-activation.ts";
import { outstanding, queue, type LocalClaim } from "./supervised-queue.ts";
import { sessionStore } from "./workbench-session-store.ts";

export type LocalHost = { briefHost: LocalBriefHost; candidate: CandidateHost };
type Queue = ReturnType<typeof queue>;
type Result = NonNullable<LocalPage["result"]>;
type Refusal = { reason: LocalReason; current?: string; expected?: string };
type Denial = Refusal & {
  actor: string; scope: string; id: string; command: string; action: LocalCommand["action"]; at: number;
};
const denial = (cfg: Config, id: string) => sessionStore<Denial>(cfg, fingerprint(["local-refusal/v1", id]));
const attempts = (row: LocalClaim) => row.changes.filter(c => c.action === "claim" || c.action === "resume").length;
const status = (row: LocalClaim) => row.returned ? "returned" : row.abandoned ? "abandoned" : row.revoked ? "revoked" : "claimed";

// Derive the item from the original #242 reservation. Never use a posted
// repository, issue number, membership list or workbench binding.
function address(cfg: Config, host: LocalHost, actor: string) {
  const { pickup } = host.briefHost;
  const target = identity(pickup), member = workspacePrincipal(cfg, actor);
  if (!target || target.cfg.dataDir !== cfg.dataDir || !member || pickup.visible(actor) !== true) return;
  const { repo, project, generation } = target.plan.ref;
  if (!member.repositories.some(r => r.answer && r.repo === repo && r.projects.includes(project)) ||
      projectGenerations(cfg, member.revision).get(project) !== generation) return;
  const observed = pickup.inspect();
  const pinned = reservation(cfg, repo, target.pin)?.issue;
  if (!observed || !pinned || fingerprint(observed.issue) !== fingerprint(pinned) ||
      observed.decision.handover !== target.request || observed.issue.repo !== repo ||
      observed.issue.repoId !== target.plan.ref.repoId) return;
  return { id: target.request, repo, issue: observed.issue.number, revision: member.revision, plan: target.plan };
}

function project(cfg: Config, q: Queue, host: LocalHost, actor: string) {
  const point = address(cfg, host, actor);
  if (!point) return;
  const { id, repo, issue, revision, plan } = point;
  const rows = q.local.filter(c => c.handover === id), previous = rows.at(-1);
  const active = previous && outstanding(previous) ? previous : undefined;
  const item: LocalItem = { id, repo, issue, state: "held",
    history: rows.filter(c => c.actor === actor).map(c => ({
      claim: c.claim, attempts: attempts(c), state: status(c),
      at: c.abandoned?.at ?? c.returned?.at ?? c.revoked?.at ?? c.changes.at(-1)!.at,
    })) };
  const hold = (reason: LocalReason) => ({ item: { ...item, reason }, review: undefined, active });
  if (active) {
    item.owner = active.actor;
    if (active.actor !== actor) return hold("busy");
    item.claim = active.claim;
    item.attempts = attempts(active);
    // A stopped or expired transfer can still be relinquished safely.
    item.confirmation = fingerprint(["local-close/v1", actor, revision, active]);
    if (active.revoked) {
      item.state = "revoked";
      return hold(active.revoked.reason === "expired" ? "expired" : "revoked");
    }
  }
  if (previous?.returned) {
    item.state = "returned";
    if (previous.actor === actor) {
      const { commit, proof } = previous.returned;
      item.returned = { commit, proof };
    }
    return { item, active, review: undefined };
  }
  if (q.latest(id)) return hold("busy");
  if (!active && !q.localCapacity("claim")) return hold("capacity");
  const { pickup } = host.briefHost;
  const mode = supervisionMode(cfg, pickup.handover, plan, q, pickup.worker);
  if (mode !== "enabled") return hold(mode === "draining" ? "paused" : "unavailable");
  if (isPaused(cfg, repo) || heldUntil(cfg) || limitUntil(cfg) > Date.now() || draining(cfg, false) ||
      stopRequests(cfg).has(containerName(repo, issue)) ||
      lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return hold("paused");
  const review = localBrief(host.briefHost, actor);
  if (!review.ok) return hold(review.reason);
  if (review.origin.handover !== id || review.origin.issue.number !== issue || review.origin.issue.repo !== repo ||
      review.origin.issue.repoId !== plan.ref.repoId || review.digest !== fingerprint(review.brief)) return hold("stale");
  if (review.expires <= Date.now()) return hold("expired");
  if (active && (active.review !== review.confirmation || active.digest !== review.digest ||
      active.route !== fingerprint(review.route) || active.revision !== revision)) return hold("stale");
  const { brief, digest, route, expires } = review;
  const confirmation = fingerprint(["local-confirm/v1", actor, revision, id, review.confirmation, previous]);
  return { item: { ...item, state: active ? "claimed" as const : "available" as const,
    brief, route, digest, expires, confirmation }, active, review };
}

function scoped(cfg: Config, q: Queue, hosts: LocalHost[], actor: string, id: string) {
  const matches = hosts.filter(h => address(cfg, h, actor)?.id === id);
  if (matches.length !== 1) return;
  const host = matches[0], view = project(cfg, q, host, actor);
  if (view?.item.id === id) return { ...view, host };
}

// Denied requests never consume one of the limited pickup slots. Successful
// requests and their results commit atomically with the exclusive claim.
function receipt(cfg: Config, q: Queue, actor: string, requestId: string): (Result & { id: string }) | undefined {
  for (const row of q.local) {
    const change = row.changes.find(c => c.requestId === requestId);
    if (change && row.actor === actor)
      return { id: row.handover, requestId, action: change.action, status: "confirmed" };
  }
  const denied = denial(cfg, requestId).read()?.value;
  if (denied?.actor === fingerprint(actor)) {
    const { id, action, reason, current, expected } = denied;
    return { id, requestId, action, status: "denied", reason, current, expected };
  }
  const pending = localRequests.queued(cfg, actor, requestId);
  if (pending) return { id: pending.id, requestId, action: pending.action, status: "pending" };
}

function decide(cfg: Config, q: Queue, hosts: LocalHost[], actor: string, input: LocalCommand): Refusal | undefined {
  const { id, confirmation, requestId, action, candidate } = input;
  const view = scoped(cfg, q, hosts, actor, id);
  if (!view) return { reason: "access" };
  const { item, review, active, host } = view;
  if (item.confirmation !== confirmation || input.claim !== item.claim) return { reason: item.reason ?? "stale" };
  const change = { requestId, action, command: fingerprint(input), at: Date.now() };
  if (action === "abandon" && active?.actor === actor) {
    active.abandoned = { at: change.at };
    active.changes.push(change);
    return;
  }
  if (!review || review.expires <= change.at) return { reason: item.reason ?? "expired" };
  if (action === "claim") {
    if (active || q.latest(id)) return { reason: "busy" };
    const previous = q.local.findLast(c => c.handover === id)?.claim;
    q.local.push({ handover: id, repo: item.repo, issue: item.issue, actor,
      claim: fingerprint(["local-claim/v1", actor, id, change]), previous,
      review: review.confirmation, digest: review.digest, policy: review.policy,
      route: fingerprint(review.route), revision: workspacePrincipal(cfg, actor)!.revision,
      expires: review.expires, changes: [change] });
    return;
  }
  if (!active || active.actor !== actor || active.revoked) return { reason: "access" };
  if (action === "resume" && !q.localCapacity(action)) return { reason: "capacity" };
  if (action === "return") {
    const { repo, repoId } = review.origin.issue;
    const { base, branch, edits } = review.brief;
    if (!candidate || candidate.ref.startsWith("branch:") && candidate.ref !== "branch:" + branch)
      return { reason: "return" };
    const result = verifyLocalCandidate(host.candidate, { actor, claim: active.claim, repo, repoId, base, edits }, candidate);
    if (!result.ok) return { reason: result.reason, current: result.current,
      expected: result.reason === "base" ? base : result.reason === "candidate" ? candidate.commit : undefined };
    // Inspection can take time. Re-open the same review, policy and claim
    // before recording success. A changed queue cannot win the append.
    const fresh = scoped(currentConfig(cfg), q, hosts, actor, id);
    if (fresh?.item.confirmation !== confirmation || !fresh.review || fresh.review.expires <= Date.now())
      return { reason: "stale" };
    const { commit, tree, proof } = result;
    active.returned = { at: Date.now(), ref: candidate.ref, commit, tree, proof, evidence: candidate.evidence };
  }
  active.changes.push(change);
}

export function localHandover(load: () => Config, registry: () => LocalHost[]) {
  const live = () => currentConfig(load());
  const read: LocalReader = (cfg, actor, requestId) => {
    if (live().dataDir !== cfg.dataDir || requestId !== undefined && !uuid(requestId)) return;
    const member = workspacePrincipal(cfg, actor);
    if (!member || actor !== actor.toLowerCase()) return;
    const hosts = registry(), q = queue(cfg);
    const items: LocalItem[] = [];
    for (const host of hosts) {
      const item = project(cfg, q, host, actor)?.item;
      if (!item) continue;
      if (items.some(i => i.id === item.id)) return;
      items.push(item);
    }
    const outcome = requestId && receipt(cfg, q, actor, requestId);
    let result: Result | undefined;
    if (outcome && items.some(i => i.id === outcome.id)) {
      const { id, ...rest } = outcome;
      result = rest;
    }
    const now = live(), access = workspacePrincipal(now, actor);
    if (now.dataDir !== cfg.dataDir || access?.revision !== member.revision ||
        items.some(i => !access.repositories.some(r => r.repo === i.repo && r.answer)) ||
        queue(now).version !== q.version) return;
    return { login: actor, revision: member.revision, items, result };
  };
  function tick() {
    const cfg = live(), q = queue(cfg), hosts = registry();
    let changed = false;
    for (const c of q.local) {
      if (!outstanding(c) || c.revoked) continue;
      const current = scoped(cfg, q, hosts, c.actor, c.handover);
      if (c.expires > Date.now() && (current?.review ||
          current?.item.reason === "paused" && q.route(c.repo)?.mode === "enabled")) continue;
      // Withdrawal fences both runner and contributor until the claimant or
      // an operator independently confirms that local work has stopped.
      c.revoked = { reason: c.expires <= Date.now() ? "expired" : "withdrawn", at: Date.now() };
      changed = true;
    }
    if (changed && !q.save()) return;
    localRequests.tick(live, (now, { actor, request, scope }, expired) => {
      const { requestId, action, id } = request;
      const before = queue(now);
      const prior = receipt(now, before, actor, requestId);
      if (prior && prior.status !== "pending") return;
      const denied = expired ? { reason: "expired" as const } :
        scope !== localScope(now, actor, request) ? { reason: "access" as const } :
          decide(now, before, registry(), actor, request);
      const fresh = live();
      if (fresh.dataDir !== now.dataDir) throw Error("Host changed");
      if (denied) {
        if (!denial(now, requestId).append(0, { ...denied, actor: fingerprint(actor), scope,
          id, command: fingerprint(request), action, at: Date.now() }, Date.now())) throw Error("Result unavailable");
      } else if (scope !== localScope(fresh, actor, request) || !before.save()) throw Error("Claim changed");
    });
  }
  return { read, tick };
}

// Offline operator recovery after loss of membership. No browser action
// can force a release or infer a device stop from an expired approval.
export function acknowledgeLocalStop(cfg: Config, login: string, claim: string, evidence: string) {
  const live = currentConfig(cfg);
  if (!live.admin?.users.some(u => u.toLowerCase() === login.toLowerCase()) || !localId(evidence)) return false;
  const q = queue(live);
  const row = q.local.find(c => c.claim === claim && outstanding(c) && c.revoked);
  if (!row) return false;
  row.abandoned = { at: Date.now(), operator: fingerprint(login.toLowerCase()), evidence };
  return q.save();
}
