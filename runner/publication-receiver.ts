// Closed recording transport. The host can observe a branch and one PR.
// No remote URL, credentials, force push, bypass or merge API is available.
import { randomUUID } from "node:crypto";
import { validSource } from "../admin/workspace-contribution-store.ts";
import type { PublicationEffect, PublicationTarget, PublishedPull } from "./publication-effects.ts";
import { plannedCommit } from "./publication-git.ts";
import { fingerprint } from "./security-action-storage.ts";

export type PublicationReceiver = Readonly<{ kind: "recording" }>;
export type RemotePublication = {
  target: PublicationTarget; open: boolean; complete: boolean; protected: boolean; workflows: boolean;
  allowed: boolean; head?: string; pulls: PublishedPull[];
  writes: { reference: string; effect: PublicationEffect; pull?: PublishedPull }[];
};
type Recording = RemotePublication & {
  loseReply?: boolean; beforeAccept?(effect: PublicationEffect): void; afterAccept?(effect: PublicationEffect): void;
};
const recordings = new WeakMap<PublicationReceiver, Recording>();

export function recordingPublication(target: PublicationTarget) {
  const receiver = Object.freeze({ kind: "recording" as const });
  const state: Recording = { target: structuredClone(target), open: true, complete: true, protected: false,
    workflows: false, allowed: true, pulls: [], writes: [] };
  recordings.set(receiver, state);
  return { receiver, state };
}

export function readPublication(receiver: PublicationReceiver): RemotePublication | undefined {
  const state = recordings.get(receiver);
  if (!state) return;
  const { target, open, complete, protected: protection, workflows, allowed, head, pulls, writes } = state;
  return structuredClone({ target, open, complete, protected: protection, workflows, allowed, head, pulls, writes });
}

const same = (a: unknown, b: unknown) => fingerprint([a]) === fingerprint([b]);
const oid = (s: string) => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const fields = ["issue", "base", "baseRef", "headRef", "identity", "audience", "rules", "kind", "key", "execution",
  "destination", "head", "parent", "tree", "changes", "metadata", "title", "body", "prior"];

export function canPublish(remote: RemotePublication, effect: PublicationEffect): boolean {
  const { target, head: tip, pulls, writes } = remote;
  const { issue, base, baseRef, headRef, identity, audience, rules, kind, key, execution, destination,
    parent, head, tree, changes, metadata, prior } = effect;
  if (remote.open !== true || remote.complete !== true || remote.protected !== false ||
      remote.workflows !== false || remote.allowed !== true || Object.keys(effect).some(k => !fields.includes(k)) ||
      !same(target, { issue, base, baseRef, headRef, identity, audience, rules }) ||
      !validSource(issue) || issue.type !== "issue" || !identity || !audience || !rules || !baseRef ||
      headRef !== "factory/" + issue.number || headRef === baseRef || execution.phase !== "build" ||
      !key || writes.some(w => w.effect.key === key) || ![base, parent, head, tree].every(oid) || parent === head ||
      parent !== (prior?.head ?? base)) return false;

  // GitHub advances the open pull's head as part of updating its branch.
  // Preserve every other field, including edits by a reviewer.
  if (prior) {
    if (prior.open !== true || prior.author !== identity || prior.base !== base || prior.baseRef !== baseRef ||
        prior.repo !== issue.repo || prior.repoId !== issue.repoId || prior.type !== "pr" ||
        prior.headRef !== headRef || !validSource(prior) || pulls.length !== 1 ||
        !same(pulls[0], { ...prior, head: tip }) || !same(writes.at(kind === "push" ? -1 : -2)?.pull, prior)) return false;
  } else if (pulls.length) return false;

  if (kind === "push") {
    return destination === "github-branch" && tip === prior?.head && (!!prior || !writes.length) &&
      !!changes && !!metadata && metadata.name === identity + " (Software Factory)" &&
      metadata.email === identity + "@users.noreply.github.com" &&
      effect.title === undefined && effect.body === undefined && Object.keys(changes).length > 0 &&
      !Object.keys(changes).some(p => /^(?:\.github|\.factory)\//i.test(p)) &&
      plannedCommit({ parent, tree, changes, metadata }) === head;
  }

  // A matching SHA alone is insufficient. Require our original push of the
  // exact candidate and the expected state of the preceding PR revision.
  const push = writes.at(-1)?.effect;
  return destination === "github-pulls" && kind === (prior ? "update" : "create") &&
    changes === undefined && metadata === undefined && !!effect.title?.trim() && !!effect.body?.trim() && tip === head &&
    push?.kind === "push" && push.identity === identity && push.head === head && push.tree === tree &&
    push.base === base && push.baseRef === baseRef && push.headRef === headRef && same(push.issue, issue) &&
    push.audience === audience && push.rules === rules &&
    push.parent === parent && same(push.execution, execution) && same(push.prior, prior);
}

export function sendPublication(receiver: PublicationReceiver, request: PublicationEffect, guard: () => boolean) {
  const state = recordings.get(receiver), effect = structuredClone(request);
  if (!state || !canPublish(state, effect)) throw Error("Publication target unavailable");
  state.beforeAccept?.(structuredClone(effect));
  if (guard() !== true || !same(request, effect) || !canPublish(state, effect)) throw Error("Publication changed");
  const { kind, issue, base, baseRef, head, headRef, identity } = effect;
  let pull: PublishedPull | undefined;
  if (kind === "push") {
    state.head = head;
    if (state.pulls.length) state.pulls[0].head = head;
  } else {
    pull = { repo: issue.repo, repoId: issue.repoId, type: "pr", number: effect.prior?.number ?? issue.number + 1,
      sourceId: effect.prior?.sourceId ?? randomUUID(), base, baseRef, head, headRef, author: identity, open: true,
      title: effect.title!, body: effect.body! };
    state.pulls[0] = structuredClone(pull);
  }
  state.writes.push({ reference: randomUUID().replaceAll("-", ""), effect, ...(pull && { pull }) });
  state.afterAccept?.(structuredClone(effect));
  if (state.loseReply) throw Error("Recording reply unavailable");
}
