// Read-only entry points. The registry describes reachable, typed destinations,
// never browser-supplied routes. There are no external integrations in this slice.
import { createHash } from "node:crypto";
import type { WorkItem } from "./workspace-queue.ts";

export const kinds = ["ask", "new", "continue", "handover"] as const;
type Kind = typeof kinds[number];
type Provider = "assistant" | "creation" | "handover" | "draft" | "reply";
type Resource = WorkItem["type"];
export type Destinations = Partial<Record<Provider, { accepts: readonly Resource[]; reachable: boolean }>>;
type Target = Provider | "detail" | "clarification";
type Reason = "available" | "read-only" | "unregistered" | "incompatible" | "history" |
  "runner-trust" | "missing-revision" | "hold" | "question-unavailable";
type Selection = {
  project: string; ref: string;
  item: Pick<WorkItem, "type" | "sourceRevision" | "stage"> & { group: string; reason?: string };
};
type Actor = { login: string; revision: string; contributor: boolean; trusted: boolean };

export function reachable(registry: Destinations, provider: Provider, type: Resource) {
  const entry = registry[provider];
  return !!entry?.reachable && entry.accepts.includes(type);
}

function check(kind: Kind, { item }: Selection, actor: Actor, registry: Destinations): { reason: Reason; target: Target | null } {
  const deny = (reason: Reason) => ({ reason, target: null });
  const allow = (target: Target) => ({ reason: "available" as const, target });
  const registered = (provider: Provider) => {
    if (!registry[provider]?.reachable) return deny("unregistered");
    return reachable(registry, provider, item.type) ? allow(provider) : deny("incompatible");
  };
  if (kind === "continue") {
    if (item.type === "draft") return item.sourceRevision ? registered("draft") : deny("missing-revision");
    if (item.type === "issue" && item.reason === "question")
      return item.sourceRevision ? allow("clarification") : deny("missing-revision");
    return allow("detail");
  }
  if (kind === "handover" && item.group === "history") return deny("history");
  if (!actor.contributor) return deny("read-only");
  if (!item.sourceRevision) return deny("missing-revision");
  if (kind === "handover") {
    if (item.reason === "hold") return deny("hold");
    if (!actor.trusted) return deny("runner-trust");
  }
  return registered(kind === "ask" ? "assistant" : kind === "new" ? "creation" : "handover");
}

// The stamp detects an obsolete selection, including a change of state at
// the same PR head. It conveys no authority. Rebuild every offer on inspection.
export function describeActions(selection: Selection, actor: Actor, registry: Destinations = {}) {
  const { project, ref, item } = selection;
  return kinds.map(kind => {
    const { reason, target } = check(kind, selection, actor, registry);
    const descriptor = {
      kind, principal: actor.login, project, ref, revision: actor.revision, sourceRevision: item.sourceRevision,
      eligible: target !== null, reason, target,
    };
    const stamp = createHash("sha256").update(JSON.stringify([
      descriptor, item.group, item.reason, item.stage,
      target === "clarification" && actor.trusted && reachable(registry, "reply", "issue"),
    ])).digest("base64url");
    return { ...descriptor, stamp };
  });
}
